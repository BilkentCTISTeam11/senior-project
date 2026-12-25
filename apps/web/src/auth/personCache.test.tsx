// @vitest-environment jsdom
// GENEL-22: cached answers are stored under keys such as ['me'], which do not say whose they are.
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, memo, type ReactNode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLogout } from './auth.api';
import { useAuthStore } from './auth.store';
import { dropCacheWithPerson } from './personCache';
import { RequireAuth } from './RequireAuth';

vi.mock('./GuestGate', () => ({ GuestGate: () => 'gate' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tokenOf = (sub: string, n = 0) =>
  `h.${btoa(JSON.stringify({ sub, email: `${sub}@test.local`, role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 900, n }))}.s`;
const signIn = (sub: string, n?: number) =>
  useAuthStore.getState().setTokens({ accessToken: tokenOf(sub, n) });

let qc: QueryClient;
let stop: () => void;
let root: Root | undefined;
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  stop = dropCacheWithPerson(qc);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  stop();
  useAuthStore.getState().clear();
});
const cached = () => qc.getQueryData(['me']);

it.each([
  ['signs out', () => useAuthStore.getState().clear()],
  ['is signed out in this tab only', () => useAuthStore.getState().follow(null)],
  ['is followed by somebody else', () => signIn('burak')],
])('the person %s: their cached data goes', (_case, change) => {
  signIn('ayse');
  qc.setQueryData(['me'], 'ayse');
  change();
  expect(cached()).toBeUndefined();
});

it('a renewed token of the same person keeps it', () => {
  signIn('ayse');
  qc.setQueryData(['me'], 'ayse');
  signIn('ayse', 1);
  useAuthStore.getState().follow(tokenOf('ayse', 2));
  expect(cached()).toBe('ayse');
});

it('a guest who signs in keeps what was read before', () => {
  qc.setQueryData(['products'], 'public');
  signIn('ayse');
  expect(qc.getQueryData(['products'])).toBe('public');
});

const settle = (ms = 20) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
async function show(page: ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(<QueryClientProvider client={qc}>{page}</QueryClientProvider>));
  await settle();
}
const page = () => document.body.textContent;
/** Reads as whoever is signed in, and knows nothing of the person itself (memo: nothing above draws it again). */
const read = vi.fn(async () => useAuthStore.getState().principal?.id ?? 'guest');
const Reader = memo(function Reader({ enabled = true }: { enabled?: boolean }) {
  const query = useQuery({ queryKey: ['thing'], queryFn: read, enabled });
  return query.data ?? query.status;
});
beforeEach(() => read.mockClear());

it('a public page that is loading when the session ends still loads', async () => {
  signIn('ayse');
  read.mockImplementationOnce(() => new Promise(() => undefined));
  await show(<Reader />);
  expect(page()).toBe('pending');
  useAuthStore.getState().follow(null);
  await settle();
  expect(page()).toBe('guest');
});

it('a page that stays shows nothing of the first person, and is read again', async () => {
  signIn('ayse');
  await show(<Reader />);
  expect(page()).toBe('ayse');
  read.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 50, 'guest')));
  useAuthStore.getState().follow(null);
  await settle();
  expect(page()).toBe('pending');
  await settle(60);
  expect(page()).toBe('guest');
});

it('a read that is switched off with the person shows nothing of them and is not sent', async () => {
  signIn('ayse');
  qc.setQueryData(['thing'], 'ayse');
  await show(<Reader enabled={false} />);
  expect(page()).toBe('ayse');
  useAuthStore.getState().follow(null);
  await settle();
  expect([page(), read.mock.calls.length]).toEqual(['pending', 0]);
});

it('a page behind the gate is not read without a person', async () => {
  signIn('ayse');
  await show(
    <RequireAuth>
      <Reader />
    </RequireAuth>,
  );
  expect([page(), read.mock.calls.length]).toEqual(['ayse', 1]);
  act(() => useAuthStore.getState().follow(null));
  await settle();
  expect([page(), read.mock.calls.length]).toEqual(['gate', 1]);
});

it('signing out here leaves a public page as it is until it goes, but one that is loading still loads', async () => {
  const Other = memo(function Other() {
    return useQuery({ queryKey: ['other'], queryFn: slow }).data ?? '…';
  });
  const slow = vi.fn(async () => 'loaded');
  slow.mockImplementationOnce(() => new Promise(() => undefined));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  let signOut = () => undefined as void;
  function Button() {
    const logout = useLogout();
    useEffect(() => {
      signOut = () => logout.mutate();
    });
    return null;
  }
  signIn('ayse');
  read.mockResolvedValueOnce('product');
  await show(
    <>
      <Button />
      <Reader />
      <Other />
    </>,
  );
  expect(page()).toBe('product…');
  act(() => signOut());
  await settle();
  expect(useAuthStore.getState().principal).toBeNull();
  expect([page(), cached(), read.mock.calls.length]).toEqual(['productloaded', undefined, 1]);
  vi.unstubAllGlobals();
});
