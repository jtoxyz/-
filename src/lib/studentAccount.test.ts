import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type AccountEventSlot, accountSlotHint, noSelectableSlotMessage } from './studentAccount.ts';

const base: AccountEventSlot = {
  id: 's1', label: '12月22日（火）', starts_at: '2026-12-22T11:00:00+09:00', ends_at: '2026-12-22T14:00:00+09:00',
  reservation_status: 'closed', walkin_status: 'walkin_upcoming', is_enabled: true, is_reservation_enabled: true, is_walkin_enabled: true,
  reservation_starts_at: '2026-12-14T00:00:00+09:00', reservation_ends_at: '2026-12-18T23:59:00+09:00', walkin_starts_at: '2026-12-22T12:10:00+09:00',
};

test('事前予約が終わり当日券前の枠は、終了と当日券の開始日時を出す', () => {
  const hint = accountSlotHint(base) ?? '';
  assert.match(hint, /事前予約は終了しました/);
  assert.match(hint, /12\/22.*12:10 から/);
});

test('予約受付前の枠は予約開始日時を出す', () => {
  assert.match(accountSlotHint({ ...base, reservation_status: 'before_open' }) ?? '', /予約は 12\/14.*から/);
});

test('選べる枠には説明を出さない', () => {
  assert.equal(accountSlotHint({ ...base, reservation_status: 'available' }), null);
});

test('全枠が受付時間外なら案内を出し、1枠でも選べれば出さない', () => {
  assert.match(noSelectableSlotMessage([base]) ?? '', /受付時間外/);
  assert.match(noSelectableSlotMessage([{ ...base, walkin_status: 'walkin_closed' }]) ?? '', /終了しました/);
  assert.equal(noSelectableSlotMessage([base, { ...base, id: 's2', reservation_status: 'available' }]), null);
  assert.equal(noSelectableSlotMessage([]), null);
});
