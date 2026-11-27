'use client';

// スマホアプリ(がっけんぽアプリ)でログアウトしたときに、予約サイトからも抜けるためのページ(ログアウトのリレーの途中)。
// がっけんぽ.jp から抜けたあとに開かれる。ここで予約サイトから抜けて、次のサイト(議事録)へ進む。
// 手順は src/lib/appRelay.ts の runAppLogout:
//   1. この端末の通知を、今の人から外す(同じスマホで次にログインした人に、前の人の予約の通知が届かないように)
//   2. 学生用・管理用のクライアントの両方から抜ける(このスマホの分だけ。パソコンなどほかの端末のログインはそのまま)
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { adminSupabase, appOAuthSupabase, supabase } from '@/lib/supabase';
import { appDeviceToken, isNativeApp } from '@/lib/nativeApp';
import { runAppLogout, waitForValue } from '@/lib/appRelay';

let started = false;

export default function AppLogoutPage() {
  const [outsideApp, setOutsideApp] = useState(false);

  useEffect(() => {
    if (started) return;
    started = true;
    (async () => {
      // アプリの外(ふつうのブラウザ)では何もしない(他人が作ったリンクで勝手にログアウトさせられないように)
      const app = isNativeApp() ? await waitForValue(() => window.GakkenpoApp) : null;
      if (!app) {
        started = false;
        setOutsideApp(true);
        return;
      }
      await app.ready;
      const deviceToken = appDeviceToken();
      await runAppLogout({
        app,
        unlinkDevice: async () => {
          if (!deviceToken) return;
          const { data } = await supabase.auth.getSession();
          if (!data.session) return;
          await supabase.rpc('unlink_app_device', { p_token: deviceToken });
        },
        signOuts: [
          () => supabase.auth.signOut({ scope: 'local' }),
          () => adminSupabase.auth.signOut({ scope: 'local' }),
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
          <p style={{ color: 'var(--text-secondary)' }}>予約サイトからログアウトしています...</p>
        </>
      )}
    </div>
  );
}
