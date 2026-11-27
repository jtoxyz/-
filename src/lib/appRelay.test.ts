import test from 'node:test'
import assert from 'node:assert/strict'
import { runAppLogin, runAppLogout, type RelayApi, type RelayState } from './appRelay.ts'

const NEXT = 'https://xn--v8jk7cufve.jp/mypage'
const NONCE = '0123456789abcdef0123456789abcdef'

// がっけんぽ.jp の app-shell-relay.js の代わり(# の読み方と合言葉の確かめ方だけ)
function fakeRelay(state: Partial<RelayState> = {}, nonceOk = true): RelayApi & { checked: Array<[string | null, string]> } {
  const checked: Array<[string | null, string]> = []
  return {
    checked,
    parseRelayHash: () => ({ token: 'id-token', nonce: NONCE, next: NEXT, rest: ['gijiroku'], ...state }),
    checkRelayNonce: (hashNonce, cookie) => {
      checked.push([hashNonce, cookie])
      return nonceOk
    },
  }
}

function fakeApp() {
  const calls: string[] = []
  return { calls, app: { relayNext: () => { calls.push('relayNext') }, relayFail: () => { calls.push('relayFail') } } }
}

function loginDeps(overrides: Partial<Parameters<typeof runAppLogin>[0]> = {}) {
  const { calls, app } = fakeApp()
  const signIns: string[] = []
  const replaced: string[] = []
  const deps = {
    relay: fakeRelay(),
    app,
    hash: '#t=id-token&n=' + NONCE,
    cookie: 'gakkenpo_relay_nonce=' + NONCE,
    signInWithIdToken: async (token: string) => {
      calls.push('signIn')
      signIns.push(token)
      return { error: null }
    },
    replace: (url: string) => { replaced.push(url) },
    ...overrides,
  }
  return { deps, calls, signIns, replaced }
}

test('トークンと合言葉が正しければ、1回だけログインしてから次のサイトへ', async () => {
  const { deps, calls, signIns, replaced } = loginDeps()
  const result = await runAppLogin(deps)
  assert.equal(result, 'ok')
  assert.deepEqual(signIns, ['id-token'])
  assert.deepEqual(calls, ['signIn', 'relayNext'])
  assert.deepEqual(replaced, [])
})

test('合言葉は # の n と この端末の Cookie で確かめる', async () => {
  const relay = fakeRelay()
  const { deps } = loginDeps({ relay, cookie: 'a=1; gakkenpo_relay_nonce=' + NONCE })
  await runAppLogin(deps)
  assert.deepEqual(relay.checked, [[NONCE, 'a=1; gakkenpo_relay_nonce=' + NONCE]])
})

test('合言葉が合わなければログインせず、元のページへ(ログアウトさせない)', async () => {
  const { deps, calls, signIns, replaced } = loginDeps({ relay: fakeRelay({}, false) })
  const result = await runAppLogin(deps)
  assert.equal(result, 'nonce-mismatch')
  assert.deepEqual(signIns, [])
  assert.deepEqual(calls, [])
  assert.deepEqual(replaced, [NEXT])
})

test('トークンがなければ、ログインせずに元のページへ', async () => {
  const { deps, calls, signIns, replaced } = loginDeps({ relay: fakeRelay({ token: null }) })
  const result = await runAppLogin(deps)
  assert.equal(result, 'no-token')
  assert.deepEqual(signIns, [])
  assert.deepEqual(calls, [])
  assert.deepEqual(replaced, [NEXT])
})

test('ログインに失敗したら relayFail', async () => {
  const { deps, calls, replaced } = loginDeps({
    signInWithIdToken: async () => ({ error: new Error('invalid token') }),
  })
  const result = await runAppLogin(deps)
  assert.equal(result, 'error')
  assert.deepEqual(calls, ['relayFail'])
  assert.deepEqual(replaced, [])
})

test('ログインの途中で例外が出ても relayFail', async () => {
  const { deps, calls } = loginDeps({
    signInWithIdToken: async () => { throw new Error('network') },
  })
  assert.equal(await runAppLogin(deps), 'error')
  assert.deepEqual(calls, ['relayFail'])
})

test('ログインが返ってこなければ、待ちすぎずに relayFail', async () => {
  const { deps, calls } = loginDeps({
    signInWithIdToken: () => new Promise(() => {}),
    timeoutMs: 10,
  })
  assert.equal(await runAppLogin(deps), 'error')
  assert.deepEqual(calls, ['relayFail'])
})

test('リレーの関数が読めなかったら、ログインせずに relayFail', async () => {
  const { deps, calls, signIns } = loginDeps({ relay: null })
  assert.equal(await runAppLogin(deps), 'error')
  assert.deepEqual(signIns, [])
  assert.deepEqual(calls, ['relayFail'])
})

test('ログアウト:先に端末の通知を外し、両方のクライアントから抜けてから次へ', async () => {
  const { calls, app } = fakeApp()
  await runAppLogout({
    app,
    unlinkDevice: async () => { calls.push('unlink') },
    signOuts: [async () => { calls.push('signOut:student') }, async () => { calls.push('signOut:admin') }],
  })
  assert.equal(calls[0], 'unlink')
  assert.deepEqual(calls.slice(1, 3).sort(), ['signOut:admin', 'signOut:student'])
  assert.equal(calls[3], 'relayNext')
  assert.equal(calls.length, 4)
})

test('ログアウト:どこかで失敗しても、残りを済ませて次へ', async () => {
  const { calls, app } = fakeApp()
  await runAppLogout({
    app,
    unlinkDevice: async () => { throw new Error('offline') },
    signOuts: [async () => { throw new Error('x') }, async () => { calls.push('signOut:admin') }, () => new Promise(() => {})],
    timeoutMs: 10,
  })
  assert.deepEqual(calls, ['signOut:admin', 'relayNext'])
})
