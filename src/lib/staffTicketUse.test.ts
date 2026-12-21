import test from 'node:test'
import assert from 'node:assert/strict'
import { recentUseTags, staffTicketUseQrUrl, ticketUseViewFromResult, type StaffUseResult } from './staffTicketUse.ts'

const time = (iso: string | null) => (iso ? iso.slice(11, 16) : '')

const base = {
  event_id: 'e1',
  event_title: 'マグロ企画',
  reservation_id: 'r1',
  student_name: '山田太郎',
  student_number: '25A001',
  ticket_option_label: 'アンケート回答',
  slot_label: '12/2',
  use_starts_at: '2026-12-02T12:10:00+09:00',
  use_ends_at: '2026-12-02T15:00:00+09:00',
}

test('受取QRのURLは /staff?u= にトークンを入れる', () => {
  assert.equal(
    staffTicketUseQrUrl('https://example.com', 'f0000001-0000-4000-8000-000000000000'),
    'https://example.com/staff?u=f0000001-0000-4000-8000-000000000000',
  )
})

test('今使用済みにしたときだけ緑で「渡してください」', () => {
  const v = ticketUseViewFromResult({ ...base, status: 'used_now', used_at: '2026-12-02T12:15:00+09:00' }, time)
  assert.equal(v.tone, 'success')
  assert.match(v.headline, /渡してください/)
  assert.equal(v.studentName, '山田太郎')
  assert.equal(v.optionLabel, 'アンケート回答')
  assert.equal(v.reservationId, 'r1')
})

test('使用済みは赤で、誰がいつ受け付けたかを出す', () => {
  const r = (over: Partial<Extract<StaffUseResult, { status: 'already_used' }>>): StaffUseResult => ({
    ...base,
    status: 'already_used',
    used_at: '2026-12-02T12:20:00+09:00',
    used_by_me: false,
    used_by_self: false,
    used_by_name: null,
    ...over,
  })
  assert.equal(ticketUseViewFromResult(r({}), time).tone, 'danger')
  assert.match(ticketUseViewFromResult(r({}), time).headline, /渡さないで/)
  assert.equal(ticketUseViewFromResult(r({ used_by_me: true }), time).detail, '12:20 にあなたが受付済み')
  assert.equal(ticketUseViewFromResult(r({ used_by_self: true }), time).detail, '12:20 に本人がボタンで使用済み')
  assert.equal(ticketUseViewFromResult(r({ used_by_name: '係A' }), time).detail, '12:20 に係Aさんが受付済み')
  assert.equal(ticketUseViewFromResult(r({ used_at: null }), time).detail, '時刻不明 に使用済み')
})

test('渡してはいけない結果はすべて赤か黄', () => {
  const cases: StaffUseResult[] = [
    { status: 'not_found' },
    { status: 'other_event', event_id: 'e2', event_title: '別企画' },
    { ...base, status: 'unpaid', payment_status: 'pending' },
    { ...base, status: 'unpaid', payment_status: 'expired' },
    { ...base, status: 'cancelled' },
    { ...base, status: 'blocked' },
    { ...base, status: 'not_ready' },
    { ...base, status: 'not_yet' },
    { ...base, status: 'ended' },
  ]
  for (const c of cases) {
    const v = ticketUseViewFromResult(c, time)
    assert.notEqual(v.tone, 'success', c.status)
    assert.ok(v.headline.length > 0)
  }
  assert.match(ticketUseViewFromResult({ ...base, status: 'not_yet' }, time).detail ?? '', /12:10 から/)
})

