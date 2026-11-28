// スマホアプリ(がっけんぽアプリ)の中で、予約サイトのログインだけが切れていたときに、裏でつなぎ直す手順(画面は持たない)。
//
// アプリ(ネイティブ)はログインしたままなのに、この画面のログイン(Supabase)が消えていることがある
// (端末の保存した情報が消えた・期限が切れた など)。そのときは、ログインの画面へ移る前に、
// がっけんぽ.jp の app-shell.js の GakkenpoApp.reconnect に任せる。アプリのログインでリレーし直して、今のページに戻ってくる。
// 何度も繰り返さない仕組み(sessionStorage の印)・準備前(supportsNativeLogin が false)の判断は app-shell.js がする。
//
// 画面(src/components/StudentAuthGate.tsx)は本物の部品を渡すだけ。テストは偽物を渡す(appReconnect.test.ts)。
import { waitForValue, type GakkenpoAppApi, type ReconnectResult } from './appRelay.ts';

export type AppReconnectDeps = {
  /** アプリの中で開いているか(isNativeApp) */
  inApp: boolean;
  /** window.GakkenpoApp(app-shell.js は、ページの部品より後に読み込まれることがある) */
  getApp(): Pick<GakkenpoAppApi, 'supportsNativeLogin' | 'reconnect'> | null | undefined;
  /** この画面にログインしているか(supabase.auth.getSession にセッションがあるか) */
  isLoggedIn(): Promise<boolean>;
  /** window.GakkenpoApp ができるまで待つ長さ(ミリ秒)。来なければ、いつものログインの画面へ */
  waitMs?: number;
};

const RESULTS: ReadonlySet<string> = new Set(['ok', 'skipped', 'login']);

/**
 * 'login'   … つなぎ直しを始めた。このあとアプリが別のページへ移るので、画面は「確認しています」のまま待つ
 * 'ok'      … 確かめたらログインしていた。もう一度確認し直す
 * 'skipped' … つなぎ直さなかった(ブラウザ・準備前・アプリも未ログイン・少し前に試した など)。いつものログインの画面へ
 */
export async function tryAppReconnect(deps: AppReconnectDeps): Promise<ReconnectResult> {
  if (!deps.inApp) return 'skipped';
  const app = await waitForValue(deps.getApp, deps.waitMs ?? 3000);
  if (!app || typeof app.reconnect !== 'function') return 'skipped';
  try {
    if (!app.supportsNativeLogin()) return 'skipped';
    const result = await app.reconnect(deps.isLoggedIn);
    return RESULTS.has(result) ? result : 'skipped';
  } catch {
    return 'skipped';
  }
}
