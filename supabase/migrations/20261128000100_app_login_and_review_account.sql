-- スマホアプリ(がっけんぽアプリ)の「1回のログイン」と、アプリの審査用のアカウントの例外。
--
-- 1. app_review_accounts … アプリストアの審査で使う Gmail のアカウント(大学のアカウントではない)。
--    ここにあるメール(小文字で比べる)で、Google がメールを確認済み(email_verified)なら、大学のアカウントと同じように通す。
--    学籍番号は表の student_number。審査用に取っておいた形「99Z + 数字3桁」(例 99Z999)だけを入れられる
--    (学科コード Z は使われておらず、入学年度 99 もないので、本物の学生の学籍番号と重ならない)。
--    本物の学生の番号を入れられると、その学生の予約が審査用のアカウントに結びつき、
--    その番号が学科コード・入学年度の確認を通ってしまうので、表の check と各関数の両方で断る。
--    コードにメールを直書きしない。行の追加・削除は、管理者が SQL で行う(画面からは読めない・書けない)。
--    管理者・委員会の権限は付けない(admin_users・staff_members とは関係しない)。
--
--    審査用のアカウントのプロフィールと予約には、メールの代わりに「s + 学籍番号 + @ge.osaka-sandai.ac.jp」
--    (例 s99z999@ge.osaka-sandai.ac.jp。実在しない大学メールの形)を入れる。
--    予約の関数(create_reservation など。大きくて本番の定義から写すと古い版に戻すおそれがある)が
--    「メールが学籍番号と一致するか」「大学のドメインか」を確かめているので、それをそのまま通すため。
--
-- 2. 「大学のアカウントか」を確かめている関数を、審査用のアカウントも通すように作り直す(どれも一番新しい定義から写した):
--      create_my_profile(text)                    … 20261118000200_auto_profile_name_from_google.sql
--      enforce_verified_university_identity()     … 20260724000300_require_google_university_auth.sql(予約のトリガー)
--      validate_reservation_student_number()      … 20260715000200_make_student_department_codes_configurable.sql(予約のトリガー)
--      redeem_payment_qr(text, text)              … 20261127035606_staff_confirmed_payment_schema.sql
--
-- 3. Google の hd(大学の Google Workspace の印)を見る場所。
--    ブラウザの Google ログイン(OAuth)では auth.identities.identity_data->'custom_claims'->>'hd' に入る。
--    アプリの1回のログイン(signInWithIdToken)でも同じ場所に入るはずだが、本番で確かめられていないので、
--    identity_data->>'hd' も見る(どちらかに大学のドメインがあれば通す)。
--
-- 4. unlink_app_device … アプリでログアウトしたときに、この端末の通知を本人から外す(/app-logout が呼ぶ)。
--    同じスマホで次にログインした人に、前の人の予約の通知が届かないように。
--
-- 流すのは、関数の中身を読み合わせてから(本番に流すときは、あいきさんの許可を取る)。
begin;

-- 1. 審査用のアカウント ------------------------------------------------------
create table if not exists public.app_review_accounts (
  email text primary key,
  -- 審査用に取っておいた形だけ(本物の学生の番号は入れられない)
  student_number text not null unique check (student_number ~ '^99Z[0-9]{3}$'),
  created_at timestamptz default now()
);
comment on table public.app_review_accounts is 'アプリの審査用のアカウント(大学のアカウントの例外)。メールは小文字で比べる。画面からは読めない(関数の中から security definer で読む)';
alter table public.app_review_accounts enable row level security;
revoke all on public.app_review_accounts from public, anon, authenticated;

-- ログインしている人が審査用のアカウントなら、その学籍番号。違えば null。
-- メールが確認済み(auth.users.email_confirmed_at)で、Google の認証情報でも email_verified が true のときだけ。
create or replace function public.app_review_student_number(p_uid uuid)
returns text
language sql
stable
security definer
set search_path = public, auth
as $$
  select ra.student_number
    from auth.users u
    join public.app_review_accounts ra on lower(btrim(ra.email)) = lower(u.email)
   where u.id = p_uid
     and ra.student_number ~ '^99Z[0-9]{3}$'
     and u.email_confirmed_at is not null
     and exists (
       select 1 from auth.identities i
        where i.user_id = u.id
          and i.provider = 'google'
          and coalesce((i.identity_data->>'email_verified')::boolean, false) = true
     )
   limit 1;
$$;

-- 審査用のアカウントのプロフィール・予約に入れるメールの形(s + 学籍番号 + 大学のドメイン)
create or replace function public.app_review_university_email(p_student_number text)
returns text
language sql
immutable
set search_path = public
as $$
  select 's' || lower(p_student_number) || '@ge.osaka-sandai.ac.jp';
