-- =====================================================================
-- 【あいきさん用】アプリストアの審査の前に、手で1回だけ流すSQL
-- アプリの審査の人が予約を試せるように、「審査用のテスト企画」を1つ作ります。
--
-- 流す前に:
--   ・マイグレーション 20261128000500_review_only_events.sql を先に流しておく(review_only の列がないと失敗します)。
--   ・審査用のアカウントを app_review_accounts に入れておく(入っていないと、誰にも見えない企画になります)。
-- この企画は review_only = true なので、審査用のアカウントと管理者にしか見えません。
-- 普通の学生・ログインしていない人の一覧・企画のページ・予約には出ません。通知も送りません。
--
-- 日付は、流した時点から見た「これから」で入れます(流した日の翌日から2週間ぶんの受付枠など)。
-- 審査が長引いて日付が過ぎたら、いちど消して、もう一度流してください(消し方は一番下)。
-- 2回流しても、企画は重ねて作りません(すでにあれば何もしません)。
-- 支払いの受付枠(payment_visit_slots)は全企画共通ですが、review_only = true にしてあるので、
-- 審査用のアカウントと管理者にしか見えません(ほかの企画の受付枠には影響しません)。
-- =====================================================================
begin;

do $$
declare
  v_title constant text := '審査用テスト企画(一般の方には表示されません)';
  v_event uuid;
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_slot_start timestamptz := (((now() at time zone 'Asia/Tokyo')::date + 7)::timestamp + time '13:00') at time zone 'Asia/Tokyo';
  v_slot_end   timestamptz := (((now() at time zone 'Asia/Tokyo')::date + 7)::timestamp + time '15:00') at time zone 'Asia/Tokyo';
  d integer;
begin
  if exists (select 1 from public.events where title = v_title) then
    raise notice 'すでに「%」があるので、何もしません。作り直すときは、一番下の消し方を先に流してください。', v_title;
    return;
  end if;

  insert into public.events (
    title, description, capacity,
    starts_at, ends_at,
    reservation_starts_at, reservation_ends_at,
    is_public, reservation_enabled, ticket_enabled, use_button_enabled,
    slot_selection_mode,
    payment_required, payment_visit_required, payment_visit_window_days,
    review_only
  ) values (
    v_title,
    'アプリの審査用のテスト企画です。予約・チケットの表示を試すためのもので、実際の開催はありません。',
    100,
    v_slot_start, v_slot_end,
    now() - interval '1 day', now() + interval '60 days',
    true, true, true, true,
    'single',
    true, true, 14,
    true
  ) returning id into v_event;

  -- 開催枠(1週間後の13:00〜15:00 日本時間)
  insert into public.event_slots (
    event_id, label, starts_at, ends_at,
    reservation_capacity, total_capacity,
    reservation_starts_at, reservation_ends_at,
    ticket_use_starts_at, ticket_use_ends_at,
    is_reservation_enabled, is_ticket_use_enabled, is_walkin_enabled,
    is_enabled, sort_order
  ) values (
    v_event, '審査用の開催枠', v_slot_start, v_slot_end,
    100, 100,
    now() - interval '1 day', now() + interval '60 days',
    v_slot_start - interval '1 hour', v_slot_end,
    true, true, false,
    true, 0
  );

  -- 支払いの受付枠(あしたから14日のうち月〜金だけ、12:00〜12:30 日本時間。審査用のアカウントと管理者にだけ見える)
  for d in 1..14 loop
    -- 土日は作らない(まわりへの影響を小さくするため。isodow: 月=1 … 日=7)
    continue when extract(isodow from (v_today + d)) >= 6;
    insert into public.payment_visit_slots (starts_at, ends_at, note, is_active, review_only)
    values (
      ((v_today + d)::timestamp + time '12:00') at time zone 'Asia/Tokyo',
      ((v_today + d)::timestamp + time '12:30') at time zone 'Asia/Tokyo',
      '審査用の受付枠',
      true,
      true
    );
  end loop;

  raise notice '審査用のテスト企画を作りました(id = %)', v_event;
end $$;

commit;

-- ---------------------------------------------------------------------
-- 【消し方】(審査が終わったとき、または作り直すとき。流す前に中身を読んで確かめる)
-- ---------------------------------------------------------------------
-- begin;
--   delete from public.reservations where event_id in (select id from public.events where title = '審査用テスト企画(一般の方には表示されません)');
--   delete from public.events where title = '審査用テスト企画(一般の方には表示されません)';
--   delete from public.payment_visit_slots where review_only;
-- commit;
