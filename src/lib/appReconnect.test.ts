import test from 'node:test'
import assert from 'node:assert/strict'
import { tryAppReconnect, type AppReconnectDeps } from './appReconnect.ts'

type FakeApp = NonNullable<ReturnType<AppReconnectDeps['getApp']>>

function fakeApp(result: unknown, { supports = true, throws = false } = {}) {
  const calls: string[] = []
  const app: FakeApp = {
    supportsNativeLogin: () => supports,
    reconnect: async (isLoggedIn) => {
      calls.push('reconnect')
      if (throws) throw new Error('reconnect')
      calls.push(`isLoggedIn=${await isLoggedIn()}`)
      return result as 'ok' | 'skipped' | 'login'
    },
  }
  return { app, calls }
}

const notLoggedIn = async () => false

test('アプリの中で、アプリのシェルの reconnect の結果をそのまま返す(login なら画面はそのまま待つ)', async () => {
  for (const r of ['ok', 'skipped', 'login'] as const) {
    const { app, calls } = fakeApp(r)
    assert.equal(await tryAppReconnect({ inApp: true, getApp: () => app, isLoggedIn: notLoggedIn, waitMs: 0 }), r)
    assert.deepEqual(calls, ['reconnect', 'isLoggedIn=false'])
  }
})

test('ふつうのブラウザでは何もしない(window.GakkenpoApp があっても使わない)', async () => {
  const { app, calls } = fakeApp('login')
  assert.equal(await tryAppReconnect({ inApp: false, getApp: () => app, isLoggedIn: notLoggedIn, waitMs: 0 }), 'skipped')
  assert.deepEqual(calls, [])
})

test('アプリのログインが準備前・古い版のシェル(reconnect が無い)・シェルが来ない → skipped', async () => {
  const notReady = fakeApp('login', { supports: false })
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => notReady.app, isLoggedIn: notLoggedIn, waitMs: 0 }), 'skipped')
  assert.deepEqual(notReady.calls, [])
  const old = { supportsNativeLogin: () => true } as unknown as FakeApp
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => old, isLoggedIn: notLoggedIn, waitMs: 0 }), 'skipped')
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => undefined, isLoggedIn: notLoggedIn, waitMs: 20 }), 'skipped')
})

test('シェルが失敗した・知らない答えを返した → skipped(いつものログインの案内を出す)', async () => {
  const broken = fakeApp('login', { throws: true })
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => broken.app, isLoggedIn: notLoggedIn, waitMs: 0 }), 'skipped')
  const odd = fakeApp('maybe')
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => odd.app, isLoggedIn: notLoggedIn, waitMs: 0 }), 'skipped')
  const throwing = { supportsNativeLogin: () => { throw new Error('x') }, reconnect: async () => 'login' } as unknown as FakeApp
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => throwing, isLoggedIn: notLoggedIn, waitMs: 0 }), 'skipped')
})

test('シェルが後から読み込まれても、少し待って使う', async () => {
  const { app } = fakeApp('login')
  let ready: FakeApp | undefined
  setTimeout(() => { ready = app }, 10)
  assert.equal(await tryAppReconnect({ inApp: true, getApp: () => ready, isLoggedIn: notLoggedIn, waitMs: 500 }), 'login')
})
