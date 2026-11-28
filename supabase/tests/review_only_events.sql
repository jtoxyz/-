-- review_only の企画の見え方の確認(ローカルの Supabase でだけ流す。本番では流さない)。
-- 全体をトランザクションに入れ、最後にロールバックする。
-- 前提:マイグレーション 20261128000100 と 20261128000500 が入っている。
begin;

do $$
declare
  v_student uuid := gen_random_uuid();
  v_review  uuid := gen_random_uuid();
  v_admin   uuid := gen_random_uuid();
  v_open uuid; v_hidden uuid; v_hidden_slot uuid;
  n int;
  jwt text;
begin
  -- ユーザー3人(普通の学生・審査用のアカウント・管理者)
  insert into auth.users (id, email, email_confirmed_at, aud, role)
  values (v_student, 's24b001@ge.osaka-sandai.ac.jp', now(), 'authenticated', 'authenticated'),
         (v_review,  'review-test@example.com',       now(), 'authenticated', 'authenticated'),
         (v_admin,   's24b002@ge.osaka-sandai.ac.jp', now(), 'authenticated', 'authenticated');
  insert into auth.identities (id, user_id, provider, provider_id, identity_data, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_review, 'google', 'review-test', jsonb_build_object('email','review-test@example.com','email_verified',true), now(), now(), now());
  insert into public.app_review_accounts (email, student_number) values ('review-test@example.com', '99Z998');
  insert into public.admin_users (user_id) values (v_admin);

  -- 企画2つ(普通の企画と、審査用の企画)。どちらも公開・枠つき
  insert into public.events (title, capacity, is_public, review_only) values ('テスト 普通の企画', 10, true, false) returning id into v_open;
  insert into public.events (title, capacity, is_public, review_only) values ('テスト 審査用の企画', 10, true, true) returning id into v_hidden;
  insert into public.event_slots (event_id, label, starts_at, ends_at, reservation_capacity, total_capacity)
    values (v_open, '枠', now() + interval '3 days', now() + interval '3 days 1 hour', 10, 10);
  insert into public.event_slots (event_id, label, starts_at, ends_at, reservation_capacity, total_capacity)
    values (v_hidden, '枠', now() + interval '3 days', now() + interval '3 days 1 hour', 10, 10)
    returning id into v_hidden_slot;

  -- 1. ログインしていない人(anon)
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  select count(*) into n from public.events where id = v_hidden;
  assert n = 0, 'anon: review_only の企画が events から見えてはいけない';
  select count(*) into n from public.events where id = v_open;
  assert n = 1, 'anon: 普通の企画は見える';
  select count(*) into n from public.event_slots where event_id = v_hidden;
  assert n = 0, 'anon: review_only の枠が見えてはいけない';
  select count(*) into n from public.get_public_events() where id = v_hidden;
  assert n = 0, 'anon: get_public_events に出てはいけない';
  select count(*) into n from public.get_public_events() where id = v_open;
  assert n = 1, 'anon: get_public_events に普通の企画は出る';
  select count(*) into n from public.get_event_slots(v_hidden);
  assert n = 0, 'anon: get_event_slots が返してはいけない';
  reset role;

  -- 2. 普通の学生
  perform set_config('request.jwt.claims', json_build_object('sub', v_student, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.events where id = v_hidden;
  assert n = 0, '学生: review_only の企画が見えてはいけない';
  select count(*) into n from public.event_slots where event_id = v_hidden;
  assert n = 0, '学生: review_only の枠が見えてはいけない';
  select count(*) into n from public.get_public_events() where id = v_hidden;
  assert n = 0, '学生: get_public_events に出てはいけない';
  select count(*) into n from public.get_event_slots(v_hidden);
  assert n = 0, '学生: get_event_slots が返してはいけない';
  select count(*) into n from public.get_event_slots(v_open);
  assert n = 1, '学生: 普通の企画の枠は返る';
  begin
    insert into public.reservations (event_id, event_slot_id, student_name, student_number, university_email, status)
      values (v_hidden, v_hidden_slot, 'x', '24B001', 's24b001@ge.osaka-sandai.ac.jp', 'reserved');
    assert false, '学生: review_only の企画に予約できてはいけない';
  exception when others then
    assert sqlerrm like '%予約できません%' or sqlerrm like '%row-level security%' or sqlerrm like '%permission denied%',
      '学生: 予約の断り方がおかしい: ' || sqlerrm;
  end;
  reset role;

  -- 3. 審査用のアカウント
  perform set_config('request.jwt.claims', json_build_object('sub', v_review, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.events where id = v_hidden;
  assert n = 1, '審査用: review_only の企画が見える';
  select count(*) into n from public.event_slots where event_id = v_hidden;
  assert n = 1, '審査用: review_only の枠が見える';
  select count(*) into n from public.get_public_events() where id = v_hidden;
  assert n = 1, '審査用: get_public_events に出る';
  select count(*) into n from public.get_event_slots(v_hidden);
  assert n = 1, '審査用: get_event_slots が返る';
  reset role;

  -- 4. 管理者
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.events where id = v_hidden;
  assert n = 1, '管理者: review_only の企画が見える';
  select count(*) into n from public.get_public_events() where id = v_hidden;
  assert n = 1, '管理者: get_public_events に出る';
  reset role;

  -- 5. 通知(サーバー側)。審査用の企画は「新しい企画」として選ばれない
  select count(*) into n from public.app_push_due_new_events() where event_id = v_hidden;
  assert n = 0, 'app_push_due_new_events に review_only の企画が出てはいけない';

  -- 6. 受付枠の選べる期間(resolve_payment_visit_slot)。審査用の枠が普通の企画の日数の数え方に入らない
  declare
    v_pay uuid; v_rev_slot uuid; v_real_slot uuid; v_rev_ev uuid; d date := (now() at time zone 'Asia/Tokyo')::date;
  begin
    insert into public.events (title, capacity, is_public, payment_required, payment_visit_required, payment_visit_window_days, review_only)
      values ('テスト 支払い企画', 10, true, true, true, 1, false) returning id into v_pay;
    insert into public.events (title, capacity, is_public, payment_required, payment_visit_required, payment_visit_window_days, review_only)
      values ('テスト 審査用の支払い企画', 10, true, true, true, 1, true) returning id into v_rev_ev;
    -- 審査用の枠:あした / 普通の枠:3日後(あした・あさっては普通の枠がない)
    insert into public.payment_visit_slots (starts_at, ends_at, review_only)
      values (((d + 1)::timestamp + time '12:00') at time zone 'Asia/Tokyo', ((d + 1)::timestamp + time '12:30') at time zone 'Asia/Tokyo', true)
      returning id into v_rev_slot;
    insert into public.payment_visit_slots (starts_at, ends_at, review_only)
      values (((d + 3)::timestamp + time '12:00') at time zone 'Asia/Tokyo', ((d + 3)::timestamp + time '12:30') at time zone 'Asia/Tokyo', false)
      returning id into v_real_slot;

    -- 普通の企画:審査用の枠は選べない
    begin
      perform public.resolve_payment_visit_slot(v_pay, v_rev_slot);
      assert false, '普通の企画で審査用の枠を選べてはいけない';
    exception when others then
      assert sqlerrm like '%受付できません%', '審査用の枠の断り方がおかしい: ' || sqlerrm;
    end;
    -- 普通の企画:審査用の枠が数に入らないので、窓(1日)の先頭は3日後の枠 = 選べる(期間外にならない)
    perform public.resolve_payment_visit_slot(v_pay, v_real_slot);
    -- 審査用の企画:審査用の枠を選べる
    perform public.resolve_payment_visit_slot(v_rev_ev, v_rev_slot);
    -- 審査用の枠を普通の企画の予約に結びつけられない(トリガー)
    begin
      insert into public.reservations (event_id, event_slot_id, student_name, student_number, university_email, status, payment_visit_slot_id)
        select v_pay, es.id, 'x', '24B001', 's24b001@ge.osaka-sandai.ac.jp', 'reserved', v_rev_slot
          from public.event_slots es where es.event_id = v_open limit 1;
      assert false, '審査用の枠を普通の企画の予約に結びつけられてはいけない';
    exception when others then
      assert sqlerrm like '%審査用の支払い日時%' or sqlerrm like '%null value%' or sqlerrm like '%violates%', '結びつけの断り方がおかしい: ' || sqlerrm;
    end;
  end;

  raise notice 'review_only_events: ALL PASSED';
end $$;

rollback;
