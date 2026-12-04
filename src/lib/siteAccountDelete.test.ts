import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_DELETE_MESSAGE, deleteSiteAccount, type SiteAccountDeleteDeps } from './siteAccountDelete.ts'

const RETURN_URL = 'https://committee-reservation.pages.dev/'

function deps(overrides: Partial<SiteAccountDeleteDeps> = {}) {
  const calls: string[] = []
  const value: SiteAccountDeleteDeps = {
    inApp: false,
    app: null,
    returnUrl: RETURN_URL,
    deleteAccount: async () => {
      calls.push('rpc')
      return { error: null }
    },
    signOutLocal: async () => {
      calls.push('signOutLocal')
    },
    ...overrides,
  }
  return { calls, value }
}

test('ブラウザ:予約サイトのアカウントを消してから、この画面のログインを抜ける', async () => {
  const { calls, value } = deps()
  assert.deepEqual(await deleteSiteAccount(value), { kind: 'deleted' })
  assert.deepEqual(calls, ['rpc', 'signOutLocal'])
})

test('アプリの中で GakkenpoApp.deleteAccount があれば、それに任せる(3つのサイトをまとめて消す)', async () => {
  const { calls, value } = deps({
    inApp: true,
    app: { deleteAccount: async (url: string) => { calls.push(`app.deleteAccount ${url}`) } },
  })
  assert.deepEqual(await deleteSiteAccount(value), { kind: 'app' })
  assert.deepEqual(calls, [`app.deleteAccount ${RETURN_URL}`])
})

test('アプリの中でも、古い版で deleteAccount が無ければ、予約サイトの分だけ消す', async () => {
  const { calls, value } = deps({ inApp: true, app: {} })
  assert.deepEqual(await deleteSiteAccount(value), { kind: 'deleted' })
  assert.deepEqual(calls, ['rpc', 'signOutLocal'])
})

test('アプリの削除が始められなければ、予約サイトだけ消したりせずに知らせる', async () => {
  const { calls, value } = deps({
    inApp: true,
    app: { deleteAccount: async () => { throw new Error('busy') } },
  })
  const result = await deleteSiteAccount(value)
  assert.equal(result.kind, 'error')
  assert.deepEqual(calls, [])
})

test('管理者は消せない:関数の答えをそのまま出し、ログインはそのまま', async () => {
  const { calls, value } = deps({
    deleteAccount: async () => {
      calls.push('rpc')
      return { error: { message: ADMIN_DELETE_MESSAGE } }
    },
  })
  assert.deepEqual(await deleteSiteAccount(value), { kind: 'error', message: ADMIN_DELETE_MESSAGE })
  assert.deepEqual(calls, ['rpc'])
})

test('ほかの失敗(通信など)は、やさしい言葉で知らせ、ログインはそのまま', async () => {
  const { calls, value } = deps({
    deleteAccount: async () => {
      calls.push('rpc')
      throw new Error('Failed to fetch')
    },
  })
  const result = await deleteSiteAccount(value)
  assert.equal(result.kind, 'error')
  assert.match(result.kind === 'error' ? result.message : '', /もう一度/)
  assert.deepEqual(calls, ['rpc'])
})

test('消せたあとにサインアウトが失敗しても、消せたことにする', async () => {
  const { value } = deps({ signOutLocal: async () => { throw new Error('x') } })
  assert.deepEqual(await deleteSiteAccount(value), { kind: 'deleted' })
})

test('deleteSiteAccount:審査用アカウントで review_password_required の文言はそのまま出す(何も消さない)', async () => {
  const message = 'このアカウントは、がっけんぽ.jp のマイページの設定の「アカウントを削除」から、パスワードを入れて削除してください'
  const { calls, value } = deps({
    inApp: true,
    app: { deleteAccount: async () => { calls.push('app.deleteAccount'); throw Object.assign(new Error(message), { code: 'review_password_required' }) } },
  })
  assert.deepEqual(await deleteSiteAccount(value), { kind: 'error', message })
  assert.deepEqual(calls, ['app.deleteAccount'])
})

test('deleteSiteAccount:ほかのアプリの失敗は、今までどおり共通の文言', async () => {
  const { value } = deps({
    inApp: true,
    app: { deleteAccount: async () => { throw Object.assign(new Error('内部の文言'), { code: 'other' }) } },
  })
  const result = await deleteSiteAccount(value)
  assert.equal(result.kind, 'error')
  assert.notEqual((result as { message: string }).message, '内部の文言')
})
