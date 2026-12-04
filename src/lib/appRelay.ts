// スマホアプリ(がっけんぽアプリ)の「ログインのリレー」で、予約サイトの分を済ませる手順(画面は持たない)。
//
// アプリの中では、Google のログインを1回するだけで、がっけんぽ.jp・予約・議事録の3つに入れる。
// がっけんぽ.jp が、ログインの証明(Google の ID トークン)をアドレスの「#」のあとに入れて、
// 予約の /app-login → 議事録の /app-login.html の順に渡していく。ログアウトも同じ順に /app-logout を通る。
//
// 「#」の読み方・戻り先の確かめ方・合言葉の確かめ方は、がっけんぽ.jp の app-shell-relay.js(window.GakkenpoRelay)を使う。
// ここで同じものを作り直さない(3つのサイトで決まりがずれないように)。
// 次のページへ進むのも、がっけんぽ.jp の app-shell.js(window.GakkenpoApp)の relayNext / relayFail に任せる。
//
// アカウントの削除も同じリレーで、予約の /app-delete-account → 議事録 /app-logout.html の順に通る。
//
// アプリの審査用のアカウント(Google を通さず、メールアドレスとパスワードで入る。がっけんぽ.jp の
// docs/superpowers/specs/2026-12-05-review-login-design.md)は、Google の証明の代わりに、
// がっけんぽ.jp の Worker が予約サイトの Supabase にパスワードでログインしてできた「セッションのトークン」
// (# の t= が access、r= が refresh)と「審査用」の印(rv=1)が届く。そのときは supabase.auth.setSession で入る。
// 審査用のログインのリレーは議事録を通らない(がっけんぽ.jp → 予約 → 元のページ)。
//
// ページ(src/app/app-login・src/app/app-logout・src/app/app-delete-account)は、本物の部品をここに渡すだけ。テストは偽物を渡す(appRelay.test.ts)。

/** 「#」のあとを読んだ結果(app-shell-relay.js の parseRelayHash。next は がっけんぽ.jp の中のアドレスだけ。違えばホーム) */
export type RelayState = {
  token: string | null;
  /** 審査用のアカウントのときだけ:予約サイトの Supabase の refresh トークン(# の r=) */
  refreshToken?: string | null;
  /** 審査用のアカウントのときだけ true(# の rv=1)。token は Supabase の access トークン */
  review?: boolean;
  nonce: string | null;
  next: string;
  rest: string[];
};

/** window.GakkenpoRelay(がっけんぽ.jp の app-shell-relay.js)のうち、予約サイトが使うもの */
export type RelayApi = {
  parseRelayHash(hash: string): RelayState;
  /** 「#」の合言葉と、この端末の Cookie の合言葉が同じか */
  checkRelayNonce(hashNonce: string | null, cookieString: string): boolean;
  clearRelayNonceCookie?(): string;
};

/** window.GakkenpoApp(がっけんぽ.jp の app-shell.js。アプリの中でだけある)のうち、リレーのページが使うもの */
export type RelayAppApi = {
  relayNext(): void;
  relayFail(): void;
};

/** window.GakkenpoApp の全体 */
export type GakkenpoAppApi = RelayAppApi & {
  /** app-shell-relay.js を読み終えたら(読めなくても)解決する */
  ready: Promise<void> | null;
  /** アプリの中の Google ログインが使えるか。false なら今までのログインを使う */
  supportsNativeLogin(): boolean;
  /** 大学の Google アカウントでログインして、3つのサイトに入る。終わったら returnUrl に戻る */
  login(returnUrl: string): Promise<void>;
  /** アプリ・がっけんぽ.jp・予約・議事録の全部から抜ける。終わったら returnUrl に戻る */
  logout(returnUrl: string): Promise<void>;
  /**
   * がっけんぽ.jp・予約・議事録(とアプリの Firebase)のアカウントをまとめて消す。最後はがっけんぽ.jp のホームに移る。
   * 何も消さずに止まったとき(管理者・通信できない・準備前)は、理由の文言を持つ Error で失敗する。
   * 予約サイトの分は、削除のリレーの途中の /app-delete-account(runAppDeleteAccount)で消す。古い版の app-shell.js には無い
   */
  deleteAccount?(returnUrl: string, options?: { password?: string }): Promise<void>;
  freshIdToken(): Promise<{ firebase: string } | null>;
  /**
   * この画面のログインが切れていて、アプリはログインしたままなら、アプリのログインでつなぎ直す(appReconnect.ts)。
   * 古い版の app-shell.js には無い
   */
  reconnect?(isLoggedIn: () => Promise<boolean>): Promise<ReconnectResult>;
};

