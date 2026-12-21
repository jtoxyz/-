-- 受取受付で「支払い」と「受け取り」を一度に受け付ける
-- 当日券など、受け取りの場でまだ支払っていない人のQRを読んだとき、
-- 係がその場で代金を受け取り、そのまま使用済みにできるようにする。
--
-- staff_receive_and_use_ticket(p_event_id, p_query, p_receive)
--   p_receive = false: staff_use_ticket と同じ。未払い（支払期限内）のときは
--                      amount_yen（受け取る金額）と can_receive を付けて返す。
--   p_receive = true : 未払いなら支払いを受領し、続けて使用済みにする。
--                      受取時間外などで使用済みにできないときは、支払いの受領も取り消す
--                      （お金だけ受け取って渡さない状態を作らない）。
--                      成功時は status = 'used_now' に paid_now = true, amount_yen を付ける。
-- 権限は staff_use_ticket / staff_receive_payment がそれぞれ確認する（can_operate_event）。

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
  v_mode text;
  v_amount integer;
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。';
  end if;

  -- 未払いの券では staff_use_ticket は何も書き換えずに 'unpaid' を返す
  v_first := public.staff_use_ticket(p_event_id, p_query);
  if v_first->>'status' is distinct from 'unpaid'
     or v_first->>'payment_status' is distinct from 'pending' then
    return v_first;
  end if;

  v_id := (v_first->>'reservation_id')::uuid;
  select e.payment_confirm_mode, o.price_yen
    into v_mode, v_amount
    from public.reservations r
    join public.events e on e.id = r.event_id
    left join public.event_ticket_options o on o.id = r.ticket_option_id
   where r.id = v_id;

  if not p_receive or v_mode is distinct from 'staff' then
    return v_first || jsonb_build_object('amount_yen', v_amount, 'can_receive', v_mode = 'staff');
  end if;

  begin
    v_recv := public.staff_receive_payment(array[v_id]);
    v_res := public.staff_use_ticket(p_event_id, p_query);
    if v_res->>'status' is distinct from 'used_now' then
      -- 使用済みにできなかったので、支払いの受領も取り消す
      raise exception using errcode = 'P0901', message = 'rollback receive';
    end if;
  exception when sqlstate 'P0901' then
    return v_res || jsonb_build_object('payment_not_taken', true);
  end;

  return v_res || jsonb_build_object(
    'paid_now', true,
    'amount_yen', coalesce((v_recv->>'received_total_yen')::integer, v_amount)
  );
end
$function$;

revoke all on function public.staff_receive_and_use_ticket(uuid, text, boolean) from public, anon;
grant execute on function public.staff_receive_and_use_ticket(uuid, text, boolean) to authenticated;
