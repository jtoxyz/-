'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { Session } from '@supabase/supabase-js';
import { Ban, TriangleAlert } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { isNativeApp } from '@/lib/nativeApp';
import { tryAppReconnect } from '@/lib/appReconnect';
import { logOutOfSite } from '@/lib/siteLogout';
import { type AccessStatus, fetchMyAccessStatus } from '@/lib/accessStatus';
import { AccessStatusContext } from '@/components/AccessStatusContext';

function isExcludedPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    // アプリのGoogleログインの戻り先（ログインの途中なので確認しない。src/app/auth/）
    pathname.startsWith('/auth/') ||
    // アプリの1回のログイン・ログアウト・アカウント削除のリレーの途中（src/app/app-login・app-logout・app-delete-account）
    pathname === '/app-login' ||
    pathname === '/app-logout' ||
    pathname === '/app-delete-account' ||
    pathname === '/account/setup' ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/qr-maker') ||
    // スタッフ画面は自分でログインとスタッフ登録を確認する（初回の氏名登録は不要）
    pathname.startsWith('/staff') ||
    // 支払いQRはログイン前に読み取り済みにする必要があるため、ログインは /pay 側で行う
    pathname.startsWith('/pay')
  );
}

function currentPath(pathname: string): string {
  if (typeof window === 'undefined') return pathname;
  return `${pathname}${window.location.search}`;
}

function loginPath(pathname: string, reason?: string): string {
  const params = new URLSearchParams();
  params.set('next', currentPath(pathname));
  if (reason) params.set('reason', reason);
  return `/login?${params.toString()}`;
}

// 初回登録まで確認できた利用者。ページを移るたびにプロフィールを読み直さないよう覚えておく
let verifiedUserId: string | null = null;
// 確認済みの利用状態（ページを移るたびに待たせないよう覚えておき、裏で読み直す）
let cachedAccess: { userId: string; status: AccessStatus | null } | null = null;

type GateState = 'checking' | 'ready' | 'blocked' | 'error';

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString('ja-JP', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Tokyo',
  });
}