/** GakkenpoApp.reconnect の答え(ok:ログインしていた/skipped:つなぎ直さなかった/login:つなぎ直しを始めた) */
export type ReconnectResult = 'ok' | 'skipped' | 'login';

/**
 * app-shell.js は、ページの部品より後に読み込まれることがある。window.GakkenpoApp ができるまで少し待つ。
 * 待っても無ければ null(アプリの外で開いた・がっけんぽ.jp に届かない)
 */
export async function waitForValue<T>(get: () => T | null | undefined, timeoutMs = 8000, intervalMs = 50): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = get();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export type AppLoginResult ='ok' | 'nonce-mismatch' | 'no-token' | 'error';

export type AppLoginDeps = {
  /** window.GakkenpoRelay。読み込めなかったときは null */
  relay: RelayApi | null;
  app: RelayAppApi;
  /** location.hash */
  hash: string;
  /** document.cookie */
  cookie: string;
  /** 予約サイトの学生用クライアントで、Google の ID トークンを使ってログインする */
  signInWithIdToken(token: string): Promise<{ error: unknown }>;
  /** 審査用のアカウント:予約サイトの学生用クライアントに、Supabase のセッションのトークンで入る(supabase.auth.setSession) */
  setSession(accessToken: string, refreshToken: string): Promise<{ error: unknown }>;
  /** location.replace */
  replace(url: string): void;
  /** ログインを待つ長さ(ミリ秒)。通信が切れているときに、画面が止まったままにならないように */
  timeoutMs?: number;
};

const LOGIN_TIMEOUT_MS = 15000;
const DELETE_TIMEOUT_MS = 15000;
const LOGOUT_STEP_TIMEOUT_MS = 4000;
const TIMED_OUT = Symbol('timeout');

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * # のトークンで予約サイトに入る。審査用(rv=1)なら setSession(refresh トークンが無ければ入らない)、
 * そうでなければ Google の ID トークンで signInWithIdToken。入れたら true(エラー・例外・返ってこない → false)
 */
async function signInFromRelay(
  state: RelayState,
  deps: { signInWithIdToken(token: string): Promise<{ error: unknown }>; setSession(accessToken: string, refreshToken: string): Promise<{ error: unknown }> },
  ms: number,
): Promise<boolean> {
  const token = state.token;
  if (!token) return false;
  if (state.review && !state.refreshToken) return false;
  const refresh = state.refreshToken ?? '';
  try {
    const run = state.review ? () => deps.setSession(token, refresh) : () => deps.signInWithIdToken(token);
    const result = await withTimeout(Promise.resolve().then(run), ms);
    return result !== TIMED_OUT && !result.error;
  } catch {
    return false;
  }
}

/**
 * /app-login でする手順。
 *   1. 「#」からトークン・合言葉・戻り先を読む
 *   2. トークンがない → ログインせずに戻り先へ
 *   3. 合言葉が合わない(他人が作ったリンクかもしれない)→ ログインせずに戻り先へ。
 *      relayFail は呼ばない(呼ぶと、今ログインしている本人まで がっけんぽ.jp から抜けてしまう)
 *   4. ログインする。できたら次のサイトへ(relayNext)、できなければ relayFail
 * 合言葉は必ずログインより前に確かめる(知らないうちに別の人としてログインさせられるのを防ぐ)。
 */
