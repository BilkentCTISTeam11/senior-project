// @vitest-environment jsdom
// GENEL-22: the tabs of one browser share the refresh cookie and localStorage. Each tab here is its own copy of the modules.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Its language detector remembers across the copies that localStorage was there.
vi.mock('../i18n', () => ({ default: {} }));

const KEY = 'keyif.auth';
const TRIP = 5; // ms, one way
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let serial = 0;
const tokenOf = (sub: string, lifeSeconds = 900, more: object = {}) =>
  `h.${btoa(JSON.stringify({ sub, email: `${sub}@test.local`, role: 'END_USER', exp: Math.floor(Date.now() / 1000) + lifeSeconds, n: ++serial, ...more }))}.s`;
const subOf = (token: string) => (JSON.parse(atob(token.split('.')[1]!)) as { sub: string }).sub;

/** The API as GENEL-20 left it: a used-up refresh token closes every session. The cookie changes only when an answer arrives. */
function server() {
  const live = new Map<string, string>(); // refresh token -> person
  const used = new Set<string>();
  const accepted = new Set<string>();
  const state = {
    cookie: '',
    alarm: false,
    refreshes: 0,
    asked: [] as string[],
    hang: false,
    refuse: 0,
    slowRefresh: 0,
  };
  const open = (sub: string) => {
    const refresh = `r${++serial}`;
    const access = tokenOf(sub);
    live.set(refresh, sub);
    accepted.add(access);
    return { refresh, access };
  };
  const pairFor = async (sub: string, slow = 0) => {
    const { refresh, access } = open(sub);
    await wait(TRIP + slow);
    state.cookie = refresh;
    return json(200, { accessToken: access, refreshToken: refresh, expiresIn: 900 });
  };
  const fetcher = async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace('/api/v1', '');
    const cookie = state.cookie;
    const bearer = new Headers(init.headers).get('authorization')?.slice(7) ?? '';
    init.signal?.throwIfAborted();
    if (path === '/auth/refresh') state.refreshes++;
    await wait(TRIP);
    if (path === '/auth/refresh') {
      if (state.hang)
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
        });
      if (state.refuse) return json(state.refuse, { statusCode: state.refuse, code: 'ERROR' });
      const sub = live.get(cookie);
      if (!sub) {
        if (used.has(cookie)) {
          state.alarm = true;
          live.clear();
        }
        return json(401, { statusCode: 401, code: 'REFRESH_INVALID' });
      }
      live.delete(cookie);
      used.add(cookie);
      return pairFor(sub, state.slowRefresh);
    }
    if (path === '/auth/login')
      return pairFor((JSON.parse(String(init.body)) as { email: string }).email);
    if (path === '/auth/logout') {
      live.delete(cookie);
      await wait(TRIP);
      state.cookie = '';
      return new Response(null, { status: 204 });
    }
    if (!accepted.has(bearer))
      return json(401, { statusCode: 401, code: 'TOKEN_INVALID', message: 'x' });
    state.asked.push(subOf(bearer));
    return json(200, { as: subOf(bearer) });
  };
  return {
    state,
    fetcher,
    signIn: (sub: string) => {
      const { refresh, access } = open(sub);
      state.cookie = refresh;
      return access;
    },
    runOut: () => accepted.clear(),
  };
}

