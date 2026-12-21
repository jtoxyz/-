-- スタッフ画面の「QRを読む」1画面で、支払いと受け取りをまとめて受け付ける
-- staff_receive_and_use_ticket の変更（引数・戻り値の形は同じ。項目を追加）
--  * 未払いのときの金額は、その人のこの企画の未払い分すべて（受付QRと同じ考え方）
--  * p_receive = true では、その人のこの企画の未払い分をすべて受領し、読んだ券を使用済みにする
--      - 受取時間前（not_yet）なら、支払いだけ受け付けて返す（paid_now = true, status = 'not_yet'）
--        ＝事前支払い・当日券の受取開始前の支払い
--      - それ以外で使用済みにできないとき（受取終了・停止など）は、受領も取り消す（payment_not_taken = true）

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
  if v_first->>'status' is distinct from 'unpaid'
     or v_first->>'payment_status' is distinct from 'pending' then
    return v_first;
  end if;

  v_id := (v_first->>'reservation_id')::uuid;
  select * into v_row from public.reservations where id = v_id;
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
    return v_first || jsonb_build_object('amount_yen', v_amount, 'pending_count', v_count, 'can_receive', v_mode = 'staff');
  end if;

  begin
    v_recv := public.staff_receive_payment(v_ids);
    v_res := public.staff_use_ticket(p_event_id, p_query);
    if v_res->>'status' = 'not_yet' then
      -- 受取時間前：支払いだけ受け付ける
      return v_res || jsonb_build_object(
        'paid_now', true,
        'amount_yen', (v_recv->>'received_total_yen')::integer,
        'paid_count', (v_recv->>'received_count')::integer
      );
    end if;
    if v_res->>'status' is distinct from 'used_now' then
      -- 使用済みにできなかったので、支払いの受領も取り消す
      raise exception using errcode = 'P0901', message = 'rollback receive';
    end if;
  exception when sqlstate 'P0901' then
    return v_res || jsonb_build_object('payment_not_taken', true);
  end;

  return v_res || jsonb_build_object(
    'paid_now', true,
    'amount_yen', (v_recv->>'received_total_yen')::integer,
    'paid_count', (v_recv->>'received_count')::integer
  );
end
$function$;

revoke all on function public.staff_receive_and_use_ticket(uuid, text, boolean) from public, anon;
grant execute on function public.staff_receive_and_use_ticket(uuid, text, boolean) to authenticated;
