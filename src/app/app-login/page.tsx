'use client';

// スマホアプリ(がっけんぽアプリ)で1回ログインしたときに、予約サイトにも入るためのページ(ログインのリレーの途中)。
// がっけんぽ.jp が、Google のログインの証明(ID トークン)を「#」のあとに入れて、ここを開く。
// ここで予約サイトにログインして、次のサイト(議事録)へ進む。手順は src/lib/appRelay.ts の runAppLogin。
// アプリの審査用のアカウント(# に rv=1)は、Google の証明の代わりに予約サイトのセッションのトークンが届くので、setSession で入る
// (審査用のリレーは議事録を通らず、ここから元のページへ戻る)。
// 初めての人(まだ初回アカウント登録をしていない人)は、リレーが終わってから予約のタブを開いたときに、
// いつもどおり /account/setup に案内される。
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { isNativeApp } from '@/lib/nativeApp';
import { runAppLogin, waitForValue } from '@/lib/appRelay';

// 開発中の React は useEffect を2回動かすので、2回ログインしないようにする
let started = false;

export default function AppLoginPage() {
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
      await app.ready;
      await runAppLogin({
        relay: window.GakkenpoRelay ?? null,
        app,
        hash: window.location.hash,
        cookie: document.cookie,
        signInWithIdToken: (token) => supabase.auth.signInWithIdToken({ provider: 'google', token }),
        // 審査用のアカウント(# に rv=1):がっけんぽ.jp が予約サイトにパスワードでログインしてできたトークンで入る
        setSession: (accessToken, refreshToken) => supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }),
        replace: (url) => window.location.replace(url),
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
          <p style={{ color: 'var(--text-secondary)' }}>予約サイトにログインしています...</p>
        </>
      )}
    </div>
  );
}
