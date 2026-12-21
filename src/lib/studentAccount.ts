export type StudentProfile = {
  student_name: string;
  student_number: string;
  university_email: string;
};

export type AccountEvent = {
  id: string;
  title: string;
  description: string | null;
  slot_selection_mode: 'single' | 'multiple';
  payment_required?: boolean | null;
  payment_visit_required?: boolean | null;
  payment_visit_window_days?: number | null;
  /** 受付・受取をスマホだけに限る企画か */
  smartphone_only_ticket?: boolean | null;
};

export type AccountEventSlot = {
  id: string;
  label: string;
  starts_at: string | null;
  ends_at: string | null;
  reservation_status: string;
  walkin_status: string;
  is_enabled: boolean;
  is_reservation_enabled: boolean;
  is_walkin_enabled: boolean;
  remaining_reservation_slots?: number | null;
  remaining_walkin_slots?: number | null;
  reservation_starts_at?: string | null;
  reservation_ends_at?: string | null;
  walkin_starts_at?: string | null;
};

export function formatAccountDate(value: string | null): string {
  if (!value) return '日時未設定';
  return new Date(value).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Tokyo',
  });
}

export function canReserveSlot(slot: AccountEventSlot): boolean {
  return slot.is_enabled && slot.is_reservation_enabled && ['available', 'low_remaining'].includes(slot.reservation_status);
}

export function canGetWalkinSlot(slot: AccountEventSlot): boolean {
  return slot.is_enabled && slot.is_walkin_enabled && ['walkin_available', 'walkin_low_remaining'].includes(slot.walkin_status);
}

export function accountSlotStatus(slot: AccountEventSlot): string {
  if (canReserveSlot(slot)) return slot.reservation_status === 'low_remaining' ? '予約：残りわずか' : '予約受付中';
  if (canGetWalkinSlot(slot)) return slot.walkin_status === 'walkin_low_remaining' ? '当日券：残りわずか' : '当日券受付中';
  if (slot.reservation_status === 'holiday_closed') return '土日祝は予約受付休み';
  if (slot.reservation_status === 'before_open') return '予約受付前';
  if (slot.walkin_status === 'walkin_upcoming') return '当日券受付前';
  if (slot.reservation_status === 'full' || slot.walkin_status === 'walkin_full') return '満席';
  return '受付終了';
}

/** 枠が今選べないとき、いつから何ができるかを一言で説明する（選べる枠・説明できない枠は null） */
export function accountSlotHint(slot: AccountEventSlot): string | null {
  if (canReserveSlot(slot) || canGetWalkinSlot(slot)) return null;
  if (slot.reservation_status === 'before_open' && slot.reservation_starts_at) {
    return `予約は ${formatAccountDate(slot.reservation_starts_at)} から受け付けます`;
  }
  if (slot.walkin_status === 'walkin_upcoming' && slot.walkin_starts_at) {
    const closed = slot.is_reservation_enabled && slot.reservation_status === 'closed' ? '事前予約は終了しました。' : '';
    return `${closed}当日券は ${formatAccountDate(slot.walkin_starts_at)} から受け付けます`;
  }
  return null;
}

/** すべての枠が選べないとき、ページ上部に出す説明。選べる枠があれば null */
export function noSelectableSlotMessage(slots: AccountEventSlot[]): string | null {
  if (slots.length === 0) return null;
  if (slots.some((slot) => canReserveSlot(slot) || canGetWalkinSlot(slot))) return null;
  const upcoming = slots.some((slot) => slot.reservation_status === 'before_open' || slot.walkin_status === 'walkin_upcoming');
  return upcoming
    ? '今は予約・当日券の受付時間外のため、選べる枠がありません。各枠の受付開始日時を確認してください。'
    : 'この企画の受付は終了しました。';
}
