'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BadgeCheck, LogOut, Trash2, TriangleAlert, UserRound } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { isNativeApp } from '@/lib/nativeApp';
import { logOutOfSite } from '@/lib/siteLogout';
import { deleteSiteAccount } from '@/lib/siteAccountDelete';

// 「アカウントを削除」の確認で入力してもらうことば
const DELETE_CONFIRM_WORD = '削除';

type Profile = {
  student_name: string;
  student_number: string;
};

type MenuState = { profile: Profile | null; isStaff: boolean };

export default function StudentAccountMenu() {
  const pathname = usePathname();
  const hidden = pathname.startsWith('/admin') || pathname.startsWith('/qr-maker');
  const [state, setState] = useState<MenuState>({ profile: null, isStaff: false });
  const [showDelete, setShowDelete] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (hidden) return;
    let active = true;

    const load = async () => {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData.session?.user;
      if (!user) {
        if (active) setState({ profile: null, isStaff: false });
        return;
      }

      const [profileResult, staffResult] = await Promise.all([
        supabase.from('user_profiles').select('student_name, student_number').eq('user_id', user.id).maybeSingle(),
        supabase.rpc('get_my_staff_status'),
      ]);
      if (!active) return;
      const staffRow = Array.isArray(staffResult.data) ? staffResult.data[0] : staffResult.data;
      setState({
        profile: (profileResult.data as Profile | null) || null,
        isStaff: Boolean(!staffResult.error && (staffRow as { is_staff?: boolean } | null)?.is_staff),
      });
    };

    void load();
    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void load();
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [hidden]);

  const handleLogout = async () => {
    // アプリの中では、アプリ・がっけんぽ.jp・予約・議事録の全部から抜けて、この端末の通知も外す（src/lib/siteLogout.ts）。
    // 終わったら今のページに戻ってくる
    const result = await logOutOfSite({
      inApp: isNativeApp(),
      app: window.GakkenpoApp,
      returnUrl: window.location.href,
      signOutLocal: () => supabase.auth.signOut({ scope: 'local' }),
    });
    if (result === 'local') setState({ profile: null, isStaff: false });
  };

  const openDelete = () => {
    setDeleteText('');
    setDeleteError('');
    setShowDelete(true);
  };

  const closeDelete = () => {
    if (deleting) return;
    setShowDelete(false);
  };

  // 自分のアカウントを消す（src/lib/siteAccountDelete.ts）。
  // アプリの中で GakkenpoApp.deleteAccount があれば、がっけんぽ.jp・予約・議事録をまとめて消してもらう。
  // それ以外は予約サイトのアカウントだけ消して、ログインを抜けてトップへ
  const handleDelete = async () => {
    if (deleting || deleteText.trim() !== DELETE_CONFIRM_WORD) return;
    setDeleting(true);
    setDeleteError('');
    const topUrl = `${window.location.origin}/`;
    const result = await deleteSiteAccount({
      inApp: isNativeApp(),
      app: window.GakkenpoApp,
      returnUrl: topUrl,
      deleteAccount: async () => {
        const { error } = await supabase.rpc('delete_my_account');
        return { error };
      },
      signOutLocal: () => supabase.auth.signOut({ scope: 'local' }),
    });
    if (result.kind === 'error') {
      setDeleting(false);
      setDeleteError(result.message);
      return;
    }
    if (result.kind === 'deleted') {
      setState({ profile: null, isStaff: false });
      window.location.replace(topUrl);
    }
    // 'app' のときは、アプリが次のページへ移るので、そのまま待つ
  };

  const { profile, isStaff } = state;
  if (hidden || (!profile && !isStaff)) return null;

  // スタッフとアカウントの間の区切り線もここで出す（未ログイン・管理画面では何も出さない）
  return (
    <>
      {isStaff && (
        <>
          <Link href="/staff" className="header-nav-link" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <BadgeCheck size={16} aria-hidden="true" />スタッフ
          </Link>
          <span className="header-nav-sep" aria-hidden="true">|</span>
        </>
      )}
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        {profile && (
          <Link
            href="/"
            title={`${profile.student_name}（${profile.student_number}）`}
            className="header-nav-link"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: 160 }}
          >
            <UserRound size={17} aria-hidden="true" />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{profile.student_name}</span>
          </Link>
        )}
        <button
          type="button"
          onClick={handleLogout}
          title="ログアウト"
          aria-label="ログアウト"
          className="icon-button"
        >
          <LogOut size={17} aria-hidden="true" />
        </button>
        {profile && (
          <button
            type="button"
            onClick={openDelete}
            title="アカウントを削除"
            aria-label="アカウントを削除"
            className="icon-button"
          >
            <Trash2 size={17} aria-hidden="true" />
          </button>
        )}
      </div>
      {/* ヘッダーは backdrop-filter を使っているので、確認の画面は body の直下に出す（ヘッダーの中だと画面いっぱいにならない） */}
      {showDelete && createPortal(
        <div className="modal-overlay" onKeyDown={(e) => { if (e.key === 'Escape') closeDelete(); }}>
          <div className="modal-content" role="dialog" aria-modal="true" aria-labelledby="delete-account-title" style={{ maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 id="delete-account-title" className="modal-title"><TriangleAlert size={22} aria-hidden="true" />アカウントを削除</h3>
            <div className="modal-body">
              <p style={{ margin: '0 0 8px' }}>予約サイトのあなたのアカウントを削除します。<strong>元に戻すことはできません。</strong></p>
              <ul style={{ margin: '0 0 8px', paddingLeft: 20 }}>
                <li>名前・学籍番号・メールアドレスの登録を消します。</li>
                <li>まだ始まっていない予約は、キャンセルになります（支払いが済んでいる予約は、委員会に相談してください）。</li>
                <li>終わった予約や支払いの記録は、委員会の会計のために、名前とメールアドレスを消して残します。</li>
                <li>アプリの通知も届かなくなります。</li>
              </ul>
              {isNativeApp() && typeof window !== 'undefined' && typeof window.GakkenpoApp?.deleteAccount === 'function' && (
                <p style={{ margin: 0 }}>アプリでは、がっけんぽ.jp・議事録のアカウントもいっしょに削除します。</p>
              )}
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="delete-account-confirm">確認のため「{DELETE_CONFIRM_WORD}」と入力してください</label>
              <input
                id="delete-account-confirm"
                className="form-input"
                value={deleteText}
                onChange={(e) => setDeleteText(e.target.value)}
                autoFocus
                autoComplete="off"
                disabled={deleting}
              />
            </div>
            {deleteError && <p role="alert" style={{ color: 'var(--color-danger)', margin: '0 0 12px' }}>{deleteError}</p>}
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={closeDelete} disabled={deleting}>やめる</button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleDelete}
                disabled={deleting || deleteText.trim() !== DELETE_CONFIRM_WORD}
              >
                {deleting ? '削除しています...' : '削除する'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
