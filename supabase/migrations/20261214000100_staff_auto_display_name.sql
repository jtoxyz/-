-- スタッフは学籍番号だけで登録し、氏名は自動で入れる。
-- ・登録時に表示名が空なら、user_profiles（その学籍番号の人がサイトに登録した氏名）から入れる。
-- ・まだサイトにログインしたことがない人は空のまま登録し、本人が初回登録したときに入れる。
-- ・管理画面で入力中に氏名を確認できるよう、管理者専用の検索RPCを追加する。
-- 既存の表示名（手入力したもの）は上書きしない。
begin;

-- 学籍番号のメールアドレスから登録済みの氏名を引く（内部用）
create or replace function public.profile_name_for_email(p_email text)
returns text
language sql
stable
security definer
set search_path to 'public'
as $function$
  select nullif(btrim(p.student_name), '')
    from public.user_profiles p
   where lower(p.university_email) = lower(btrim(p_email))
   order by p.updated_at desc nulls last
   limit 1;
$function$;

revoke all on function public.profile_name_for_email(text) from public, anon, authenticated;

-- スタッフ登録・メール変更時：表示名が空なら氏名を入れる
create or replace function public.staff_members_fill_display_name()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if nullif(btrim(coalesce(new.display_name, '')), '') is null then
    new.display_name := public.profile_name_for_email(new.email);
  end if;
  return new;
end;
$function$;

revoke all on function public.staff_members_fill_display_name() from public, anon, authenticated;

drop trigger if exists trg_staff_members_fill_display_name on public.staff_members;
create trigger trg_staff_members_fill_display_name
before insert or update of email, display_name on public.staff_members
for each row execute function public.staff_members_fill_display_name();

-- 本人がサイトに初回登録（または管理者が氏名を設定）したとき：表示名が空のスタッフに氏名を入れる
create or replace function public.user_profiles_fill_staff_display_name()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if nullif(btrim(coalesce(new.student_name, '')), '') is not null then
    update public.staff_members s
       set display_name = btrim(new.student_name)
     where lower(s.email) = lower(new.university_email)
       and nullif(btrim(coalesce(s.display_name, '')), '') is null;
  end if;
  return new;
end;
$function$;

revoke all on function public.user_profiles_fill_staff_display_name() from public, anon, authenticated;

drop trigger if exists trg_user_profiles_fill_staff_display_name on public.user_profiles;
create trigger trg_user_profiles_fill_staff_display_name
after insert or update of student_name on public.user_profiles
for each row execute function public.user_profiles_fill_staff_display_name();

-- 管理画面用：学籍番号からサイト登録済みの氏名を返す（管理者のみ）。見つからなければ null。
create or replace function public.admin_lookup_student_name(p_student_number text)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_number text := lower(regexp_replace(coalesce(p_student_number, ''), '[[:space:]　-]', '', 'g'));
begin
  if not exists (select 1 from public.admin_users au where au.user_id = auth.uid()) then
    raise exception '管理者としてログインしてください。';
  end if;

  v_number := regexp_replace(v_number, '^s', '');
  if v_number !~ '^[0-9]{2}[a-z][0-9]{3}$' then
    return null;
  end if;

  return public.profile_name_for_email('s' || v_number || '@ge.osaka-sandai.ac.jp');
end;
$function$;

revoke all on function public.admin_lookup_student_name(text) from public, anon;
grant execute on function public.admin_lookup_student_name(text) to authenticated;

-- 既存スタッフで表示名が空の人を埋める
update public.staff_members s
   set display_name = public.profile_name_for_email(s.email)
 where nullif(btrim(coalesce(s.display_name, '')), '') is null
   and public.profile_name_for_email(s.email) is not null;

notify pgrst, 'reload schema';
commit;
