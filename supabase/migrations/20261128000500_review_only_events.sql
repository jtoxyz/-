-- 審査用のアカウント(app_review_accounts)と管理者にだけ見える企画(review_only)。
-- アプリストアの審査の人が予約を試せるように、テスト企画を1つ置くための仕組み。
-- 普通の学生・ログインしていない人には、一覧にも、企画のページにも、予約にも出ない。
--
-- 企画を読む道は全部ふさぐ:
--   1. events / event_slots の行を読む決まり(RLS)  … anon と authenticated の公開用の決まりを作り直す
--   2. get_public_events() / get_event_slots(uuid)   … どちらも security definer(RLS を通らない)ので、
--      元の関数は名前を変えて閉じ、同じ名前の入口を作り直して、見えない企画を除く
--      (本体は大きいので写さない。名前を変えるだけなので、古い版に戻るおそれがない)
--   3. get_event_ticket_options(uuid)                 … 券種を返す(security definer)。見えない企画は空にする
--   4. app_push_due_new_events()                      … 「新しい企画」の通知。審査用の企画は誰にも送らない
--   5. payment_visit_slots(支払いの受付枠。企画ごとではなく全企画共通)… review_only の列を足し、同じように隠す
--   6. reservations への INSERT                       … 企画の番号を知っていても、見えない企画には予約できない(トリガー)
-- 管理者は今までどおり全部見える(events_admin_all など)。
-- 管理者が画面から作る企画は review_only = false(既定値)。
--
-- 流すのは、読み合わせてから(本番に流すときは、あいきさんの許可を取る)。
begin;

-- 1. 列 -----------------------------------------------------------------------
alter table public.events
  add column if not exists review_only boolean not null default false;
comment on column public.events.review_only is 'true の企画は、審査用のアカウント(app_review_accounts)と管理者にしか見えない';

alter table public.payment_visit_slots
  add column if not exists review_only boolean not null default false;
comment on column public.payment_visit_slots.review_only is 'true の受付枠は、審査用のアカウントと管理者にしか見えない';

-- 2. 「審査用の企画を見てよい人か」の判定 ------------------------------------------
-- ログインしている人が審査用のアカウントなら true(メールの確認済み・Google の確認済みも見る。app_review_student_number と同じ)
create or replace function public.is_app_review_user()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce(auth.uid() is not null and public.app_review_student_number(auth.uid()) is not null, false);
$$;

-- 審査用の企画を見てよい人(審査用のアカウント、または管理者)なら true。ログインしていなければ false
create or replace function public.can_see_review_only_events()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.is_app_review_user()
      or exists (select 1 from public.admin_users au where au.user_id = auth.uid());
$$;

-- この企画を、いまの人が見てよいか(企画がなければ false)
create or replace function public.can_see_event(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from public.events e
     where e.id = p_event_id
       and (not e.review_only or public.can_see_review_only_events())
  );
$$;

-- 決まり(RLS)や関数の中から呼ぶので anon・authenticated に渡す。返すのは「はい/いいえ」だけ
revoke all on function public.is_app_review_user() from public;
revoke all on function public.can_see_review_only_events() from public;
revoke all on function public.can_see_event(uuid) from public;
grant execute on function public.is_app_review_user() to anon, authenticated;
grant execute on function public.can_see_review_only_events() to anon, authenticated;
grant execute on function public.can_see_event(uuid) to anon, authenticated;

-- 3. events / event_slots の行を読む決まり(RLS) ----------------------------------------
-- 管理者用の決まり(events_admin_all / event_slots_admin_all)はそのまま。
drop policy if exists events_public_read on public.events;
create policy events_public_read on public.events
  for select to anon
  using (is_public = true and review_only = false);

drop policy if exists events_authenticated_public_read on public.events;
create policy events_authenticated_public_read on public.events
  for select to authenticated
  using (is_public = true and (review_only = false or (select public.can_see_review_only_events())));

drop policy if exists event_slots_public_read on public.event_slots;
create policy event_slots_public_read on public.event_slots
  for select to anon
  using (exists (
    select 1 from public.events e
     where e.id = event_slots.event_id and e.is_public = true and e.review_only = false
  ));

drop policy if exists event_slots_authenticated_public_read on public.event_slots;
create policy event_slots_authenticated_public_read on public.event_slots
  for select to authenticated
  using (exists (
    select 1 from public.events e
     where e.id = event_slots.event_id and e.is_public = true
       and (e.review_only = false or (select public.can_see_review_only_events()))
  ));

-- 支払いの受付枠(全企画共通)。審査用の枠は、審査用のアカウントと管理者にだけ
drop policy if exists payment_visit_slots_authenticated_read on public.payment_visit_slots;
create policy payment_visit_slots_authenticated_read on public.payment_visit_slots
  for select to authenticated
  using (
    (is_active and (review_only = false or (select public.can_see_review_only_events())))
    or exists (select 1 from public.admin_users au where au.user_id = (select auth.uid()))
  );