$$;

-- 関数の中(security definer)からだけ使う
revoke all on function public.app_review_student_number(uuid) from public, anon, authenticated;
revoke all on function public.app_review_university_email(text) from public, anon, authenticated;

-- 2-1. 初回アカウント登録 ----------------------------------------------------
create or replace function public.create_my_profile(p_student_name text default null)
returns jsonb
language plpgsql
security definer
set search_path=public,auth
as $$
declare
  v_uid uuid:=auth.uid();
  v_email text;
  v_review_number text;
  v_student_number text;
  v_name text;
  v_google_name text;
  v_profile public.user_profiles%rowtype;
begin
  if v_uid is null then
    raise exception '大学Googleアカウントでログインしてください。';
  end if;

  select lower(u.email) into v_email
  from auth.users u
  where u.id=v_uid
    and u.email_confirmed_at is not null;

  -- アプリの審査用のアカウントは、表の学籍番号から作った大学メールの形で登録する
  v_review_number:=public.app_review_student_number(v_uid);
  if v_review_number is not null then
    v_email:=public.app_review_university_email(v_review_number);
  elsif v_email is null
     or v_email !~ '^s[0-9]{2}[a-z][0-9]{3}@ge\.osaka-sandai\.ac\.jp$' then
    raise exception '大阪産業大学のGoogleアカウントを確認できません。';
  end if;

  -- hd は custom_claims の中(ブラウザの Google ログイン)か、identity_data の直下(念のため)のどちらか
  select coalesce(nullif(btrim(i.identity_data->>'full_name'),''), nullif(btrim(i.identity_data->>'name'),''))
  into v_google_name
  from auth.identities i
  where i.user_id=v_uid
    and i.provider='google'
    and coalesce((i.identity_data->>'email_verified')::boolean,false)=true
    and (
      v_review_number is not null
      or lower(coalesce(i.identity_data->'custom_claims'->>'hd', i.identity_data->>'hd', ''))='ge.osaka-sandai.ac.jp'
    )
  order by i.updated_at desc nulls last
  limit 1;

  if not found then
    raise exception '大阪産業大学Google Workspaceの認証情報を確認できません。';
  end if;

  v_student_number:=upper(substr(split_part(v_email,'@',1),2));

  if nullif(btrim(coalesce(p_student_name,'')),'') is not null then
    v_name:=p_student_name;
  else
    -- 先頭の学籍番号（例: 24B123）を取り除く
    v_name:=regexp_replace(coalesce(v_google_name,''),'^[[:space:]　]*'||v_student_number,'','i');
  end if;

  v_name:=regexp_replace(btrim(v_name,E' \t\r\n　'),'[[:space:]　]+',' ','g');
  if char_length(v_name)<1 or char_length(v_name)>100 then
    if nullif(btrim(coalesce(p_student_name,'')),'') is null then
      raise exception '大学Googleアカウントから氏名を取得できませんでした。氏名を入力してください。';
    end if;
    raise exception '氏名は1文字以上100文字以内で入力してください。';
  end if;

  select * into v_profile
  from public.user_profiles
  where user_id=v_uid;

  if not found then
    insert into public.user_profiles(user_id,university_email,student_number,student_name)
    values(v_uid,v_email,v_student_number,v_name)
    returning * into v_profile;
  end if;

  update public.reservations
  set user_id=v_uid,
      student_name=v_profile.student_name,
      student_number=v_profile.student_number,
      university_email=v_profile.university_email
  where lower(university_email)=v_profile.university_email
    and (user_id is null or user_id=v_uid);

  update public.admin_pre_registrations
  set user_id=v_uid,
      student_name=v_profile.student_name,
      student_number=v_profile.student_number,
      university_email=v_profile.university_email
  where lower(university_email)=v_profile.university_email
    and (user_id is null or user_id=v_uid);

  return jsonb_build_object(
    'user_id',v_profile.user_id,
    'university_email',v_profile.university_email,
    'student_number',v_profile.student_number,
    'student_name',v_profile.student_name,
    'created_at',v_profile.created_at
  );
end $$;

revoke all on function public.create_my_profile(text) from public,anon;
grant execute on function public.create_my_profile(text) to authenticated;

-- 2-2. 予約を入れるときの本人確認(トリガー) ---------------------------------
CREATE OR REPLACE FUNCTION public.enforce_verified_university_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email text;
  v_student_number text;
  v_review_number text;
  v_role text;
