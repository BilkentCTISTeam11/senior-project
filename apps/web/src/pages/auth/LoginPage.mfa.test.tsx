// @vitest-environment jsdom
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
  useAuthStore.getState().clear();
});

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const adminToken = `${b64({ alg: 'none' })}.${b64({ sub: 'a1', email: 'a@b.c', role: 'ADMIN', amr: ['pwd', 'otp'], exp: Math.floor(Date.now() / 1000) + 600 })}.x`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pair = { accessToken: adminToken, refreshToken: 'r', expiresIn: 900 };

async function mount(responses: Response[]) {
  await i18n.changeLanguage('tr');
  const fetcher = vi.fn();
  for (const r of responses) fetcher.mockResolvedValueOnce(r);
  fetcher.mockResolvedValue(json(404, { statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  vi.stubGlobal('fetch', fetcher);
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/admin', element: <p>console</p> },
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
const submitForm = async (c: HTMLElement) => {
  await act(async () => c.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
};
const body = (fetcher: ReturnType<typeof vi.fn>, call: number) => JSON.parse(String((fetcher.mock.calls[call]![1] as RequestInit).body)) as Record<string, unknown>;

async function signIn(container: HTMLElement) {
  type(container.querySelector<HTMLInputElement>('input[type="email"]')!, 'a@b.c');
  type(container.querySelector<HTMLInputElement>('input[type="password"]')!, 'password-1');
  await submitForm(container);
}

it('MFA_REQUIRED: asks for the code, sends it with the ticket, and only then signs in', async () => {
  const { container, fetcher, router } = await mount([
    json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1', methods: ['totp', 'recovery'] } }),
    json(200, pair),
  ]);
  await signIn(container);
  expect(useAuthStore.getState().principal).toBeNull();
  expect(container.querySelector('[data-testid="mfa-code-step"]')).not.toBeNull();
  expect(container.textContent).toContain('Doğrulama kodu');
  type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '123 456');
  await submitForm(container);
  expect(String(fetcher.mock.calls[1]![0])).toContain('/auth/mfa/verify');
  expect(body(fetcher, 1)).toEqual({ ticket: 'T1', code: '123456' });
  expect(useAuthStore.getState().principal?.role).toBe('ADMIN');
  expect(router.state.location.pathname).toBe('/admin');
});

it('a recovery code can be used instead, and a wrong code shows the reason without signing in', async () => {
  const { container, fetcher } = await mount([
    json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } }),
    json(401, { statusCode: 401, code: 'MFA_CODE_INVALID', message: 'x' }),
  ]);
  await signIn(container);
  const toggle = [...container.querySelectorAll('button[type="button"]')].find((b) => b.textContent?.includes('kurtarma kodu'))!;
  await act(async () => (toggle as HTMLButtonElement).click());
  type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, 'abcde-fghij');
  await submitForm(container);
  expect(body(fetcher, 1)).toEqual({ ticket: 'T1', recoveryCode: 'abcde-fghij' });
  expect(container.textContent).toContain('Kod doğru değil');
  expect(useAuthStore.getState().principal).toBeNull();
});

it('MFA_ENROLL_REQUIRED: shows the QR code and key, confirms the first code, shows the recovery codes, and signs in only after "saved"', async () => {
  const { container, fetcher, router } = await mount([
    json(401, { statusCode: 401, code: 'MFA_ENROLL_REQUIRED', message: 'x', details: { ticket: 'E1' } }),
    json(200, { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Renoda:a%40b.c?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Renoda' }),
    json(200, { ...pair, recoveryCodes: Array.from({ length: 10 }, (_, i) => `AAAA${i}-BBBBB`) }),
  ]);
  await signIn(container);
  await flush();
  expect(String(fetcher.mock.calls[1]![0])).toContain('/auth/mfa/enroll/start');
  expect(body(fetcher, 1)).toEqual({ ticket: 'E1' });
  expect(fetcher.mock.calls.filter((c) => String(c[0]).includes('/enroll/start'))).toHaveLength(1);
  expect(container.querySelector('[data-testid="mfa-setup-qr"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="mfa-setup-key"]')?.textContent).toBe('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP');
  type(container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '654321');
  await submitForm(container);
  expect(body(fetcher, 2)).toEqual({ ticket: 'E1', code: '654321' });
  expect(container.querySelectorAll('[data-testid="mfa-recovery-codes"] li')).toHaveLength(10);
  expect(useAuthStore.getState().principal).toBeNull();
  const saved = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('kaydettim'))!;
  await act(async () => (saved as HTMLButtonElement).click());
  expect(useAuthStore.getState().principal?.role).toBe('ADMIN');
  expect(router.state.location.pathname).toBe('/admin');
});

it('an admin without a code off the console is told to set it up there; nothing is signed in', async () => {
  const { container } = await mount([json(403, { statusCode: 403, code: 'MFA_ENROLL_ON_CONSOLE', message: 'x' })]);
  await signIn(container);
  expect(container.textContent).toContain('yönetim panelinde');
  expect(container.querySelector('[data-testid="mfa-code-step"]')).toBeNull();
  expect(useAuthStore.getState().principal).toBeNull();
});

it('the code step has a way back: "different account" empties the form, nothing is signed in', async () => {
  const { container } = await mount([json(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } })]);
  await signIn(container);
  const back = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Farklı hesapla'))!;
  await act(async () => back.click());
  expect(container.querySelector('[data-testid="mfa-code-step"]')).toBeNull();
  expect(container.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('');
  expect(container.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe('');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(useAuthStore.getState().principal).toBeNull();
});
