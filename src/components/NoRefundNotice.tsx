import { Ban } from 'lucide-react';

/** 支払いが必要な企画の注意：返金なし・予約した日時以外では受け取れない */
export const NO_REFUND_NOTICE =
  '支払った後の返金はできません。受け取れるのは予約した日時だけです。当日来られなかった場合も、別の日に受け取ったり返金を受けたりすることはできません。';

export default function NoRefundNotice({ style }: { style?: React.CSSProperties }) {
  return (
    <div
      role="note"
      style={{
        display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 10,
        fontSize: '0.85rem', lineHeight: 1.7, fontWeight: 700,
        color: 'var(--color-danger)', background: 'var(--color-danger-bg)', border: '1px solid var(--color-danger-border)',
        ...style,
      }}
    >
      <Ban size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 3 }} />
      <span>{NO_REFUND_NOTICE}</span>
    </div>
  );
}
