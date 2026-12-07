import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAdminAlert } from './adminAlert.ts';

const ok = {
  kind: 'admin_alert',
  emails: ['Admin@ge.osaka-sandai.ac.jp', 'admin@ge.osaka-sandai.ac.jp', ' other@example.com '],
  title: '新しい通報があります',
  body: '投稿への通報が届きました。24時間以内に確認してください',
  url: 'https://xn--v8jk7cufve.jp/admin?tab=reports',
};

test('正しい形なら、メールアドレスを小文字にして重ねを外す', () => {
  const r = parseAdminAlert(ok);
  assert.notEqual(typeof r, 'string');
  if (typeof r === 'string') return;
  assert.deepEqual(r.emails, ['admin@ge.osaka-sandai.ac.jp', 'other@example.com']);
  assert.equal(r.title, ok.title);
  assert.equal(r.url, ok.url);
});

test('kind が違う・本文がないときは送らない', () => {
  assert.equal(typeof parseAdminAlert(null), 'string');
  assert.equal(typeof parseAdminAlert({ ...ok, kind: 'new_event' }), 'string');
});

test('相手がいない・形がおかしいメールだけのときは送らない', () => {
  assert.equal(typeof parseAdminAlert({ ...ok, emails: [] }), 'string');
  assert.equal(typeof parseAdminAlert({ ...ok, emails: ['だれか', 3] }), 'string');
  assert.equal(typeof parseAdminAlert({ ...ok, emails: 'admin@ge.osaka-sandai.ac.jp' }), 'string');
});

test('相手が多すぎるときは送らない', () => {
  const emails = Array.from({ length: 51 }, (_, i) => `a${i}@example.com`);
  assert.equal(typeof parseAdminAlert({ ...ok, emails }), 'string');
});

test('がっけんぽ.jp 以外のページを開く通知は送らない', () => {
  assert.equal(typeof parseAdminAlert({ ...ok, url: 'https://evil.example.com/admin' }), 'string');
  assert.equal(typeof parseAdminAlert({ ...ok, url: 'javascript:alert(1)' }), 'string');
  assert.equal(typeof parseAdminAlert({ ...ok, url: 'https://www.xn--v8jk7cufve.jp/admin' }), 'object');
});

test('題名・本文が空や長すぎるときは送らない', () => {
  assert.equal(typeof parseAdminAlert({ ...ok, title: '  ' }), 'string');
  assert.equal(typeof parseAdminAlert({ ...ok, body: 'あ'.repeat(201) }), 'string');
});
