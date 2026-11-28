import test from 'node:test';
import assert from 'node:assert/strict';
import { dayNoticeMessage } from './dayNotices.ts';

const URL = 'https://xn--0kq264i.xn--v8jk7cufve.jp/my-tickets';
const base = { slot_label: null, ends_at: '2026-12-01T04:00:00Z' as string | null, place: null as string | null };

test('支払いの朝のお知らせ:時刻と場所', () => {
  const m = dayNoticeMessage({ ...base, kind: 'payment_visit_morning', event_title: 'クリスマス会',
    starts_at: '2026-12-01T03:30:00Z', place: '学生会館6階' }, '学生会館3階');
  assert.equal(m.title, '今日は支払いの受付日です');
  assert.equal(m.body, 'クリスマス会 の支払いは 12:30〜13:00 に 学生会館6階 で受け付けます');
  assert.equal(m.url, URL);
});

test('支払いの1時間前のお知らせ', () => {
  const m = dayNoticeMessage({ ...base, kind: 'payment_visit_1h', event_title: 'クリスマス会',
    starts_at: '2026-12-01T03:30:00Z', place: '学生会館6階' }, '学生会館3階');
  assert.equal(m.title, 'まもなく支払いの受付時間です');
  assert.equal(m.body, 'クリスマス会 の支払いは 12:30〜13:00 に 学生会館6階 です');
  assert.equal(m.url, URL);
});

test('場所が空なら既定の場所', () => {
  const m = dayNoticeMessage({ ...base, kind: 'payment_visit_morning', event_title: 'クリスマス会',
    starts_at: '2026-12-01T03:30:00Z', place: null }, '学生会館3階');
  assert.match(m.body, /に 学生会館3階 で受け付けます$/);
  const m2 = dayNoticeMessage({ ...base, kind: 'payment_visit_1h', event_title: 'A',
    starts_at: '2026-12-01T03:30:00Z', place: '   ' }, '学生会館3階');
  assert.match(m2.body, /に 学生会館3階 です$/);
});

test('開催日の朝:枠の名前があれば括弧で、なければ省く', () => {
  const a = dayNoticeMessage({ kind: 'event_day_morning', event_title: 'クリスマス会', slot_label: '第1回',
    starts_at: '2026-12-01T03:30:00Z', ends_at: null, place: null }, '学生会館3階');
  assert.equal(a.title, '今日は開催日です');
  assert.equal(a.body, 'クリスマス会(第1回) は 12:30 からです');
  assert.equal(a.url, URL);
  const b = dayNoticeMessage({ kind: 'event_day_morning', event_title: 'クリスマス会', slot_label: null,
    starts_at: '2026-12-01T03:30:00Z', ends_at: null, place: null }, '学生会館3階');
  assert.equal(b.body, 'クリスマス会 は 12:30 からです');
});

test('知らない種類は例外', () => {
  assert.throws(() => dayNoticeMessage({ ...base, kind: 'nope', event_title: 'x', starts_at: '2026-12-01T03:30:00Z' }, '学生会館3階'));
});

test('日本時間で表示する(UTC 15:30 → 0:30)', () => {
  const m = dayNoticeMessage({ ...base, kind: 'payment_visit_morning', event_title: 'X',
    starts_at: '2026-12-01T15:30:00Z', ends_at: '2026-12-01T16:00:00Z', place: 'P' }, '学生会館3階');
  assert.equal(m.body, 'X の支払いは 00:30〜01:00 に P で受け付けます');
});