BEGIN
  v_role := COALESCE(current_setting('request.jwt.claim.role', true), '');

  -- Service-role and administrators may create/manage records without student OAuth.
  IF v_role = 'service_role' OR EXISTS (
    SELECT 1 FROM public.admin_users au WHERE au.user_id = auth.uid()
  ) THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '大学Googleアカウントでログインしてください。';
  END IF;

  -- アプリの審査用のアカウント:表の学籍番号と、それから作った大学メールの形を入れる(create_my_profile と同じ)
  v_review_number := public.app_review_student_number(auth.uid());
  IF v_review_number IS NOT NULL THEN
    NEW.university_email := public.app_review_university_email(v_review_number);
    NEW.student_number := v_review_number;
    RETURN NEW;
  END IF;

  SELECT lower(u.email)
    INTO v_email
    FROM auth.users u
   WHERE u.id = auth.uid()
     AND u.email_confirmed_at IS NOT NULL;

  IF v_email IS NULL THEN
    RAISE EXCEPTION '確認済みの大学Googleアカウントが必要です。';
  END IF;

  IF v_email !~ '^s[0-9]{2}[a-z][0-9]{3}@ge\.osaka-sandai\.ac\.jp$' THEN
    RAISE EXCEPTION '大阪産業大学のGoogleアカウントでログインしてください。';
  END IF;

  v_student_number := upper(substring(v_email from '^s([0-9]{2}[a-z][0-9]{3})@'));
  NEW.university_email := v_email;
  NEW.student_number := v_student_number;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_verified_university_identity() FROM PUBLIC, anon, authenticated;

-- 2-3. 学籍番号の形の確認(トリガー) -----------------------------------------
-- 審査用の学籍番号(99Z + 数字3桁。例 99Z999)で表にあるものだけは、学科コード・入学年度の確認を通さない
-- (本物の学生の番号と重ならない形に限ってある。表の check と、下の形の確認の両方で守る)。
-- 審査用の表は画面から読めないので、この関数は security definer にした(トリガーからだけ動く。直接は呼べない)。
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

