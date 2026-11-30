'use client';

import { useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import { Maximize2, X } from 'lucide-react';
import { useFullscreenOverlay } from '@/hooks/useFullscreenOverlay';
import { staffTicketUseQrUrl } from '@/lib/staffTicketUse';

const noopSubscribe = () => () => {};

/**
 * 「受取の係が確認する」企画で、予約者がチケット画面に出す受取QR。
 * 係が読み取ると使用済みになり、親の画面が使用済みの表示に切り替わる（このQRは消える）。
 */
export default function TicketUseQr({ publicToken, note }: { publicToken: string; note: string | null }) {
  // origin はブラウザでしか分からない。サーバー描画では空にして、ブラウザで描き直す（食い違いを避ける）
  const origin = useSyncExternalStore(noopSubscribe, () => window.location.origin, () => '');
  const url = origin ? staffTicketUseQrUrl(origin, publicToken) : '';
  const [fullscreen, setFullscreen] = useState(false);

  useFullscreenOverlay(fullscreen, () => setFullscreen(false));

  return (
    <div style={{ marginTop: 16, textAlign: 'center' }}>
      <div style={{ fontWeight: 900, fontSize: '1.1rem' }}>受取でこのQRを係に見せてください</div>
      <div style={{ marginTop: 10 }}>
        {url ? (
          <button
            type="button"
            className="qr-frame qr-frame-button"
            onClick={() => setFullscreen(true)}
            aria-label="受取QRを全画面で表示"
          >
            <QRCodeSVG value={url} size={240} level="M" includeMargin />
          </button>
        ) : (
          <div style={{ padding: 24 }} role="status"><div className="loading-spinner" /></div>
        )}
      </div>
      <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Maximize2 size={13} aria-hidden="true" />タップすると大きく表示します
      </div>
      {note && (
        <p style={{ marginTop: 8, fontSize: '0.85rem', color: 'var(--color-warning)', fontWeight: 700 }}>{note}</p>
      )}
      <p style={{ marginTop: 8, fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
        係が読み取ると、この画面が自動で「使用しました」に切り替わります。自分でボタンを押す必要はありません。
      </p>

      {fullscreen && url && typeof document !== 'undefined' && createPortal(
        <div className="qr-fullscreen" role="dialog" aria-modal="true" aria-label="受取QR（全画面）">
          <button
            type="button"
            className="qr-fullscreen-close"
            onClick={() => setFullscreen(false)}
            aria-label="閉じる"
            autoFocus
          >
            <X size={28} aria-hidden="true" />
          </button>
          <div className="qr-fullscreen-body">
            <div className="qr-fullscreen-code">
              <QRCodeSVG value={url} size={1024} level="M" includeMargin />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
