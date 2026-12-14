-- がっけんぽ（shic-portal）の名簿から、担当ごとのスタッフを自動で登録・割り当てする。
--
-- 流れ：
--   議事録アプリ ⇄ がっけんぽ名簿（10分おきに同期）
--   → がっけんぽの定期処理が、担当「学食企画」の委員の学籍番号と氏名を gakkenpo_sync_staff_group で送る
--   → ここで staff_members に自動登録し、企画の「自動割り当て」(events.auto_staff_group) が同じ企画に割り当てる
--
-- 決まり：
--   ・送られてきた名簿にいない人は、そのグループから外す。自動登録の人はグループが無くなったら無効にする（消さない）。
--   ・管理者が手で登録したスタッフ（source = 'manual'）は無効にしない。担当企画の手動の割り当ても消さない。
--   ・自動で付けた割り当ては staff_event_access.auto_group に印を付け、自動の割り当てだけを付け外しする。
--   ・合言葉は SHA-256 の値だけを integration_tokens に置く（本体は がっけんぽ の Worker の秘密情報）。
begin;

-- 合言葉（ハッシュだけ）。RLS を有効にしてポリシーを作らないので、API からは読めない。
create table if not exists public.integration_tokens (
  name text primary key,
  token_sha256 text not null check (token_sha256 ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);
comment on table public.integration_tokens is '外部連携の合言葉（SHA-256 の値だけ）。API からは読めない';
alter table public.integration_tokens enable row level security;
revoke all on public.integration_tokens from public, anon, authenticated;

alter table public.staff_members
  add column if not exists source text not null default 'manual',
  add column if not exists sync_groups text[] not null default '{}',
  add column if not exists synced_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'staff_members_source_check') then
    alter table public.staff_members
      add constraint staff_members_source_check check (source in ('manual', 'gakkenpo'));
  end if;
end $$;

comment on column public.staff_members.source is 'manual: 管理者が登録 / gakkenpo: がっけんぽ名簿から自動登録';
comment on column public.staff_members.sync_groups is 'がっけんぽ名簿の担当から決まるグループ（例: cafeteria = 学食企画）';

alter table public.staff_event_access
  add column if not exists auto_group text;
comment on column public.staff_event_access.auto_group is '自動で割り当てたときのグループ。null は管理者が手で割り当てたもの';

alter table public.events
  add column if not exists auto_staff_group text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'events_auto_staff_group_check') then
    alter table public.events
      add constraint events_auto_staff_group_check check (auto_staff_group is null or auto_staff_group in ('cafeteria'));
  end if;
end $$;

comment on column public.events.auto_staff_group is 'この企画に自動でスタッフを割り当てるグループ（cafeteria = がっけんぽ名簿の担当「学食企画」）';

