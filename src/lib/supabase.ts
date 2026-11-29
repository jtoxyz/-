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
