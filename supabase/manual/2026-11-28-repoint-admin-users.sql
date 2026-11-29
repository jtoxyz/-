-- =====================================================================
-- 管理者の「大学の Google アカウント」を、管理者に足す SQL(アプリでも管理できるようにするとき、手で流す)
-- =====================================================================
--
-- これは何か
--   ウェブ版の管理画面(/admin/login)は、今までどおりメールとパスワードの専用のアカウントで入る
--   (2026-11-30 あいきさんの決定。ウェブ版は今のまま)。
--   がっけんぽアプリの中の管理画面は、学生と同じ「大学の Google アカウント(@ge.osaka-sandai.ac.jp)」で入る。
--   管理者かどうかは admin_users という表に、その人のアカウントの番号(user_id)があるかで決まる。
--   なので、アプリでも管理したい人は、その人の大学のアカウントを admin_users に「足す」。
--   今の専用アカウントは外さない(ウェブ版で使い続けるため)。
--
-- これは migrations(supabase/migrations/)には入れない
--   人によって中身(誰をどのアドレスで足すか)が違うので、毎回の作り直しで流すものではないため。
--
-- 流す順番(必ずこの順に、1つずつ)
--   ① いまの管理者の一覧を見る(読むだけ。何も変わらない)
--   準備:足したい人に、大学の Google アカウントで予約サイトに1回ログインしてもらう
--         (ログインするまで、その人のアカウントの番号ができないため。②は、まだのアドレスがあると止まる)
--   ② ①の結果を見て「今の管理者 → その人の大学のアドレス」の対応表を書いてから流す
--   ③ もう一度一覧を見て、合っているか確かめる(読むだけ)
--   いつ流してもよい(足すだけなので、ウェブ版の管理画面は何も変わらない)。
--
-- 流す場所
--   Supabase のダッシュボード → SQL Editor。①・②・③は、それぞれ別に選んで「Run」する。
--   本番で流すのは、あいきさんが決めてから。
--
-- 変えないもの
--   - 今の専用アカウント(メールとパスワード)は admin_users から外さない。auth.users も消さない。
--   - admin_action_logs(管理者の操作の記録)・各表の created_by などは書き換えない。
--   - アプリの審査用のアカウント(Gmail)には、管理者の権限を付けない(②で止まる)。


-- =====================================================================
-- ① いまの管理者の一覧(読むだけ)
-- =====================================================================
-- 出てくる列:
--   user_id        … アカウントの番号
--   email          … そのアカウントのメールアドレス
--   provider       … ログインの方法(email = メールとパスワード、google = Google)
--   is_university  … 大学のアカウントか(true なら、アプリでも入れる)
--   last_sign_in_at… 最後にログインした日時(日本時間)
select
  a.user_id,
  u.email,
  u.raw_app_meta_data ->> 'provider' as provider,
  lower(coalesce(u.email, '')) ~ '@ge\.osaka-sandai\.ac\.jp$' as is_university,
  a.created_at at time zone 'Asia/Tokyo' as admin_since_jst,
  u.last_sign_in_at at time zone 'Asia/Tokyo' as last_sign_in_at_jst
from public.admin_users a
left join auth.users u on u.id = a.user_id
order by u.email;


-- =====================================================================
-- ② 大学のアカウントを足す(①の結果を見てから、対応表を書いて流す)
-- =====================================================================
-- 書くところは「対応表」の values (...) だけ。1行に1人。
--   1つ目:今の管理者のメールアドレス(①の email をそのまま写す)
--   2つ目:その人の大学のアドレス(s○○○○○○@ge.osaka-sandai.ac.jp)
--
-- 次のどれかに当てはまると、全部取り消しになって何も変わらない(エラーの文で理由が出る):
--   - 対応表に「TODO」が残っている・1行もない
--   - 1つ目のアドレスが、今の管理者の中にない
--   - 2つ目のアドレスが大学のアドレスではない・審査用のアカウント・まだ予約サイトに Google でログインしていない
--   - 終わったときに、管理者が1人もいなくなる
--
-- 最初の begin から最後の commit までを、まとめて選んで Run する。

begin;

create temp table admin_repoint (
  old_email text not null,
  new_email text not null
) on commit drop;