-- グループの自動割り当てを、今の名簿と企画の設定に合わせる（内部用）
create or replace function public.refresh_auto_staff_access(p_group text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- 条件に合わなくなった自動の割り当てを外す
  delete from public.staff_event_access a
   where a.auto_group = p_group
     and not exists (
       select 1
         from public.staff_members s
         join public.events e on e.id = a.event_id
        where s.id = a.staff_id
          and s.is_active
          and p_group = any(s.sync_groups)
          and e.auto_staff_group = p_group
     );

  -- 足りない割り当てを付ける（手動の割り当てがあればそのまま）
  insert into public.staff_event_access (staff_id, event_id, auto_group)
  select s.id, e.id, p_group
    from public.staff_members s
    join public.events e on e.auto_staff_group = p_group
   where s.is_active
     and p_group = any(s.sync_groups)
  on conflict (staff_id, event_id) do nothing;
end;
$function$;

revoke all on function public.refresh_auto_staff_access(text) from public, anon, authenticated;

-- 企画の「自動割り当て」を変えたら、すぐ反映する
create or replace function public.events_refresh_auto_staff()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'UPDATE' and old.auto_staff_group is not null
     and old.auto_staff_group is distinct from new.auto_staff_group then
    perform public.refresh_auto_staff_access(old.auto_staff_group);
  end if;
  if new.auto_staff_group is not null then
    perform public.refresh_auto_staff_access(new.auto_staff_group);
  end if;
  return null;
end;
$function$;

revoke all on function public.events_refresh_auto_staff() from public, anon, authenticated;

drop trigger if exists trg_events_refresh_auto_staff on public.events;
create trigger trg_events_refresh_auto_staff
after insert or update of auto_staff_group on public.events
for each row execute function public.events_refresh_auto_staff();

-- がっけんぽから呼ぶ同期。p_members は [{"student_id":"24B123","name":"山田 太郎"}, ...]（そのグループの全員）
create or replace function public.gakkenpo_sync_staff_group(p_token text, p_group text, p_members jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_hash text;
  v_now timestamptz := now();
  v_emails text[] := '{}';
  v_member jsonb;
  v_sid text;
  v_name text;
  v_email text;
  v_removed integer := 0;
begin
  select t.token_sha256 into v_hash from public.integration_tokens t where t.name = 'gakkenpo_staff_sync';
  if v_hash is null or p_token is null
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> v_hash then
    raise exception '連携の合言葉が正しくありません。' using errcode = '28000';
  end if;

  if p_group is distinct from 'cafeteria' then
    raise exception '知らないグループです。';
  end if;
  if jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) > 500 then
    raise exception '名簿の形が正しくありません。';
  end if;

  for v_member in select value from jsonb_array_elements(p_members) loop
    -- 学籍番号：全角→半角・空白なし・先頭の s は省略可
    v_sid := lower(regexp_replace(normalize(coalesce(v_member->>'student_id', ''), NFKC), '[[:space:]　-]', '', 'g'));
    v_sid := regexp_replace(v_sid, '^s', '');
    if v_sid !~ '^[0-9]{2}[a-z][0-9]{3}$' then
      continue;
    end if;
    v_email := 's' || v_sid || '@ge.osaka-sandai.ac.jp';
    if v_email = any(v_emails) then
      continue;
    end if;
    v_emails := v_emails || v_email;
    v_name := nullif(left(regexp_replace(btrim(coalesce(v_member->>'name', ''), E' \t\r\n　'), '[[:space:]　]+', ' ', 'g'), 100), '');

    insert into public.staff_members (email, display_name, note, source, sync_groups, synced_at)
    values (v_email, v_name, 'がっけんぽ名簿の担当「学食企画」から自動登録', 'gakkenpo', array[p_group], v_now)
    on conflict (email) do update
      set sync_groups = case when p_group = any(public.staff_members.sync_groups)
                             then public.staff_members.sync_groups
                             else public.staff_members.sync_groups || p_group end,
          is_active = case when public.staff_members.source = 'gakkenpo' then true else public.staff_members.is_active end,
          display_name = coalesce(nullif(btrim(public.staff_members.display_name), ''), excluded.display_name),
          synced_at = v_now;
  end loop;

  -- 名簿にいなくなった人をグループから外す
  update public.staff_members s
     set sync_groups = array_remove(s.sync_groups, p_group),
         synced_at = v_now
   where p_group = any(s.sync_groups)
     and not (s.email = any(v_emails));
  get diagnostics v_removed = row_count;

  -- 自動登録の人で、どのグループにも入っていない人は無効にする（消さない）
  update public.staff_members s
     set is_active = false
   where s.source = 'gakkenpo'
     and s.is_active
     and cardinality(s.sync_groups) = 0;

  perform public.refresh_auto_staff_access(p_group);

  return jsonb_build_object(
    'ok', true,
    'group', p_group,
    'members', cardinality(v_emails),
    'removed', v_removed,
    'events', (select count(*) from public.events e where e.auto_staff_group = p_group)
  );
end;
$function$;

revoke all on function public.gakkenpo_sync_staff_group(text, text, jsonb) from public;
grant execute on function public.gakkenpo_sync_staff_group(text, text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
