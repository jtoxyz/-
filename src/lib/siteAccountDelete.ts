// 予約サイトの画面(右上のメニュー)の「アカウントを削除」でする手順。
//
// アプリ(がっけんぽアプリ)の中で GakkenpoApp.deleteAccount があるとき:
//   がっけんぽ.jp・予約・議事録(とアプリの Firebase)のアカウントをまとめて消す(GakkenpoApp.deleteAccount)。
//   予約サイトの分は、削除のリレーの途中の /app-delete-account で消す。
// それ以外(ふつうのブラウザ・古い版のアプリ):予約サイトのアカウントだけを消して(delete_my_account)、ログインを抜ける。
//
// 確認(「削除」と入力してもらう)は画面でする。ここは確認が済んだあとの手順だけ。
// 画面は本物の部品を渡すだけ。テストは偽物を渡す(siteAccountDelete.test.ts)。
import type { GakkenpoAppApi } from './appRelay';

/** delete_my_account が管理者に返すことば(supabase/migrations/20261128000400_delete_my_account.sql と同じ) */
export const ADMIN_DELETE_MESSAGE = '管理者のアカウントは、ここからは削除できません。';

const GENERIC_ERROR = 'アカウントを削除できませんでした。時間をおいて、もう一度お試しください。';

/**
 * アプリの審査用のアカウント(パスワードのログイン)は、予約サイトのメニューからは消せない(パスワードの欄が無いため)。
 * アプリのシェル(がっけんぽ.jp の app-shell.js)が、何も消さずに、この code の Error で
 * 「がっけんぽ.jp の設定から消してください」と案内するので、その文言はそのまま出す
 */
export const REVIEW_PASSWORD_REQUIRED_CODE = 'review_password_required';

export type SiteAccountDeleteDeps = {
  /** アプリの中で開いているか(isNativeApp) */
  inApp: boolean;
  /** window.GakkenpoApp。アプリの外では無い */
  app: Pick<GakkenpoAppApi, 'deleteAccount'> | null | undefined;
  /** 全部消したあとに開くアドレス(予約サイトのトップ) */
  returnUrl: string;
  /** rpc('delete_my_account') */
  deleteAccount(): Promise<{ error: { message?: string } | null }>;
  /** この画面のログインだけ抜ける(supabase.auth.signOut({ scope: 'local' })) */
  signOutLocal(): Promise<unknown>;
};

/**
 * app     … アプリに任せた。このあとアプリが別のページへ移るので、画面はそのまま待つ
 * deleted … 予約サイトのアカウントを消して、ログインも抜けた。画面はトップへ移る
 * error   … 消せなかった。message を画面に出す(ログインはそのまま)
 */
export type SiteAccountDeleteResult = { kind: 'app' } | { kind: 'deleted' } | { kind: 'error'; message: string };

export async function deleteSiteAccount(deps: SiteAccountDeleteDeps): Promise<SiteAccountDeleteResult> {
  const appDelete = deps.inApp && typeof deps.app?.deleteAccount === 'function' ? deps.app : null;
  if (appDelete?.deleteAccount) {
    try {
      await appDelete.deleteAccount(deps.returnUrl);
      return { kind: 'app' };
    } catch (error) {
      // 予約サイトの分だけ消すと、がっけんぽ.jp などが残ったままになるので、ここで止めて知らせる
      const e = error as { code?: unknown; message?: unknown } | null;
      if (e && e.code === REVIEW_PASSWORD_REQUIRED_CODE && typeof e.message === 'string' && e.message) {
        return { kind: 'error', message: e.message };
      }
      return { kind: 'error', message: GENERIC_ERROR };
    }
  }

  try {
    const { error } = await deps.deleteAccount();
    if (error) {
      return { kind: 'error', message: error.message === ADMIN_DELETE_MESSAGE ? ADMIN_DELETE_MESSAGE : GENERIC_ERROR };
    }
  } catch {
    return { kind: 'error', message: GENERIC_ERROR };
  }

  // アカウントはもう消えているので、抜けるのに失敗しても(サーバーに断られても)消せたことにする
  await deps.signOutLocal().catch(() => undefined);
  return { kind: 'deleted' };
}
