-- パスワードでログインした審査用のアカウント(app_review_password_account)の確認
-- (ローカルの Supabase でだけ流す。本番では流さない)。
-- 全体をトランザクションに入れ、最後にロールバックする。
-- 前提:マイグレーション 20261128000100 と 20261205000100 が入っている。
begin;

do $$
declare
  v_review   uuid := gen_random_uuid();  -- パスワードの審査用(確認済み)
  v_unconf   uuid := gen_random_uuid();  -- パスワードの審査用だが、メール未確認
  v_stranger uuid := gen_random_uuid();  -- パスワードの人で、表に無い
  v_gmail    uuid := gen_random_uuid();  -- Google の審査用だが、Google が email_verified を false にしている
  v_num text;
  v_profile jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at, aud, role)
  values (v_review,   'review-pw@example.test',   now(), 'authenticated', 'authenticated'),
         (v_unconf,   'review-unconf@example.test', null, 'authenticated', 'authenticated'),
         (v_stranger, 'stranger@example.test',    now(), 'authenticated', 'authenticated'),
         (v_gmail,    'review-gm@example.test',   now(), 'authenticated', 'authenticated');
  insert into auth.identities (id, user_id, provider, provider_id, identity_data, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_review,   'email',  v_review::text,   jsonb_build_object('sub', v_review::text, 'email', 'review-pw@example.test', 'email_verified', false), now(), now(), now()),
         (gen_random_uuid(), v_unconf,   'email',  v_unconf::text,   jsonb_build_object('sub', v_unconf::text, 'email', 'review-unconf@example.test'), now(), now(), now()),
         (gen_random_uuid(), v_stranger, 'email',  v_stranger::text, jsonb_build_object('sub', v_stranger::text, 'email', 'stranger@example.test'), now(), now(), now()),
         (gen_random_uuid(), v_gmail,    'google', 'review-gm',      jsonb_build_object('email', 'review-gm@example.test', 'email_verified', false), now(), now(), now());
  insert into public.app_review_accounts (email, student_number)
  values ('Review-PW@example.test', '99Z997'),
         ('review-unconf@example.test', '99Z996'),
         ('review-gm@example.test', '99Z995');

  -- 1. app_review_student_number
  v_num := public.app_review_student_number(v_review);
  assert v_num = '99Z997', 'パスワードの審査用(確認済み)は 99Z997: ' || coalesce(v_num, 'null');
  v_num := public.app_review_student_number(v_unconf);
  assert v_num is null, 'メール未確認なら null';
  v_num := public.app_review_student_number(v_stranger);
  assert v_num is null, '表に無いパスワードの人は null';
  v_num := public.app_review_student_number(v_gmail);
  assert v_num is null, 'Google で email_verified が false なら今までどおり null';

  -- 2. 初回登録(create_my_profile)。Google の情報が無くても、審査用なら決まった名前で登録できる
  perform set_config('request.jwt.claims', json_build_object('sub', v_review, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_profile := public.create_my_profile();
  reset role;
  assert v_profile->>'student_number' = '99Z997', '学籍番号: ' || coalesce(v_profile->>'student_number', 'null');
  assert v_profile->>'university_email' = 's99z997@ge.osaka-sandai.ac.jp', '大学メールの形: ' || coalesce(v_profile->>'university_email', 'null');
  assert v_profile->>'student_name' = 'アプリ審査用', '名前: ' || coalesce(v_profile->>'student_name', 'null');

  -- 3. 審査用でないパスワードの人は、今までどおり登録できない
  perform set_config('request.jwt.claims', json_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform public.create_my_profile('なまえ');
    assert false, '審査用でないパスワードの人が登録できてはいけない';
  exception when assert_failure then
    raise;
  when others then
    null; -- 断られた(期待どおり)
  end;
  reset role;

  raise notice 'app_review_password_account: ALL PASSED';
end $$;

rollback;
