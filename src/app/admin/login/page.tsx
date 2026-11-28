'use client';

// 管理者のログイン画面。管理者も、学生と同じように大学のGoogleアカウントでログインする
// (前のメールとパスワードのログインはやめた)。
// 管理者かどうかは、ログインしたアカウントが admin_users にいるかで決まる(src/hooks/useAdminAuth.ts)。
// ログインが終わると /admin に戻り、管理者でなければ、ここに「管理者権限がありません」と出して戻ってくる。
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { LogIn, TriangleAlert } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { STUDENT_EMAIL_DOMAIN } from '@/lib/config';
import { startUniversityGoogleLogin } from '@/lib/googleLogin';
import { useQueryParam } from '@/hooks/useQueryParam';

/** /admin から戻されたときの理由(?reason=)。知らない値なら何も出さない */
function reasonMessage(reason: string | null | undefined): string | null {
  if (reason === 'check-failed') return '管理者情報の確認に失敗しました。通信状況を確認して、もう一度ログインしてください。';
  if (reason === 'not-admin') return 'このアカウントには管理者権限がありません。';
  return null;
}

export default function AdminLoginPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 今ログインしているアカウント(管理者ではないとき、どのアカウントか分かるように出す)
  const [currentEmail, setCurrentEmail] = useState<string | null>(null);
  const reason = useQueryParam('reason');
  const shownError = error ?? reasonMessage(reason);

  // もう管理者としてログインしているなら、そのまま管理画面へ
  useEffect(() => {
    let active = true;
    (async () => {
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

  const handleLogin = async () => {
    setError(null);
    setLoading(true);
    // アプリの中ならアプリのログイン(3つのサイトに入る)、ブラウザなら Google の画面へ。終わったら /admin に戻ってくる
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

        {currentEmail && (
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '16px', wordBreak: 'break-all' }}>
            今は {currentEmail} でログインしています。管理者のアカウントでログインし直してください。
          </p>
        )}

        <button
          type="button"
          className="btn btn-danger"
          onClick={handleLogin}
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
      </div>
    </div>
  );
}