-- 4. 企画を返す関数 ----------------------------------------------------------------
-- 4-1. get_public_events: 元の関数(20261007000100 の定義)を名前を変えて閉じ、同じ形の入口を作る
-- 【大事】これより後で get_public_events / get_event_slots を作り直すときは、必ずこの入口(絞る版)を保つこと。
--   元の本体を create or replace すると、審査用の企画が全員に見えてしまう。直すのは *_unfiltered の方。
-- 流し直しても止まらないよう、rename は元の関数がまだあるときだけ行う。
do $$
begin
  if to_regprocedure('public.get_public_events_unfiltered()') is null
     and to_regprocedure('public.get_public_events()') is not null then
    alter function public.get_public_events() rename to get_public_events_unfiltered;
  end if;
end $$;
revoke all on function public.get_public_events_unfiltered() from public, anon, authenticated;

create or replace function public.get_public_events()
 returns table(id uuid, title text, description text, starts_at timestamp with time zone, ends_at timestamp with time zone, reservation_starts_at timestamp with time zone, reservation_ends_at timestamp with time zone, reservation_enabled boolean, ticket_enabled boolean, use_button_enabled boolean, use_starts_at timestamp with time zone, use_ends_at timestamp with time zone, allowed_email_domains text[], slot_selection_mode text, created_at timestamp with time zone, has_walkin_active boolean, has_walkin_upcoming boolean, slots jsonb)
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select u.*
    from public.get_public_events_unfiltered() u
   where public.can_see_event(u.id)
   order by u.created_at desc;
$function$;

revoke all on function public.get_public_events() from public;
grant execute on function public.get_public_events() to anon, authenticated;

-- 4-2. get_event_slots: 同じやり方
do $$
begin
  if to_regprocedure('public.get_event_slots_unfiltered(uuid)') is null
     and to_regprocedure('public.get_event_slots(uuid)') is not null then
    alter function public.get_event_slots(uuid) rename to get_event_slots_unfiltered;
  end if;
end $$;
revoke all on function public.get_event_slots_unfiltered(uuid) from public, anon, authenticated;

create or replace function public.get_event_slots(p_event_id uuid)
 returns table(id uuid, label text, starts_at timestamp with time zone, ends_at timestamp with time zone, is_enabled boolean, sort_order integer, total_capacity integer, reservation_capacity integer, reserved_count bigint, walkin_count bigint, remaining_reservation_slots bigint, remaining_walkin_slots bigint, reservation_starts_at timestamp with time zone, reservation_ends_at timestamp with time zone, ticket_use_starts_at timestamp with time zone, ticket_use_ends_at timestamp with time zone, walkin_starts_at timestamp with time zone, walkin_ends_at timestamp with time zone, is_reservation_enabled boolean, is_ticket_use_enabled boolean, is_walkin_enabled boolean, walkin_limit integer, capacity integer, remaining_slots bigint, reservation_use_starts_at timestamp with time zone, reservation_use_ends_at timestamp with time zone, walkin_use_starts_at timestamp with time zone, walkin_use_ends_at timestamp with time zone, reservation_status text, walkin_status text)
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select u.*
    from public.get_event_slots_unfiltered(p_event_id) u
   where not exists (select 1 from public.events e where e.id = p_event_id and e.review_only)
      or public.can_see_review_only_events()
   -- 元の関数(20261007000100)と同じ並び(sort_order → 開始時刻。元の3つ目の created_at は返す列に無いので id)
   order by u.sort_order, u.starts_at, u.id;
$function$;

revoke all on function public.get_event_slots(uuid) from public;
grant execute on function public.get_event_slots(uuid) to anon, authenticated;

