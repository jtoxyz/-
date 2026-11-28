import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

/**
 * 予約サイトのクライアント。学生・スタッフ・管理者のどれも、大学のGoogleアカウントでこれにログインする。
 * 管理者かどうかは、ログインしている人が admin_users にいるかで決まる（src/hooks/useAdminAuth.ts）。
 */
export const supabase = createClient(supabaseUrl, supabaseAnonKey);

/**
 * スマホアプリ（がっけんぽアプリ）の中でGoogleログインするときだけ使うクライアント。
 * Googleはアプリの中の画面でのログインを禁止しているので、ログインはスマホのブラウザで行い、
 * 戻ってきた「コード」をアプリの中でログイン状態に換える（PKCE。src/lib/nativeApp.ts）。
 * ここで得たログイン状態は、学生用クライアント（supabase）に setSession で移す。
 */
export const appOAuthSupabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'pkce',
    storageKey: 'sb-committee-app-oauth',
    detectSessionInUrl: false,
  },
});

/**
 * 前は管理画面だけ別のクライアント（ログイン状態の保存先 sb-committee-admin-auth。メールとパスワードでログイン）を使っていた。
 * 今は管理者も大学のGoogleアカウントで上の supabase にログインするので、古い保存先は使わない。
 * 前の管理者のログイン状態がこの端末に残らないように、開いたときに消しておく。
 */
if (typeof window !== 'undefined') {
  try {
    window.localStorage.removeItem('sb-committee-admin-auth');
  } catch {
    // 保存先が使えないブラウザ（シークレットモードなど）では何もしない
  }
}