export async function runAppLogin(deps: AppLoginDeps): Promise<AppLoginResult> {
  const { relay, app } = deps;
  if (!relay) {
    app.relayFail();
    return 'error';
  }

  const state = relay.parseRelayHash(deps.hash);
  if (!state.token) {
    deps.replace(state.next);
    return 'no-token';
  }
  if (!relay.checkRelayNonce(state.nonce, deps.cookie)) {
    deps.replace(state.next);
    return 'nonce-mismatch';
  }

  // 審査用(rv=1)は Supabase のセッションのトークンで、そうでなければ Google の ID トークンで入る
  if (!(await signInFromRelay(state, deps, deps.timeoutMs ?? LOGIN_TIMEOUT_MS))) {
    app.relayFail();
    return 'error';
  }

  app.relayNext();
  return 'ok';
}

export type AppLogoutDeps = {
  app: RelayAppApi;
  /** この端末の通知を、ログインしている人から外す(ログアウトより前に呼ぶ。外すにはログインが要る) */
  unlinkDevice(): Promise<unknown>;
  /** 抜けるクライアント(予約サイトのクライアントと、アプリのブラウザ遠回りのログイン用のクライアント) */
  signOuts: Array<() => Promise<unknown>>;
  /** 1つの手順を待つ長さ(ミリ秒) */
  timeoutMs?: number;
};

/**
 * /app-logout でする手順。
 *   1. この端末の通知を外す(同じスマホで次にログインした人に、前の人の予約の通知が届かないように)
 *   2. 予約サイトのクライアント(学生・管理者の両方が使う)などから抜ける
 *   3. 次のサイトへ(relayNext)。どこかで失敗しても、残りのサイトからは抜けられるように必ず進む
 */
export async function runAppLogout(deps: AppLogoutDeps): Promise<void> {
  const ms = deps.timeoutMs ?? LOGOUT_STEP_TIMEOUT_MS;
  const attempt = (run: () => Promise<unknown>) =>
    withTimeout(Promise.resolve().then(run), ms).catch(() => undefined);

  await attempt(deps.unlinkDevice);
  await Promise.all(deps.signOuts.map(attempt));
  deps.app.relayNext();
}

export type AppDeleteAccountResult = 'deleted' | 'not-logged-in' | 'nonce-mismatch' | 'error';

export type AppDeleteAccountDeps = {
  /** window.GakkenpoRelay。読み込めなかったときは null */
  relay: RelayApi | null;
  app: RelayAppApi;
  /** GakkenpoApp.ready(app-shell-relay.js を読み終えたら解決する) */
  ready?: Promise<unknown> | null;
  /** location.hash */
  hash: string;
  /** document.cookie */
  cookie: string;
  /** 予約サイトにログインしているか */
  hasSession(): Promise<boolean>;
  /** ログインが切れていたときに、# の Google の ID トークンで入り直す(/app-login と同じ。学生用クライアント) */
  signInWithIdToken(token: string): Promise<{ error: unknown }>;
  /** 審査用のアカウント:# の Supabase のセッションのトークンで入り直す(/app-login と同じ。学生用クライアント) */
  setSession(accessToken: string, refreshToken: string): Promise<{ error: unknown }>;
  /** 自分のアカウントを消す(rpc('delete_my_account'))。もう一度呼んでも失敗しない */
  deleteAccount(): Promise<{ error: unknown }>;
  /** 抜けるクライアント(予約サイトのクライアントと、アプリのブラウザ遠回りのログイン用のクライアント) */
  signOuts: Array<() => Promise<unknown>>;
  /** 削除を待つ長さ(ミリ秒)。サインアウトは1つ4秒まで */
  timeoutMs?: number;
};

