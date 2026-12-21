'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Banknote, Camera, RefreshCw, ScanLine, Undo2 } from 'lucide-react';
import { useLoadEffect } from '@/hooks/useLoadEffect';
import { formatJstShort, isoToJstTime } from '@/lib/jst';
import { getTicketUseSummary, staffReceiveAndUseTicket, staffUndoTicketUse } from '@/lib/staffPaymentRpc';
import { looksLikeImeInput, reservationTokenFromScan } from '@/lib/staffPaymentScan';
import { recentUseTags, ticketUseViewFromResult, type StaffUseResult, type TicketKind, type TicketUseSummary, type TicketUseView, type UseAction } from '@/lib/staffTicketUse';
import { DeskBand, type DeskNotice } from './PaymentDeskView';
import QrCameraScanner from './QrCameraScanner';

// QrCameraScanner はこの2つが変わるとカメラを起動し直すので、固定の文字列にしておく
const CAMERA_FALLBACK_HINT = '下の入力欄でUSBスキャナーを使って読んでください。';
const CAMERA_REJECT_HINT = '予約のQRではありません。予約者のチケット画面に出ているQRコードを写してください。';
const NOT_A_QR_MESSAGE = '予約者のチケット画面のQRを読んでください（学籍番号・氏名では探せません）';
const IME_MESSAGE = '日本語入力がオンになっています。半角英数に切り替えてから、もう一度読んでください';
const BUSY_MESSAGE = '処理中です。もう一度読んでください';
const SUMMARY_REFRESH_MS = 30_000;

const toTime = (iso: string | null) => (iso ? isoToJstTime(iso) : '');
const toDateTime = (iso: string | null) => (iso ? formatJstShort(iso) : '');

function buzz(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 120 : [200, 100, 200]);
  } catch {
    // 振動できない端末は何もしない
  }
}

// 券の種類・受け付けた内容の色（どの結果の背景の上でも読めるよう、白地の札にする）
const KIND_COLOR: Record<TicketKind, string> = { 予約券: '#1d4ed8', 当日券: '#c2410c' };
const ACTION_COLOR: Record<UseAction, string> = { 受取: '#15803d', 支払い: '#7c3aed', '支払い＋受取': '#0f766e', 未払い: '#b91c1c' };