/** Web Locks as the browser grants them: one holder, first come first served; `signal` ends only the waiting. */
function lockManager() {
  let last: Promise<unknown> = Promise.resolve();
  return {
    request: vi.fn((_name: string, options: LockOptions, task: () => Promise<unknown>) => {
      const before = last;
      let settle!: () => void;
      last = new Promise<void>((resolve) => (settle = resolve));
      return new Promise((resolve, reject) => {
        let gone = false;
        options.signal?.addEventListener('abort', () => {
          gone = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
        void before.then(async () => {
          try {
            if (!gone) resolve(await task());
          } catch (error) {
            reject(error);
          } finally {
            settle();
          }
        });
      });
    }),
  };
}

const store = (accessToken: string | null) =>
  localStorage.setItem(KEY, JSON.stringify({ state: { accessToken }, version: 0 }));
const stored = () =>
  (
    JSON.parse(localStorage.getItem(KEY) ?? '{"state":{}}') as {
      state: { accessToken?: string | null };
    }
  ).state.accessToken;

async function openTab() {
  vi.resetModules();
  const { useAuthStore } = await import('../auth/auth.store');
  const client = await import('./client');
  return {
    ...client,
    person: () => useAuthStore.getState().principal?.id ?? null,
    token: () => useAuthStore.getState().accessToken,
    auth: useAuthStore,
  };
}

const setLocks = (value: unknown) =>
  Object.defineProperty(navigator, 'locks', { value, configurable: true });

let api: ReturnType<typeof server>;
beforeEach(() => {
  localStorage.clear();
  api = server();
  vi.stubGlobal('fetch', vi.fn(api.fetcher));
  setLocks(lockManager());
});
afterEach(() => {
  setLocks(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Tabs of one signed-in person whose access token has just run out on the server. */
async function tabsOf(sub: string, count: number) {
  store(api.signIn(sub));
  const tabs = [];
  for (let i = 0; i < count; i++) tabs.push(await openTab());
  api.runOut();
  return tabs;
}

it.each([2, 5])(
  '%i tabs whose token runs out together: one refresh, every request answered',
  async (count) => {
    const tabs = await tabsOf('ayse', count);
    const answers = await Promise.all(
      tabs.map((tab, i) => wait(i * 7).then(() => tab.api('/rooms'))),
    );
    expect(answers).toEqual(tabs.map(() => ({ as: 'ayse' })));
    expect(api.state).toMatchObject({ alarm: false, refreshes: 1 });
    expect(new Set(tabs.map((tab) => tab.token()))).toEqual(new Set([stored()]));
  },
);

it('again and again: the tabs take turns and stay signed in', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  for (let round = 0; round < 10; round++) {
    api.runOut();
    await Promise.all([a!.api('/rooms'), wait(round).then(() => b!.api('/rooms'))]);
  }
  expect(api.state).toMatchObject({ alarm: false, refreshes: 10 });
});

it('a token that ran out while this tab was idle is replaced by the stored one without a refresh', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  await a!.api('/rooms');
  expect(b!.token()).not.toBe(stored());
  await expect(b!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
  expect(api.state.refreshes).toBe(1);
});

it('a stored token that the API refuses as well leads to one ordinary refresh', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  await a!.api('/rooms');
  api.runOut();
  await expect(b!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
  expect(api.state).toMatchObject({ alarm: false, refreshes: 2 });
});

it('a stored token that is over by the clock is not taken over', async () => {
  const [a] = await tabsOf('ayse', 1);
  store(tokenOf('ayse', -5));
  await expect(a!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/rooms',
    '/api/v1/auth/refresh',
    '/api/v1/rooms',
  ]);
});

it('opening a tab with an expired token does not sign the other tabs out', async () => {
  const [a] = await tabsOf('ayse', 1);
  const old = tokenOf('ayse', -5);
  store(old);
  const late = await openTab();
  expect([late.person(), late.token(), stored()]).toEqual([null, null, old]);
  await expect(a!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
});

it('signed out in another tab: signed out here too, without a refresh, even if the cookie is still good', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().clear();
  await expect(b!.api('/rooms')).rejects.toMatchObject({ statusCode: 401 });
  expect([b!.person(), stored(), api.state.refreshes]).toEqual([null, null, 0]);
});

it('signed out in another tab while the refresh is on its way: the answer does not bring the person back', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  const request = b!.api('/rooms').catch((error: unknown) => error);
  await vi.waitFor(() => expect(api.state.refreshes).toBe(1), { interval: 1 });
  a!.auth.getState().clear();
  expect(await request).toMatchObject({ statusCode: 401 });
  expect([b!.person(), stored()]).toEqual([null, null]);
});

it('somebody else signed in in another tab: signed out here only, nothing is sent as the other person', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  const theirs = stored();
  await expect(b!.api('/rooms', { method: 'POST', body: { name: 'Salon' } })).rejects.toMatchObject(
    { statusCode: 401 },
  );
  expect([b!.person(), stored(), api.state.refreshes]).toEqual([null, theirs, 0]);
  await expect(a!.api('/rooms')).resolves.toEqual({ as: 'burak' });
  expect(api.state.asked).toEqual(['burak']);
});

it('a refresh that answers for somebody else is not used', async () => {
  const [a] = await tabsOf('ayse', 1);
  api.signIn('burak'); // the cookie is already the other person's, their token is not stored yet
  await expect(a!.api('/rooms')).rejects.toMatchObject({ statusCode: 401 });
  expect([a!.person(), api.state.asked]).toEqual([null, []]);
});

it('a request bound to a person is stopped when somebody else signed in meanwhile', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  await expect(b!.api('/orders', { principalScope: { id: 'ayse' } })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(api.state.asked).toEqual([]);
});

it('a request bound to a person goes on with the token of another tab', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  await a!.api('/rooms');
  await expect(b!.api('/orders', { principalScope: { id: 'ayse' } })).resolves.toEqual({
    as: 'ayse',
  });
  expect(api.state.refreshes).toBe(1);
});

