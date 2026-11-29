# 大学委員会向け 参加型企画予約システム

大阪産業大学の委員会・サークル企画向けの、参加予約・電子チケット発券サイトです。
Cloudflare Pages と Supabase の無料枠で運用しています。

- 本番: https://committee-reservation.pages.dev
- 制作: 電子計算研究部

## 構成

| 層 | 内容 |
|---|---|
| フロント | Next.js 16 + React 19。画面はクライアント側で動作し、Supabase を直接呼び出す |
| ホスティング | Cloudflare Pages（`@cloudflare/next-on-pages`）。`main` への push で自動デプロイ |
| DB・認証 | Supabase（東京リージョン）。予約処理はすべて RPC（DB関数）で実行 |
| 定期処理 | GitHub Actions がSupabaseに週3回アクセスし、無料プランの自動一時停止を防ぐ |

## 主な機能

### 学生向け
- **大学Googleアカウントでログイン**（`s[学籍番号]@ge.osaka-sandai.ac.jp` のみ）。初回のみ氏名を登録します。
  学籍番号とメールアドレスはログインしたアカウントから自動で決まり、手入力はしません。
- 同じ端末なら、次に開いたときもログインしたままです。
- 企画一覧・予約（複数枠の一括予約に対応）・当日券の取得。
- マイチケット（`/my-tickets`）でチケットを表示し、会場で「使用する」を押して使用済みにします。
  使用後のチケットコードは、企画ごとに設定した時間だけ表示されます。
- 支払いQR（`/pay`）の読み取りで支払い済みにします。
- **チケットを探す**（`/tickets/find`）: 大学アカウントでログインして、企画・枠・氏名・学籍番号から本人の代わりにチケットを探して使用できます（使用した人の記録が残ります）。
- キャンセルされた予約（支払期限切れなど）は「自分の予約」の下に理由付きで30日間表示されます。
- スマホのホーム画面に追加すると、アプリのように起動できます。

### スタッフ向け（`/staff`）— 自治会など
- 管理画面には入れない限定権限です。管理者が「スタッフ管理」（`/admin/staff`）で大学Googleアカウントのメールアドレスと担当企画を登録します。
- スタッフは大学Googleアカウントでログインし、担当企画についてだけ次の機能を使えます。
  - 動的支払いQR（端末ごとの一回限りQR）
  - 1日支払いQR（その日の固定QR。印刷済みのQRを無効にしないよう、既にあればそれを表示。作り直しも可）
  - 受付状況（枠ごとの予約数・受付済み・受付待ち・支払い済み・未払い・残り枠。30秒ごとに自動更新）
  - 支払い受付の来室予定（受付枠ごとの未払い・支払い済みの人数）
- 企画の作成・編集・削除や、予約者の氏名などの個人情報は見られません。

### 管理者向け（`/admin`）
- 企画の作成・編集・複製・削除、開催枠と定員、受付日時、当日券、公開設定。
- 予約者一覧・Excel出力・事前登録・バックアップと復元。
- 支払い設定・支払い管理・動的支払いQR（読み取られた瞬間に次のQRへ切り替え）・1日支払いQR。
- スタッフ管理（自治会などに、担当企画の支払いQRと受付状況だけを使わせる）。
- 利用者管理・学籍番号（学科コード）設定・ブラックリスト。

## セキュリティの設計

- 学生が `reservations` テーブルから読めるのは自分の予約だけです。予約はすべて RPC（`create_my_*`）経由で行い、DB側で
  公開状態・受付時間・重複予約・定員などを検証します。旧RPC（`create_reservation` など）は API から直接は呼べません。
- ブラックリストに登録された利用者のチケットは、表示・使用できません。
- 予約の登録時には、DBのトリガーがログイン中の大学アカウントを確認します。
- 管理者用 RPC は未ログインの利用者が実行できず、関数の中でも `admin_users` を確認します。
- 詳しい開発ルールは [AGENTS.md](AGENTS.md) を参照してください。

## ローカル開発

```bash
npm install
npm run dev
```

`.env.local` に次の値を設定します（[.env.example](.env.example) 参照）。

