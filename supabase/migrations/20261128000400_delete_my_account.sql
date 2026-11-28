-- 自分のアカウントを消す(Apple の審査 5.1.1(v):アプリの中でアカウントを削除できること)。
--
-- 呼ぶところ:
--   ウェブ … 右上のメニューの「アカウントを削除」(src/components/StudentAccountMenu.tsx。「削除」と入力してから)
--   アプリ … アカウントの削除のリレーの途中の /app-delete-account(src/app/app-delete-account/page.tsx)
--
-- 消すもの・匿名にして残すもの:
--   user_profiles(名前・学籍番号・メール)                 … 消す
--   app_push_devices(この人の端末)                         … 消す(同じスマホで次の人に通知が届かないように)
--   auth.users(ログインのアカウント)                       … 最後に消す(auth.identities・セッションなども一緒に消える)
--   reservations のうち、まだ始まっていない・未使用で、支払いがいらないか まだ払っていないもの … キャンセルにして、下と同じく匿名にする
--   reservations のそのほか(終わった予約・使った予約・支払いの記録) … 名前・学籍番号・メール・学科・アンケートの答えを消し、
--                                                              user_id を null にして残す(委員会の会計・出欠の記録)
--   admin_pre_registrations(管理者が入れた事前登録)        … まだ始まっていないものはキャンセル。全部 匿名にする
--   残すもの:user_blacklist・user_yellowlist(委員会の利用制限の記録)、staff_members(委員会が入れたスタッフの一覧)、
--             app_review_accounts(審査用アカウントの設定)、payment_receipts(受領の記録。名前やメールは入っていない)
--
-- 1つの関数(1つのトランザクション)の中でまとめて行うので、途中で切れても半分だけ消えた状態にはならない。
-- もう一度呼んでも失敗しない(すでに消えていれば、何もせずに成功を返す)。
-- 管理者(admin_users にいる人)は消せない(管理者がいなくなるのを防ぐ)。
--
-- 流すのは、関数の中身を読み合わせてから(本番に流すときは、あいきさんの許可を取る)。
begin;

-- 1. 学籍番号のトリガー:匿名にした行は確かめない -------------------------------
-- 予約の student_number は NOT NULL で、(枠, 学籍番号) の重複を断る索引(キャンセル以外)もある。
-- そのため null や同じ文字にはせず、行ごとに違う「DELETED-<予約のid>」にする。
-- この形は学籍番号の形(数字2桁+英字1文字+数字3桁)ではないので、トリガーが断ってしまう。
-- 更新で、user_id が null で、student_number がちょうど 'DELETED-' || id のときだけ、確かめずに通す
-- (追加のときは今までどおり確かめる)。
-- 中身は 20261128000100_app_login_and_review_account.sql のものに、この1つの分かれ道を足しただけ。
create or replace function public.validate_reservation_student_number()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number text;
  v_year integer;
  v_serial integer;
  v_current_academic_year integer;
  v_code text;
  v_allowed_codes text[];
begin
  -- アカウントの削除で匿名にした予約(delete_my_account)
  if tg_op = 'UPDATE'
     and new.user_id is null
     and new.student_number = 'DELETED-' || new.id::text then
    return new;
  end if;

  v_number := upper(trim(new.student_number));

  if v_number !~ '^[0-9]{2}[A-Z][0-9]{3}$' then
    raise exception '学籍番号は数字2桁＋英字1文字＋数字3桁で入力してください。';
  end if;

  if v_number ~ '^99Z[0-9]{3}$'
     and exists (select 1 from public.app_review_accounts ra where ra.student_number = v_number) then
    new.student_number := v_number;
    return new;
  end if;

  v_code := substring(v_number from 3 for 1);
  select allowed_department_codes into v_allowed_codes
  from public.student_number_settings
  where id = true;

  if v_allowed_codes is null or not (v_code = any(v_allowed_codes)) then
    raise exception '登録されていない学科コードです。管理者に確認してください。';
  end if;

  v_year := substring(v_number from 1 for 2)::integer;
  v_serial := substring(v_number from 4 for 3)::integer;
  v_current_academic_year := case
    when extract(month from timezone('Asia/Tokyo', now())) >= 4
      then extract(year from timezone('Asia/Tokyo', now()))::integer % 100
    else (extract(year from timezone('Asia/Tokyo', now()))::integer - 1) % 100
  end;

  if v_year > v_current_academic_year then
    raise exception '未来の入学年度は使用できません。';
  end if;

  if v_serial = 0 then
    raise exception '学籍番号の末尾000は使用できません。';
  end if;

  new.student_number := v_number;
  return new;
end;
$$;

revoke execute on function public.validate_reservation_student_number() from public, anon, authenticated;

-- 2. 自分のアカウントを消す --------------------------------------------------
create or replace function public.delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_email text;
  v_cancelled integer := 0;
  v_anonymized integer := 0;
  v_pre_cancelled integer := 0;
  v_pre_anonymized integer := 0;
  v_devices integer := 0;
  v_profiles integer := 0;
  v_users integer := 0;
