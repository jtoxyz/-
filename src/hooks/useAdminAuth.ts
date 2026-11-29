'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { adminSupabase as supabase } from '@/lib/supabase';
import { User } from '@supabase/supabase-js';

/**
 * 管理画面のページで使う。管理画面のログイン（adminSupabase。ウェブはメールとパスワード、
 * アプリの中は大学のGoogleアカウント）で、その人が admin_users にいるかを確かめる。
 * ログインしていなければ・管理者でなければ /admin/login へ。
 */
export function useAdminAuth() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    let active = true;

    async function queryAdminRow(userId: string) {
      return supabase.from('admin_users').select('user_id').eq('user_id', userId).maybeSingle();
    }

    async function checkAuth() {
      try {
        // 1. Get current session
        const { data: { session } } = await supabase.auth.getSession();

        if (!active) return;

        if (!session || !session.user) {
          setUser(null);
          router.push('/admin/login');
          return;
        }

        // 2. Validate admin role. A failed query (network blip, token refresh
        // in flight, etc.) is not proof the user isn't an admin, so retry once
        // before deciding — signing out a real admin on a transient error is
        // worse than a slightly slower check.
        let { data: adminData, error: adminError } = await queryAdminRow(session.user.id);
        if (adminError) {
          await new Promise((resolve) => setTimeout(resolve, 800));
          if (!active) return;
          ({ data: adminData, error: adminError } = await queryAdminRow(session.user.id));
        }

        if (!active) return;

        if (adminError) {
          // ログイン状態は消さずに、ログイン画面で理由を出す（読み込み中のまま止まらないように）
          console.error('Admin status check failed, leaving session intact:', adminError);
          setUser(null);
          router.replace('/admin/login?reason=check-failed');
          return;
        }

        if (!adminData) {
          // ログイン状態は消さない（アプリの中では管理者も学生も同じ大学のGoogleアカウントでログインするので、
          // 消すと予約サイトからも抜けてしまう）。ログイン画面で「管理者権限がありません」と出して、
          // 管理者のアカウントでログインし直してもらう。
          console.warn('Unauthorized admin access attempt.');
          setUser(null);
          router.push('/admin/login?reason=not-admin');
          return;
        }

        setUser(session.user);
      } catch (err) {
        console.error('Admin Auth Error:', err);
        if (active) router.push('/admin/login');
      } finally {
        if (active) setLoading(false);
      }
    }

    checkAuth();
    return () => {
      active = false;
    };
  }, [router]);

  return { loading, user };
}
