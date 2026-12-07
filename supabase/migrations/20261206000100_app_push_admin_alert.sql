-- 管理者へのお知らせ(がっけんぽ.jp で通報が来たとき)を送る端末を、メールアドレスから選ぶ関数。
-- 送るのは Edge Function の app-push(adminAlert.ts)。service_role 専用(画面からは呼べない)。
-- 端末は、予約サイトにそのメールアドレスのアカウントでログインしたことのある端末(app_push_devices.user_id)。
-- 新企画・予約のお知らせのオン・オフ(notify_new_events / notify_reminders)とは別の、管理の大事なお知らせなので、
-- 送れなくなった端末(disabled_at)だけを外す。
-- 足すだけの変更(今の予約サイトはこのままでも動く)。
create or replace function public.app_push_devices_for_emails(p_emails text[])
returns table (token text, platform text)
language sql
stable
security definer
set search_path to 'public'
as $$
  select distinct d.token, d.platform
  from public.app_push_devices d
  join auth.users u on u.id = d.user_id
  where d.disabled_at is null
    and lower(u.email) = any (select lower(btrim(e)) from unnest(coalesce(p_emails, '{}')) as e)
  limit 200;
$$;

revoke all on function public.app_push_devices_for_emails(text[]) from public, anon, authenticated;
grant execute on function public.app_push_devices_for_emails(text[]) to service_role;
