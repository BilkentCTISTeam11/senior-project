// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testI18n } from '../test-i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'keyif.auth';
let serial = 0;
const makeToken = (sub: string, lifeSeconds: number) =>
  `h.${btoa(JSON.stringify({ sub, email: `${sub}@test.local`, role: 'END_USER', exp: Math.floor(Date.now() / 1000) + lifeSeconds, n: ++serial }))}.s`;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('silently restores an expired stored token via the refresh cookie before RequireAuth renders GuestGate', async () => {
  const expired = makeToken('zeynep', -60);
  const fresh = makeToken('zeynep', 900);
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: expired }, version: 0 }));

  let resolveRefresh!: (res: Response) => void;
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        resolveRefresh = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetcher);

  const { restoreSession } = await import('../api/client');
  const { RequireAuth } = await import('./RequireAuth');
  const i18n = await testI18n('tr');

  const pending = restoreSession();
  const router = createMemoryRouter(
    [{ path: '/projects', element: <RequireAuth feature="rooms"><p data-testid="secret">Proje</p></RequireAuth> }],
    { initialEntries: ['/projects'] },
  );
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    ),
  );

  // While refresh is in flight, RequireAuth waits instead of showing GuestGate,
  // and localStorage is not clobbered with null (which would sign out other tabs).
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Yükleniyor');
  expect(host.textContent).not.toContain('Devam etmek için giriş yap');
  expect((JSON.parse(window.localStorage.getItem(KEY)!) as { state: { accessToken: string } }).state.accessToken).toBe(expired);

  resolveRefresh(
    new Response(JSON.stringify({ accessToken: fresh, refreshToken: 'r2', expiresIn: 900 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await act(async () => {
    expect(await pending).toBe(true);
  });

  expect(host.querySelector('[data-testid="secret"]')?.textContent).toBe('Proje');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('falls back to GuestGate when the refresh cookie is also rejected (401)', async () => {
  const expired = makeToken('zeynep', -60);
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: expired }, version: 0 }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ statusCode: 401, code: 'REFRESH_INVALID' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );

  const { restoreSession } = await import('../api/client');
  const { RequireAuth } = await import('./RequireAuth');
  const i18n = await testI18n('tr');

  await act(async () => {
    expect(await restoreSession()).toBe(false);
  });
  const router = createMemoryRouter(
    [{ path: '/projects', element: <RequireAuth feature="rooms"><p data-testid="secret">Proje</p></RequireAuth> }],
    { initialEntries: ['/projects'] },
  );
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    ),
  );

  expect(host.querySelector('[data-testid="secret"]')).toBeNull();
  expect(host.textContent).toContain('Giriş yap');
});

it('does nothing for anonymous guests without calling /auth/refresh', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const { restoreSession } = await import('../api/client');
  expect(await restoreSession()).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
});

it('skips cookie refresh when running inside an embedded WebView', async () => {
  const expired = makeToken('zeynep', -60);
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: expired }, version: 0 }));
  (window as { ReactNativeWebView?: { postMessage: () => void } }).ReactNativeWebView = { postMessage: vi.fn() };
  try {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { restoreSession } = await import('../api/client');
    const { useAuthStore } = await import('./auth.store');
    expect(await restoreSession()).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(useAuthStore.getState().restoring).toBe(false);
  } finally {
    delete (window as { ReactNativeWebView?: unknown }).ReactNativeWebView;
  }
});

it('does not resurrect a session when another tab signed out before restoreSession runs', async () => {
  const expired = makeToken('zeynep', -60);
  const fresh = makeToken('zeynep', 900);
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: expired }, version: 0 }));

  const fetcher = vi.fn(async () =>
    new Response(JSON.stringify({ accessToken: fresh, refreshToken: 'r2', expiresIn: 900 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);

  const { restoreSession } = await import('../api/client');
  const { useAuthStore } = await import('./auth.store');
  // Another tab cleared localStorage (e.g. signed out while /auth/logout failed so cookie is still live).
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: null }, version: 0 }));

  expect(await restoreSession()).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
  expect(useAuthStore.getState().principal).toBeNull();
  expect(useAuthStore.getState().restoring).toBe(false);
});

it('does not adopt another user who signed in on another tab before restoreSession runs', async () => {
  const expiredA = makeToken('zeynep', -60);
  const liveB = makeToken('burak', 900);
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: expiredA }, version: 0 }));

  const fetcher = vi.fn(async () =>
    new Response(JSON.stringify({ accessToken: liveB, refreshToken: 'r2', expiresIn: 900 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);

  const { restoreSession } = await import('../api/client');
  const { useAuthStore } = await import('./auth.store');
  // Another tab signed in as Burak before this tab ran restoreSession.
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: liveB }, version: 0 }));

  expect(await restoreSession()).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
  expect(useAuthStore.getState().principal).toBeNull();
  expect(useAuthStore.getState().restoring).toBe(false);
});

it('resets restoring to false when /auth/refresh fails with a network error or 5xx', async () => {
  const expired = makeToken('zeynep', -60);
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: expired }, version: 0 }));
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));

  const { restoreSession } = await import('../api/client');
  const { useAuthStore } = await import('./auth.store');

  expect(await restoreSession()).toBe(false);
  expect(useAuthStore.getState().restoring).toBe(false);
  expect(useAuthStore.getState().principal).toBeNull();
});

it('ignores malformed or sub-less tokens in localStorage without calling /auth/refresh', async () => {
  const subless = `h.${btoa(JSON.stringify({ email: 'anon@test.local', exp: 1 }))}.s`;
  window.localStorage.setItem(KEY, JSON.stringify({ state: { accessToken: subless }, version: 0 }));
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);

  const { restoreSession } = await import('../api/client');
  const { useAuthStore } = await import('./auth.store');

  expect(await restoreSession()).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
  expect(useAuthStore.getState().restoring).toBe(false);
});
