// 受取受付（係が予約者のQRを読んで使用済みにする方式）の純粋関数。import を持たないので node:test から直接実行できる。

export type TicketUseConfirmMode = 'student' | 'staff'

type Base = {
  event_id: string
  event_title: string
  reservation_id: string
  student_name: string
  student_number: string
  ticket_option_label: string | null
  slot_label: string | null
  use_starts_at: string | null
  use_ends_at: string | null
}

export type StaffUseResult =
  | { status: 'not_found' }
  | { status: 'other_event'; event_id: string; event_title: string }
  | (Base & { status: 'used_now'; used_at: string })
  | (Base & {
      status: 'already_used'
      used_at: string | null
      used_by_me: boolean
      used_by_self: boolean
      used_by_name: string | null
    })
  | (Base & { status: 'unpaid'; payment_status: string | null })
  | (Base & { status: 'cancelled' | 'blocked' | 'not_ready' | 'not_yet' | 'ended' })

export type TicketUseSummary = {
  date: string
  total_count: number
  used_count: number
  used_today_count: number
  used_today_by_me: number
  recent: {
    reservation_id: string
    student_name: string | null
    student_number: string | null
    ticket_option_label: string | null
    used_at: string
    by_me: boolean
    used_by_name: string | null
  }[]
}

/** 予約者のチケット画面に出す受取QRの中身。係がスマホのカメラで読んでも受取受付が開く */
export function staffTicketUseQrUrl(origin: string, publicToken: string): string {
  return `${origin}/staff?u=${encodeURIComponent(publicToken)}`
}

export type TicketUseView = {
  /** 緑＝渡してよい / 赤＝渡さない / 黄＝確認が必要 */
  tone: 'success' | 'danger' | 'warning'
  headline: string
  detail: string | null
  studentName: string | null
  studentNumber: string | null
  optionLabel: string | null
  reservationId: string | null
}

/**
 * 読み取り結果を係向けの表示にする。time は日本時間の「HH:mm」に直す関数（呼び出し側で渡す）。
 * 「渡してよい」は used_now のときだけ。
 */
export function ticketUseViewFromResult(
  result: StaffUseResult,
  time: (iso: string | null) => string,
  /** 日付つきの表示（例「12/3(木) 12:10」）。受取日が違う券の案内に使う。省略時は time */
  dateTime: (iso: string | null) => string = time,
): TicketUseView {
  const empty = { studentName: null, studentNumber: null, optionLabel: null, reservationId: null }
  switch (result.status) {
    case 'not_found':
      return { tone: 'danger', headline: 'チケットが見つかりません', detail: '予約者のチケット画面に出ている受取QRを読んでください', ...empty }
    case 'other_event':
      return { tone: 'danger', headline: '別の企画のチケットです', detail: `「${result.event_title}」のチケットです。渡さないでください`, ...empty }
    default:
      break
  }
  const person = {
    studentName: result.student_name,
    studentNumber: result.student_number,
    optionLabel: result.ticket_option_label,
    reservationId: result.reservation_id,
  }
  switch (result.status) {
    case 'used_now':
      return { tone: 'success', headline: '受取OK　渡してください', detail: `${time(result.used_at)} に使用済みにしました`, ...person }
    case 'already_used': {
      const at = time(result.used_at) || '時刻不明'
      const who = result.used_by_me
        ? 'あなたが受付済み'
        : result.used_by_self
          ? '本人がボタンで使用済み'
          : result.used_by_name
            ? `${result.used_by_name}さんが受付済み`
            : '使用済み'
      return { tone: 'danger', headline: 'すでに使用済みです　渡さないでください', detail: `${at} に${who}`, ...person }
    }
    case 'unpaid':
      return {
        tone: 'danger',
        headline: '支払いが済んでいません　渡さないでください',
        detail: result.payment_status === 'expired' ? '支払期限切れです。管理者に回してください' : '先に支払い受付へ案内してください',
        ...person,
      }
    case 'cancelled':
      return { tone: 'danger', headline: 'キャンセル済みです　渡さないでください', detail: '管理者に回してください', ...person }
    case 'blocked':
      return { tone: 'danger', headline: '利用停止中の利用者です　渡さないでください', detail: '管理者に回してください', ...person }
    case 'not_ready':
      return { tone: 'warning', headline: '受取はまだ始まっていません', detail: '管理画面で受取（チケットの使用）が停止・未開始になっています', ...person }
    case 'not_yet':
      // 別の日の券（例：2日目の券を1日目に持ってきた）もここに入る。使用済みにはしていないので、その日にまた来れば受け取れる
      return {
        tone: 'danger',
        headline: 'まだ受取時間ではありません　渡さないでください',
        detail: [
          result.slot_label ? `「${result.slot_label}」の券です。` : '',
          result.use_starts_at ? `${dateTime(result.use_starts_at)} から受け取れます（使用済みにはしていません）` : '使用済みにはしていません',
        ].join(''),
        ...person,
      }
    case 'ended':
      return {
        tone: 'danger',
        headline: '受取時間が終わっています　渡さないでください',
        detail: [
          result.slot_label ? `「${result.slot_label}」の券です。` : '',
          result.use_ends_at ? `受取は ${dateTime(result.use_ends_at)} までです。` : '',
          '管理者に回してください',
        ].join(''),
        ...person,
      }
  }
}