```env
NEXT_PUBLIC_SUPABASE_URL=https://xxxxxxxxxxxxxxxxxxxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS=ge.osaka-sandai.ac.jp,osaka-sandai.ac.jp
NEXT_PUBLIC_STUDENT_EMAIL_DOMAIN=ge.osaka-sandai.ac.jp
```

Googleログインをローカルで試すには、Supabase の Authentication → URL Configuration の
Redirect URLs に `http://localhost:3000/**` を追加してください。

## データベース

- スキーマは `supabase/migrations/` のファイルをファイル名順に適用すると再現できます。
  `supabase/` 直下の古いSQLは履歴用なので、個別に実行しないでください（[supabase/README.md](supabase/README.md)）。
- 本番DBを変更したときは、同じ内容のマイグレーションを必ず `supabase/migrations/` に追加します。

### 管理者アカウントの追加
ウェブ版の管理画面は、今までどおりメールとパスワードでログインします（2026-11-30 あいきさんの決定）。
1. Supabase の Authentication → Users でユーザーを作成します（メールとパスワード）。
2. SQL Editor で権限を付与します。
   ```sql
   insert into admin_users (user_id) values ('作成したユーザーのUUID');
   ```
3. `/admin/login` からメールとパスワードでログインします。

がっけんぽアプリの中の管理画面は、大学のGoogleアカウント（`@ge.osaka-sandai.ac.jp`）でログインします。
アプリでも管理したい人は、その人の大学のGoogleアカウントも admin_users に**足して**ください（パスワードのアカウントは消しません）。
1. その人に、大学のGoogleアカウントで予約サイトに1回ログインしてもらいます。
2. SQL Editor で権限を付与します。
   ```sql
   insert into admin_users (user_id)
   select id from auth.users where lower(email) = lower('s00x000@ge.osaka-sandai.ac.jp');
   ```
   まとめて足すときは [supabase/manual/2026-11-28-repoint-admin-users.sql](supabase/manual/2026-11-28-repoint-admin-users.sql) を使います（ファイルの中の順番どおりに手で流す）。

アプリの審査用のアカウント（Gmail）には管理者の権限を付けないでください。

## デプロイ

`main` に push すると Cloudflare Pages が自動でビルド・デプロイします。
Pull Request では GitHub Actions がビルドし、圧縮後の Worker サイズが 3 MiB 未満かを確認します。

Cloudflare Pages の環境変数には `NEXT_PUBLIC_` で始まる4つの値を設定します。

## GitHub Actions

| ワークフロー | 内容 |
|---|---|
| `supabase-keepalive.yml` | 月・水・金に Supabase へアクセスし、7日間の無通信による一時停止を防ぐ。Secrets に `SUPABASE_URL` と `SUPABASE_ANON_KEY` が必要 |
| `student-account-check.yml` | Pull Request 時に型チェック・lint・Pages 用ビルド・Worker サイズを確認 |

## 本番前チェックリスト

- [ ] Supabase が一時停止していない（キープアライブの実行履歴が成功している）
- [ ] 企画が「一般公開」になっていて、受付日時が日本時間で正しい
- [ ] 定員・開催枠・当日券の設定が正しい
- [ ] 大学Googleアカウントでログインし、予約 → マイチケット表示 → 使用 まで通る
- [ ] 同じ企画を二重に予約しようとするとエラーになる
- [ ] 定員に達した枠は予約できない
- [ ] 使用済みチケットは、再読み込みしても使用済みのまま
- [ ] 支払いが必要な企画では、支払いQRの読み取りで支払い済みになる
- [ ] 未ログインで `/admin/events` を開くと `/admin/login` に移る
- [ ] 予約者一覧の Excel 出力が文字化けしない
- [ ] スタッフとして登録した大学アカウントで `/staff` を開くと、担当企画だけが表示され、支払いQRと受付状況が使える

## 既知の制約

- iPhone の Safari では、サイトを7日以上開かないとログイン情報が消え、再ログインが必要になることがあります。
- LINE などのアプリ内ブラウザで開くと、普段のブラウザとはログイン状態が共有されません。