-- 4-3. get_event_ticket_options(20261102000100 の定義に、見てよい企画だけ、の条件を足した)
create or replace function public.get_event_ticket_options(p_event_id uuid)
returns table (
  id uuid, label text, description text, price_yen integer, requires_survey boolean,
  sort_order integer, event_slot_id uuid, per_slot_limit integer, used_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, o.label, o.description, o.price_yen, o.requires_survey, o.sort_order,
         s.id, o.per_slot_limit,
         (select count(*) from public.reservations r
           where r.event_slot_id = s.id and r.ticket_option_id = o.id and r.status in ('reserved','used'))
  from public.event_ticket_options o
  join public.events e on e.id = o.event_id and e.is_public
  join public.event_slots s on s.event_id = o.event_id
  where o.event_id = p_event_id and o.is_enabled
    and (not e.review_only or public.can_see_review_only_events())
  order by o.sort_order, o.created_at, s.sort_order;
$$;

revoke all on function public.get_event_ticket_options(uuid) from public, anon;
grant execute on function public.get_event_ticket_options(uuid) to authenticated;

-- 4-4. 「新しい企画」の通知(20261127083934 の定義に not review_only を足した)。審査用の企画は通知しない
create or replace function public.app_push_due_new_events()
returns table (event_id uuid, title text, starts_at timestamptz)
language sql
security definer
set search_path to 'public'
as $$
  select e.id, e.title, e.starts_at
  from public.events e
  where e.is_public
    and not e.review_only
    and (e.auto_hide_at is null or e.auto_hide_at > now())
    and (e.ends_at is null or e.ends_at > now())
    and not exists (select 1 from public.app_push_sent s where s.kind = 'new_event' and s.ref_id = e.id)
  order by e.created_at
  limit 20;
$$;

revoke all on function public.app_push_due_new_events() from public, anon, authenticated;
grant execute on function public.app_push_due_new_events() to service_role;

-- 5. 予約を入れるとき、見えない企画なら断る(トリガー) ------------------------------------
-- create_my_reservation など、予約を作る関数が何本もあるので、予約の表への INSERT のところで一度に守る。
-- 管理者・サーバー側(service_role。auth.uid() がない)は通す。
create or replace function public.block_review_only_event_reservation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and exists (select 1 from public.events e where e.id = new.event_id and e.review_only)
     and not public.can_see_review_only_events() then
    raise exception 'この企画は予約できません。';
  end if;
  return new;
end;
$$;

revoke all on function public.block_review_only_event_reservation() from public, anon, authenticated;

drop trigger if exists block_review_only_event_reservation on public.reservations;
create trigger block_review_only_event_reservation
  before insert on public.reservations
  for each row execute function public.block_review_only_event_reservation();

-- 5-2. 支払いの受付枠の選択(20261011000100 の定義から写し、審査用の枠の扱いだけ足した)
-- security definer で RLS を通らないので、ここで自分で絞る:
--   ・普通の企画:審査用の枠は「選べる枠」にも「選べる期間の日数の数え方」にも入れない(本物の学生の期間が狂わないように)
--   ・審査用の企画:審査用の枠も普通の枠も両方数える
create or replace function public.resolve_payment_visit_slot(p_event_id uuid, p_payment_visit_slot_id uuid)
returns public.payment_visit_slots
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_required boolean;
  v_window integer;
  v_review boolean;
  v_today date;
  v_limit_date date;
  v_slot public.payment_visit_slots%rowtype;
begin
  select coalesce(payment_required, false) and coalesce(payment_visit_required, false), payment_visit_window_days, review_only
    into v_required, v_window, v_review
  from public.events where id = p_event_id;

  if not coalesce(v_required, false) then
    return null;
  end if;

  if p_payment_visit_slot_id is null then
    raise exception '委員会室に支払いに来る日時を選択してください。';
  end if;

  select * into v_slot from public.payment_visit_slots
  where id = p_payment_visit_slot_id and is_active and ends_at > now()
    and (not review_only or coalesce(v_review, false));

  if not found then
    raise exception '選択した支払い日時は受付できません。別の日時を選択してください。';
  end if;

  if v_window is not null then
    v_today := (now() at time zone 'Asia/Tokyo')::date;
    if v_window = 0 then
      v_limit_date := v_today;
    else
      select x.d into v_limit_date
      from (
        select distinct (s.starts_at at time zone 'Asia/Tokyo')::date as d
        from public.payment_visit_slots s
        where s.is_active
          and s.ends_at > now()
          and (s.starts_at at time zone 'Asia/Tokyo')::date > v_today
          and (not s.review_only or coalesce(v_review, false))
      ) x
      order by x.d
      offset v_window - 1
      limit 1;
    end if;

    if v_limit_date is not null and (v_slot.starts_at at time zone 'Asia/Tokyo')::date > v_limit_date then
      raise exception '選択した支払い日時は選べる期間外です。もっと早い日時を選択してください。';
    end if;
  end if;

  return v_slot;
end $$;

revoke all on function public.resolve_payment_visit_slot(uuid, uuid) from public, anon, authenticated;

-- 5-3. 審査用の受付枠を、普通の企画の予約に結びつけない(管理者の admin_change_payment_visit_slot /
--      admin_create_reservation_for_user も、予約の表への書き込みで一括して止める)
create or replace function public.block_review_only_visit_slot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payment_visit_slot_id is not null
     and exists (select 1 from public.payment_visit_slots v where v.id = new.payment_visit_slot_id and v.review_only)
     and not exists (select 1 from public.events e where e.id = new.event_id and e.review_only) then
    raise exception '審査用の支払い日時は、審査用の企画にしか使えません。';
  end if;
  return new;
end;
$$;

revoke all on function public.block_review_only_visit_slot() from public, anon, authenticated;

drop trigger if exists block_review_only_visit_slot on public.reservations;
create trigger block_review_only_visit_slot
  before insert or update of payment_visit_slot_id, event_id on public.reservations
  for each row execute function public.block_review_only_visit_slot();

notify pgrst, 'reload schema';
commit;