begin
  if v_uid is null then
    raise exception 'ログインしてください。';
  end if;

  if exists (select 1 from public.admin_users au where au.user_id = v_uid) then
    raise exception '管理者のアカウントは、ここからは削除できません。';
  end if;

  -- 2回押し(同時に2つ届いた)ときは、あとのほうが前のが終わるのを待つ。終わったあとは消すものがないので成功を返す
  perform pg_advisory_xact_lock(hashtextextended('delete_my_account:' || v_uid::text, 0));

  -- 本人のメール(確認済みのときだけ)。user_id が入っていない古い予約・事前登録を見つけるのに使う
  -- (初回登録の create_my_profile が、同じメールの予約を本人に結びつけるのと同じ考え方)。
  -- アカウントがもう消えていれば null(user_id で見つかるものだけ。もう残っていない)
  select lower(btrim(u.email)) into v_email
    from auth.users u
   where u.id = v_uid
     and u.email_confirmed_at is not null;

  -- 2-1. まだ始まっていない予約はキャンセル(席を空ける)。
  --   ・始まる時刻は 枠の starts_at、なければ企画の starts_at。どちらも無ければ「まだ始まっていない」とみなす
  --   ・未使用(reserved)のものだけ。使った予約はそのまま
  --   ・支払いがいらない(not_required)・まだ払っていない(pending)ものだけ。
  --     支払い済み(paid)は、キャンセルしない(会計の集計が変わらないように。返金は委員会が決める)。
  --     expired のもの(管理画面で expired だけになった予約)もキャンセルしない:status を cancelled にすると
  --     トリガー reservations_auto_blacklist_noshow が「支払いに来なかった」と数え、消す直前の本人を
  --     ブラックリストに入れてしまうことがある
  --   ・payment_status は変えない(expired にすると「支払いに来なかった回数」に数えられてしまう)
  update public.reservations r
     set status = 'cancelled',
         cancelled_at = coalesce(r.cancelled_at, v_now)
    from public.event_slots es, public.events e
   where es.id = r.event_slot_id
     and e.id = r.event_id
     and (r.user_id = v_uid or (r.user_id is null and v_email is not null and lower(r.university_email) = v_email))
     and r.status = 'reserved'
     and r.payment_status in ('not_required', 'pending')
     and coalesce(es.starts_at, e.starts_at, 'infinity'::timestamptz) > v_now;
  get diagnostics v_cancelled = row_count;

  -- 2-2. この人の予約を全部 匿名にする(本人とのつながりを外す)。行は消さない(支払い・出欠の記録)。
  --   student_number・university_email は NOT NULL で、重複を断る索引もあるので、行ごとに違う形にする
  update public.reservations r
     set user_id = null,
         student_name = '(削除されたアカウント)',
         student_number = 'DELETED-' || r.id::text,
         university_email = 'deleted-' || r.id::text || '@deleted.invalid',
         department = null,
         survey_answers = null
   where r.user_id = v_uid
      or (r.user_id is null and v_email is not null and lower(r.university_email) = v_email);
  get diagnostics v_anonymized = row_count;

  -- 2-3. 管理者が入れた事前登録:まだ始まっていない・まだ予約になっていないものはキャンセル
  update public.admin_pre_registrations p
     set status = 'cancelled'
   where (p.user_id = v_uid or (p.user_id is null and v_email is not null and lower(p.university_email) = v_email))
     and p.status in ('reserved', 'activation_failed')
     and coalesce(
           (select es.starts_at from public.event_slots es where es.id = p.event_slot_id),
           (select e.starts_at from public.events e where e.id = p.event_id),
           'infinity'::timestamptz
         ) > v_now;
  get diagnostics v_pre_cancelled = row_count;

  -- 2-4. 事前登録も全部 匿名にする
  update public.admin_pre_registrations p
     set user_id = null,
         student_name = '(削除されたアカウント)',
         student_number = 'DELETED-' || p.id::text,
         university_email = 'deleted-' || p.id::text || '@deleted.invalid',
         department = null
   where p.user_id = v_uid
      or (p.user_id is null and v_email is not null and lower(p.university_email) = v_email);
  get diagnostics v_pre_anonymized = row_count;

  -- 2-5. この人の通知の端末
  delete from public.app_push_devices d where d.user_id = v_uid;
  get diagnostics v_devices = row_count;

  -- 2-6. プロフィール(auth.users を消しても消えるが、はっきり消しておく)
  delete from public.user_profiles up where up.user_id = v_uid;
  get diagnostics v_profiles = row_count;

  -- 2-7. 最後にログインのアカウント。
  --   auth.users を指す外部キーは、user_profiles・admin_users が cascade、ほか(reservations.user_id・payment_confirmed_by・
  --   used_by、payment_qr_codes.created_by、payment_receipts.operator_user_id、staff_members.created_by、
  --   user_profiles.name_updated_by、app_push_devices.user_id)は set null。消える記録はない
  delete from auth.users u where u.id = v_uid;
  get diagnostics v_users = row_count;

  return jsonb_build_object(
    'ok', true,
    'already_deleted', v_users = 0,
    'cancelled_reservations', v_cancelled,
    'anonymized_reservations', v_anonymized,
    'cancelled_pre_registrations', v_pre_cancelled,
    'anonymized_pre_registrations', v_pre_anonymized,
    'deleted_devices', v_devices,
    'deleted_profiles', v_profiles
  );
end;
$$;

comment on function public.delete_my_account() is
  '自分のアカウントを消す(Apple 5.1.1(v))。プロフィール・通知の端末・auth.users を消し、予約と事前登録は匿名にして残す(まだ始まっていない未払いの予約はキャンセル)。もう一度呼んでも成功。管理者は断る';

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

commit;

notify pgrst, 'reload schema';