/**
 * /app-delete-account でする手順(アカウントの削除のリレーの途中。がっけんぽ.jp の分を消したあとに開かれる)。
 *   1. GakkenpoApp.ready を待つ
 *   2. 「#」の合言葉を確かめる。合わない(他人が作ったリンクを開いただけかもしれない)→ 何も消さずに relayFail。
 *      このページはアドレスを開くだけで消してしまうので、ログインのリレーと同じ合言葉で、本人の操作から来たことを確かめる。
 *      relayFail は、削除のリレーでは「成功とは言わずに、議事録から抜けて元のページに app_delete_error=1 で戻る」
 *      (がっけんぽ.jp の app-shell.js。アプリ・がっけんぽ.jp からは抜けさせない)
 *   3. # にトークン(がっけんぽ.jp の deleteAccount が選び直した Google の ID トークン)があれば、
 *      予約にログインが残っていても、必ずそのアカウントに入り直す(残っていたのが別の人のログインでも、その人を消さないように)。
 *      入り直せない → 何も消さずに relayFail。
 *      審査用(rv=1)なら、Google の ID トークンの代わりに Supabase のセッションのトークン(t=・r=)で setSession して入り直す
 *      (r= が無い → 何も消さずに relayFail)。
 *      トークンがない→ 今のログインのアカウントを消す。ログインもない → 消せたとは言えないので relayFail
 *   4. 自分のアカウントを消す(delete_my_account)。
 *      消せなかった(管理者・通信が切れた・返ってこない)→ relayFail。サインアウトもしない(もう一度やり直せるように)。
 *      サーバーでは1つの処理の中でまとめて消すので、半分だけ消えた状態にはならない。もう一度呼んでも失敗しない
 *   5. 予約サイトのクライアントから抜ける(失敗しても先へ)
 *   6. 次のサイトへ(relayNext)
 */
export async function runAppDeleteAccount(deps: AppDeleteAccountDeps): Promise<AppDeleteAccountResult> {
  const { relay, app } = deps;
  await Promise.resolve(deps.ready).catch(() => undefined);

  if (!relay) {
    app.relayFail();
    return 'error';
  }
  const state = relay.parseRelayHash(deps.hash);
  if (!relay.checkRelayNonce(state.nonce, deps.cookie)) {
    // 何も消さず、サインアウトもしない。relayFail で「削除が最後まで終わらなかった」として戻る
    // (そのまま元のページへ進むと、アプリの利用者には削除が済んだように見えてしまうため)
    app.relayFail();
    return 'nonce-mismatch';
  }

  const ms = deps.timeoutMs ?? DELETE_TIMEOUT_MS;
  const fail = (result: AppDeleteAccountResult) => {
    app.relayFail();
    return result;
  };
  if (state.token) {
    // トークンがあれば、ログインが残っていても必ずそのアカウントに入り直す(残っていた人を消さないように)。
    // 審査用(rv=1)は Supabase のセッションのトークンで、そうでなければ Google の ID トークンで
    if (!(await signInFromRelay(state, deps, ms))) return fail('error');
  } else {
    // トークンがない:今のログインのアカウントを消す。ログインもなければ、消せたとは言えない
    try {
      const result = await withTimeout(Promise.resolve().then(deps.hasSession), ms);
      if (result === TIMED_OUT) return fail('error');
      if (!result) return fail('not-logged-in');
    } catch {
      return fail('error');
    }
  }

  try {
    const result = await withTimeout(Promise.resolve().then(deps.deleteAccount), ms);
    if (result === TIMED_OUT || result.error) {
      app.relayFail();
      return 'error';
    }
  } catch {
    app.relayFail();
    return 'error';
  }

  const stepMs = Math.min(ms, LOGOUT_STEP_TIMEOUT_MS);
  await Promise.all(deps.signOuts.map((run) => withTimeout(Promise.resolve().then(run), stepMs).catch(() => undefined)));
  app.relayNext();
  return 'deleted';
}
