// 大学のGoogleアカウントでログインを始める手順(学生のログイン画面 /login と、管理者のログイン画面 /admin/login で同じ)。
// 終わったら、このサイトの nextPath に戻ってくる。
//
//   1. アプリの中で、アプリのGoogleログインが使えるとき:アプリが1回ログインして、がっけんぽ.jp・予約・議事録の3つに入る
//      (予約サイトの分は /app-login。GakkenpoApp.login)
//   2. アプリのGoogleログインが使えない古いアプリ:アプリの更新をお願いする
//      (Googleがアプリの中の画面でのログインを禁止しているため。前はスマホのブラウザでログインして戻る遠回りをしていたが、
//       新しいアプリが行き渡ったので外した)
//   3. ふつうのブラウザ:そのままGoogleのログイン画面へ移る
//
// hd(大学のドメイン)は、Googleの画面で大学のアカウントを選びやすくするだけ。
// 大学のアカウントかどうか・管理者かどうかは、DB と admin_users が決める。
import { supabase } from '@/lib/supabase';
import { isNativeApp } from '@/lib/nativeApp';
import { STUDENT_EMAIL_DOMAIN } from '@/lib/config';

export type GoogleLoginStart =
  /** ログインの画面を閉じたときなど、このページに残った。ボタンを押せる状態に戻す */
  | { kind: 'stayed' }
  /** 始められなかった。理由を見せる */
  | { kind: 'error'; message: string }
  /** ログインの画面へ移っている。戻ってこなかったときのために、retryAfterMs たったらボタンを押せる状態に戻す */
  | { kind: 'leaving'; retryAfterMs?: number };

const START_ERROR = 'Googleログインを開始できませんでした。';
export const UPDATE_APP = 'アプリを新しい版に更新してから、もう一度お試しください。';

export async function startUniversityGoogleLogin(nextPath: string): Promise<GoogleLoginStart> {
  const shell = isNativeApp() ? window.GakkenpoApp : undefined;
  if (shell?.supportsNativeLogin()) {
    try {
      await shell.login(new URL(nextPath, window.location.origin).href);
    } catch {
      return { kind: 'error', message: START_ERROR };
    }
    return { kind: 'stayed' };
  }

  if (isNativeApp()) return { kind: 'error', message: UPDATE_APP };

  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${window.location.origin}${nextPath}`,
      scopes: 'openid email profile',
      queryParams: { hd: STUDENT_EMAIL_DOMAIN, prompt: 'select_account' },
    },
  });
  if (error) return { kind: 'error', message: error.message || START_ERROR };
  return { kind: 'leaving' };
}
