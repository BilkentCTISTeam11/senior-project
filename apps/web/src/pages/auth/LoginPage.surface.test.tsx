// @vitest-environment jsdom
// Phase P5 of docs/architecture/subdomains-partner-admin.md: the sign-in page per host. jsdom's page is on `localhost`,
// so `VITE_SURFACE_HOSTS` decides which surface that is.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import { LoginPage } from './LoginPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  useAuthStore.getState().clear();
});

const CONSUMER = 'consumer=localhost;partner=partner.test;admin=admin.test';
const PARTNER = 'partner=localhost;consumer=shop.test;admin=admin.test';
const port = () => (window.location.port ? `:${window.location.port}` : '');

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const tokenOf = (role: string) => `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'a@b.c', role, exp: Math.floor(Date.now() / 1000) + 600 })}.x`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pairFor = (role: string) => json(200, { accessToken: tokenOf(role), refreshToken: 'r', expiresIn: 900 });

async function mount(hosts: string | undefined, responses: Response[]) {
  if (hosts) vi.stubEnv('VITE_SURFACE_HOSTS', hosts);
  await i18n.changeLanguage('tr');
  const fetcher = vi.fn();
  for (const r of responses) fetcher.mockResolvedValueOnce(r);
  fetcher.mockResolvedValue(json(404, { statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  vi.stubGlobal('fetch', fetcher);
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/vendor', element: <p>portal</p> },
      { path: '/', element: <p>home</p> },
    ],
    { initialEntries: ['/login'] },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return { container, fetcher, router };
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
async function signIn(container: HTMLElement) {
  type(container.querySelector<HTMLInputElement>('input[type="email"]')!, 'a@b.c');
  type(container.querySelector<HTMLInputElement>('input[type="password"]')!, 'password-1');
  await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
  await flush();
}
const loggedOut = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.some((c) => String(c[0]).includes('/auth/logout'));

it('flag off: today\'s copy, and a vendor lands on the portal in this app', async () => {
  const { container, router } = await mount(undefined, [pairFor('VENDOR_USER')]);
  expect(container.querySelector('h1')?.textContent).toBe(i18n.t('login.title'));
  expect(container.textContent).toContain(i18n.t('auth.register'));
  await signIn(container);
  expect(router.state.location.pathname).toBe('/vendor');
  expect(useAuthStore.getState().principal?.role).toBe('VENDOR_USER');
});

it('partner host: vendor copy, and "create account" opens the vendor application', async () => {
  const { container } = await mount(PARTNER, []);
  expect(container.querySelector('h1')?.textContent).toBe('Satıcı girişi');
  const apply = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Satıcı başvurusu yap')!;
  expect(apply.getAttribute('href')).toBe('/register');
});

it('WRONG_SURFACE from the API on the consumer host: says it is a vendor account and links to the partner sign-in', async () => {
  const { container } = await mount(CONSUMER, [
    json(403, { statusCode: 403, code: 'WRONG_SURFACE', message: 'x', details: { surface: 'partner' } }),
  ]);
  await signIn(container);
  expect(container.querySelector('[data-testid="wrong-surface"]')?.textContent).toBe(i18n.t('partner.wrongSurface.vendorAccount'));
  const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Satıcı girişine git')!;
  expect(link.getAttribute('href')).toBe(`http://partner.test${port()}/login`);
  expect(useAuthStore.getState().principal).toBeNull();
});

it('WRONG_SURFACE on the partner host: a buyer account is pointed to the consumer sign-in, whatever details say', async () => {
  const { container } = await mount(PARTNER, [json(403, { statusCode: 403, code: 'WRONG_SURFACE', message: 'x', details: { surface: 'admin' } })]);
  await signIn(container);
  expect(container.querySelector('[data-testid="wrong-surface"]')?.textContent).toBe(i18n.t('partner.wrongSurface.buyerAccount'));
  const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Alıcı girişine git')!;
  expect(link.getAttribute('href')).toBe(`http://shop.test${port()}/login`);
  expect(container.innerHTML).not.toContain('admin.test');
});

it('API not enforcing yet: a vendor signing in on the consumer host gets the same hint and keeps no session', async () => {
  const { container, fetcher, router } = await mount(CONSUMER, [pairFor('VENDOR_USER')]);
  await signIn(container);
  expect(container.querySelector('[data-testid="wrong-surface"]')).not.toBeNull();
  expect(useAuthStore.getState().principal).toBeNull();
  expect(loggedOut(fetcher)).toBe(true);
  expect(router.state.location.pathname).toBe('/login');
});

it('API not enforcing yet: an admin on the partner host gets the ordinary wrong-password text and no session', async () => {
  const { container, fetcher } = await mount(PARTNER, [pairFor('ADMIN')]);
  await signIn(container);
  expect(container.querySelector('[data-testid="wrong-surface"]')).toBeNull();
  expect(container.textContent).toContain(i18n.t('apiErrors.INVALID_CREDENTIALS'));
  expect(container.innerHTML).not.toContain('admin.test');
  expect(useAuthStore.getState().principal).toBeNull();
  expect(loggedOut(fetcher)).toBe(true);
});

it('a vendor on the partner host signs in and lands on the portal', async () => {
  const { container, router } = await mount(PARTNER, [pairFor('VENDOR_USER')]);
  await signIn(container);
  expect(router.state.location.pathname).toBe('/vendor');
  expect(useAuthStore.getState().principal?.role).toBe('VENDOR_USER');
});
