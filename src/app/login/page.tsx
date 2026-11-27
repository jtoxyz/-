'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LogIn, ShieldCheck } from 'lucide-react';
import { appOAuthSupabase, supabase } from '@/lib/supabase';
import { isNativeApp } from '@/lib/nativeApp';
import { STUDENT_EMAIL_DOMAIN, isStudentEmail } from '@/lib/config';
import { safeNextPath } from '@/lib/safeNextPath';
import { useQueryParam } from '@/hooks/useQueryParam';

function destinationLabel(nextPath: string): string {
  if (nextPath.startsWith('/pay')) return '支払い確認画面へ戻ります';
  if (nextPath.startsWith('/reserve')) return '予約画面へ進みます';
  if (nextPath.startsWith('/staff')) return 'スタッフ画面へ進みます';
  return '企画一覧へ進みます';
}

export default function StudentLoginPage() {
  const router = useRouter();
  const nextParam = useQueryParam('next');
  const reason = useQueryParam('reason');
  const nextPath = nextParam === undefined ? '/' : safeNextPath(nextParam);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (nextParam === undefined) return;
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (active && isStudentEmail(data.session?.user?.email)) router.replace(nextPath);
    });
    return () => {
      active = false;
    };
  }, [nextParam, nextPath, router]);

  const handleLogin = async () => {
    setError(null);
    setLoading(true);

    // スマホアプリの中で、アプリのGoogleログインが使えるとき：アプリが1回ログインして、がっけんぽ.jp・予約・議事録の3つに入る
    // （予約サイトの分は /app-login。終わったらこのページの戻り先 nextPath に戻ってくる）
    const shell = isNativeApp() ? window.GakkenpoApp : undefined;
    if (shell?.supportsNativeLogin()) {
      try {
        await shell.login(new URL(nextPath, window.location.origin).href);
      } catch {
        setError('Googleログインを開始できませんでした。');
      }
      // ログインの画面を閉じたときなどは、このページに残るので、ボタンを押せる状態に戻す
      setLoading(false);
      return;
    }

    // アプリのGoogleログインがまだ使えないアプリ（準備中・古い版）では、今までどおりスマホのブラウザでログインして戻ってくる。
    // Googleがアプリの中の画面でのログインを禁止しているため。
    // （ログインのアドレスはアプリが自動でブラウザで開く。戻り先は /auth/app-return → アプリ → /auth/app-callback）
    // このブラウザに出る遠回りは、アプリのログインが全員に行き渡ったら消す（後の作業）
    if (isNativeApp()) {
      const returnUrl = new URL('/auth/app-return', window.location.origin);
      returnUrl.searchParams.set('next', nextPath);
      const { data, error: appError } = await appOAuthSupabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: returnUrl.toString(),
          scopes: 'openid email profile',
          skipBrowserRedirect: true,
          queryParams: { hd: STUDENT_EMAIL_DOMAIN, prompt: 'select_account' },
        },
      });
      if (appError || !data?.url) {
        setError(appError?.message || 'Googleログインを開始できませんでした。');
        setLoading(false);
        return;
      }
      window.location.href = data.url;
      // ブラウザから戻ってこなかったときのために、ボタンを押せる状態に戻しておく
      setTimeout(() => setLoading(false), 4000);
      return;
    }

    const redirectTo = `${window.location.origin}${nextPath}`;
    const { error: signInError } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        scopes: 'openid email profile',
        queryParams: {
          hd: STUDENT_EMAIL_DOMAIN,
          prompt: 'select_account',
        },
      },
    });

    if (signInError) {
      setError(signInError.message || 'Googleログインを開始できませんでした。');
      setLoading(false);
    }
  };

  const shownError = error ?? (reason === 'university-account' ? '大阪産業大学のGoogleアカウントでログインしてください。' : null);

  return (
    <div className="glass-card" style={{ maxWidth: 520, margin: '36px auto', padding: '32px' }}>
      <div style={{ textAlign: 'center' }}>
        <ShieldCheck size={48} strokeWidth={1.8} style={{ color: 'var(--color-primary)', marginBottom: 12 }} aria-hidden="true" />
        <h1 style={{ fontSize: '1.55rem', marginBottom: 8 }}>大学アカウントでログイン</h1>
        <p style={{ color: 'var(--text-secondary)', lineHeight: 1.7, marginBottom: 8 }}>
          予約・当日券・支払い確認には、大阪産業大学のGoogleアカウントが必要です。
        </p>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: 24 }}>{destinationLabel(nextPath)}</p>
      </div>

      {shownError && <div className="error-banner" role="alert" style={{ marginBottom: 18 }}>{shownError}</div>}

      <button
        type="button"
        className="btn btn-primary"
        onClick={handleLogin}
        disabled={loading}
        style={{ width: '100%' }}
      >
        <LogIn size={19} aria-hidden="true" />
        {loading ? 'Googleログインを開始しています...' : 'Googleでログイン'}
      </button>

      <div style={{ marginTop: 20, padding: 14, borderRadius: 10, background: 'var(--card-bg)', border: '1px solid var(--card-border)', fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
        個人用Googleアカウントでは利用できません。メールアドレスが
        <strong className="nowrap" style={{ marginLeft: 4 }}>@{STUDENT_EMAIL_DOMAIN}</strong>
        の大学アカウントを選択してください。
      </div>
    </div>
  );
}