it('an ended session of the old person leaves the stored token of the new one', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  const theirs = stored();
  vi.mocked(fetch).mockResolvedValueOnce(
    json(403, { statusCode: 403, code: 'ACCOUNT_SUSPENDED', message: 'x' }),
  );
  await expect(b!.api('/rooms')).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
  expect([b!.person(), stored()]).toEqual([null, theirs]);
});

it('signing in waits for a refresh under way, so the older answer cannot replace the new cookie', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  api.state.slowRefresh = 40;
  const request = b!.api('/rooms').catch((error: unknown) => error);
  await vi.waitFor(() => expect(api.state.refreshes).toBe(1), { interval: 1 });
  const pair = await a!.api<{ accessToken: string; refreshToken: string }>('/auth/login', {
    method: 'POST',
    body: { email: 'burak' },
    anonymous: true,
  });
  a!.auth.getState().setTokens(pair);
  await request;
  await wait(60);
  expect(api.state.cookie).toBe(pair.refreshToken);
  expect(stored()).toBe(pair.accessToken);
});

it('signing in in this tab while its own refresh is on its way: the new person stays', async () => {
  setLocks(undefined); // or the sign-in would wait
  const [a] = await tabsOf('ayse', 1);
  api.state.slowRefresh = 40;
  const request = a!.api('/rooms').catch((error: unknown) => error);
  await vi.waitFor(() => expect(api.state.refreshes).toBe(1), { interval: 1 });
  a!.auth.getState().setTokens(
    await a!.api<{ accessToken: string }>('/auth/login', {
      method: 'POST',
      body: { email: 'burak' },
      anonymous: true,
    }),
  );
  expect(await request).toMatchObject({ statusCode: 401 });
  expect([a!.person(), stored(), api.state.asked]).toEqual(['burak', a!.token(), []]);
});

it('signing out with an expired token does not wait for itself', async () => {
  const [a] = await tabsOf('ayse', 1);
  vi.mocked(fetch).mockResolvedValueOnce(json(401, { statusCode: 401, code: 'TOKEN_INVALID' }));
  await expect(a!.api('/auth/logout', { method: 'POST', body: {} })).resolves.toBeUndefined();
  expect(api.state.refreshes).toBe(1);
});

it.each([502, 429])(
  'a refresh answered with %i signs nobody out: the next try goes through',
  async (status) => {
    const [a, b] = await tabsOf('ayse', 2);
    api.state.refuse = status;
    await expect(a!.api('/rooms')).rejects.toMatchObject({
      statusCode: 503,
      code: 'SERVER_UNREACHABLE',
    });
    expect(a!.person()).toBe('ayse');
    api.state.refuse = 0;
    await expect(a!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
    await expect(b!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
  },
);

it('a refused refresh signs every tab out and is not repeated with the same cookie', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  api.state.refuse = 401;
  await expect(a!.api('/rooms')).rejects.toMatchObject({ statusCode: 401 });
  await expect(b!.api('/rooms')).rejects.toMatchObject({ statusCode: 401 });
  expect([a!.person(), b!.person(), api.state.refreshes]).toEqual([null, null, 1]);
});

// What React Query does about a second after a refusal: the same request again, by then without a token.
const again = (tab: Awaited<ReturnType<typeof openTab>>) =>
  tab.api('/inquiries/unread-count').catch((error: unknown) => error);

it('after somebody else signed in elsewhere, a second request does not turn this tab into them', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  await again(b!);
  expect(await again(b!)).toMatchObject({ statusCode: 401 });
  expect([b!.person(), api.state.asked, api.state.refreshes]).toEqual([null, [], 0]);
});

it('after a sign-out elsewhere that never reached the server, a second request does not bring the person back', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().clear();
  await again(b!);
  expect(await again(b!)).toMatchObject({ statusCode: 401 });
  expect([b!.person(), stored(), api.state.refreshes]).toEqual([null, null, 0]);
});

it('a second request does not accept an answer for somebody else either, with nothing stored', async () => {
  const [a] = await tabsOf('ayse', 1);
  api.signIn('burak');
  await again(a!);
  localStorage.clear();
  expect(await again(a!)).toMatchObject({ statusCode: 401 });
  expect([a!.person(), api.state.asked]).toEqual([null, []]);
});

it('an account suspended here does not turn this tab into the person who signed in elsewhere', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  vi.mocked(fetch).mockResolvedValueOnce(
    json(403, { statusCode: 403, code: 'ACCOUNT_SUSPENDED', message: 'x' }),
  );
  await again(b!);
  expect(await again(b!)).toMatchObject({ statusCode: 401 });
  expect([b!.person(), api.state.asked]).toEqual([null, []]);
});

