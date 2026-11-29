import { createClient } from '@supabase/supabase-js';
import { isNativeApp } from '@/lib/nativeApp';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

/**
 * 予約サイトのクライアント。学生・スタッフは大学のGoogleアカウントでこれにログインする。
 * アプリの中では管理者もこれ(下の adminSupabase と同じもの)。
 */
export const supabase = createClient(supabaseUrl, supabaseAnonKey);

/**
 * 前の版のアプリは、Googleログインをスマホのブラウザで行い、その途中のログイン状態を別の保存先
 * （sb-committee-app-oauth）に置いていた。新しいアプリはアプリ自身がログインするので使わない。
 * 古いログイン状態が端末に残らないように、開いたときに消しておく。
 */
if (typeof window !== 'undefined') {
  try {
    window.localStorage.removeItem('sb-committee-app-oauth');
  } catch {
    // 保存先が使えないブラウザ（シークレットモードなど）では何もしない
  }
}

/**
 * 管理画面のクライアント。
 *   ウェブ(ふつうのブラウザ):今までどおり、学生用とは別の保存先(sb-committee-admin-auth)に、メールとパスワードでログインする。
 *     同じブラウザで管理者アカウントと大学アカウントに同時にログインできる。
 *     学生のGoogleログインの戻りURLは学生用クライアントだけが読む(detectSessionInUrl: false)。
 *   がっけんぽアプリの中:学生用と同じ supabase(管理者も大学のGoogleアカウントで、アプリの1回のログインで入る)。
 * ウェブ版のログインは今のまま(2026-11-30 あいきさんの決定)。
 */
export const adminSupabase = isNativeApp()
  ? supabase
  : createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      storageKey: 'sb-committee-admin-auth',
      detectSessionInUrl: false,
    },
  });
