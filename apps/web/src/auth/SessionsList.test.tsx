// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { useAuthStore } from './auth.store';
import { type MySession, SessionsList } from './SessionsList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

const token = (() => {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'a@b.c', role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
})();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const current: MySession = {
  id: 's-current',
  current: true,
  device: 'Chrome · macOS',
  surface: 'consumer',
  country: 'TR',
  signedInAt: '2026-11-30T09:00:00.000Z',
  lastActiveAt: '2026-12-01T09:00:00.000Z',
};
const phone: MySession = { ...current, id: 's-phone', current: false, device: 'Renoda app · iOS', surface: 'app', country: null };

async function mount(fetcher: ReturnType<typeof vi.fn>, language = 'en') {
  await i18n.changeLanguage(language);
  vi.stubGlobal('fetch', fetcher);
  useAuthStore.getState().setTokens({ accessToken: token });
  const container = document.createElement('div');
  document.body.append(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <SessionsList />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return container;
}

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

it('lists the sessions, marks this device and has no sign-out button for it', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(json({ sessions: [current, phone] }));
  const c = await mount(fetcher);
  expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/auth/sessions');
  const items = [...c.querySelectorAll('li')];
  expect(items).toHaveLength(2);
  expect(items[0]!.textContent).toContain('Chrome · macOS');
  expect(items[0]!.textContent).toContain('This device');
  expect(items[0]!.textContent).toContain('Country: TR');
  expect(items[0]!.querySelector('button')).toBeNull();
  // Marked for the eye (tint) and for a screen reader.
  expect(items.map((li) => li.getAttribute('aria-current'))).toEqual(['true', null]);
  // GENEL-12: with up to twenty rows the way to close them all stands before the list, not under it.
  const all = [...c.querySelectorAll('button')].find((b) => b.textContent === 'Sign out everywhere else')!;
  expect(all.compareDocumentPosition(c.querySelector('ul')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(items[1]!.textContent).toContain('Renoda app · iOS');
  expect(items[1]!.textContent).toContain('Phone app');
  expect(items[1]!.querySelector('button')?.textContent).toBe('Sign out');
});

it('signs one session out and reloads the list', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json({ sessions: [current, phone] }))
    .mockResolvedValueOnce(json({ closed: 1 }))
    .mockResolvedValueOnce(json({ sessions: [current] }));
  const c = await mount(fetcher);
  await act(async () => {
    c.querySelectorAll('li')[1]!.querySelector('button')!.click();
  });
  await flush();
  await flush();
  expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/auth/sessions/s-phone/close');
  expect((fetcher.mock.calls[1]![1] as RequestInit).method).toBe('POST');
  expect(fetcher.mock.calls[2]![0]).toBe('/api/v1/auth/sessions');
  expect(c.querySelectorAll('li')).toHaveLength(1);
  expect(c.textContent).toContain('That session was signed out.');
  expect(c.textContent).toContain('This is the only device signed in.');
});

it('signs out everywhere else in one step (Turkish copy)', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json({ sessions: [current, phone] }))
    .mockResolvedValueOnce(json({ closed: 1 }))
    .mockResolvedValueOnce(json({ sessions: [current] }));
  const c = await mount(fetcher, 'tr');
  const button = [...c.querySelectorAll('button')].find((b) => b.textContent === 'Diğer tüm oturumları kapat')!;
  await act(async () => {
    button.click();
  });
  await flush();
  await flush();
  expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/auth/sessions/others/close');
  expect(c.textContent).toContain('1 oturum kapatıldı.');
});

it('renders nothing while the server has the list switched off', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(json({ statusCode: 404, code: 'SESSIONS_OFF', message: 'off' }, 404));
  const c = await mount(fetcher);
  expect(c.innerHTML).toBe('');
});
