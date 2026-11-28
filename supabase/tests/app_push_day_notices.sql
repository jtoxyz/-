-- app_push_due_day_notices の手動確認(ローカルの Supabase でだけ流す。本番では流さない)。
-- 全体をトランザクションに入れ、最後にロールバックする。
-- 前提:auth.users に1人、events に1件、payment_visit_slots が使える状態。
begin;

do $$
declare
  u uuid := (select id from auth.users limit 1);
  ev uuid := (select id from public.events limit 1);
  ps uuid; ps2 uuid; ps3 uuid; r1 uuid; r2 uuid; r3 uuid;
  n int;
begin
  assert u is not null and ev is not null, '前提のユーザーと企画が必要';

  -- 受付枠A: 日本時間 2026-12-01 12:30〜13:00(場所は空白だけ → null)
  insert into public.payment_visit_slots (starts_at, ends_at, location)
    values ('2026-12-01 12:30+09', '2026-12-01 13:00+09', '  ') returning id into ps;
  -- 受付枠B: 日本時間 2026-12-02 00:30〜01:00(日付の境目)
  insert into public.payment_visit_slots (starts_at, ends_at)
    values ('2026-12-02 00:30+09', '2026-12-02 01:00+09') returning id into ps2;
  -- 受付枠C: 日本時間 2026-12-01 07:30〜08:00(朝8:00より前)
  insert into public.payment_visit_slots (starts_at, ends_at)
    values ('2026-12-01 07:30+09', '2026-12-01 08:00+09') returning id into ps3;

  insert into public.reservations (event_id, user_id, status, payment_status, payment_visit_slot_id)
    values (ev, u, 'reserved', 'pending', ps) returning id into r1;
  insert into public.reservations (event_id, user_id, status, payment_status, payment_visit_slot_id)
    values (ev, u, 'reserved', 'pending', ps2) returning id into r2;
  insert into public.reservations (event_id, user_id, status, payment_status, payment_visit_slot_id)
    values (ev, u, 'reserved', 'pending', ps3) returning id into r3;

  -- 朝8:05 → Aの朝が出る。place は null(空白だけの場所)
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 08:05+09')
    where kind = 'payment_visit_morning' and reservation_id = r1 and place is null;
  assert n = 1, '08:05 に朝のお知らせが出る';
  -- 朝7:55 → 出ない
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 07:55+09')
    where kind = 'payment_visit_morning' and reservation_id = r1;
  assert n = 0, '07:55 は朝のお知らせが出ない';
  -- 11:45 → 1時間前が出る
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 11:45+09')
    where kind = 'payment_visit_1h' and reservation_id = r1;
  assert n = 1, '11:45 に1時間前が出る';
  -- 日付の境目: B(12/2 00:30)は 12/1 23:00 に朝のお知らせが出ない(UTC なら同じ日に見える)
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 23:00+09')
    where reservation_id = r2;
  assert n = 0, '前日 23:00 にBのお知らせは出ない';
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 23:45+09')
    where kind = 'payment_visit_1h' and reservation_id = r2;
  assert n = 1, '前日 23:45 にBの1時間前が出る';
  -- C(07:30): 08:05 には出ない(もう始まっている)、06:45 には1時間前が出る
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 08:05+09')
    where reservation_id = r3;
  assert n = 0, '受付が朝8時前なら朝のお知らせは出ない';
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 06:45+09')
    where kind = 'payment_visit_1h' and reservation_id = r3;
  assert n = 1, '受付が7:30でも1時間前は出る';

  -- 支払い済み・期限切れ・キャンセルには出ない
  update public.reservations set payment_status = 'paid' where id = r1;
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 08:05+09')
    where reservation_id = r1 and kind like 'payment%';
  assert n = 0, '支払い済みには出ない';
  update public.reservations set payment_status = 'expired' where id = r1;
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 08:05+09')
    where reservation_id = r1 and kind like 'payment%';
  assert n = 0, '期限切れには出ない';
  update public.reservations set payment_status = 'pending', status = 'cancelled' where id = r1;
  select count(*) into n from public.app_push_due_day_notices('2026-12-01 08:05+09')
    where reservation_id = r1 and kind like 'payment%';
  assert n = 0, 'キャンセルには出ない';

  -- 送信済みなら出ない
  insert into public.app_push_sent (kind, ref_id) values ('payment_visit_morning', r2);
  select count(*) into n from public.app_push_due_day_notices('2026-12-02 08:05+09')
    where kind = 'payment_visit_morning' and reservation_id = r2;
  assert n = 0, '送信済みには出ない';

  raise notice 'app_push_due_day_notices: OK';
end $$;

rollback;