-- 2-4. 支払いQRの確定(本体は 20261127035606 の定義のまま。審査用のアカウントのメールの扱いだけ足した) ---
CREATE OR REPLACE FUNCTION public.redeem_payment_qr(p_token text, p_claim_key text)
 RETURNS TABLE(event_id uuid, event_title text, paid_reservations integer, qr_mode text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_qr public.payment_qr_codes%rowtype;
  v_email text;
  v_count integer;
  v_title text;
  v_next_id uuid;
  v_next_token text;
  v_hash text;
  v_review_number text;
begin
  -- 受付の係が確認する企画では、学生がQRを読む方式は使えない
  if exists (
    select 1
      from public.payment_qr_codes gq
      join public.events ge on ge.id = gq.event_id
     where gq.token = p_token
       and ge.payment_confirm_mode = 'staff'
  ) then
    raise exception 'この企画では受付の係が支払いを確認します。受付の係にこの画面ではなく「自分の予約」のQRを見せてください。';
  end if;

  if auth.uid() is null then
    raise exception '大学Googleアカウントでログインしてください。';
  end if;

  select lower(email) into v_email
    from auth.users
   where id = auth.uid();

  -- アプリの審査用のアカウント（app_review_accounts）は、表の学籍番号から作った大学メールの形で扱う
  -- （予約にはその形のメールが入っている。create_my_profile と同じ）
  v_review_number := public.app_review_student_number(auth.uid());
  if v_review_number is not null then
    v_email := public.app_review_university_email(v_review_number);
  end if;

  if v_email is null or v_email !~ '^s[0-9]{2}[a-z][0-9]{3}@ge\.osaka-sandai\.ac\.jp$' then
    raise exception '大学メールアカウントを確認できません。';
  end if;

  v_hash := case when p_claim_key is null then null else encode(digest(p_claim_key, 'sha256'), 'hex') end;

  -- 動的QRは条件付きUPDATEで先に取得する。同時アクセスでも成功するのは一件だけ。
  -- 表示中（未読み取り）の QR、または読み取りから10分以内で未使用の QR を受け付ける。
  -- 鍵付きで読み取られた QR は、同じ鍵を持つ端末だけが確定できる。
  update public.payment_qr_codes q
     set is_active = false,
         consumed_at = now(),
         redemption_count = q.redemption_count + 1,
         last_redeemed_at = now()
   where q.token = p_token
     and q.mode = 'dynamic'
     and q.consumed_at is null
     and q.valid_from <= now()
     and q.valid_until > now()
     and (
       (q.claimed_at is null and (q.is_active or q.lane is not null))
       or (
         q.claimed_at > now() - interval '10 minutes'
         and (q.claim_key_hash is null or q.claim_key_hash = v_hash)
       )
     )
  returning q.* into v_qr;

  if not found then
    -- 鍵が合わない読み取り済みQR
    if exists (
      select 1 from public.payment_qr_codes q
       where q.token = p_token
         and q.mode = 'dynamic'
         and q.consumed_at is null
         and q.claimed_at > now() - interval '10 minutes'
         and q.claim_key_hash is not null
         and q.claim_key_hash is distinct from v_hash
    ) then
      raise exception 'このQRコードはほかの人が先に読み取りました。画面に表示されている新しいQRコードを読み取ってください。';
    end if;

    -- 同じ端末・同じ学生がこのQRですでに確定済み（画面が二重に動いたとき）。二重に処理せず、同じ結果を返す。
    -- 確定時は consumed_at と paid_at に同じ now() が入るので、その一致でこのQRによる支払いだけを数える。
    if v_hash is not null then
      select * into v_qr
        from public.payment_qr_codes q
       where q.token = p_token
         and q.mode = 'dynamic'
         and q.consumed_at > now() - interval '10 minutes'
         and q.claim_key_hash = v_hash;
      if found then
        select count(*) into v_count
          from public.reservations r
         where r.event_id = v_qr.event_id
           and lower(r.university_email) = v_email
           and r.payment_status = 'paid'
           and r.paid_at = v_qr.consumed_at;
        if v_count > 0 then
          select e.title into v_title from public.events e where e.id = v_qr.event_id;
          return query select v_qr.event_id, v_title, v_count, v_qr.mode;
          return;
        end if;
      end if;
    end if;

    -- 1日QRは複数人が利用できるため無効化しない。
    select * into v_qr
      from public.payment_qr_codes q
     where q.token = p_token
       and q.mode = 'daily'
       and q.is_active
       and q.valid_from <= now()
       and q.valid_until > now();

    if not found then
      raise exception 'このQRコードは使用済み、無効、または期限切れです。画面に表示されている新しいQRコードを読み取ってください。';
    end if;
  end if;

  update public.reservations r
     set payment_status = 'paid',
         paid_at = now(),
         payment_confirmed_by = null
   where r.event_id = v_qr.event_id
     and lower(r.university_email) = v_email
     and r.status = 'reserved'
     and r.payment_status = 'pending';

  get diagnostics v_count = row_count;
  if v_count = 0 then
    -- 例外により動的QRの使用済み化もロールバックされる。
    raise exception '支払い待ちの予約が見つかりません。';
  end if;

  if v_qr.mode = 'daily' then
    update public.payment_qr_codes
       set redemption_count = redemption_count + 1,
           last_redeemed_at = now()
     where id = v_qr.id;
  elsif v_qr.claimed_at is null and v_qr.lane is null then
    -- 共有 QR を claim を経由せずに使った場合（古い画面など）だけ、ここで次の QR を発行する。
    v_next_token := encode(gen_random_bytes(24), 'hex');
    insert into public.payment_qr_codes(
      event_id, mode, token, valid_date, valid_from, valid_until, is_active, created_by
    ) values (
      v_qr.event_id, 'dynamic', v_next_token, null, now(), 'infinity'::timestamptz, true, v_qr.created_by
    ) returning id into v_next_id;

    update public.payment_qr_codes
       set replaced_by = v_next_id
     where id = v_qr.id;
  end if;

  select e.title into v_title
    from public.events e
   where e.id = v_qr.event_id;

  return query select v_qr.event_id, v_title, v_count, v_qr.mode;
end $function$;

-- 4. アプリでログアウトしたときに、この端末の通知を本人から外す -----------------
-- 外せるのは、ログインしている本人に結びついている端末だけ(他人の端末は外せない)。端末の登録そのものは残す
-- (新しい企画の通知は、ログインしていなくても届く。予約が近づいた通知は、次にログインした人と結びついてから届く)。
create or replace function public.unlink_app_device(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null or p_token is null then
    return jsonb_build_object('ok', true, 'unlinked', false);
  end if;

  update public.app_push_devices d
     set user_id = null
   where d.token = p_token
     and d.user_id = v_uid;
  get diagnostics v_count = row_count;

  return jsonb_build_object('ok', true, 'unlinked', v_count > 0);
end;
$$;

revoke all on function public.unlink_app_device(text) from public, anon;
grant execute on function public.unlink_app_device(text) to authenticated;

notify pgrst, 'reload schema';
commit;
