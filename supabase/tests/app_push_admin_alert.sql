-- app_push_devices_for_emails の手動確認(ローカルの Supabase か試し用のブランチでだけ流す。本番では流さない)。
-- 全体をトランザクションに入れ、最後にロールバックする。
-- 前提:auth.users に、メールアドレスのある人が1人以上いる。
begin;

do $$
declare
  u uuid; mail text; n int;
begin
  select id, email into u, mail from auth.users where email is not null limit 1;
  assert u is not null, '前提のユーザーが必要';

  insert into public.app_push_devices (token, platform, user_id) values
    ('test_admin_alert_token_ok_0000000001', 'ios', u),
    ('test_admin_alert_token_off_000000002', 'android', u),
    ('test_admin_alert_token_gone_00000003', 'android', u),
    ('test_admin_alert_token_nouser_000004', 'ios', null);
  -- お知らせのオン・オフを切っていても届く。送れなくなった端末には届かない
  update public.app_push_devices set notify_reminders = false, notify_new_events = false
    where token = 'test_admin_alert_token_off_000000002';
  update public.app_push_devices set disabled_at = now()
    where token = 'test_admin_alert_token_gone_00000003';

  -- 大文字・前後の空白があっても当たる
  select count(*) into n from public.app_push_devices_for_emails(array['  ' || upper(mail) || ' '])
    where token like 'test_admin_alert_token_%';
  assert n = 2, 'オンの端末とオフの端末の2台(送れなくなった端末・人と結びついていない端末は出ない)';

  select count(*) into n from public.app_push_devices_for_emails(array['nobody-' || md5(random()::text) || '@example.com']);
  assert n = 0, '知らないアドレスには0台';

  select count(*) into n from public.app_push_devices_for_emails(null);
  assert n = 0, 'null でも失敗しない';
end;
$$;

-- 画面(anon・authenticated)からは呼べない
do $$
begin
  assert not has_function_privilege('anon', 'public.app_push_devices_for_emails(text[])', 'execute'), 'anon は呼べない';
  assert not has_function_privilege('authenticated', 'public.app_push_devices_for_emails(text[])', 'execute'), 'authenticated は呼べない';
  assert has_function_privilege('service_role', 'public.app_push_devices_for_emails(text[])', 'execute'), 'service_role は呼べる';
end;
$$;

rollback;
