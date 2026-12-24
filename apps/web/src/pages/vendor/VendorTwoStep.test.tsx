// @vitest-environment jsdom
// GENEL-12 (z8tj1j2xb0): the vendor's two-step verification. The row and the page exist only while the server offers the code, the
// set-up uses the shared code screens, and nothing on the settings page says "coming soon".
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as AccountApi from '../../vendor/account.api';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import { VendorSettingsPage } from './VendorSettingsPage';
import { VendorTwoStepPage } from './VendorTwoStepPage';

const mocks = vi.hoisted(() => ({ embedded: false }));
vi.mock('../../embed/host', async (importOriginal) => ({ ...(await importOriginal<object>()), isEmbedded: () => mocks.embedded }));
vi.mock('../../vendor/access', () => ({
  useVendorAccess: () => ({ isOwner: true, canWrite: true, readOnly: false, vendor: { entitlements: { planHidden: true } } }),
}));
const idle = { mutate: vi.fn(), isPending: false, isError: false };
vi.mock('../../vendor/account.api', async (importOriginal) => ({
  ...(await importOriginal<typeof AccountApi>()),
  useTeam: () => ({ data: { members: [], invites: [] } }),
  useInviteMember: () => idle,
  useNotificationPrefs: () => ({ data: undefined }),
  useSaveNotificationPrefs: () => idle,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** Read once: a token made a second later would be another one. */
const EXP = Math.floor(Date.now() / 1000) + 3600;
const tokenOf = (tag: string) => `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'a@b.c', role: 'VENDOR_USER', tag, exp: EXP })}.x`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (status: number, code: string) => json(status, { statusCode: status, code, message: 'x' });
const status = (over: object = {}) => json(200, { mode: 'optional', enabled: false, required: false, recoveryCodesLeft: 0, ...over });
const CODES = Array.from({ length: 10 }, (_, i) => `AAAA${i}-BBBB${i}`);
const SETUP = { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Renoda:a?secret=JBSWY3DPEHPK3PXP&issuer=Renoda' };

type Answer = (init: RequestInit) => Response | Promise<Response>;
/** What each endpoint answers; a list is used up in order, its last entry stays. */
let answers: Record<string, Answer | Answer[]>;
let calls: { path: string; body: unknown; auth: string | undefined }[];
const callsTo = (path: string) => calls.filter((c) => c.path === path);
let root: Root | undefined;
let host: HTMLElement;

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  mocks.embedded = false;
  calls = [];
  answers = { '/auth/sessions': () => refusal(404, 'SESSIONS_OFF') };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.replace('/api/v1', '');
    calls.push({ path, body: init.body ? JSON.parse(init.body as string) : undefined, auth: (init.headers as Record<string, string> | undefined)?.authorization });
    const answer = answers[path];
    if (!answer) throw new Error(`unexpected request ${path}`);
    return (Array.isArray(answer) ? (answer.length > 1 ? answer.shift()! : answer[0]!) : answer)(init);
  });
  useAuthStore.getState().setTokens({ accessToken: tokenOf('first') });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

let client: QueryClient;
const turn = () => act(async () => new Promise((r) => setTimeout(r, 0)));
async function flush() {
  await turn();
  for (let i = 0; i < 20 && client.isMutating() + client.isFetching() > 0; i++) await turn();
  await turn();
}
async function open(path: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Link to="/vendor">Genel Bakış</Link>
            <Outlet />
          </>
        ),
        children: [
          { path: '/vendor', element: <p>panel ana sayfa</p> },
          { path: '/vendor/settings', element: <VendorSettingsPage /> },
          { path: '/vendor/settings/two-step', element: <VendorTwoStepPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  await act(async () => {
    root = createRoot(host);
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  await flush();
}
const row = () => host.querySelector<HTMLElement>('[data-testid="two-step-row"]');
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
async function submit(value: string) {
  const field = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
}

it('settings: with both features off there is no row for them, only the password change', async () => {
  answers['/auth/mfa'] = () => status({ mode: 'off' });
  await open('/vendor/settings');
  expect(row()).toBeNull();
  expect(host.textContent).not.toContain('İki adımlı doğrulama');
  expect(host.textContent).not.toContain('oturumlar');
  expect(host.textContent).not.toContain('Yakında');
  expect(host.querySelector('a[href="/vendor/settings/password"]')).not.toBeNull();
});

it('settings: no row either when the server does not answer the question', async () => {
  answers['/auth/mfa'] = () => refusal(500, 'ERROR');
  await open('/vendor/settings');
  expect(row()).toBeNull();
});

it('settings: offered and not set up: off, with the way to the set-up', async () => {
  answers['/auth/mfa'] = () => status();
  await open('/vendor/settings');
  expect(row()!.textContent).toContain('Kapalı');
  expect(row()!.querySelector('a')?.getAttribute('href')).toBe('/vendor/settings/two-step');
});

it('settings: set up: on, with the recovery codes left and no button that would do nothing', async () => {
  answers['/auth/mfa'] = () => status({ enabled: true, recoveryCodesLeft: 8 });
  await open('/vendor/settings');
  expect(row()!.textContent).toContain('Açık');
  expect(row()!.textContent).toContain('8 kurtarma kodunuz kaldı');
  expect(row()!.querySelector('a, button')).toBeNull();
});

it('settings inside the phone app: the app owns that session, so the set-up is done in a browser', async () => {
  mocks.embedded = true;
  answers['/auth/mfa'] = () => status();
  await open('/vendor/settings');
  expect(row()!.querySelector('a')).toBeNull();
  expect(row()!.textContent).toContain('tarayıcıda');
  act(() => root!.unmount());
  await open('/vendor/settings/two-step');
  expect(host.querySelector('input')).toBeNull();
  expect(row()).not.toBeNull(); // back on the settings page
});

it('the set-up page leads back to the settings while the server does not offer the code', async () => {
  answers['/auth/mfa'] = () => status({ mode: 'off' });
  await open('/vendor/settings/two-step');
  expect(host.textContent).toContain('Ekip üyeleri');
});

it('sets it up: password, QR and key, first code, recovery codes once; the page then runs on the new session', async () => {
  let enabled = false;
  answers['/auth/mfa'] = () => status(enabled ? { enabled: true, recoveryCodesLeft: 10 } : {});
  answers['/auth/mfa/enroll/start'] = [() => refusal(400, 'PASSWORD_INCORRECT'), () => json(200, SETUP)];
  answers['/auth/mfa/enroll/confirm'] = [
    () => refusal(401, 'MFA_CODE_INVALID'),
    () => {
      enabled = true;
      return json(200, { accessToken: tokenOf('second'), refreshToken: 'r', expiresIn: 900, recoveryCodes: CODES });
    },
  ];
  await open('/vendor/settings/two-step');
  expect(host.textContent).toContain('telefon uygulaması'); // said before, not found out after
  await submit('wrong-password');
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Mevcut şifre yanlış.');
  await submit('password123');
  expect(callsTo('/auth/mfa/enroll/start').map((c) => c.body)).toEqual([{ password: 'wrong-password' }, { password: 'password123' }]);
  expect(host.querySelector('[data-testid="mfa-setup-qr"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="mfa-setup-key"]')!.textContent).toBe('JBSW Y3DP EHPK 3PXP');

  // A wrong code is a 401: it must be sent once (attempts are limited) and must not cost the session.
  await submit('000 000');
  expect(callsTo('/auth/mfa/enroll/confirm').map((c) => c.body)).toEqual([{ code: '000000' }]);
  expect(callsTo('/auth/refresh')).toHaveLength(0);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Kod doğru değil. Uygulamadaki güncel kodu yazın.');

  await submit('123456');
  expect([...host.querySelectorAll('[data-testid="mfa-recovery-codes"] li')].map((li) => li.textContent)).toEqual(CODES);
  expect(callsTo('/auth/mfa/enroll/confirm').every((c) => c.auth === `Bearer ${tokenOf('first')}`)).toBe(true);
  expect(useAuthStore.getState().accessToken).toBe(tokenOf('second'));
  await act(async () => button('Kodları kaydettim')!.click());
  await flush();
  expect(row()!.textContent).toContain('Açık');
  expect(host.textContent).not.toContain(CODES[0]);
});

it('an access token that ran out meanwhile is renewed, and the step goes on', async () => {
  answers['/auth/mfa'] = [() => status(), () => refusal(401, 'TOKEN_INVALID'), () => status()];
  answers['/auth/refresh'] = () => json(200, { accessToken: tokenOf('renewed'), refreshToken: 'r', expiresIn: 900 });
  // The endpoint is public: without a valid token it sees nobody.
  answers['/auth/mfa/enroll/start'] = [() => refusal(401, 'AUTH_REQUIRED'), () => json(200, SETUP)];
  await open('/vendor/settings/two-step');
  await submit('password123');
  expect(callsTo('/auth/mfa/enroll/start').map((c) => c.auth)).toEqual([`Bearer ${tokenOf('first')}`, `Bearer ${tokenOf('renewed')}`]);
  expect(host.querySelector('[data-testid="mfa-setup-qr"]')).not.toBeNull();
});

it('the answer to the confirm got lost: the page finds out that it is on', async () => {
  let enabled = false;
  answers['/auth/mfa'] = () => status(enabled ? { enabled: true, recoveryCodesLeft: 10 } : {});
  answers['/auth/mfa/enroll/start'] = () => json(200, SETUP);
  answers['/auth/mfa/enroll/confirm'] = () => {
    enabled = true;
    throw new TypeError('Failed to fetch');
  };
  await open('/vendor/settings/two-step');
  await submit('password123');
  await submit('123456');
  expect(host.querySelector('input')).toBeNull();
  expect(host.textContent).toContain('İki adımlı doğrulama açık.');
  expect(host.textContent).toContain('Kurtarma kodlarınızı görmediyseniz');
  expect(host.textContent).toContain('info@renoda.app'); // GENEL-17: the way to new codes
});

const link = (text: string) => [...host.querySelectorAll('a')].find((a) => a.textContent?.includes(text))!;
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  await turn();
};
const leavesPage = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

it('does not let the person leave unknowingly while the code is checked or the recovery codes are on screen', async () => {
  let answer!: (r: Response) => void;
  answers['/auth/mfa'] = () => status();
  answers['/auth/mfa/enroll/start'] = () => json(200, SETUP);
  answers['/auth/mfa/enroll/confirm'] = () => new Promise<Response>((resolve) => (answer = resolve));
  await open('/vendor/settings/two-step');
  await submit('password123');
  expect(leavesPage()).toBe(false); // nothing to lose yet

  await submit('123456'); // on its way
  await click(link('Geri'));
  expect(host.textContent).toContain('kurtarma kodlarınızı bir daha göremezsiniz');
  expect(leavesPage()).toBe(true);
  await click(button('Burada kal')!);
  expect(host.textContent).not.toContain('bir daha göremezsiniz');

  await act(async () => answer(json(200, { accessToken: tokenOf('second'), refreshToken: 'r', expiresIn: 900, recoveryCodes: CODES })));
  await flush();
  expect(host.textContent).toContain(CODES[0]);
  expect(leavesPage()).toBe(true);
  await click(link('Genel Bakış')); // the menu, not only the page's own link
  expect(host.textContent).toContain(CODES[0]);
  await click(button('Yine de çık')!);
  expect(host.textContent).toContain('panel ana sayfa');
  expect(leavesPage()).toBe(false);
});

it('already set up in another tab: says so instead of asking for the password again', async () => {
  answers['/auth/mfa'] = [() => status(), () => status({ enabled: true, recoveryCodesLeft: 10 })];
  answers['/auth/mfa/enroll/start'] = () => refusal(409, 'MFA_ALREADY_ENABLED');
  await open('/vendor/settings/two-step');
  await submit('password123');
  expect(host.querySelector('input')).toBeNull();
  expect(host.textContent).toContain('İki adımlı doğrulama açık.');
  expect(host.textContent).not.toContain('görmediyseniz'); // that tab showed them
  expect(host.textContent).toContain('kurtarma kodlarınızı kaybederseniz info@renoda.app');
});
