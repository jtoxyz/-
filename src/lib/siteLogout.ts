// 予約サイトの画面にある「ログアウト」のボタン(右上のメニュー・初回登録・管理画面)でする手順。
//
// アプリ(がっけんぽアプリ)の中で、アプリの Google ログインが使えるとき:
//   アプリ・がっけんぽ.jp・予約・議事録の全部から抜ける(GakkenpoApp.logout)。
//   予約サイトの分は、ログアウトのリレーの途中の /app-logout で、この端末の通知を外してから抜ける
//   (同じスマホで次にログインした人に、前の人の予約の通知が届かないように)。
// それ以外(ふつうのブラウザ・古い版のアプリ):今までどおり、この画面のログインだけ抜ける。
//
// 画面は本物の部品を渡すだけ。テストは偽物を渡す(siteLogout.test.ts)。
import type { GakkenpoAppApi } from './appRelay';

export type SiteLogoutDeps = {
  /** アプリの中で開いているか(isNativeApp) */
  inApp: boolean;
  /** window.GakkenpoApp。アプリの外では無い */
  app: Pick<GakkenpoAppApi, 'supportsNativeLogin' | 'logout'> | null | undefined;
  /** 全部から抜けたあとに開くアドレス(このサイトの中の、http から始まるアドレス) */
  returnUrl: string;
  /** この画面のログインだけ抜ける(supabase.auth.signOut({ scope: 'local' })) */
  signOutLocal(): Promise<unknown>;
};

/**
 * 'app'   … アプリに任せた。このあとアプリが別のページへ移るので、画面はそのまま待つ
 * 'local' … この画面のログインだけ抜けた。画面は今までどおり次の動き(ログイン画面へなど)をする
 */
export type SiteLogoutResult = 'app' | 'local';

export async function logOutOfSite(deps: SiteLogoutDeps): Promise<SiteLogoutResult> {
  let useApp = false;
  try {
    useApp = Boolean(deps.inApp && deps.app?.supportsNativeLogin());
  } catch {
    useApp = false;
  }

  if (useApp && deps.app) {
    try {
      await deps.app.logout(deps.returnUrl);
      // ここで画面のログインを消さない。消すと、リレーの /app-logout で通知を外せなくなる(外すにはログインが要る)
      return 'app';
    } catch {
      // アプリのログアウトを始められなかったときは、せめてこの画面のログインだけは抜ける
    }
  }

  await deps.signOutLocal();
  return 'local';
}
