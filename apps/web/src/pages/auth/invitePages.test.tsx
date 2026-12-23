// @vitest-environment jsdom
// GENEL-01 (z8tj1j5r65): accepting an invitation creates the account and may answer with the second step instead of tokens. The
// step replaces the form; nothing is shown as an error and the used invitation is not sent again.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import tr from '../../i18n/locales/tr.json';
import { AdminLoginPage } from '../admin/AdminLoginPage';
import { AdminInvitePage } from './AdminInvitePage';
import { LoginPage } from './LoginPage';
import { VendorInvitePage } from './VendorInvitePage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const TICKET = `${b64({ alg: 'HS256' })}.${b64({ typ: 'mfa', iat: 1000, exp: 1300 })}.x`;
const tokenFor = (role: string) => `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'a@b.c', role, exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const pairFor = (role: string) => ({ accessToken: tokenFor(role), refreshToken: 'r', expiresIn: 900 });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (status: number, code: string, details?: unknown) => () => json(status, { statusCode: status, code, message: 'x', details });
type Answers = Record<string, () => Response | Promise<Response>>;
const SETUP: Answers = {
  '/auth/mfa/enroll/start': () => json(200, { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Renoda:a?secret=JBSWY3DPEHPK3PXP&issuer=Renoda' }),
  '/auth/mfa/enroll/confirm': () => json(200, { ...pairFor('ADMIN'), recoveryCodes: ['AAAAA-BBBBB'] }),
};
let client: QueryClient;
const turn = () => act(async () => new Promise((r) => setTimeout(r, 0)));
/** Until no request is running (reading an answer takes a varying number of turns), then once more for the render. A hanging one is left after 20. */
async function flush() {
  await turn();
  for (let i = 0; i < 20 && client.isMutating() + client.isFetching() > 0; i++) await turn();
  await turn();
}

async function open(path: '/admin-invite' | '/vendor-invite', answers: Answers) {
  await i18n.changeLanguage('tr');
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const at = url.replace('/api/v1', '');
    calls.push({ path: at, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined });
    return (answers[at] ?? refusal(404, 'NOT_FOUND'))();
  }));
  const router = createMemoryRouter(
    [
      { path: '/admin-invite', element: <AdminInvitePage /> },
      { path: '/vendor-invite', element: <VendorInvitePage /> },
      { path: '/login', element: path === '/admin-invite' ? <AdminLoginPage /> : <LoginPage /> },
      { path: '/admin', element: <p>console</p> },
      { path: '/vendor', element: <p>portal</p> },
    ],
    { initialEntries: [`${path}?token=inv`] },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client = qc;
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  await flush();
  return { container, router, calls, qc };
}
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const passwords = (c: HTMLElement) => [...c.querySelectorAll<HTMLInputElement>('input[type="password"]')];
async function submit(c: HTMLElement) {
  await act(async () => c.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
}
async function choosePassword(c: HTMLElement) {
  for (const input of passwords(c)) type(input, 'password-1');
  await submit(c);
}
const press = (c: HTMLElement, text: string) => act(async () => [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!.click());
const sent = (calls: { path: string }[], path: string) => calls.filter((c) => c.path === path);

// After a reload the invitation is used up; asking for a new one would be refused, because the account exists.
it.each(['/admin-invite', '/vendor-invite'] as const)('%s: a used invitation also says to sign in if it was accepted before', async (path) => {
  for (const [lng, text] of [['tr', 'giriş yap'], ['en', 'sign in']] as const) {
    const { container } = await open(path, {});
    await act(async () => void (await i18n.changeLanguage(lng)));
    expect(container.querySelector('[role="alert"] + p')?.textContent).toContain(text);
    act(() => root?.unmount());
    root = undefined;
  }
  await i18n.changeLanguage('tr');
});

describe('/admin-invite', () => {
  const INFO: Answers = { '/auth/admin-invites/inv': () => json(200, { email: 'new@b.c', name: 'Ada', role: 'MODERATOR' }) };
  const ACCEPT = '/auth/admin-invites/accept';
  const required: Answers = { ...INFO, ...SETUP, [ACCEPT]: refusal(401, 'MFA_ENROLL_REQUIRED', { ticket: TICKET }) };

  it('goes straight to the code set-up, shows the recovery codes and then opens the panel', async () => {
    const { container, router, calls } = await open('/admin-invite', required);
    await choosePassword(container);
    expect(container.querySelector('[data-testid="mfa-enroll-step"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mfa-setup-qr"]')).not.toBeNull();
    expect(passwords(container)).toHaveLength(0);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(useAuthStore.getState().principal).toBeNull();

    type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '654321');
    await submit(container);
    expect(sent(calls, '/auth/mfa/enroll/confirm')[0]).toMatchObject({ body: { ticket: TICKET, code: '654321' } });
    expect(container.textContent).toContain('AAAAA-BBBBB');
    await press(container, 'kaydettim');
    expect(useAuthStore.getState().principal?.role).toBe('ADMIN');
    expect(router.state.location.pathname).toBe('/admin');
    expect(sent(calls, ACCEPT)).toHaveLength(1);
  });

  it('a double click sends the invitation once', async () => {
    const { container, calls } = await open('/admin-invite', required);
    for (const input of passwords(container)) type(input, 'password-1');
    await act(async () => {
      const button = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      button.click();
      button.click();
    });
    await flush();
    expect(sent(calls, ACCEPT)).toHaveLength(1);
    expect(container.querySelector('[data-testid="mfa-enroll-step"]')).not.toBeNull();
  });

  it('after a real failure the form can be sent again', async () => {
    const { container, calls } = await open('/admin-invite', { ...INFO, [ACCEPT]: refusal(500, 'INTERNAL_ERROR') });
    await choosePassword(container);
    await submit(container);
    expect(sent(calls, ACCEPT)).toHaveLength(2);
  });

  it('a used invitation that is read again does not take the set-up away', async () => {
    const answers = { ...required };
    const { container, qc } = await open('/admin-invite', answers);
    await choosePassword(container);
    answers['/auth/admin-invites/inv'] = refusal(400, 'TOKEN_INVALID');
    await act(async () => void (await qc.refetchQueries({ queryKey: ['admin-invite'] })));
    await flush();
    expect(container.querySelector('[data-testid="mfa-enroll-step"]')).not.toBeNull();
    expect(container.textContent).not.toContain(tr.adminInvite.invalid);
  });

  it('when the set-up expires: the sign-in with the e-mail filled in and a neutral "account created"', async () => {
    const { container, router } = await open('/admin-invite', { ...required, '/auth/mfa/enroll/confirm': refusal(401, 'MFA_TICKET_INVALID') });
    await choosePassword(container);
    type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '654321');
    await submit(container);
    await press(container, 'Baştan giriş yap');
    expect(router.state.location.pathname).toBe('/login');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Hesabın oluşturuldu. Devam etmek için giriş yap.'); // true with and without a finished set-up
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('new@b.c');
    expect(passwords(container)[0]!.value).toBe('');
  });

  it('accepted where the set-up is not possible: says the account is ready and leads to the sign-in, not in error style', async () => {
    const { container, router } = await open('/admin-invite', { ...INFO, [ACCEPT]: refusal(403, 'MFA_ENROLL_ON_CONSOLE') });
    await choosePassword(container);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('form')).toBeNull();
    expect(container.textContent).toContain(tr.apiErrors.MFA_ENROLL_ON_CONSOLE);
    await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/login"]')!.click());
    expect(router.state.location.pathname).toBe('/login');
    expect(container.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('new@b.c');
  });

  it('a real failure is still an error and keeps the form', async () => {
    const { container } = await open('/admin-invite', { ...INFO, [ACCEPT]: refusal(409, 'EMAIL_TAKEN') });
    await choosePassword(container);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(tr.adminInvite.emailTaken);
    expect(passwords(container)).toHaveLength(2);
  });

  it('without a second step it opens the panel as before', async () => {
    const { container, router } = await open('/admin-invite', { ...INFO, [ACCEPT]: () => json(201, pairFor('ADMIN')) });
    await choosePassword(container);
    expect(router.state.location.pathname).toBe('/admin');
  });
});

describe('/vendor-invite', () => {
  const answers: Answers = {
    '/auth/vendor-invites/inv': () => json(200, { email: 'v@b.c', name: 'Can', companyName: 'Ahşap', jobTitle: null, existingAccount: true }),
    '/auth/vendor-invites/accept': refusal(401, 'MFA_REQUIRED', { ticket: TICKET }),
    '/auth/mfa/verify': () => json(200, pairFor('VENDOR_USER')),
  };

  it('a returning colleague with a sign-in code gets the code step, then the portal', async () => {
    const { container, router, calls } = await open('/vendor-invite', answers);
    await choosePassword(container);
    expect(container.querySelector('[data-testid="mfa-code-step"]')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(passwords(container)).toHaveLength(0);
    type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123456');
    await submit(container);
    expect(useAuthStore.getState().principal?.role).toBe('VENDOR_USER');
    expect(router.state.location.pathname).toBe('/vendor');
    expect(sent(calls, '/auth/vendor-invites/accept')).toHaveLength(1);
  });

  it('a double click sends the invitation once', async () => {
    const { container, calls } = await open('/vendor-invite', answers);
    for (const input of passwords(container)) type(input, 'password-1');
    await act(async () => {
      const button = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      button.click();
      button.click();
    });
    await flush();
    expect(sent(calls, '/auth/vendor-invites/accept')).toHaveLength(1);
  });

  it('leaves a code check that never answers; the late answer does not sign the first account in', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    let answer!: (r: Response) => void;
    const { container, router } = await open('/vendor-invite', { ...answers, '/auth/mfa/verify': () => new Promise((resolve) => (answer = resolve)) });
    await choosePassword(container);
    type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123456');
    await submit(container);
    await act(async () => void vi.advanceTimersByTime(22_000));
    await press(container, 'Farklı hesapla giriş yap');
    expect(router.state.location.pathname).toBe('/login');
    answer(json(200, pairFor('VENDOR_USER')));
    await flush();
    expect(useAuthStore.getState().principal).toBeNull();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('when the step expires: the sign-in with the e-mail and "you joined"', async () => {
    const { container, router } = await open('/vendor-invite', { ...answers, '/auth/mfa/verify': refusal(401, 'MFA_TICKET_INVALID') });
    await choosePassword(container);
    type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123456');
    await submit(container);
    await press(container, 'Baştan giriş yap');
    expect(router.state.location.pathname).toBe('/login');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Ekibe katıldın');
    expect(container.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('v@b.c');
  });
});