it('the same person signs in again elsewhere: a second request brings them back here', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  a!.auth.getState().clear();
  await again(b!);
  a!.auth.getState().setTokens({ accessToken: api.signIn('ayse') });
  expect(await again(b!)).toEqual({ as: 'ayse' });
  expect([b!.person(), api.state.refreshes]).toEqual(['ayse', 0]);
});

it('signing in here as somebody else starts afresh', async () => {
  const [a] = await tabsOf('ayse', 1);
  a!.auth.getState().clear();
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  api.runOut();
  expect(await again(a!)).toEqual({ as: 'burak' });
});

it('a request sent before somebody else signed in here is not sent again as them', async () => {
  const [a] = await tabsOf('ayse', 1);
  a!.auth.getState().clear();
  const late = again(a!);
  a!.auth.getState().setTokens({ accessToken: api.signIn('burak') });
  expect(await late).toMatchObject({ statusCode: 401 });
  expect(api.state.asked).toEqual([]);
});

it('a page opened with an expired token: a guest request brings the person back', async () => {
  store(tokenOf('ayse', -5));
  api.signIn('ayse');
  const tab = await openTab();
  expect(tab.person()).toBeNull();
  expect(await again(tab)).toEqual({ as: 'ayse' });
});

it('a page opened with an expired token does not become the person a late answer left in the cookie', async () => {
  store(tokenOf('ayse', -5));
  api.signIn('burak');
  const tab = await openTab();
  expect(await again(tab)).toMatchObject({ statusCode: 401 });
  expect([tab.person(), api.state.asked]).toEqual([null, []]);
});

it('the refresh outlives its page and gives up after 30 seconds', async () => {
  const [a] = await tabsOf('ayse', 1);
  vi.useFakeTimers();
  api.state.hang = true;
  const answer = again(a!);
  await vi.advanceTimersByTimeAsync(100);
  const init = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => String(url).endsWith('/auth/refresh'))![1]!;
  expect(init.keepalive).toBe(true);
  expect(init.signal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(init.signal!.aborted).toBe(true);
  expect(await answer).toMatchObject({ code: 'SERVER_UNREACHABLE' });
  expect(a!.person()).toBe('ayse');
});

it('signing out waits two seconds for another tab that hangs, not thirty', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  vi.useFakeTimers();
  api.state.hang = true;
  void again(a!);
  await vi.advanceTimersByTimeAsync(100);
  const sent = () =>
    vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/auth/logout'));
  void b!.api('/auth/logout', { method: 'POST', body: {} });
  await vi.advanceTimersByTimeAsync(1_900);
  expect(sent()).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(sent()).toBe(true);
});

it('a refresh that hangs holds the others up for 30 seconds, not for ever', async () => {
  const [a, b] = await tabsOf('ayse', 2);
  vi.useFakeTimers();
  api.state.hang = true;
  void again(a!);
  await vi.advanceTimersByTimeAsync(100);
  api.state.hang = false;
  const answered = vi.fn();
  void b!.api('/rooms').then(answered);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(answered).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(answered).toHaveBeenCalledWith({ as: 'ayse' });
});

it.each([
  ['missing', undefined],
  [
    'refused by the browser',
    { request: () => Promise.reject(new DOMException('denied', 'SecurityError')) },
  ],
  [
    'throwing',
    {
      request: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    },
  ],
])('Web Locks %s: a refresh as before', async (_case, locks) => {
  setLocks(locks);
  const [a, b] = await tabsOf('ayse', 2);
  await expect(a!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
  await expect(b!.api('/rooms')).resolves.toEqual({ as: 'ayse' });
  expect(api.state.alarm).toBe(false);
});

it('localStorage blocked: every tab refreshes for itself, one after the other', async () => {
  const access = api.signIn('ayse');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined); // zustand says that it cannot store
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  const tabs = [await openTab(), await openTab()];
  for (const tab of tabs) tab.auth.getState().setTokens({ accessToken: access });
  api.runOut();
  await expect(Promise.all(tabs.map((tab) => tab.api('/rooms')))).resolves.toEqual([
    { as: 'ayse' },
    { as: 'ayse' },
  ]);
  expect(api.state).toMatchObject({ alarm: false, refreshes: 2 });
});

it('embedded in the phone app: no lock and no refresh of its own', async () => {
  vi.stubGlobal('ReactNativeWebView', { postMessage: vi.fn() });
  window.__KEYIF_HOST__ = {} as typeof window.__KEYIF_HOST__;
  const [a] = await tabsOf('ayse', 1);
  vi.useFakeTimers();
  const request = a!.api('/rooms').catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(await request).toMatchObject({ statusCode: 401 });
  delete window.__KEYIF_HOST__;
  expect(api.state.refreshes).toBe(0);
  expect(navigator.locks.request).not.toHaveBeenCalled();
});
