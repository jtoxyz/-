import test from 'node:test'
import assert from 'node:assert/strict'
import { logOutOfSite, type SiteLogoutDeps } from './siteLogout.ts'

const RETURN_URL = 'https://committee-reservation.pages.dev/'

function deps(overrides: Partial<SiteLogoutDeps> & { supports?: boolean; logoutThrows?: boolean } = {}) {
  const calls: string[] = []
  const { supports = true, logoutThrows = false, ...rest } = overrides
  const value: SiteLogoutDeps = {
    inApp: true,
    app: {
      supportsNativeLogin: () => supports,
      logout: async (url: string) => {
        calls.push(`app.logout ${url}`)
        if (logoutThrows) throw new Error('logout')
      },
    },
    returnUrl: RETURN_URL,
    signOutLocal: async () => {
      calls.push('signOutLocal')
    },
    ...rest,
  }
  return { calls, value }
}

test('アプリの中でアプリのログインが使えるときは、アプリに全部から抜けてもらい、この画面のログインは消さない', async () => {
  const { calls, value } = deps()
  assert.equal(await logOutOfSite(value), 'app')
  assert.deepEqual(calls, [`app.logout ${RETURN_URL}`])
})

test('アプリの中でも、アプリのログインがまだ使えない版なら、今までどおりこの画面だけ抜ける', async () => {
  const { calls, value } = deps({ supports: false })
  assert.equal(await logOutOfSite(value), 'local')
  assert.deepEqual(calls, ['signOutLocal'])
})

test('ふつうのブラウザでは、window.GakkenpoApp があっても使わない', async () => {
  const { calls, value } = deps({ inApp: false })
  assert.equal(await logOutOfSite(value), 'local')
  assert.deepEqual(calls, ['signOutLocal'])
})

test('window.GakkenpoApp が無いときは、この画面だけ抜ける', async () => {
  const { calls, value } = deps({ app: undefined })
  assert.equal(await logOutOfSite(value), 'local')
  assert.deepEqual(calls, ['signOutLocal'])
})

test('アプリのログアウトを始められなかったときは、この画面だけでも抜ける', async () => {
  const { calls, value } = deps({ logoutThrows: true })
  assert.equal(await logOutOfSite(value), 'local')
  assert.deepEqual(calls, [`app.logout ${RETURN_URL}`, 'signOutLocal'])
})

test('supportsNativeLogin が例外を投げても、この画面だけ抜ける', async () => {
  const { calls, value } = deps({
    app: {
      supportsNativeLogin: () => {
        throw new Error('broken')
      },
      logout: async () => {
        calls.push('app.logout')
      },
    },
  })
  assert.equal(await logOutOfSite(value), 'local')
  assert.deepEqual(calls, ['signOutLocal'])
})
