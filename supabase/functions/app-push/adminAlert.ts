// がっけんぽ.jp(osu-gakkenpo/shic-portal)から頼まれて、管理者のスマホに送るお知らせ(通報が来たとき)。
//
// がっけんぽ.jp の Worker が、通報を受け取ったら app-push を呼ぶ(worker/app/reports.js)。
//   POST /functions/v1/app-push
//   ヘッダー x-alert-secret: APP_PUSH_ALERT_SECRET と同じ合言葉(16文字以上)
//   本文 { kind: 'admin_alert', emails: [管理者のメールアドレス], title, body, url }
// 端末は、予約サイトにその人のメールアドレスのアカウントでログインしたことのある端末(app_push_devices.user_id → auth.users.email)。
// アプリで1回ログインすれば予約サイトにもログインするので、大学の Google でアプリに入った管理者の端末に届く。
// 個人情報(だれが通報したか・通報された文章)は通知に入れない。がっけんぽ.jp が決めた短い文だけ。
// ここは文面を作らない(がっけんぽ.jp が作る)。ここでは、送ってよい形かだけを確かめる。

export const ADMIN_ALERT_KIND = 'admin_alert';
// 開いてよいページ(がっけんぽ.jp と www 付き)。ほかのサイトに飛ばす通知は送らない
const ALLOWED_ORIGINS = ['https://xn--v8jk7cufve.jp', 'https://www.xn--v8jk7cufve.jp'];
const MAX_EMAILS = 50;
const MAX_TITLE = 60;
const MAX_BODY = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AdminAlert = { emails: string[]; title: string; body: string; url: string };

/** 本文を確かめて、送ってよい形に直す。おかしいときは理由の文字列を返す */
export function parseAdminAlert(input: unknown): AdminAlert | string {
  if (!input || typeof input !== 'object') return '本文がありません';
  const raw = input as Record<string, unknown>;
  if (raw.kind !== ADMIN_ALERT_KIND) return 'kind が admin_alert ではありません';
  if (!Array.isArray(raw.emails)) return 'emails がありません';
  const emails = [...new Set(raw.emails
    .filter((e): e is string => typeof e === 'string')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => EMAIL.test(e)))];
  if (!emails.length) return '送る相手のメールアドレスがありません';
  if (emails.length > MAX_EMAILS) return `送る相手は${MAX_EMAILS}人までです`;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const body = typeof raw.body === 'string' ? raw.body.trim() : '';
  if (!title || !body) return 'title と body が要ります';
  if (title.length > MAX_TITLE || body.length > MAX_BODY) return 'title・body が長すぎます';
  let url: URL;
  try { url = new URL(typeof raw.url === 'string' ? raw.url : ''); } catch { return 'url が正しくありません'; }
  if (!ALLOWED_ORIGINS.includes(url.origin)) return 'url はがっけんぽ.jp のページだけです';
  return { emails, title, body, url: url.toString() };
}