-- ▼ 対応表(ここだけ書き換える)--------------------------------------
insert into admin_repoint (old_email, new_email) values
  ('TODO_今の管理者のメールアドレス', 'TODO_その人の大学のアドレス@ge.osaka-sandai.ac.jp');
-- ▲ 対応表 ここまで ----------------------------------------------------

do $$
declare
  bad text;
  added integer;
begin
  -- 書き忘れ
  if not exists (select 1 from admin_repoint) then
    raise exception '対応表が空です。values (...) に1行以上書いてください。';
  end if;
  select string_agg(coalesce(old_email, '') || ' → ' || coalesce(new_email, 'null'), ', ') into bad
  from admin_repoint
  where old_email ilike '%TODO%' or new_email ilike '%TODO%';
  if bad is not null then
    raise exception '対応表に TODO が残っています: %', bad;
  end if;

  -- 1つ目:今の管理者の中にあるか
  select string_agg(r.old_email, ', ') into bad
  from admin_repoint r
  where not exists (
    select 1
    from auth.users u
    join public.admin_users a on a.user_id = u.id
    where lower(u.email) = lower(trim(r.old_email))
  );
  if bad is not null then
    raise exception '今の管理者の中にないアドレスがあります(①の email を写してください): %', bad;
  end if;

  -- 2つ目:大学のアドレスか
  select string_agg(r.new_email, ', ') into bad
  from admin_repoint r
  where lower(trim(r.new_email)) !~ '^[^@]+@ge\.osaka-sandai\.ac\.jp$';
  if bad is not null then
    raise exception '大学のアドレス(@ge.osaka-sandai.ac.jp)ではありません: %', bad;
  end if;

  -- 2つ目:審査用のアカウントではないか(表がまだ無いときは確かめない。上の大学のアドレスの確認で Gmail は止まる)
  if to_regclass('public.app_review_accounts') is not null then
    execute $q$
      select string_agg(r.new_email, ', ')
      from admin_repoint r
      join public.app_review_accounts x on lower(x.email) = lower(trim(r.new_email))
    $q$ into bad;
    if bad is not null then
      raise exception '審査用のアカウントには管理者の権限を付けられません: %', bad;
    end if;
  end if;

  -- 2つ目:もう予約サイトに Google でログインしたことがあるか(メールの確認が済んでいるか)
  select string_agg(r.new_email, ', ') into bad
  from admin_repoint r
  where not exists (
      select 1
      from auth.users u
      join auth.identities i on i.user_id = u.id and i.provider = 'google'
      where lower(u.email) = lower(trim(r.new_email))
        and u.email_confirmed_at is not null
    );
  if bad is not null then
    raise exception 'まだ予約サイトに大学の Google アカウントでログインしていない人がいます(1回ログインしてもらってから流してください): %', bad;
  end if;

  -- ② 大学のアカウント(Google でログインしたもの)を管理者に足す
  insert into public.admin_users (user_id)
  select distinct u.id
  from admin_repoint r
  join auth.users u on lower(u.email) = lower(trim(r.new_email))
  where exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'google')
  on conflict (user_id) do nothing;
  get diagnostics added = row_count;

  raise notice '% 人を足しました(前から管理者だった人は数えません)。③で確かめてください。', added;
end
$$;

commit;


-- =====================================================================
-- ③ 足したあとの一覧(読むだけ。①と同じ)
-- =====================================================================
-- 足した人の大学のアドレス(is_university が true)の行が増えていて、前の専用アカウントの行も残っていれば済み。
-- そのあと、足した人に、アプリの中の管理画面に大学の Google アカウントで入れるか確かめてもらう。
select
  a.user_id,
  u.email,
  u.raw_app_meta_data ->> 'provider' as provider,
  lower(coalesce(u.email, '')) ~ '@ge\.osaka-sandai\.ac\.jp$' as is_university,
  a.created_at at time zone 'Asia/Tokyo' as admin_since_jst,
  u.last_sign_in_at at time zone 'Asia/Tokyo' as last_sign_in_at_jst
from public.admin_users a
left join auth.users u on u.id = a.user_id
order by u.email;
