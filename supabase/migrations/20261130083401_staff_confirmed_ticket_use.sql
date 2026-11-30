-- 受取（チケットの使用）を受付の係が確認する方式。企画ごとに切り替える。
--   'student' : これまでどおり、予約者が自分で「このチケットを使用する」を押す
--   'staff'   : 予約者はチケット画面のQRを見せるだけ。係が読み取ると使用済みになる
-- 係が読む方式でも、予約者のボタンは 'student' に戻せばすぐ使える（当日の予備）。

alter table public.events
  add column if not exists ticket_use_confirm_mode text not null default 'student';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.events'::regclass
       and conname = 'events_ticket_use_confirm_mode_check'
  ) then
    alter table public.events
      add constraint events_ticket_use_confirm_mode_check
      check (ticket_use_confirm_mode in ('student', 'staff'));
  end if;
end $$;

comment on column public.events.ticket_use_confirm_mode is
  'student: 予約者が自分で使用済みにする / staff: 受付の係が予約者のQRを読み取って使用済みにする';

-- 1. 使用済みにした人の表示名（係の名前。登録が無ければメール）。内部用
create or replace function public.operator_name_of(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'auth'
as $function$
  select coalesce(
    (select nullif(s.display_name, '')
       from public.staff_members s
       join auth.users u on lower(u.email) = s.email
      where u.id = p_user_id
      limit 1),
    (select u.email from auth.users u where u.id = p_user_id)
  );
$function$;

revoke execute on function public.operator_name_of(uuid) from public, anon, authenticated;

-- 2. use_ticket：係が読む方式の企画では、予約者本人は自分で使用済みにできない
create or replace function public.use_ticket(p_public_token text)
returns json
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_reservation public.reservations%rowtype;
  v_event public.events%rowtype;
  v_use_starts_at timestamptz;
  v_use_ends_at timestamptz;
  v_use_enabled boolean;
begin
  if auth.uid() is null then
    raise exception '大学Googleアカウントでログインしてください。';
  end if;

  select * into v_reservation
  from public.reservations
  where public_token = p_public_token
  for update;

  if not found then
    raise exception 'チケットが見つかりません。';
  end if;

  -- 本人か、その企画を運営できる人（管理者・担当スタッフ）だけが使用済みにできる。
  -- それ以外は「見つからない」と同じ扱いにして、トークンが有効かどうかを漏らさない。
  if v_reservation.user_id is distinct from auth.uid()
     and not public.can_operate_event(v_reservation.event_id) then
    raise exception 'チケットが見つかりません。';
  end if;

  if public.is_user_blacklisted(v_reservation.student_number, v_reservation.university_email) then
    raise exception '現在このサービスを利用できません。';
  end if;

  if v_reservation.status = 'cancelled' then
    raise exception 'このチケットはキャンセルされています。';
  end if;

  if v_reservation.status = 'used' then
    return json_build_object('status', 'used', 'used_at', v_reservation.used_at);
  end if;

  select * into v_event from public.events where id = v_reservation.event_id;

  if v_event.ticket_use_confirm_mode = 'staff'
     and not public.can_operate_event(v_reservation.event_id) then
    raise exception 'この企画では、受取の係がチケットのQRを読み取ります。チケット画面のQRを係に見せてください。';
  end if;

  if v_event.is_ticket_use_suspended
     or (v_event.auto_suspend_at is not null and now() >= v_event.auto_suspend_at) then
    raise exception '現在、チケットを使用できません。';
  end if;

  if v_event.ticket_enabled is distinct from true
     or v_event.use_button_enabled is distinct from true then
    raise exception 'このイベントではチケットの使用ボタンが有効化されていません。';
  end if;

  select
    case when v_reservation.ticket_type = 'walkin'
      then coalesce(es.walkin_use_starts_at, es.walkin_starts_at, es.ticket_use_starts_at, es.starts_at)
      else coalesce(es.reservation_use_starts_at, es.ticket_use_starts_at, es.starts_at)
    end,
    case when v_reservation.ticket_type = 'walkin'
      then coalesce(es.walkin_use_ends_at, es.walkin_ends_at, es.ticket_use_ends_at, es.ends_at)
      else coalesce(es.reservation_use_ends_at, es.ticket_use_ends_at, es.ends_at)
    end,
    es.is_ticket_use_enabled
  into v_use_starts_at, v_use_ends_at, v_use_enabled
  from public.event_slots es
  where es.id = v_reservation.event_slot_id;

  if v_use_enabled is distinct from true then
    raise exception 'このチケットは使用不可に設定されています。';
  end if;

  if v_use_starts_at is not null and now() < v_use_starts_at then
    raise exception 'このチケットはまだ使用できません。';
  end if;

  if v_use_ends_at is not null and now() > v_use_ends_at then
    raise exception 'このチケットの使用可能時間は終了しました。';
  end if;

  update public.reservations
  set status = 'used', used_at = now(), used_by = auth.uid()
  where id = v_reservation.id and status = 'reserved'
  returning * into v_reservation;

  if not found then
    raise exception 'チケットはすでに使用されています。';
  end if;

  return json_build_object('status', v_reservation.status, 'used_at', v_reservation.used_at);
end;
$function$;

-- 3. 係が予約者のQR（URL か public_token）を読み、その場で使用済みにする
--    戻り値 status:
--      used_now      今使用済みにした（受け渡してよい）
--      already_used  すでに使用済み（渡さない）
--      not_found / other_event / cancelled / blocked / unpaid / not_ready / not_yet / ended
create or replace function public.staff_use_ticket(p_event_id uuid, p_query text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_token text;
  v_res public.reservations%rowtype;
  v_event public.events%rowtype;
  v_use_starts_at timestamptz;
  v_use_ends_at timestamptz;
  v_use_enabled boolean;
  v_slot_label text;
  v_option_label text;
  v_base jsonb;
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。';
  end if;

  if p_event_id is not null and not public.can_operate_event(p_event_id) then
    raise exception 'この企画の受取を受け付ける権限がありません。';
  end if;

  v_token := (regexp_match(
    lower(regexp_replace(normalize(coalesce(p_query, ''), NFKC), E'[‐-―−ーｰ]', '-', 'g')),
    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  ))[1];
  if v_token is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_res from public.reservations r where r.public_token = v_token for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_event from public.events e where e.id = v_res.event_id;

  if p_event_id is null then
    if not public.can_operate_event(v_res.event_id) then
      raise exception 'この企画の受取を受け付ける権限がありません。';
    end if;
  elsif v_res.event_id <> p_event_id then
    if public.can_operate_event(v_res.event_id) then
      return jsonb_build_object('status', 'other_event', 'event_id', v_res.event_id, 'event_title', v_event.title);
    end if;
    return jsonb_build_object('status', 'not_found');
  end if;

  if v_event.ticket_use_confirm_mode is distinct from 'staff' then
    raise exception 'この企画は予約者が自分で使用する方式です。受取受付では受け付けられません。';
  end if;

  select es.label,
    case when v_res.ticket_type = 'walkin'
      then coalesce(es.walkin_use_starts_at, es.walkin_starts_at, es.ticket_use_starts_at, es.starts_at)
      else coalesce(es.reservation_use_starts_at, es.ticket_use_starts_at, es.starts_at)
    end,
    case when v_res.ticket_type = 'walkin'
      then coalesce(es.walkin_use_ends_at, es.walkin_ends_at, es.ticket_use_ends_at, es.ends_at)
      else coalesce(es.reservation_use_ends_at, es.ticket_use_ends_at, es.ends_at)
    end,
    es.is_ticket_use_enabled
  into v_slot_label, v_use_starts_at, v_use_ends_at, v_use_enabled
  from public.event_slots es
  where es.id = v_res.event_slot_id;

  select o.label into v_option_label from public.event_ticket_options o where o.id = v_res.ticket_option_id;

  v_base := jsonb_build_object(
    'event_id', v_res.event_id,
    'event_title', v_event.title,
    'reservation_id', v_res.id,
    'student_name', v_res.student_name,
    'student_number', v_res.student_number,
    'ticket_option_label', v_option_label,
    'slot_label', v_slot_label,
    'use_starts_at', v_use_starts_at,
    'use_ends_at', v_use_ends_at
  );

  if v_res.status = 'cancelled' then
    return v_base || jsonb_build_object('status', 'cancelled');
  end if;

  if v_res.status = 'used' then
    return v_base || jsonb_build_object(
      'status', 'already_used',
      'used_at', v_res.used_at,
      'used_by_me', coalesce(v_res.used_by = auth.uid(), false),
      'used_by_self', coalesce(v_res.used_by = v_res.user_id, false),
      'used_by_name', case when v_res.used_by is distinct from v_res.user_id then public.operator_name_of(v_res.used_by) end
    );
  end if;

  if public.is_user_blacklisted(v_res.student_number, v_res.university_email) then
    return v_base || jsonb_build_object('status', 'blocked');
  end if;

  if coalesce(v_res.payment_status, 'not_required') in ('pending', 'expired') then
    return v_base || jsonb_build_object('status', 'unpaid', 'payment_status', v_res.payment_status);
  end if;

  if v_event.ticket_enabled is distinct from true
     or v_event.use_button_enabled is distinct from true
     or v_event.is_ticket_use_suspended
     or (v_event.auto_suspend_at is not null and now() >= v_event.auto_suspend_at)
     or v_use_enabled is distinct from true then
    return v_base || jsonb_build_object('status', 'not_ready');
  end if;

  if v_use_starts_at is not null and now() < v_use_starts_at then
    return v_base || jsonb_build_object('status', 'not_yet');
  end if;

  if v_use_ends_at is not null and now() > v_use_ends_at then
    return v_base || jsonb_build_object('status', 'ended');
  end if;

  update public.reservations
     set status = 'used', used_at = now(), used_by = auth.uid()
   where id = v_res.id and status = 'reserved'
   returning * into v_res;

  return v_base || jsonb_build_object('status', 'used_now', 'used_at', v_res.used_at);
end $function$;

revoke execute on function public.staff_use_ticket(uuid, text) from public, anon;
grant execute on function public.staff_use_ticket(uuid, text) to authenticated;

-- 4. 係が使用済みにした受取を取り消す（読み間違い用）。係は自分が今日使用済みにした分だけ、管理者は全部
create or replace function public.staff_undo_ticket_use(p_reservation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_res public.reservations%rowtype;
  v_mode text;
  v_is_admin boolean;
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。';
  end if;

  select * into v_res from public.reservations r where r.id = p_reservation_id for update;
  if not found then
    raise exception '予約が見つかりません。';
  end if;
  if not public.can_operate_event(v_res.event_id) then
    raise exception 'この企画の受取を受け付ける権限がありません。';
  end if;

  select e.ticket_use_confirm_mode into v_mode from public.events e where e.id = v_res.event_id;
  if v_mode is distinct from 'staff' then
    raise exception 'この企画は予約者が自分で使用する方式です。受取受付では取り消せません。';
  end if;

  if v_res.status <> 'used' then
    raise exception 'このチケットは使用済みではありません。';
  end if;

  v_is_admin := exists (select 1 from public.admin_users au where au.user_id = auth.uid());
  if not v_is_admin then
    if v_res.used_by is distinct from auth.uid()
       or (v_res.used_at at time zone 'Asia/Tokyo')::date <> (now() at time zone 'Asia/Tokyo')::date then
      raise exception '取り消せるのは、自分が今日受け付けた分だけです。管理者に依頼してください。';
    end if;
  end if;

  update public.reservations
     set status = 'reserved', used_at = null, used_by = null
   where id = v_res.id;

  return jsonb_build_object('reservation_id', v_res.id, 'student_name', v_res.student_name);
end $function$;

revoke execute on function public.staff_undo_ticket_use(uuid) from public, anon;
grant execute on function public.staff_undo_ticket_use(uuid) to authenticated;

-- 5. 受取受付の集計（日本時間の今日）。人数は全員分、直前の一覧は係なら自分の分・管理者なら全員分
create or replace function public.staff_get_ticket_use_summary(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_is_admin boolean;
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。';
  end if;
  if not public.can_operate_event(p_event_id) then
    raise exception 'この企画の受取を受け付ける権限がありません。';
  end if;
  v_is_admin := exists (select 1 from public.admin_users au where au.user_id = auth.uid());

  select jsonb_build_object(
    'date', v_today,
    'total_count', count(*) filter (where r.status <> 'cancelled'),
    'used_count', count(*) filter (where r.status = 'used'),
    'used_today_count', count(*) filter (where r.status = 'used' and (r.used_at at time zone 'Asia/Tokyo')::date = v_today),
    'used_today_by_me', count(*) filter (where r.status = 'used' and r.used_by = auth.uid() and (r.used_at at time zone 'Asia/Tokyo')::date = v_today)
  ) into v_result
  from public.reservations r
  where r.event_id = p_event_id;

  return v_result || jsonb_build_object('recent', coalesce((
    select jsonb_agg(x order by x.used_at desc)
      from (
        select r.id as reservation_id, r.student_name, r.student_number, o.label as ticket_option_label,
               r.used_at, (r.used_by = auth.uid()) as by_me,
               public.operator_name_of(r.used_by) as used_by_name
          from public.reservations r
          left join public.event_ticket_options o on o.id = r.ticket_option_id
         where r.event_id = p_event_id
           and r.status = 'used'
           and r.used_by is distinct from r.user_id
           and (r.used_at at time zone 'Asia/Tokyo')::date = v_today
           and (v_is_admin or r.used_by = auth.uid())
         order by r.used_at desc
         limit 10
      ) x
  ), '[]'::jsonb));
end $function$;

revoke execute on function public.staff_get_ticket_use_summary(uuid) from public, anon;
grant execute on function public.staff_get_ticket_use_summary(uuid) to authenticated;

-- 6. 企画ごとの受取方式（画面の出し分け用。ログイン済みなら誰でも）
create or replace function public.get_event_ticket_use_modes(p_event_ids uuid[])
returns table(event_id uuid, ticket_use_confirm_mode text)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。';
  end if;
  return query
    select e.id, e.ticket_use_confirm_mode
      from public.events e
     where e.id = any(coalesce(p_event_ids, '{}'::uuid[]));
end $function$;

revoke execute on function public.get_event_ticket_use_modes(uuid[]) from public, anon;
grant execute on function public.get_event_ticket_use_modes(uuid[]) to authenticated;

-- 7. get_my_ticket の戻り値に ticket_use_confirm_mode を足す（戻り値の型が変わるため作り直す）
drop function if exists public.get_my_ticket(uuid);

create function public.get_my_ticket(p_reservation_id uuid)
 returns table(reservation_id uuid, student_name text, student_number text, status text, ticket_type text, ticket_code text, public_token text, used_at timestamp with time zone, cancelled_at timestamp with time zone, created_at timestamp with time zone, payment_status text, payment_due_at timestamp with time zone, paid_at timestamp with time zone, event_id uuid, event_title text, event_description text, ticket_enabled boolean, use_button_enabled boolean, ticket_reveal_minutes integer, post_reservation_notes text, is_ticket_use_suspended boolean, auto_suspend_at timestamp with time zone, survey_after_reservation_enabled boolean, survey_after_reservation_url text, survey_after_reservation_message text, survey_after_use_enabled boolean, survey_after_use_url text, survey_after_use_message text, slot_id uuid, slot_label text, slot_starts_at timestamp with time zone, slot_ends_at timestamp with time zone, use_starts_at timestamp with time zone, use_ends_at timestamp with time zone, ticket_option_label text, ticket_option_price_yen integer, smartphone_only_ticket boolean, ticket_use_confirm_mode text)
 language plpgsql
 security definer
 set search_path to 'public', 'auth'
as $function$
declare v_uid uuid:=auth.uid();
begin
  if v_uid is null then raise exception '大学Googleアカウントでログインしてください。'; end if;
  return query
  select r.id,r.student_name,r.student_number,r.status,r.ticket_type,r.ticket_code,r.public_token,r.used_at,
         r.cancelled_at,r.created_at,r.payment_status,r.payment_due_at,r.paid_at,
         e.id,e.title,e.description,e.ticket_enabled,e.use_button_enabled,e.ticket_reveal_minutes,
         e.post_reservation_notes,
         e.is_ticket_use_suspended,e.auto_suspend_at,
         e.survey_after_reservation_enabled,e.survey_after_reservation_url,e.survey_after_reservation_message,
         e.survey_after_use_enabled,e.survey_after_use_url,e.survey_after_use_message,
         es.id,es.label,es.starts_at,es.ends_at,
         case when r.ticket_type='walkin'
           then coalesce(es.walkin_use_starts_at,es.walkin_starts_at,es.ticket_use_starts_at,es.starts_at)
           else coalesce(es.reservation_use_starts_at,es.ticket_use_starts_at,es.starts_at)
         end,
         case when r.ticket_type='walkin'
           then coalesce(es.walkin_use_ends_at,es.walkin_ends_at,es.ticket_use_ends_at,e.use_ends_at,es.ends_at)
           else coalesce(es.reservation_use_ends_at,es.ticket_use_ends_at,e.use_ends_at,es.ends_at)
         end,
         o.label,o.price_yen,
         e.smartphone_only_ticket,
         e.ticket_use_confirm_mode
  from public.reservations r
  join public.events e on e.id=r.event_id
  left join public.event_slots es on es.id=r.event_slot_id
  left join public.event_ticket_options o on o.id=r.ticket_option_id
  where r.id=p_reservation_id
    and r.user_id=v_uid
    and not public.is_user_blacklisted(r.student_number,r.university_email)
    and (
      case when r.ticket_type='walkin'
        then coalesce(es.walkin_use_ends_at,es.walkin_ends_at,es.ticket_use_ends_at,e.use_ends_at,es.ends_at)
        else coalesce(es.reservation_use_ends_at,es.ticket_use_ends_at,e.use_ends_at,es.ends_at)
      end is null
      or now() <= case when r.ticket_type='walkin'
        then coalesce(es.walkin_use_ends_at,es.walkin_ends_at,es.ticket_use_ends_at,e.use_ends_at,es.ends_at)
        else coalesce(es.reservation_use_ends_at,es.ticket_use_ends_at,e.use_ends_at,es.ends_at)
      end
    );
end $function$;

revoke all on function public.get_my_ticket(uuid) from public, anon;
grant execute on function public.get_my_ticket(uuid) to authenticated, service_role;