export default function StudentAuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const excluded = isExcludedPath(pathname);
  const [state, setState] = useState<GateState>('checking');
  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<AccessStatus | null>(null);

  useEffect(() => {
    if (excluded) return;
    let active = true;

    const checkAccount = async (session: Session | null) => {
      if (!active) return;

      if (!session?.user) {
        verifiedUserId = null;
        cachedAccess = null;
        setState('checking');
        // アプリの中で、アプリはログインしたままなら、ログインの画面へ移る前に裏でつなぎ直す(src/lib/appReconnect.ts)。
        // ふつうのブラウザ・アプリのログインの準備前・少し前に試したときは、今までどおりログインの画面へ
        if (isNativeApp()) {
          const result = await tryAppReconnect({
            inApp: true,
            getApp: () => window.GakkenpoApp,
            isLoggedIn: async () => Boolean((await supabase.auth.getSession()).data.session),
          });
          if (!active) return;
          // つなぎ直しを始めた:アプリが別のページへ移るので、「確認しています」のまま待つ
          if (result === 'login') return;
          if (result === 'ok') {
            const { data } = await supabase.auth.getSession();
            if (!active) return;
            if (data.session) {
              void checkAccount(data.session);
              return;
            }
          }
        }
        router.replace(loginPath(pathname));
        return;
      }

      // 大学のアカウントかどうかは、ここではメールの形で決めない（DB が決める）。
      // 初回アカウント登録（create_my_profile）は、大学のアカウントか、アプリの審査用のアカウント（app_review_accounts）だけを通す。
      // 登録が済んでいる人（user_profiles がある人）は、DB で確かめ済み。まだの人は /account/setup で DB の結果を見せる。

      // ブラックリストの人は、どのページを開いても中に入れない
      const applyAccess = (status: AccessStatus | null) => {
        if (!active) return;
        cachedAccess = { userId: session.user.id, status };
        setAccess(status);
        setState(status?.level === 'blacklisted' ? 'blocked' : 'ready');
      };

      if (verifiedUserId === session.user.id) {
        if (cachedAccess?.userId === session.user.id) {
          applyAccess(cachedAccess.status);
          // 管理者が登録・解除したときのために裏で読み直す
          // 読めなかったとき（null）は前の状態のままにする（停止中の人が通信エラーで入れないように）
          void fetchMyAccessStatus().then((status) => {
            if (status) applyAccess(status);
          });
        } else {
          applyAccess(await fetchMyAccessStatus());
        }
        return;
      }

      const { data: profile, error } = await supabase
        .from('user_profiles')
        .select('user_id')
        .eq('user_id', session.user.id)
        .maybeSingle();

      if (!active) return;

      if (error) {
        console.error('Profile check failed:', error);
        setState('error');
        return;
      }

      if (!profile) {
        const params = new URLSearchParams();
        params.set('next', currentPath(pathname));
        setState('checking');
        router.replace(`/account/setup?${params.toString()}`);
        return;
      }

      verifiedUserId = session.user.id;
      applyAccess(await fetchMyAccessStatus());
    };

    void supabase.auth.getSession().then(({ data }) => checkAccount(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      // トークンの更新（TOKEN_REFRESHED）や初回通知（INITIAL_SESSION）では確認し直さない
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        void checkAccount(session);
      }
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [excluded, pathname, router, attempt]);

  if (excluded) return <>{children}</>;

  if (state === 'ready') {
    return <AccessStatusContext.Provider value={access}>{children}</AccessStatusContext.Provider>;
  }

  if (state === 'blocked') {
    return (
      <div className="glass-card" style={{ maxWidth: 560, margin: '40px auto', padding: 28 }} role="alert">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--color-danger)', marginBottom: 14 }}>
          <Ban size={28} aria-hidden="true" style={{ flexShrink: 0 }} />
          <h1 style={{ fontSize: '1.3rem', margin: 0 }}>予約サイトを利用できません</h1>
        </div>
        <p style={{ lineHeight: 1.8, marginBottom: 14 }}>
          {access?.blacklist_reason ? '次の理由により、予約サイトの利用を停止しています。' : '予約サイトの利用を停止しています。'}
        </p>
        {access?.blacklist_reason && (
          <div className="error-banner" style={{ marginBottom: 14, whiteSpace: 'pre-wrap' }}>
            <span><strong>理由：</strong>{access.blacklist_reason}</span>
          </div>
        )}
        <p style={{ lineHeight: 1.8, color: 'var(--text-secondary)', marginBottom: 20 }}>
          {access?.blacklist_expires_at ? `停止期限：${formatDateTime(access.blacklist_expires_at)}まで。` : ''}
          お問い合わせは学生健康保険委員会までお願いします。
        </p>
        <button
          type="button"
          className="btn btn-secondary"
          style={{ width: '100%' }}
          onClick={() => {
            // アプリの中では、アプリ・がっけんぽ.jp・予約・議事録の全部から抜けて、この端末の通知も外す（src/lib/siteLogout.ts）
            void logOutOfSite({
              inApp: isNativeApp(),
              app: window.GakkenpoApp,
              returnUrl: new URL('/', window.location.origin).href,
              signOutLocal: () => supabase.auth.signOut({ scope: 'local' }),
            });
          }}
        >
          別のアカウントでログインする（ログアウト）
        </button>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="glass-card text-center" style={{ maxWidth: 520, margin: '40px auto', padding: 28 }}>
        <div className="error-banner" role="alert" style={{ textAlign: 'left' }}>
          <TriangleAlert size={20} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>アカウント情報を確認できませんでした。通信状況を確認して、もう一度お試しください。</span>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setState('checking');
            setAttempt((n) => n + 1);
          }}
        >
          もう一度確認する
        </button>
      </div>
    );
  }

  return (
    <div style={{ textAlign: 'center', padding: '64px 20px' }} role="status">
      <div className="loading-spinner" style={{ margin: '0 auto 16px' }} />
      <p style={{ color: 'var(--text-secondary)' }}>アカウント情報を確認しています...</p>
    </div>
  );
}
