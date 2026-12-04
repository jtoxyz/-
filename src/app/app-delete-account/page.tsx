'use client';

// スマホアプリ(がっけんぽアプリ)で「アカウントを削除」をしたときに、予約サイトのアカウントも消すためのページ
// (アカウントの削除のリレーの途中)。がっけんぽ.jp のアカウントを消したあとに開かれる。
// ここで予約サイトのアカウントを消して(delete_my_account。# の Google の ID トークンのアカウントに入り直してから)、予約サイトから抜けて、次のサイト(議事録)へ進む。
// 手順は src/lib/appRelay.ts の runAppDeleteAccount。
// アプリの外(ふつうのブラウザ)では何もしない(他人が作ったリンクで勝手に消されないように)。
// アプリの中でも、「#」の合言葉が この端末の Cookie と合わなければ何も消さない(relayFail で「終わらなかった」として戻る)。
// 通知の端末(app_push_devices)は、delete_my_account の中で消す。
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { appOAuthSupabase, supabase } from '@/lib/supabase';
import { isNativeApp } from '@/lib/nativeApp';
import { runAppDeleteAccount, waitForValue } from '@/lib/appRelay';

// 開発中の React は useEffect を2回動かすので、2回消しにいかないようにする
let started = false;

export default function AppDeleteAccountPage() {
  const [outsideApp, setOutsideApp] = useState(false);

  useEffect(() => {
    if (started) return;
    started = true;
    (async () => {
      const app = isNativeApp() ? await waitForValue(() => window.GakkenpoApp) : null;
      if (!app) {
        started = false;
        setOutsideApp(true);
        return;
      }
      await runAppDeleteAccount({
        relay: window.GakkenpoRelay ?? null,
        app,
        ready: app.ready,
        hash: window.location.hash,
        cookie: document.cookie,
        hasSession: async () => {
          const { data, error } = await supabase.auth.getSession();
          if (error) throw error;
          return Boolean(data.session);
        },
        signInWithIdToken: (token) => supabase.auth.signInWithIdToken({ provider: 'google', token }),
        // 審査用のアカウント(# に rv=1):がっけんぽ.jp が予約サイトにパスワードでログインしてできたトークンで入る
        setSession: (accessToken, refreshToken) => supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }),
        deleteAccount: async () => {
          const { error } = await supabase.rpc('delete_my_account');
          return { error };
        },
        signOuts: [
          () => supabase.auth.signOut({ scope: 'local' }),
          () => appOAuthSupabase.auth.signOut({ scope: 'local' }),
        ],
      });
    })();
  }, []);

  return (
    <div className="glass-card" style={{ maxWidth: 480, margin: '36px auto', padding: 28, textAlign: 'center' }} role="status">
      {outsideApp ? (
        <>
          <p style={{ color: 'var(--text-secondary)', lineHeight: 1.7, marginBottom: 20 }}>
            このページは「がっけんぽ」アプリの中で使うページです。
          </p>
          <Link className="btn btn-primary" href="/" style={{ width: '100%' }}>予約サイトのトップへ</Link>
        </>
      ) : (
        <>
          <div className="loading-spinner" style={{ margin: '0 auto 16px' }} />
          <p style={{ color: 'var(--text-secondary)' }}>予約サイトのアカウントを削除しています...</p>
        </>
      )}
    </div>
  );
}
