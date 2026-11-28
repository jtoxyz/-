-- =====================================================================
-- 管理者を「大学の Google アカウント」に付け替える SQL(切り替えの日に、手で1回だけ流す)
-- =====================================================================
--
-- これは何か
--   前は、管理者はメールとパスワードの専用のアカウントで /admin/login に入っていた。
--   これからは、管理者も学生と同じ「大学の Google アカウント(@ge.osaka-sandai.ac.jp)」で入る。
--   管理者かどうかは admin_users という表に、その人のアカウントの番号(user_id)があるかで決まる。
--   なので、切り替えの日に admin_users の中身を「今の専用アカウント」から「その人の大学のアカウント」に付け替える。
--
-- これは migrations(supabase/migrations/)には入れない
--   人によって中身(誰をどのアドレスに付け替えるか)が違うので、毎回の作り直しで流すものではないため。
--
-- 流す順番(必ずこの順に、1つずつ)
--   ① いまの管理者の一覧を見る(読むだけ。何も変わらない)
--   準備:付け替えたい人に、大学の Google アカウントで予約サイトに1回ログインしてもらう
--         (ログインするまで、その人のアカウントの番号ができないため。②は、まだのアドレスがあると止まる)
--   ②③ ①の結果を見て「今の管理者 → その人の大学のアドレス」の対応表を書いてから流す
--   ④ もう一度一覧を見て、合っているか確かめる(読むだけ)
--
-- 流す場所
--   Supabase のダッシュボード → SQL Editor。①・②③・④は、それぞれ別に選んで「Run」する。
--   本番で流すのは、あいきさんが決めてから。
--
-- 変えないもの
--   - admin_action_logs(管理者の操作の記録)・各表の created_by などは書き換えない
--     (前の操作は、前の専用アカウントがしたものとして残す)。
--   - 前の専用アカウント自体(auth.users)は消さない(上の記録が指しているため)。admin_users から外すだけ。
--   - アプリの審査用のアカウント(Gmail)には、管理者の権限を付けない(②で止まる)。


-- =====================================================================
-- ① いまの管理者の一覧(読むだけ)
-- =====================================================================
-- 出てくる列:
--   user_id        … アカウントの番号
--   email          … そのアカウントのメールアドレス
--   provider       … ログインの方法(email = メールとパスワード、google = Google)
--   is_university  … 大学のアカウントか(true なら、もう付け替えなくてよい)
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
-- ②③ 付け替え(①の結果を見てから、対応表を書いて流す)
-- =====================================================================
-- 書くところは「対応表」の values (...) だけ。1行に1人。
--   1つ目:今の管理者のメールアドレス(①の email をそのまま写す)
--   2つ目:その人の大学のアドレス(s○○○○○○@ge.osaka-sandai.ac.jp)
--          権限を外すだけで、付け替え先がない人は null と書く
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
  new_email text
) on commit drop;

-- ▼ 対応表(ここだけ書き換える)--------------------------------------
insert into admin_repoint (old_email, new_email) values
  ('TODO_今の管理者のメールアドレス', 'TODO_その人の大学のアドレス@ge.osaka-sandai.ac.jp');
-- ▲ 対応表 ここまで ----------------------------------------------------

do $$
declare
  bad text;
  remaining integer;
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
  where r.new_email is not null
    and lower(trim(r.new_email)) !~ '^[^@]+@ge\.osaka-sandai\.ac\.jp$';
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
  where r.new_email is not null
    and not exists (
      select 1
      from auth.users u
      join auth.identities i on i.user_id = u.id and i.provider = 'google'
      where lower(u.email) = lower(trim(r.new_email))
        and u.email_confirmed_at is not null
    );
  if bad is not null then
    raise exception 'まだ予約サイトに大学の Google アカウントでログインしていない人がいます(1回ログインしてもらってから流してください): %', bad;
  end if;

  -- ② 大学のアカウントを管理者に足す
  insert into public.admin_users (user_id)
  select distinct u.id
  from admin_repoint r
  join auth.users u on lower(u.email) = lower(trim(r.new_email))
  where r.new_email is not null
  on conflict (user_id) do nothing;

  -- ③ 前の専用アカウントを管理者から外す(付け替え先と同じアカウントなら外さない)
  delete from public.admin_users a
  using auth.users u, admin_repoint r
  where a.user_id = u.id
    and lower(u.email) = lower(trim(r.old_email))
    and lower(u.email) not in (
      select lower(trim(x.new_email)) from admin_repoint x where x.new_email is not null
    );

  -- 管理者が1人もいなくなるなら、全部取り消す(だれも管理画面に入れなくなるため)
  select count(*) into remaining from public.admin_users;
  if remaining = 0 then
    raise exception 'このまま進めると管理者が1人もいなくなります。取り消しました。';
  end if;

  raise notice '付け替えました。今の管理者は % 人です。④で確かめてください。', remaining;
end
$$;

commit;


-- =====================================================================
-- ④ 付け替えたあとの一覧(読むだけ。①と同じ)
-- =====================================================================
-- 全員の is_university が true で、provider が google になっていれば済み。
-- そのあと、付け替えた人に /admin/login から大学の Google アカウントで入れるか確かめてもらう。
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
