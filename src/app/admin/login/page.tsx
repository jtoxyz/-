'use client';

// 管理者のログイン画面。
//   ウェブ(ふつうのブラウザ):今までどおりメールアドレスとパスワード(2026-11-30 あいきさんの決定。ウェブ版は今のまま)。
//     ログイン状態は学生用とは別の保存先(adminSupabase)に入るので、同じブラウザで学生のログインと同時に使える。
//   がっけんぽアプリの中で、アプリのログインが使えるとき:大学のGoogleアカウント(アプリの1回のログインで3つのサイトに入る)。
//     アプリのログインがまだ使えないアプリ(準備中・古い版)は、ウェブと同じメールアドレスとパスワード。
// 管理者かどうかは、ログインしたアカウントが admin_users にいるかで決まる(src/hooks/useAdminAuth.ts)。
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { LogIn, TriangleAlert } from 'lucide-react';
import { adminSupabase as supabase } from '@/lib/supabase';
import { STUDENT_EMAIL_DOMAIN } from '@/lib/config';
import { startUniversityGoogleLogin } from '@/lib/googleLogin';
import { isNativeApp } from '@/lib/nativeApp';
import { useQueryParam } from '@/hooks/useQueryParam';

/** /admin から戻されたときの理由(?reason=)。知らない値なら何も出さない */
function reasonMessage(reason: string | null | undefined): string | null {
  if (reason === 'check-failed') return '管理者情報の確認に失敗しました。通信状況を確認して、もう一度ログインしてください。';
  if (reason === 'not-admin') return 'このアカウントには管理者権限がありません。';
  return null;
}

/** アプリの中で、アプリの Google ログインが使えるか(ウェブでは常に false) */
async function nativeGoogleLoginReady(): Promise<boolean> {
  if (!isNativeApp()) return false;
  const shell = window.GakkenpoApp;
  if (!shell || typeof shell.supportsNativeLogin !== 'function') return false;
  try {
    if (shell.ready) await shell.ready;
    return shell.supportsNativeLogin();
  } catch {
    return false;
  }
}

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // アプリの中で Google のログインを使うか(使えると分かるまでは、ウェブと同じパスワードの画面)
  const [useGoogle, setUseGoogle] = useState(false);
  // 今ログインしているアカウント(アプリの中で管理者ではないとき、どのアカウントか分かるように出す)
  const [currentEmail, setCurrentEmail] = useState<string | null>(null);
  const reason = useQueryParam('reason');
  const shownError = error ?? reasonMessage(reason);

  // アプリの中でアプリのログインが使えるなら Google のボタンにする。もう管理者としてログインしているなら、そのまま管理画面へ
  useEffect(() => {
    let active = true;
    (async () => {
      if (!(await nativeGoogleLoginReady()) || !active) return;
      setUseGoogle(true);
      const { data } = await supabase.auth.getSession();
      const user = data.session?.user;
      if (!active || !user) return;
      const { data: adminRow, error: adminError } = await supabase
        .from('admin_users')
        .select('user_id')
        .eq('user_id', user.id)
        .maybeSingle();
      if (!active) return;
      if (!adminError && adminRow) {
        router.replace('/admin/events');
        return;
      }
      setCurrentEmail(user.email ?? null);
    })();
    return () => {
      active = false;
    };
  }, [router]);

  // アプリの中:アプリのログイン(3つのサイトに入る)。終わったら /admin に戻ってくる
  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    const result = await startUniversityGoogleLogin('/admin');
    if (result.kind === 'error') {
      setError(result.message);
      setLoading(false);
    } else if (result.kind === 'stayed') {
      setLoading(false);
    } else if (result.retryAfterMs) {
      setTimeout(() => setLoading(false), result.retryAfterMs);
    }
  };

  // ウェブ:メールアドレスとパスワード(前からの手順のまま)
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      // 1. メールアドレスとパスワードでログイン
      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (authError) {
        setError(authError.message || 'ログインに失敗しました。');
        setLoading(false);
        return;
      }

      if (!authData.user) {
        setError('ユーザー情報が取得できませんでした。');
        setLoading(false);
        return;
      }

      // 2. admin_users にいるか(管理者か)を確かめる
      const { data: adminData, error: adminError } = await supabase
        .from('admin_users')
        .select('user_id')
        .eq('user_id', authData.user.id)
        .maybeSingle();

      if (adminError) {
        console.error('Error verifying admin status:', adminError);
        setError('管理者情報の検証中にエラーが発生しました。');
        await supabase.auth.signOut({ scope: 'local' });
        setLoading(false);
        return;
      }

      if (!adminData) {
        setError('このアカウントには管理者権限がありません。');
        // 管理者でなければ、すぐにログアウトする
        await supabase.auth.signOut({ scope: 'local' });
        setLoading(false);
        return;
      }

      // 管理画面へ
      router.push('/admin/events');
    } catch (err) {
      console.error('Login error:', err);
      setError('予期しないエラーが発生しました。');
      setLoading(false);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '20px' }}>
        <Link href="/" style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          ← 一般公開サイトに戻る
        </Link>
      </div>

      <div className="glass-card" style={{ maxWidth: '400px', margin: '40px auto 0 auto', borderTop: '4px solid var(--color-danger)' }}>
        <h1 style={{ fontSize: '1.5rem', marginBottom: '8px', color: 'var(--text-primary)', textAlign: 'center' }}>
          管理者ログイン
        </h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', textAlign: 'center', marginBottom: '24px' }}>
          委員会の管理者専用です。自治会などのスタッフは<Link href="/staff">スタッフ用画面</Link>から大学アカウントでログインしてください。
        </p>

        {shownError && (
          <div className="error-banner" role="alert">
            <TriangleAlert size={20} aria-hidden="true" style={{ flexShrink: 0 }} />
            <div>{shownError}</div>
          </div>
        )}

        {useGoogle ? (
          <>
            {currentEmail && (
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '16px', wordBreak: 'break-all' }}>
                今は {currentEmail} でログインしています。管理者のアカウントでログインし直してください。
              </p>
            )}

            <button
              type="button"
              className="btn btn-danger"
              onClick={handleGoogleLogin}
              disabled={loading}
              style={{ width: '100%' }}
            >
              <LogIn size={19} aria-hidden="true" />
              {loading ? 'Googleログインを開始しています...' : '大学のGoogleアカウントでログイン'}
            </button>

            <p style={{ color: 'var(--text-secondary)', fontSize: '0.82rem', marginTop: '16px', lineHeight: 1.7 }}>
              メールアドレスが
              <strong className="nowrap" style={{ marginLeft: 4 }}>@{STUDENT_EMAIL_DOMAIN}</strong>
              の大学のアカウントを選んでください。管理者として登録されたアカウントだけが入れます。
            </p>
          </>
        ) : (
          <form onSubmit={handlePasswordLogin}>
            <div className="form-group">
              <label className="form-label" htmlFor="email">メールアドレス</label>
              <input
                id="email"
                type="email"
                className="form-input"
                placeholder="admin@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={loading}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="password">パスワード</label>
              <input
                id="password"
                type="password"
                className="form-input"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={loading}
                required
              />
            </div>

            <div style={{ marginTop: '30px' }}>
              <button
                type="submit"
                className="btn btn-danger"
                disabled={loading}
              >
                {loading ? '認証中...' : '管理者ログイン'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
