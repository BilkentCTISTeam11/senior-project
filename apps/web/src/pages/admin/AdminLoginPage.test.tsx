// @vitest-environment jsdom
// Phase P6 (subdomains-partner-admin.md 2.2): the admin host's sign-in page, with the M2 second step.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import { AdminLoginPage } from './AdminLoginPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
// One fixed expiry for the whole file: building the same token twice must give the same string (no second boundary).
const EXP = Math.floor(Date.now() / 1000) + 3600;
const tokenFor = (role: string) => `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'a@b.c', role, exp: EXP })}.x`;
const pairFor = (role: string) => ({ accessToken: tokenFor(role), refreshToken: 'r', expiresIn: 900 });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function mount(responses: Response[], state?: unknown) {
  await i18n.changeLanguage('tr');
  const fetcher = vi.fn();
  for (const r of responses) fetcher.mockResolvedValueOnce(r);
  fetcher.mockResolvedValue(json(404, { statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  vi.stubGlobal('fetch', fetcher);
  const router = createMemoryRouter(
    [
      { path: '/login', element: <AdminLoginPage /> },
      { path: '/admin/*', element: <p>console</p> },
    ],
    { initialEntries: [{ pathname: '/login', state }] },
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
async function submit(c: HTMLElement) {
  await act(async () => c.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
}
async function signIn(c: HTMLElement) {
  type(c.querySelector<HTMLInputElement>('input[type="email"]')!, 'a@b.c');
  type(c.querySelector<HTMLInputElement>('input[type="password"]')!, 'password-1');
  await submit(c);
}
const calledPaths = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.map(([url]) => String(url));

it('admin copy, no "create account" link, a forgot-password link', async () => {
  const { container } = await mount([]);
  expect(container.querySelector('h1')?.textContent).toBe('Yönetim paneline giriş');
  expect(container.querySelector('a[href="/register"]')).toBeNull();
  expect(container.textContent).not.toContain('Hesap oluştur');
  expect(container.querySelector('a[href="/forgot-password"]')).not.toBeNull();
});

it('an admin without a second step signs in and lands on the console page it came from', async () => {
  const { container, router } = await mount([json(200, pairFor('ADMIN'))], { returnTo: '/admin/vendors' });
  await signIn(container);
  expect(useAuthStore.getState().principal?.role).toBe('ADMIN');
  expect(router.state.location.pathname).toBe('/admin/vendors');
});

it('`returnTo` outside the console is ignored', async () => {
  const { container, router } = await mount([json(200, pairFor('ADMIN'))], { returnTo: '//evil.example/x' });
  await signIn(container);
  expect(router.state.location.pathname).toBe('/admin');
});

it('MFA_REQUIRED: the code step, then the console', async () => {
  const { container, fetcher, router } = await mount([
    json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } }),
    json(200, pairFor('ADMIN')),
  ]);
  await signIn(container);
  expect(useAuthStore.getState().principal).toBeNull();
  expect(container.querySelector('[data-testid="mfa-code-step"]')).not.toBeNull();
  type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123456');
  await submit(container);
  expect(calledPaths(fetcher)[1]).toContain('/auth/mfa/verify');
  expect(useAuthStore.getState().principal?.role).toBe('ADMIN');
  expect(router.state.location.pathname).toBe('/admin');
});

it('a recovery code works instead of the app code', async () => {
  const { container, fetcher } = await mount([
    json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } }),
    json(200, pairFor('ADMIN')),
  ]);
  await signIn(container);
  const toggle = [...container.querySelectorAll('button[type="button"]')].find((b) => b.textContent?.includes('kurtarma kodu'))!;
  await act(async () => (toggle as HTMLButtonElement).click());
  type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, 'abcde-fghij');
  await submit(container);
  expect(JSON.parse(String((fetcher.mock.calls[1]![1] as RequestInit).body))).toEqual({ ticket: 'T1', recoveryCode: 'abcde-fghij' });
  expect(useAuthStore.getState().principal?.role).toBe('ADMIN');
});

it('MFA_ENROLL_REQUIRED: the first-time set-up step is shown', async () => {
  const { container } = await mount([
    json(401, { statusCode: 401, code: 'MFA_ENROLL_REQUIRED', message: 'x', details: { ticket: 'E1' } }),
    json(200, { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Renoda:a?secret=JBSWY3DPEHPK3PXP&issuer=Renoda' }),
  ]);
  await signIn(container);
  await flush();
  expect(container.querySelector('[data-testid="mfa-enroll-step"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="mfa-setup-qr"]')).not.toBeNull();
});

it.each(['END_USER', 'VENDOR_USER'])('a %s account with the right password gets the wrong-password answer and no session', async (role) => {
  const { container, fetcher, router } = await mount([json(200, pairFor(role)), new Response(null, { status: 204 })]);
  await signIn(container);
  expect(container.textContent).toContain('E-posta veya şifre yanlış.');
  expect(useAuthStore.getState().principal).toBeNull();
  expect(router.state.location.pathname).toBe('/login');
  // The session the API opened is closed again, with that session's own token.
  expect(calledPaths(fetcher)[1]).toBe('/api/v1/auth/logout');
  expect((fetcher.mock.calls[1]![1] as RequestInit).headers).toMatchObject({ authorization: `Bearer ${tokenFor(role)}` });
});

it('a non-admin that passes a second step is refused the same way', async () => {
  const { container } = await mount([
    json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } }),
    json(200, pairFor('VENDOR_USER')),
    new Response(null, { status: 204 }),
  ]);
  await signIn(container);
  type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123456');
  await submit(container);
  expect(useAuthStore.getState().principal).toBeNull();
  expect(container.querySelector('[data-testid="mfa-code-step"]')).toBeNull();
  expect(container.textContent).toContain('E-posta veya şifre yanlış.');
});

it('a wrong password shows the API reason', async () => {
  const { container } = await mount([json(401, { statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'x' })]);
  await signIn(container);
  expect(container.textContent).toContain('E-posta veya şifre yanlış.');
  expect(useAuthStore.getState().principal).toBeNull();
});

const signInAgain = async (state: 'back' | 'restart') => {
  const { container } = await mount([
    json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } }),
    json(401, { statusCode: 401, code: 'MFA_TICKET_INVALID', message: 'x' }),
  ]);
  await signIn(container);
  if (state === 'restart') {
    type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123456');
    await submit(container);
  }
  const text = state === 'back' ? 'Farklı hesapla' : 'Baştan giriş yap';
  await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!.click());
  return container;
};
const valueOf = (c: HTMLElement, kind: string) => c.querySelector<HTMLInputElement>(`input[type="${kind}"]`)!.value;

it('the way back empties the form; a restart after the time is up keeps the e-mail', async () => {
  let container = await signInAgain('back');
  expect([valueOf(container, 'email'), valueOf(container, 'password')]).toEqual(['', '']);
  act(() => root?.unmount());
  container = await signInAgain('restart');
  expect([valueOf(container, 'email'), valueOf(container, 'password')]).toEqual(['a@b.c', '']);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
