# app-push(アプリへの通知)

がっけんぽアプリ(osu-gakkenpo/shic-portal の `mobile/`)に通知を送る Edge Function。中身の説明は `index.ts` の先頭。

## 送るお知らせ

| 種類(`app_push_sent.kind`) | 相手 | いつ |
| --- | --- | --- |
| `new_event` | 新企画の通知をオンにした全端末 | 企画が公開されたとき |
| `reminder_24h` / `reminder_1h` | 予約した本人 | 開始の24時間前・1時間前 |
| `payment_visit_morning` | 支払いがまだの予約をした本人 | 支払いの受付日の朝8:00(日本時間)以降の最初の回。受付がもう始まっていれば送らない |
| `payment_visit_1h` | 同上 | 支払いの受付時間の1時間前 |
| `event_day_morning` | 予約した本人 | 開催日の朝8:00(日本時間)以降の最初の回。開始前だけ |

文面は `dayNotices.ts`(テストは `dayNotices.test.ts`)。送る相手は DB の関数 `app_push_due_day_notices`。

### 管理者へのお知らせ(がっけんぽ.jp で通報が来たとき)

がっけんぽ.jp の Worker(osu-gakkenpo/shic-portal の `worker/app/reports.js`)が、通報を受け取ったときに呼ぶ。
cron とは別の合言葉 `APP_PUSH_ALERT_SECRET` をヘッダー `x-alert-secret` で送る。本文は `{ kind: 'admin_alert', emails, title, body, url }`(`adminAlert.ts`)。
送る端末は、DB の関数 `app_push_devices_for_emails`(マイグレーション `20261206000100`)が、予約サイトにそのメールアドレスでログインしたことのある端末から選ぶ。
新企画・予約のお知らせのオン・オフとは関係なく届く。同じ通報で2回送らないのは、がっけんぽ.jp の側で決めている。

## 動かし始める手順(Firebase の鍵を用意してから)

1. Firebase コンソール → プロジェクトの設定 → サービス アカウント → 「新しい秘密鍵を生成」で JSON をダウンロードする
   (議事録・がっけんぽ.jp のログインと同じ Firebase プロジェクト)
2. Supabase → Edge Functions → Secrets に次の2つを入れる
   - `FCM_SERVICE_ACCOUNT`:ダウンロードした JSON の中身をそのまま
   - `APP_PUSH_CRON_SECRET`:32文字くらいのでたらめな文字列
   - `APP_PUSH_ALERT_SECRET`:別の32文字くらいのでたらめな文字列(管理者へのお知らせ用。がっけんぽ.jp の Worker の秘密の値 `APP_PUSH_ALERT_SECRET` にも同じものを入れる)
3. 同じ合言葉を Vault に入れ、10分おきに呼ぶ(SQL エディタで1回だけ。`pg_net` が必要):

```sql
create extension if not exists pg_net;
select vault.create_secret('<APP_PUSH_CRON_SECRET と同じ文字列>', 'app_push_cron_secret');
select cron.schedule('app-push', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://nbhpsjhqaakaweeywhxa.supabase.co/functions/v1/app-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'app_push_cron_secret')
    ),
    body := '{}'::jsonb
  );
$$);
```

この SQL を本番で実行したら、同じ内容を `supabase/migrations/` に追加すること(AGENTS.md)。
