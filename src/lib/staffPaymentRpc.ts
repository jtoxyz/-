import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  FindResult,
  PaymentConfirmMode,
  PaymentSummary,
  ReceiveResult,
  UndoResult,
} from '@/lib/staffPaymentScan';
import type { StaffUseResult, TicketUseConfirmMode, TicketUseSummary } from '@/lib/staffTicketUse';

/** 受付（スタッフ確認方式）の支払いRPC。失敗は例外にせず error 文字列で返す */
export type RpcResult<T> = { data: T; error: null } | { data: null; error: string };

async function call<T>(
  client: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<RpcResult<T>> {
  const { data, error } = await client.rpc(fn, args);
  if (error) return { data: null, error: error.message };
  return { data: data as T, error: null };
}

export const findPaymentTarget = (client: SupabaseClient, eventId: string | null, query: string) =>
  call<FindResult>(client, 'staff_find_payment_target', { p_event_id: eventId, p_query: query });

export const receivePayment = (client: SupabaseClient, reservationIds: string[]) =>
  call<ReceiveResult>(client, 'staff_receive_payment', { p_reservation_ids: reservationIds });

export const undoPayment = (client: SupabaseClient, reservationId: string) =>
  call<UndoResult>(client, 'staff_undo_payment', { p_reservation_id: reservationId });

export const getPaymentSummary = (client: SupabaseClient, eventId: string, date?: string) =>
  call<PaymentSummary>(client, 'staff_get_payment_summary', {
    p_event_id: eventId,
    ...(date ? { p_date: date } : {}),
  });

/** 企画ごとの確認方式。エラー時・RPCがない時は {}（呼び出し側は無い企画を 'student_scan' とみなす） */
export async function getPaymentConfirmModes(
  client: SupabaseClient,
  eventIds: string[],
): Promise<Record<string, PaymentConfirmMode>> {
  if (eventIds.length === 0) return {};
  try {
    const { data, error } = await client.rpc('get_event_payment_confirm_modes', { p_event_ids: eventIds });
    if (error || !Array.isArray(data)) return {};
    const modes: Record<string, PaymentConfirmMode> = {};
    for (const row of data as { event_id: string; payment_confirm_mode: PaymentConfirmMode }[]) {
      modes[row.event_id] = row.payment_confirm_mode;
    }
    return modes;
  } catch {
    return {};
  }
}

// ---- 受取受付（係が予約者のQRを読んで使用済みにする方式） ----

export const staffUseTicket = (client: SupabaseClient, eventId: string | null, query: string) =>
  call<StaffUseResult>(client, 'staff_use_ticket', { p_event_id: eventId, p_query: query });

/**
 * 受取受付で支払いもまとめて受け付ける。receive=false は staffUseTicket と同じ（未払いなら金額付きで返す）。
 * receive=true は未払いなら代金を受領してそのまま使用済みにする（使用済みにできなければ受領もしない）。
 * DBにまだ関数がないときは staffUseTicket に戻す（支払いボタンは出ない）。
 */
export async function staffReceiveAndUseTicket(
  client: SupabaseClient,
  eventId: string | null,
  query: string,
  receive: boolean,
): Promise<RpcResult<StaffUseResult>> {
  const res = await call<StaffUseResult>(client, 'staff_receive_and_use_ticket', {
    p_event_id: eventId,
    p_query: query,
    p_receive: receive,
  });
  if (res.error !== null && !receive && /staff_receive_and_use_ticket/.test(res.error)) {
    return staffUseTicket(client, eventId, query);
  }
  return res;
}

export const staffUndoTicketUse = (client: SupabaseClient, reservationId: string) =>
  call<{ reservation_id: string; student_name: string | null }>(client, 'staff_undo_ticket_use', {
    p_reservation_id: reservationId,
  });

export const getTicketUseSummary = (client: SupabaseClient, eventId: string) =>
  call<TicketUseSummary>(client, 'staff_get_ticket_use_summary', { p_event_id: eventId });

/** 企画ごとの受取方式。エラー時・RPCがない時は {}（呼び出し側は無い企画を 'student' とみなす） */
export async function getTicketUseModes(
  client: SupabaseClient,
  eventIds: string[],
): Promise<Record<string, TicketUseConfirmMode>> {
  if (eventIds.length === 0) return {};
  try {
    const { data, error } = await client.rpc('get_event_ticket_use_modes', { p_event_ids: eventIds });
    if (error || !Array.isArray(data)) return {};
    const modes: Record<string, TicketUseConfirmMode> = {};
    for (const row of data as { event_id: string; ticket_use_confirm_mode: TicketUseConfirmMode }[]) {
      modes[row.event_id] = row.ticket_use_confirm_mode;
    }
    return modes;
  } catch {
    return {};
  }
}
