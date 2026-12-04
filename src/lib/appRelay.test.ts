import test from 'node:test'
import assert from 'node:assert/strict'
import { runAppDeleteAccount, runAppLogin, runAppLogout, type RelayApi, type RelayState } from './appRelay.ts'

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
    setSession: async () => {
      calls.push('setSession')
      return { error: null as unknown }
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

// ---- アカウントの削除のリレー(/app-delete-account)----

function deleteDeps(overrides: Partial<Parameters<typeof runAppDeleteAccount>[0]> = {}) {
  const { calls, app } = fakeApp()
  const deps = {
    relay: fakeRelay({ token: null }),
    app,
    ready: Promise.resolve(),
    hash: '#n=' + NONCE + '&next=' + encodeURIComponent(NEXT),
    cookie: 'gakkenpo_relay_nonce=' + NONCE,
    hasSession: async () => {
      calls.push('hasSession')
      return true
    },
    deleteAccount: async () => {
      calls.push('delete')
      return { error: null }
    },
    signInWithIdToken: async (token: string) => {
      calls.push('signIn:' + token)
      return { error: null }
    },
    setSession: async (access: string, refresh: string) => {
      calls.push('setSession:' + access + ':' + refresh)
      return { error: null as unknown }
    },
    signOuts: [async () => { calls.push('signOut') }],
    ...overrides,
  }
  return { deps, calls }
}

test('削除:ログインしていれば、削除 → サインアウト → 次のサイトへ の順', async () => {
  const { deps, calls } = deleteDeps()
  assert.equal(await runAppDeleteAccount(deps), 'deleted')
  assert.deepEqual(calls, ['hasSession', 'delete', 'signOut', 'relayNext'])
})

test('削除:アプリの準備(GakkenpoApp.ready)が済むまで何もしない', async () => {
  let resolveReady: () => void = () => {}
  const ready = new Promise<void>((resolve) => { resolveReady = resolve })
  const { deps, calls } = deleteDeps({ ready })
  const running = runAppDeleteAccount(deps)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(calls, [])
  resolveReady()
  assert.equal(await running, 'deleted')
  assert.deepEqual(calls, ['hasSession', 'delete', 'signOut', 'relayNext'])
})

test('削除:失敗したら relayFail(サインアウトもしない。もう一度やり直せるように)', async () => {
  const { deps, calls } = deleteDeps({
    deleteAccount: async () => {
      calls.push('delete')
      return { error: new Error('管理者のアカウントは、ここからは削除できません。') }
    },
  })
  assert.equal(await runAppDeleteAccount(deps), 'error')
  assert.deepEqual(calls, ['hasSession', 'delete', 'relayFail'])
})

test('削除:途中で例外が出ても relayFail', async () => {
  const { deps, calls } = deleteDeps({
    deleteAccount: async () => {
      calls.push('delete')
      throw new Error('network')
    },
  })
  assert.equal(await runAppDeleteAccount(deps), 'error')
  assert.deepEqual(calls, ['hasSession', 'delete', 'relayFail'])
})

test('削除:返ってこなければ、待ちすぎずに relayFail', async () => {
  const { deps, calls } = deleteDeps({
    deleteAccount: () => {
      calls.push('delete')
      return new Promise(() => {})
    },
    timeoutMs: 10,
  })
  assert.equal(await runAppDeleteAccount(deps), 'error')
  assert.deepEqual(calls, ['hasSession', 'delete', 'relayFail'])
})

test('削除:# にトークンがあれば、予約のログインが切れていても、まずその Google アカウントに入り直してから消す', async () => {
  const { deps, calls } = deleteDeps({
    relay: fakeRelay({ token: 'id-token' }),
    hasSession: async () => {
      calls.push('hasSession')
      return false
    },
  })
  assert.equal(await runAppDeleteAccount(deps), 'deleted')
  assert.deepEqual(calls, ['signIn:id-token', 'delete', 'signOut', 'relayNext'])
})

test('削除:予約に(別の人かもしれない)ログインが残っていても、トークンがあれば入り直してから消す(残っていた人は消さない)', async () => {
  const { deps, calls } = deleteDeps({ relay: fakeRelay({ token: 'id-token' }) })
  assert.equal(await runAppDeleteAccount(deps), 'deleted')
  assert.deepEqual(calls, ['signIn:id-token', 'delete', 'signOut', 'relayNext'])
})

test('削除:トークンで入り直せなかった(エラー・例外・返ってこない)→ ログインが残っていても消さずに relayFail', async () => {
  for (const hasSession of [true, false]) {
    for (const signInWithIdToken of [
      async () => ({ error: new Error('invalid') }),
      async () => { throw new Error('network') },
      () => new Promise<{ error: unknown }>(() => {}),
    ]) {
      const { deps, calls } = deleteDeps({
        relay: fakeRelay({ token: 'id-token' }),
        hasSession: async () => hasSession,
        signInWithIdToken,
        timeoutMs: 10,
      })
      assert.equal(await runAppDeleteAccount(deps), 'error')
      assert.deepEqual(calls, ['relayFail'], String(hasSession))
    }
  }
})

test('削除:トークンがなく、予約にもログインしていない → 消せたとは言わずに relayFail', async () => {
  const { deps, calls } = deleteDeps({
    hasSession: async () => {
      calls.push('hasSession')
      return false
    },
  })
  assert.equal(await runAppDeleteAccount(deps), 'not-logged-in')
  assert.deepEqual(calls, ['hasSession', 'relayFail'])
})

test('削除:ログインしているか分からなければ、消さずに relayFail', async () => {
  const { deps, calls } = deleteDeps({
    hasSession: async () => {
      calls.push('hasSession')
      throw new Error('storage')
    },
  })
  assert.equal(await runAppDeleteAccount(deps), 'error')
  assert.deepEqual(calls, ['hasSession', 'relayFail'])
})

test('削除:サインアウトが失敗しても、次のサイトへ進む', async () => {
  const { deps, calls } = deleteDeps({
    signOuts: [async () => { throw new Error('x') }, () => new Promise(() => {}), async () => { calls.push('signOut:2') }],
    timeoutMs: 10,
  })
  assert.equal(await runAppDeleteAccount(deps), 'deleted')
  assert.deepEqual(calls, ['hasSession', 'delete', 'signOut:2', 'relayNext'])
})

test('削除:合言葉が合わなければ(他人が作ったリンク)、何も消さずに relayFail(アプリが「消せた」と言わないように)', async () => {
  const relay = fakeRelay({ token: null }, false)
  const { deps, calls } = deleteDeps({ relay, cookie: 'other=1' })
  assert.equal(await runAppDeleteAccount(deps), 'nonce-mismatch')
  assert.deepEqual(relay.checked, [[NONCE, 'other=1']])
  // サインアウトもしない(他人が作ったリンクで、予約サイトから抜けさせられないように)
  assert.deepEqual(calls, ['relayFail'])
})

test('削除:リレーの関数が読めなかったら、何も消さずに relayFail', async () => {
  const { deps, calls } = deleteDeps({ relay: null })
  assert.equal(await runAppDeleteAccount(deps), 'error')
  assert.deepEqual(calls, ['relayFail'])
})

// ---- 審査用のアカウント(rv=1。Google の証明の代わりに、Supabase のセッションのトークンで入る。議事録は通らない) ----

test('審査用(rv=1):setSession(access, refresh) で入ってから次へ。Google のログインは使わない', async () => {
  const sessions: Array<[string, string]> = []
  const { deps, calls, signIns } = loginDeps({
    relay: fakeRelay({ token: 'sb-access', refreshToken: 'sb-refresh', review: true, rest: [] }),
  })
  deps.setSession = async (a: string, r: string) => { calls.push('setSession'); sessions.push([a, r]); return { error: null } }
  assert.equal(await runAppLogin(deps), 'ok')
  assert.deepEqual(sessions, [['sb-access', 'sb-refresh']])
  assert.deepEqual(signIns, [])
  assert.deepEqual(calls, ['setSession', 'relayNext'])
})

test('審査用で refresh トークンが無い → ログインせずに relayFail', async () => {
  const { deps, calls, signIns } = loginDeps({ relay: fakeRelay({ token: 'sb-access', refreshToken: null, review: true, rest: [] }) })
  assert.equal(await runAppLogin(deps), 'error')
  assert.deepEqual(signIns, [])
  assert.deepEqual(calls, ['relayFail'])
})

test('審査用で setSession が失敗・例外・返ってこない → relayFail', async () => {
  for (const setSession of [
    async () => ({ error: new Error('invalid') as unknown }),
    async (): Promise<{ error: unknown }> => { throw new Error('network') },
    () => new Promise<{ error: unknown }>(() => {}),
  ]) {
    const { deps, calls } = loginDeps({
      relay: fakeRelay({ token: 'sb-access', refreshToken: 'sb-refresh', review: true, rest: [] }),
      setSession,
      timeoutMs: 10,
    })
    assert.equal(await runAppLogin(deps), 'error')
    assert.deepEqual(calls, ['relayFail'])
  }
})

test('審査用で合言葉が合わない → setSession を呼ばずに元のページへ', async () => {
  const { deps, calls, replaced } = loginDeps({ relay: fakeRelay({ token: 'sb-access', refreshToken: 'sb-refresh', review: true, rest: [] }, false) })
  assert.equal(await runAppLogin(deps), 'nonce-mismatch')
  assert.deepEqual(calls, [])
  assert.deepEqual(replaced, [NEXT])
})

test('Google のログイン(rv なし)は今までどおり signInWithIdToken。setSession は使わない', async () => {
  const { deps, calls } = loginDeps({ relay: fakeRelay({ token: 'id-token', refreshToken: 'x', review: false }) })
  assert.equal(await runAppLogin(deps), 'ok')
  assert.deepEqual(calls, ['signIn', 'relayNext'])
})

test('削除(審査用):setSession で入り直してから消す', async () => {
  const { deps, calls } = deleteDeps({ relay: fakeRelay({ token: 'sb-access', refreshToken: 'sb-refresh', review: true }) })
  assert.equal(await runAppDeleteAccount(deps), 'deleted')
  assert.deepEqual(calls, ['setSession:sb-access:sb-refresh', 'delete', 'signOut', 'relayNext'])
})

test('削除(審査用):setSession が失敗・refresh トークンが無い → 何も消さずに relayFail', async () => {
  const failed = deleteDeps({
    relay: fakeRelay({ token: 'sb-access', refreshToken: 'sb-refresh', review: true }),
    setSession: async () => ({ error: new Error('invalid') as unknown }),
  })
  assert.equal(await runAppDeleteAccount(failed.deps), 'error')
  assert.deepEqual(failed.calls, ['relayFail'])
  const noRefresh = deleteDeps({ relay: fakeRelay({ token: 'sb-access', refreshToken: null, review: true }) })
  assert.equal(await runAppDeleteAccount(noRefresh.deps), 'error')
  assert.deepEqual(noRefresh.calls, ['relayFail'])
})