function Tag({ text, color, large }: { text: string; color: string; large?: boolean }) {
  return (
    <span
      style={{
        display: 'inline-block',
        background: '#ffffff',
        color,
        border: `2px solid ${color}`,
        borderRadius: 999,
        padding: large ? '3px 12px' : '0 8px',
        fontSize: large ? '1rem' : '0.8rem',
        fontWeight: 800,
        lineHeight: 1.6,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
}

/** 読み取り結果の大きな表示。緑は「渡してよい」、赤は「渡さない」 */
function UseResultPanel({
  view,
  undoing,
  receiving,
  onUndo,
  onReceive,
  onNext,
}: {
  view: TicketUseView;
  undoing: boolean;
  receiving: boolean;
  onUndo: (() => void) | null;
  onReceive: (() => void) | null;
  onNext: () => void;
}) {
  const solid = view.tone === 'success' ? '#16a34a' : view.tone === 'danger' ? '#dc2626' : null;
  return (
    <div
      role={view.tone === 'success' ? 'status' : 'alert'}
      style={{
        background: solid ?? 'var(--color-warning-bg)',
        border: solid ? 'none' : '2px solid var(--color-warning-border)',
        color: solid ? '#ffffff' : 'var(--color-warning)',
        borderRadius: 'var(--radius-md)',
        padding: '18px 18px 16px',
        marginBottom: 14,
      }}
    >
      {(view.ticketKind || view.action) && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }} aria-label="券の種類と受け付けた内容">
          {view.ticketKind && <Tag large text={view.ticketKind} color={KIND_COLOR[view.ticketKind]} />}
          {view.action && <Tag large text={view.action} color={ACTION_COLOR[view.action]} />}
        </div>
      )}
      <div style={{ fontSize: '1.5rem', fontWeight: 900, lineHeight: 1.35 }}>
        {view.headline.split('　').map((part) => <div key={part}>{part}</div>)}
      </div>
      {view.studentName && (
        <div style={{ marginTop: 10, fontSize: '1.35rem', fontWeight: 800 }}>
          {view.studentName}
          {view.studentNumber && <span style={{ fontSize: '1.05rem', fontWeight: 700 }}>（{view.studentNumber}）</span>}
        </div>
      )}
      {view.optionLabel && (
        <div style={{ marginTop: 6, fontSize: '1.2rem', fontWeight: 800 }}>券種：{view.optionLabel}</div>
      )}
      {view.detail && <div style={{ marginTop: 6, fontSize: '1rem', fontWeight: 700 }}>{view.detail}</div>}
      {onReceive && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={onReceive}
          disabled={receiving}
          style={{ width: '100%', marginTop: 14, fontSize: '1.15rem', padding: '16px 18px', background: '#16a34a', borderColor: '#16a34a' }}
        >
          <Banknote size={22} aria-hidden="true" />
          {receiving ? '受け付けています…' : `${view.amountYen == null ? '代金' : `${view.amountYen}円`}を受け取った`}
        </button>
      )}
      <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" onClick={onNext} style={{ flex: 1, minWidth: 180, fontSize: '1.05rem' }}>
          <Camera size={18} aria-hidden="true" />次の人を読む
        </button>
        {onUndo && (
          <button type="button" className="btn btn-secondary" onClick={onUndo} disabled={undoing}>
            <Undo2 size={16} aria-hidden="true" />{undoing ? '取消中…' : '読み間違い（取消）'}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 受取の係が、予約者のチケット画面の受取QRをカメラ（またはUSBスキャナー）で読み、その場で使用済みにする画面。
 * 読んだ瞬間に使用済みになるので、緑の「受取OK」が出た人にだけ渡す。
 */
export default function TicketUseDesk({
  client,
  eventId,
  summaryEventId,
  isAdmin,
  initialResult,
  initialToken,
}: {
  client: SupabaseClient;
  /** 読み取る企画。null なら担当しているどの企画のQRでも受け付ける（企画はQRから決まる） */
  eventId: string | null;
  /** 下の集計（受取済み人数）を出す企画。読み取ったQRの企画に切り替わる */
  summaryEventId: string;
  isAdmin: boolean;
  /** /staff?u=… から開いたとき、ページ側で受け付けた結果（最初の表示に使う） */
  initialResult?: StaffUseResult | null;
  /** initialResult を受け付けたときのQR（未払いの人の代金をそのまま受け取るのに使う） */
  initialToken?: string | null;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 読み取り・取消の最中は次の入力を無視する（state だと連続入力の間に反映が間に合わない）
  const busy = useRef(false);

  const [query, setQuery] = useState('');
  const [working, setWorking] = useState<'scan' | 'undo' | 'receive' | null>(null);
  // 未払いの人の代金を受け取るときに、同じQRをもう一度送るためのトークン
  const [lastToken, setLastToken] = useState<string | null>(() => (initialToken ? reservationTokenFromScan(initialToken) : null));
  const [view, setView] = useState<TicketUseView | null>(() => (initialResult ? ticketUseViewFromResult(initialResult, toTime, toDateTime) : null));
  const [notice, setNotice] = useState<DeskNotice | null>(null);
  const [summary, setSummary] = useState<TicketUseSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [summaryEvent, setSummaryEvent] = useState(() =>
    initialResult && 'event_id' in initialResult && initialResult.status !== 'other_event' ? initialResult.event_id : summaryEventId,
  );

  const loadSummary = useCallback(async () => {
    const res = await getTicketUseSummary(client, summaryEvent);
    if (res.error !== null) {
      setSummaryError(res.error);
      return;
    }
    setSummaryError(null);
    setSummary(res.data ?? null);
  }, [client, summaryEvent]);

  useLoadEffect(() => loadSummary(), [loadSummary]);

  // 他の係の受付分も人数に入るよう、ときどき読み直す
  useEffect(() => {
    const id = setInterval(() => void loadSummary(), SUMMARY_REFRESH_MS);
    return () => clearInterval(id);
  }, [loadSummary]);

  const runQuery = async (raw: string) => {
    if (busy.current) {
      setNotice({ tone: 'warning', text: BUSY_MESSAGE });
      return;
    }
    const token = reservationTokenFromScan(raw);
    if (!token) {
      setView(null);
      setNotice({ tone: 'danger', text: looksLikeImeInput(raw) ? IME_MESSAGE : NOT_A_QR_MESSAGE });
      buzz(false);
      return;
    }
    await send(token, false);
  };

  /** receive=true は、未払いの人から代金を受け取ったあと、支払いと受取をまとめて受け付ける */
  const send = async (token: string, receive: boolean) => {
    busy.current = true;
    setWorking(receive ? 'receive' : 'scan');
    setNotice(null);
    setLastToken(token);
    const res = await staffReceiveAndUseTicket(client, eventId, token, receive);
    busy.current = false;
    setWorking(null);
    if (res.error !== null || !res.data) {
      if (!receive) setView(null);
      setNotice({ tone: 'danger', text: res.error ?? '読み取れませんでした。もう一度読んでください' });
      buzz(false);
      return;
    }
    const next = ticketUseViewFromResult(res.data, toTime, toDateTime);
    setView(next);
    buzz(next.tone === 'success');
    const scanned = res.data;
    if ('event_id' in scanned && scanned.status !== 'other_event' && scanned.event_id !== summaryEvent) setSummaryEvent(scanned.event_id);
    else if (scanned.status === 'used_now') void loadSummary();
  };

  const receive = () => {
    if (busy.current || !lastToken) return;
    void send(lastToken, true);
  };

  const undo = async (reservationId: string, name: string | null) => {
    if (busy.current) return;
    if (!window.confirm(`${name ?? 'この予約者'} の受取を取り消して、未使用に戻します。よろしいですか？`)) return;
    busy.current = true;
    setWorking('undo');
    const res = await staffUndoTicketUse(client, reservationId);
    busy.current = false;
    setWorking(null);
    if (res.error !== null) {
      setNotice({ tone: 'danger', text: res.error, sub: name ?? undefined });
      return;
    }
    setNotice({ tone: 'warning', text: '受取を取り消しました（未使用に戻しました）', sub: name ?? undefined });
    if (view?.reservationId === reservationId) setView(null);
    void loadSummary();
  };

  const submit = (text: string) => {
    setQuery('');
    if (!text.trim()) return;
    void runQuery(text);
  };

  const recentUndoable = (summary?.recent ?? []).filter((r) => r.by_me || isAdmin);

  return (
    <div>
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', lineHeight: 1.7, marginBottom: 12 }}>
        予約者のチケット画面のQRを読むだけで、支払いも受け取りもここで受け付けます（企画を選ぶ必要はありません）。<strong>緑の「受取OK」が出た人にだけ</strong>渡してください。まだ支払っていない人は黄色で金額が出るので、代金を受け取ってからボタンを押してください。
      </p>

      <button
        type="button"
        className="btn btn-primary"
        onClick={() => { setNotice(null); setCameraOpen(true); }}
        disabled={working !== null}
        style={{ width: '100%', fontSize: '1.15rem', padding: '16px 18px', marginBottom: 12 }}
      >
        <Camera size={22} aria-hidden="true" />カメラでQRを読む
      </button>

      <div style={{ position: 'relative', marginBottom: 14 }}>
        <ScanLine
          size={20}
          aria-hidden="true"
          style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }}
        />
        <input
          ref={inputRef}
          type="text"
          autoComplete="off"
          spellCheck={false}
          className="form-input"
          aria-label="受取QR（USBスキャナーで読む）"
          placeholder="USBスキャナーで読む場合はここ"
          value={query}
          onChange={(e) => {
            const value = e.target.value;
            if (looksLikeImeInput(value)) {
              setQuery('');
              setView(null);
              setNotice({ tone: 'danger', text: IME_MESSAGE });
              return;
            }
            setQuery(value);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            submit(e.currentTarget.value);
          }}
          style={{ padding: '12px 12px 12px 40px', width: '100%' }}
        />
      </div>

      <div aria-live="polite">
        {working === 'scan' && <p role="status" style={{ color: 'var(--text-secondary)', marginBottom: 10 }}>確認しています…</p>}
        {notice && <DeskBand {...notice} />}
      </div>

      {view && (
        <UseResultPanel
          view={view}
          undoing={working === 'undo'}
          receiving={working === 'receive'}
          onReceive={view.canReceive && lastToken ? receive : null}
          onUndo={view.tone === 'success' && view.reservationId ? () => void undo(view.reservationId!, view.studentName) : null}
          onNext={() => { setView(null); setNotice(null); setCameraOpen(true); }}
        />
      )}

      <div style={{ borderTop: '1px solid var(--card-border)', paddingTop: 14, marginTop: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
          <div style={{ fontSize: '1.05rem' }}>
            {summary ? (
              <>
                受取済み <strong>{summary.used_count}</strong> / {summary.total_count}人
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>（今日あなた {summary.used_today_by_me}件）</span>
              </>
            ) : '集計を読み込んでいます…'}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadSummary()}>
            <RefreshCw size={14} aria-hidden="true" />更新
          </button>
        </div>
        {summaryError && (
          <p role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.88rem', marginBottom: 8 }}>
            集計を読み込めませんでした：{summaryError}
          </p>
        )}
        {recentUndoable.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 4 }} aria-label="直前の受取">
            {recentUndoable.map((item) => {
              const tags = recentUseTags(item);
              return (
              <li key={item.reservation_id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '6px 4px', fontSize: '0.95rem' }}>
                <span style={{ color: 'var(--text-secondary)' }}>{isoToJstTime(item.used_at)}</span>
                {tags.ticketKind && <Tag text={tags.ticketKind} color={KIND_COLOR[tags.ticketKind]} />}
                <Tag text={tags.action} color={ACTION_COLOR[tags.action]} />
                <span>
                  {item.student_name ?? '（氏名なし）'}
                  {item.student_number ? `（${item.student_number}）` : ''}
                  {item.ticket_option_label ? ` ${item.ticket_option_label}` : ''}
                </span>
                {isAdmin && !item.by_me && item.used_by_name && (
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{item.used_by_name}</span>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ marginLeft: 'auto' }}
                  disabled={working !== null}
                  onClick={() => void undo(item.reservation_id, item.student_name)}
                >
                  取消
                </button>
              </li>
              );
            })}
          </ul>
        )}
      </div>

      {cameraOpen && (
        <QrCameraScanner
          title="予約者のチケット画面の受取QRを枠の中に写してください"
          fallbackHint={CAMERA_FALLBACK_HINT}
          rejectHint={CAMERA_REJECT_HINT}
          ariaLabel="受取QRの読み取り"
          onDetect={(text) => {
            const ok = Boolean(reservationTokenFromScan(text));
            if (ok) {
              setCameraOpen(false);
              void runQuery(text);
            }
            return ok;
          }}
          onClose={() => setCameraOpen(false)}
        />
      )}
    </div>
  );
}
