-- アプリの審査用のアカウントを、メールアドレスとパスワードでのログインでも認める。
--
-- 設計書(がっけんぽ.jp のリポジトリ docs/superpowers/specs/2026-12-05-review-login-design.md)の 4-4。
-- 審査の人(Apple・Google Play)は、Gmail だと見慣れない端末からのログインで Google の本人確認に止められるおそれがあるので、
-- Google を通さず、メールアドレスとパスワードで入る審査用のアカウントにする(アカウントは あいきさんが Supabase の画面の
-- 「Add user」で Auto Confirm を付けて作り、app_review_accounts にもアドレスと 99Z の学籍番号を入れる)。
-- がっけんぽ.jp の Worker が同じパスワードで予約サイトにログインし、そのトークンでアプリの予約のページに入る。
--
-- 1. app_review_student_number(uuid)
--    今までは「Google でログインし、Google がメールを確認済み(email_verified)」の人だけを審査用と認めていた。
--    これに「パスワードでログインする人(auth.identities の provider = 'email')」も加える。
--    ほかの条件(表のアドレスと同じ・99Z + 数字3桁・auth.users.email_confirmed_at がある)は今のまま。
--    パスワードの人のメールの確認は、auth.users.email_confirmed_at で見る(「Add user」の Auto Confirm で入る)。
-- 2. create_my_profile(text)
--    初回登録で、Google の認証情報(名前・大学の Google Workspace の印)が無いと止めていた。
--    パスワードの審査用のアカウントには Google の情報が無いので、審査用のときだけ止めずに、
--    名前を p_student_name(無ければ「アプリ審査用」)にする。審査用でない人は今のまま(Google の情報が無ければ止める)。
--    ほかの部分は 20261128000100_app_login_and_review_account.sql の定義をそのまま写した。
--
-- 学籍番号・大学メールの形での扱い(app_review_university_email、予約のトリガーなど)は変えない。
-- 流すのは、関数の中身を読み合わせてから(本番に流すときは、あいきさんの許可を取る)。
-- 確かめ方:supabase/tests/app_review_password_account.sql(ローカルの Supabase でだけ。最後にロールバック)
begin;

-- 1. 審査用のアカウントか ---------------------------------------------------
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
          and (
            -- Google でログインし、Google がメールを確認済み(今までの形)
            (i.provider = 'google' and coalesce((i.identity_data->>'email_verified')::boolean, false) = true)
            -- メールアドレスとパスワードでログイン(確認済みかは上の email_confirmed_at で見る)
            or i.provider = 'email'
          )
     )
   limit 1;
$$;

revoke all on function public.app_review_student_number(uuid) from public, anon, authenticated;

-- 2. 初回アカウント登録 ------------------------------------------------------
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

  -- パスワードの審査用のアカウントには Google の認証情報が無い。審査用のときだけ止めない(名前は下で決める)
  if not found and v_review_number is null then
    raise exception '大阪産業大学Google Workspaceの認証情報を確認できません。';
  end if;

  v_student_number:=upper(substr(split_part(v_email,'@',1),2));

  if nullif(btrim(coalesce(p_student_name,'')),'') is not null then
    v_name:=p_student_name;
  elsif v_review_number is not null and nullif(btrim(coalesce(v_google_name,'')),'') is null then
    -- パスワードの審査用のアカウント(Google の名前が無い)
    v_name:='アプリ審査用';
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

notify pgrst, 'reload schema';
commit;