test('別の日の券は赤で、券の日付と受取開始の日時を出す', () => {
  const dateTime = (iso: string | null) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)} ${iso.slice(11, 16)}` : '')
  const day2 = { ...base, slot_label: '12月3日', use_starts_at: '2026-12-03T12:10:00+09:00', use_ends_at: '2026-12-03T15:00:00+09:00' }
  const v = ticketUseViewFromResult({ ...day2, status: 'not_yet' }, time, dateTime)
  assert.equal(v.tone, 'danger')
  assert.match(v.headline, /渡さないで/)
  assert.equal(v.detail, '「12月3日」の券です。12/03 12:10 から受け取れます（使用済みにはしていません）')
  const e = ticketUseViewFromResult({ ...base, status: 'ended' }, time, dateTime)
  assert.equal(e.detail, '「12/2」の券です。受取は 12/02 15:00 までです。管理者に回してください')
  assert.match(ticketUseViewFromResult({ status: 'other_event', event_id: 'e2', event_title: '別企画' }, time).detail ?? '', /別企画/)
})

test('未払い（期限内）で係が受け取れるときは黄で金額を出し、受け取りボタンを出す', () => {
  const v = ticketUseViewFromResult({ ...base, status: 'unpaid', payment_status: 'pending', amount_yen: 100, can_receive: true }, time)
  assert.equal(v.tone, 'warning')
  assert.match(v.headline, /100円/)
  assert.equal(v.canReceive, true)
  assert.equal(v.amountYen, 100)
})

test('未払いでも受け取れない（期限切れ・旧RPC）ときはボタンを出さない', () => {
  assert.equal(ticketUseViewFromResult({ ...base, status: 'unpaid', payment_status: 'pending' }, time).canReceive, false)
  assert.equal(
    ticketUseViewFromResult({ ...base, status: 'unpaid', payment_status: 'expired', amount_yen: 100, can_receive: true }, time).canReceive,
    false,
  )
})

test('支払いと受取を一度に受け付けたら緑で、受け取った金額を出す', () => {
  const v = ticketUseViewFromResult(
    { ...base, status: 'used_now', used_at: '2026-12-02T12:15:00+09:00', paid_now: true, amount_yen: 100 },
    time,
  )
  assert.equal(v.tone, 'success')
  assert.match(v.headline, /渡してください/)
  assert.match(v.detail ?? '', /100円/)
  assert.equal(v.canReceive, false)
})

test('受取時間外で代金を受け取らなかったときは、その旨を出す', () => {
  const v = ticketUseViewFromResult({ ...base, status: 'not_yet', payment_not_taken: true }, time)
  assert.equal(v.tone, 'danger')
  assert.match(v.detail ?? '', /代金は受け取り済みにしていません/)
})

test('受取時間前に代金を受け取ったときは「支払いOK・まだ渡さない」と受取開始を出す', () => {
  const v = ticketUseViewFromResult({ ...base, status: 'not_yet', paid_now: true, amount_yen: 100 }, time)
  assert.equal(v.tone, 'warning')
  assert.match(v.headline, /支払いを受け付けました/)
  assert.match(v.headline, /まだ渡さないで/)
  assert.match(v.detail ?? '', /12:10 から/)
  assert.equal(v.canReceive, false)
})

test('未払いが複数あるときは件数も出す', () => {
  const v = ticketUseViewFromResult(
    { ...base, status: 'unpaid', payment_status: 'pending', amount_yen: 200, pending_count: 2, can_receive: true },
    time,
  )
  assert.match(v.headline, /200円/)
  assert.match(v.detail ?? '', /2件分/)
})

test('結果に券の種類（予約券・当日券）と、今回受け付けた内容（受取・支払い・支払い＋受取）を付ける', () => {
  const at = '2026-12-02T12:15:00+09:00'
  const used = ticketUseViewFromResult({ ...base, status: 'used_now', used_at: at, ticket_type: 'reservation' }, time)
  assert.equal(used.ticketKind, '予約券')
  assert.equal(used.action, '受取')

  const both = ticketUseViewFromResult({ ...base, status: 'used_now', used_at: at, ticket_type: 'walkin', paid_now: true, amount_yen: 100 }, time)
  assert.equal(both.ticketKind, '当日券')
  assert.equal(both.action, '支払い＋受取')

  const payOnly = ticketUseViewFromResult({ ...base, status: 'not_yet', ticket_type: 'walkin', paid_now: true, amount_yen: 100 }, time)
  assert.equal(payOnly.action, '支払い')

  const unpaid = ticketUseViewFromResult({ ...base, status: 'unpaid', payment_status: 'pending', ticket_type: 'walkin', amount_yen: 100, can_receive: true }, time)
  assert.equal(unpaid.ticketKind, '当日券')
  assert.equal(unpaid.action, '未払い')

  const refused = ticketUseViewFromResult({ ...base, status: 'ended' }, time)
  assert.equal(refused.ticketKind, null)
  assert.equal(refused.action, null)
})

test('直前の一覧の行にも券の種類と受け付けた内容を付ける', () => {
  assert.deepEqual(recentUseTags({ ticket_type: 'walkin', paid_same_day: true }), { ticketKind: '当日券', action: '支払い＋受取' })
  assert.deepEqual(recentUseTags({ ticket_type: 'reservation', paid_same_day: false }), { ticketKind: '予約券', action: '受取' })
  assert.deepEqual(recentUseTags({}), { ticketKind: null, action: '受取' })
})
