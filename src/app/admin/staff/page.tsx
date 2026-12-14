'use client';

import { useRef, useState } from 'react';
import { IdCard, Plus, Save, Trash2, TriangleAlert } from 'lucide-react';
import AdminNav from '@/components/AdminNav';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { useLoadEffect } from '@/hooks/useLoadEffect';
import { STUDENT_EMAIL_DOMAIN, studentNumberFromEmail } from '@/lib/config';
import { formatJstDateTime } from '@/lib/jst';
import { adminSupabase as supabase } from '@/lib/supabase';

type EventItem = { id: string; title: string; is_public: boolean; starts_at: string | null };
type StaffRow = {
  id: string;
  email: string;
  display_name: string | null;
  note: string | null;
  is_active: boolean;
  created_at: string;
  // がっけんぽ名簿からの自動登録（列がまだ無い環境では undefined）
  source?: 'manual' | 'gakkenpo';
  sync_groups?: string[];
  staff_event_access: { event_id: string; auto_group?: string | null }[];
};

const SYNC_GROUP_LABELS: Record<string, string> = { cafeteria: '学食企画' };

/** 学籍番号（例: 24B123。先頭の s は省略可）。大学Googleアカウントのメールアドレスは s + 小文字の学籍番号 + @STUDENT_EMAIL_DOMAIN */
const STUDENT_NUMBER_PATTERN = /^s?([0-9]{2}[a-z][0-9]{3})$/i;

function studentNumberToEmail(input: string): string | null {
  const match = input.normalize('NFKC').replace(/[\s-]/g, '').match(STUDENT_NUMBER_PATTERN);
  return match ? `s${match[1].toLowerCase()}@${STUDENT_EMAIL_DOMAIN}` : null;
}

/** 一覧に出す学籍番号。学生のアドレスでなければメールアドレスをそのまま出す */
function staffLabel(email: string): string {
  return studentNumberFromEmail(email) || email;
}

