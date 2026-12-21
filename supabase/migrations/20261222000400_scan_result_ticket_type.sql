-- 「QRを読む」の結果と直前の受取一覧で、予約券／当日券、受取／支払い／支払い＋受取を見分けられるようにする
-- * staff_receive_and_use_ticket: 予約が見つかった結果に ticket_type（'reservation' | 'walkin'）を足す
-- * staff_get_ticket_use_summary: recent の各行に ticket_type と paid_same_day（受取と同じ日に支払った）を足す
-- どちらも項目の追加だけで、既存の項目は変えない。

create or replace function public.staff_receive_and_use_ticket(
  p_event_id uuid,
  p_query text,
  p_receive boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_first jsonb;
  v_res jsonb;
  v_recv jsonb;
  v_out jsonb;
  v_id uuid;
  v_row public.reservations%rowtype;
  v_mode text;
  v_ids uuid[];
  v_amount integer;
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。';
  end if;

  -- 未払いの券では staff_use_ticket は何も書き換えずに 'unpaid' を返す（権限確認もここで行う）
  v_first := public.staff_use_ticket(p_event_id, p_query);
  if v_first->>'reservation_id' is null then
    return v_first;
  end if;
  v_id := (v_first->>'reservation_id')::uuid;
  select * into v_row from public.reservations where id = v_id;

  if v_first->>'status' is distinct from 'unpaid'
     or v_first->>'payment_status' is distinct from 'pending' then
    return v_first || jsonb_build_object('ticket_type', v_row.ticket_type);
  end if;

  select e.payment_confirm_mode into v_mode from public.events e where e.id = v_row.event_id;

  -- 同じ人のこの企画の未払い分（読んだ券を必ず含む）
  select coalesce(array_agg(r.id order by r.id), '{}'), coalesce(sum(coalesce(o.price_yen, 0)), 0)::integer, count(*)::integer
    into v_ids, v_amount, v_count
    from public.reservations r
    left join public.event_ticket_options o on o.id = r.ticket_option_id
   where r.event_id = v_row.event_id
     and r.status = 'reserved'
     and r.payment_status = 'pending'
     and (
       r.id = v_id
       or (v_row.user_id is not null and r.user_id = v_row.user_id)
       or (v_row.user_id is null and r.student_number = v_row.student_number)
     );
  if v_count > 20 then
    v_ids := array[v_id];
    select coalesce(o.price_yen, 0) into v_amount
      from public.reservations r left join public.event_ticket_options o on o.id = r.ticket_option_id
     where r.id = v_id;
    v_count := 1;
  end if;

  if not p_receive or v_mode is distinct from 'staff' then
    return v_first || jsonb_build_object(
      'ticket_type', v_row.ticket_type,
      'amount_yen', v_amount, 'pending_count', v_count, 'can_receive', v_mode = 'staff'
    );
  end if;

  begin
    v_recv := public.staff_receive_payment(v_ids);
    v_res := public.staff_use_ticket(p_event_id, p_query);
    if v_res->>'status' = 'not_yet' or v_res->>'status' = 'used_now' then
      -- 受取時間前は支払いだけ、受取時間内は支払い＋受取
      v_out := v_res || jsonb_build_object(
        'paid_now', true,
        'amount_yen', (v_recv->>'received_total_yen')::integer,
        'paid_count', (v_recv->>'received_count')::integer
      );
    else
      -- 使用済みにできなかったので、支払いの受領も取り消す
      raise exception using errcode = 'P0901', message = 'rollback receive';
    end if;
  exception when sqlstate 'P0901' then
    v_out := v_res || jsonb_build_object('payment_not_taken', true);
  end;

  return v_out || jsonb_build_object('ticket_type', v_row.ticket_type);
end
$function$;

revoke all on function public.staff_receive_and_use_ticket(uuid, text, boolean) from public, anon;
grant execute on function public.staff_receive_and_use_ticket(uuid, text, boolean) to authenticated;

create or replace function public.staff_get_ticket_use_summary(p_event_id uuid)
 returns jsonb
 language plpgsql
 stable security definer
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
               public.operator_name_of(r.used_by) as used_by_name,
               r.ticket_type,
               coalesce(r.paid_at is not null
                 and (r.paid_at at time zone 'Asia/Tokyo')::date = (r.used_at at time zone 'Asia/Tokyo')::date, false) as paid_same_day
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