/** 担当企画のチェックボックス */
function EventPicker({ events, selected, onChange, idPrefix }: {
  events: EventItem[];
  selected: string[];
  onChange: (ids: string[]) => void;
  idPrefix: string;
}) {
  if (events.length === 0) return <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>企画がありません。</p>;
  return (
    <div style={{ display: 'grid', gap: 6, maxHeight: 220, overflowY: 'auto', padding: 10, border: '1px solid var(--card-border)', borderRadius: 'var(--radius-sm)' }}>
      {events.map((event) => {
        const id = `${idPrefix}-${event.id}`;
        const checked = selected.includes(event.id);
        return (
          <label key={event.id} htmlFor={id} className="form-checkbox-label" style={{ fontSize: '0.9rem' }}>
            <input
              id={id}
              type="checkbox"
              className="form-checkbox"
              checked={checked}
              onChange={() => onChange(checked ? selected.filter((v) => v !== event.id) : [...selected, event.id])}
            />
            <span>
              {event.title}
              {!event.is_public && <span style={{ color: 'var(--text-secondary)' }}>（非公開）</span>}
              {event.starts_at && <span style={{ color: 'var(--text-secondary)', fontSize: '0.8rem' }}>　{formatJstDateTime(event.starts_at)}〜</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export default function AdminStaffPage() {
  const { loading: authLoading, user } = useAdminAuth();
  const [events, setEvents] = useState<EventItem[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  // 追加フォーム
  const [studentNumber, setStudentNumber] = useState('');
  const [displayName, setDisplayName] = useState('');
  // 表示名を自分で書き換えたか（書き換えていなければ、学籍番号から見つけた氏名を入れる）
  const displayNameEdited = useRef(false);
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lookupSeq = useRef(0);
  // 学籍番号から見つけた氏名。undefined: まだ調べていない / null: 見つからない
  const [foundName, setFoundName] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState('');
  const [newEvents, setNewEvents] = useState<string[]>([]);

  // 編集中の担当企画（スタッフごと）
  const [editEvents, setEditEvents] = useState<Record<string, string[]>>({});

  const load = async () => {
    const [eventResult, staffResult] = await Promise.all([
      supabase.from('events').select('id,title,is_public,starts_at').order('created_at', { ascending: false }),
      supabase.from('staff_members').select('*,staff_event_access(*)').order('created_at', { ascending: true }),
    ]);
    if (eventResult.error) setError(eventResult.error.message);
    else setEvents((eventResult.data as EventItem[]) || []);
    if (staffResult.error) {
      setError(
        staffResult.error.code === '42P01' || /staff_members/.test(staffResult.error.message)
          ? 'スタッフ機能のデータベース設定がまだ適用されていません（staff_members_and_staff_rpcs のマイグレーション）。'
          : staffResult.error.message,
      );
    } else {
      const rows = (staffResult.data as StaffRow[]) || [];
      setStaff(rows);
      setEditEvents(Object.fromEntries(rows.map((row) => [row.id, row.staff_event_access.map((a) => a.event_id)])));
    }
    setLoading(false);
  };

  useLoadEffect(() => {
    if (!authLoading && user) return load();
  }, [authLoading, user]);

  // 学籍番号を入れたら、サイトに登録済みの氏名を探して表示名に入れる
  const changeStudentNumber = (value: string) => {
    setStudentNumber(value);
    if (lookupTimer.current) clearTimeout(lookupTimer.current);
    const seq = ++lookupSeq.current;
    setFoundName(undefined);
    if (!displayNameEdited.current) setDisplayName('');
    if (!studentNumberToEmail(value)) return;
    lookupTimer.current = setTimeout(async () => {
      const { data, error: lookupError } = await supabase.rpc('admin_lookup_student_name', { p_student_number: value });
      if (seq !== lookupSeq.current) return;
      const name = !lookupError && typeof data === 'string' && data.trim() ? data.trim() : null;
      setFoundName(name);
      if (!displayNameEdited.current) setDisplayName(name ?? '');
    }, 300);
  };

  const addStaff = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const cleanEmail = studentNumberToEmail(studentNumber);
    if (!cleanEmail) {
      setError('学籍番号の形が正しくありません（例：24B123）。');
      return;
    }
    if (staff.some((row) => row.email === cleanEmail)) {
      setError('この学籍番号はすでに登録されています。');
      return;
    }
    setSaving('new');
    const { data, error: insertError } = await supabase
      .from('staff_members')
      .insert({ email: cleanEmail, display_name: displayName.trim() || null, note: note.trim() || null, created_by: user?.id ?? null })
      .select('id')
      .single();
    if (insertError || !data) {
      setError(insertError?.message || 'スタッフを追加できませんでした。');
      setSaving(null);
      return;
    }
    if (newEvents.length > 0) {
      const { error: accessError } = await supabase
        .from('staff_event_access')
        .insert(newEvents.map((eventId) => ({ staff_id: data.id, event_id: eventId })));
      if (accessError) setError(`スタッフは追加しましたが、担当企画を保存できませんでした：${accessError.message}`);
    }
    setStudentNumber('');
    setDisplayName('');
    displayNameEdited.current = false;
    setFoundName(undefined);
    setNote('');
    setNewEvents([]);
    setNotice(`${displayName.trim() || staffLabel(cleanEmail)} をスタッフに追加しました。`);
    setSaving(null);
    await load();
  };

  const saveEvents = async (row: StaffRow) => {
    setError(null);
    setNotice(null);
    setSaving(row.id);
    const before = row.staff_event_access.map((a) => a.event_id);
    const after = editEvents[row.id] ?? [];
    const added = after.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !after.includes(id));
    if (removed.length > 0) {
      const { error: deleteError } = await supabase.from('staff_event_access').delete().eq('staff_id', row.id).in('event_id', removed);
      if (deleteError) {
        setError(deleteError.message);
        setSaving(null);
        return;
      }
    }
    if (added.length > 0) {
      const { error: insertError } = await supabase.from('staff_event_access').insert(added.map((eventId) => ({ staff_id: row.id, event_id: eventId })));
      if (insertError) {
        setError(insertError.message);
        setSaving(null);
        return;
      }
    }
    setNotice(`${row.display_name || staffLabel(row.email)} の担当企画を保存しました。`);
    setSaving(null);
    await load();
  };

  const toggleActive = async (row: StaffRow) => {
    setSaving(row.id);
    const { error: updateError } = await supabase.from('staff_members').update({ is_active: !row.is_active }).eq('id', row.id);
    if (updateError) setError(updateError.message);
    setSaving(null);
    await load();
  };

  const removeStaff = async (row: StaffRow) => {
    const fromRoster = (row.sync_groups ?? []).length > 0
      ? '\nこの人はがっけんぽ名簿の担当から自動で登録されています。名簿の担当が残っている間は、次の同期（10分以内）でまた登録されます。'
      : '';
    if (!confirm(`${row.display_name || staffLabel(row.email)} をスタッフから外しますか？担当企画の割り当ても消えます。${fromRoster}`)) return;
    setSaving(row.id);
    const { error: deleteError } = await supabase.from('staff_members').delete().eq('id', row.id);
    if (deleteError) setError(deleteError.message);
    else setNotice(`${row.display_name || staffLabel(row.email)} をスタッフから外しました。`);
    setSaving(null);
    await load();
  };

  if (authLoading || loading) {
    return <div style={{ textAlign: 'center', padding: 60 }}><div className="loading-spinner" /></div>;
  }

  const eventTitle = (id: string) => events.find((e) => e.id === id)?.title ?? '（削除された企画）';

  return (
    <div className="admin-mode">
      <div className="admin-layout-sidebar">
        <AdminNav />
        <div>
          <div className="glass-card">
            <h1 style={{ fontSize: '1.5rem', display: 'flex', alignItems: 'center', gap: 8 }}><IdCard size={26} aria-hidden="true" />スタッフ（自治会など）</h1>
            <p style={{ color: 'var(--text-secondary)', lineHeight: 1.7, marginTop: 6 }}>
              登録したスタッフは、管理画面には入れません。<strong>スタッフ用画面（/staff）</strong>から、担当に割り当てた企画についてだけ、
              動的支払いQR・1日支払いQR・受付状況（予約数・受付数・支払い数などの人数）を使えます。企画の編集や予約者の氏名などの個人情報は見られません。
            </p>
            <p style={{ color: 'var(--text-secondary)', lineHeight: 1.7, fontSize: '0.88rem' }}>
              スタッフは大学Googleアカウントでログインします。その人の学籍番号だけ入れれば登録できます（例：24B123）。
              氏名は自動で入ります。まだこのサイトにログインしたことがない人は、本人が初めてログインしたときに入ります。
              がっけんぽ名簿で担当が「学食企画」の委員は、自動でスタッフに登録され、学食企画に指定した企画に割り当てられます（10分おきに同期）。
            </p>
          </div>

          {error && <div className="error-banner" role="alert"><TriangleAlert size={20} aria-hidden="true" style={{ flexShrink: 0 }} /><span>{error}</span></div>}
          {notice && <div className="glass-card" role="status" style={{ borderColor: 'var(--color-success-border)', background: 'var(--color-success-bg)', padding: 14 }}>{notice}</div>}

          <form className="glass-card" onSubmit={addStaff}>
            <h2 style={{ fontSize: '1.15rem', marginBottom: 14 }}>スタッフを追加</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="staff-student-number">学籍番号</label>
                <input id="staff-student-number" className="form-input" required value={studentNumber} maxLength={20} onChange={(e) => changeStudentNumber(e.target.value)} placeholder="24B123" autoComplete="off" autoCapitalize="characters" spellCheck={false} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="staff-name">表示名（自動で入ります）</label>
                <input
                  id="staff-name"
                  className="form-input"
                  value={displayName}
                  maxLength={100}
                  onChange={(e) => { setDisplayName(e.target.value); displayNameEdited.current = e.target.value.trim() !== ''; }}
                  placeholder="学籍番号を入れると自動で入ります"
                />
                {foundName === null && !displayName.trim() && (
                  <span className="form-hint">まだこのサイトにログインしたことがない人です。空欄のまま登録すれば、本人が初めてログインしたときに氏名が入ります。</span>
                )}
              </div>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="staff-note">メモ（任意）</label>
              <input id="staff-note" className="form-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="例：11月の合同企画の支払い受付" />
            </div>
            <div className="form-group">
              <span className="form-label">担当する企画</span>
              <EventPicker events={events} selected={newEvents} onChange={setNewEvents} idPrefix="new" />
            </div>
            <button type="submit" className="btn btn-primary" disabled={saving === 'new'}>
              <Plus size={17} aria-hidden="true" />{saving === 'new' ? '追加しています…' : 'スタッフを追加'}
            </button>
          </form>

          <div className="glass-card">
            <h2 style={{ fontSize: '1.15rem', marginBottom: 14 }}>登録済みのスタッフ（{staff.length}人）</h2>
            {staff.length === 0 && <p style={{ color: 'var(--text-secondary)' }}>まだ登録されていません。</p>}
            <div style={{ display: 'grid', gap: 14 }}>
              {staff.map((row) => {
                const selected = editEvents[row.id] ?? [];
                const before = row.staff_event_access.map((a) => a.event_id);
                const changed = selected.length !== before.length || selected.some((id) => !before.includes(id));
                return (
                  <section key={row.id} className="glass-card" style={{ margin: 0, padding: 16, opacity: row.is_active ? 1 : 0.65 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                      <div style={{ minWidth: 0 }}>
                        <strong>{row.display_name || staffLabel(row.email)}</strong>
                        {!row.is_active && <span className="badge badge-secondary" style={{ marginLeft: 8 }}>停止中</span>}
                        {(row.sync_groups ?? []).map((group) => (
                          <span key={group} className="badge badge-success" style={{ marginLeft: 8 }}>名簿の担当：{SYNC_GROUP_LABELS[group] ?? group}</span>
                        ))}
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>学籍番号：{staffLabel(row.email)}</div>
                        {row.note && <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: 2 }}>{row.note}</div>}
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                          担当：{before.length > 0 ? before.map(eventTitle).join('、') : 'なし'}
                        </div>
                        {row.staff_event_access.some((a) => a.auto_group) && (
                          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                            自動：{row.staff_event_access.filter((a) => a.auto_group).map((a) => eventTitle(a.event_id)).join('、')}（がっけんぽ名簿の担当から。外しても次の同期で戻ります）
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void toggleActive(row)} disabled={saving === row.id}>
                          {row.is_active ? '一時停止' : '再開'}
                        </button>
                        <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeStaff(row)} disabled={saving === row.id}>
                          <Trash2 size={14} aria-hidden="true" />外す
                        </button>
                      </div>
                    </div>
                    <details style={{ marginTop: 10 }}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.88rem' }}>担当企画を変更</summary>
                      <div style={{ marginTop: 10 }}>
                        <EventPicker events={events} selected={selected} onChange={(ids) => setEditEvents((cur) => ({ ...cur, [row.id]: ids }))} idPrefix={row.id} />
                        <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={() => void saveEvents(row)} disabled={!changed || saving === row.id}>
                          <Save size={14} aria-hidden="true" />担当企画を保存
                        </button>
                      </div>
                    </details>
                  </section>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
