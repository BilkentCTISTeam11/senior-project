// @vitest-environment jsdom
// GENEL-01 (z8tj1j5qz5): no code screen may be a dead end. There is always a way back, and a step whose ticket ran out says so
// and offers a restart without a failed submit first.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ticketLifetimeMs } from '../../auth/mfa.api';
import i18n from '../../i18n';
import { MfaCodeStep, MfaEnrollStep } from './MfaSteps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** A ticket as the API makes it; `iat` is far off on purpose: only the difference counts, not this computer's clock. */
const ticketFor = (seconds: number) => `${b64({ alg: 'HS256' })}.${b64({ sub: 'u', typ: 'mfa', iat: 1000, exp: 1000 + seconds })}.x`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (status: number, code: string) => json(status, { statusCode: status, code, message: 'x' });
const setup = () => json(200, { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Renoda:a?secret=JBSWY3DPEHPK3PXP&issuer=Renoda' });
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

async function mount(Step: typeof MfaCodeStep, ticket: string, responses: Response[] = []) {
  await i18n.changeLanguage('tr');
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const fetcher = vi.fn();
  for (const r of responses) fetcher.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fetcher);
  const on = { onDone: vi.fn(), onRestart: vi.fn(), onBack: vi.fn() };
  const container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
        <Step ticket={ticket} {...on} />
      </QueryClientProvider>,
    );
  });
  await flush();
  return { container, fetcher, ...on };
}
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const button = (c: HTMLElement, text: string) => [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
const codeField = (c: HTMLElement) => c.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]');
async function submitCode(c: HTMLElement) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(codeField(c), '123456');
    codeField(c)!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => c.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
}
const STEPS = [
  ['code', MfaCodeStep, () => []],
  ['set-up', MfaEnrollStep, () => [setup()]],
] as const;

it.each(STEPS)('%s step: a way back is there from the start', async (_name, Step, first) => {
  const { container, onBack, onRestart } = await mount(Step, ticketFor(300), first());
  await act(async () => button(container, 'Farklı hesapla giriş yap')!.click());
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onRestart).not.toHaveBeenCalled();
});

it.each(STEPS)('%s step: when the time is up it says so and offers a restart, without a submit and not as an error', async (_name, Step, first) => {
  const { container, fetcher, onRestart } = await mount(Step, ticketFor(300), first());
  const calls = fetcher.mock.calls.length;
  await pass(298_000);
  expect(codeField(container)).not.toBeNull();
  await pass(3_000);
  expect(codeField(container)).toBeNull();
  expect(container.textContent).toContain('süresi doldu');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button(container, 'Farklı hesapla giriş yap')).toBeDefined();
  await act(async () => button(container, 'Baştan giriş yap')!.click());
  expect(onRestart).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(calls);
});

it('an expired set-up says that the entry already added to the app has to go: the next one has a new key', async () => {
  const { container } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  await pass(301_000);
  expect(container.textContent).toContain('uygulamana eklediysen');
});

it('a ticket whose lifetime cannot be read: no guess, the answer of the API decides', async () => {
  const { container, onRestart } = await mount(MfaCodeStep, 'T1', [refusal(401, 'MFA_TICKET_INVALID')]);
  await pass(3_600_000);
  expect(codeField(container)).not.toBeNull();
  await submitCode(container);
  expect(codeField(container)).toBeNull();
  await act(async () => button(container, 'Baştan giriş yap')!.click());
  expect(onRestart).toHaveBeenCalledTimes(1);
});

it('a wrong code keeps the field; too many wrong codes offer the restart', async () => {
  const { container } = await mount(MfaCodeStep, ticketFor(300), [refusal(401, 'MFA_CODE_INVALID'), refusal(429, 'MFA_TOO_MANY_ATTEMPTS')]);
  await submitCode(container);
  expect(container.textContent).toContain('Kod doğru değil');
  expect(codeField(container)).not.toBeNull();
  expect(button(container, 'Baştan giriş yap')).toBeUndefined();
  await submitCode(container);
  expect(container.textContent).toContain('Çok fazla yanlış kod');
  expect(button(container, 'Baştan giriş yap')).toBeDefined();
});

it('a set-up that cannot start is not a dead end', async () => {
  const { container } = await mount(MfaEnrollStep, ticketFor(300), [refusal(500, 'INTERNAL_ERROR')]);
  expect(button(container, 'Baştan giriş yap')).toBeDefined();
  expect(button(container, 'Farklı hesapla giriş yap')).toBeDefined();
});

it('the recovery codes stay on screen when the ticket time passes: the set-up is done', async () => {
  const { container, onDone } = await mount(MfaEnrollStep, ticketFor(300), [
    setup(),
    json(200, { accessToken: 'a', refreshToken: 'r', expiresIn: 900, recoveryCodes: ['AAAAA-BBBBB'] }),
  ]);
  await submitCode(container);
  await pass(600_000);
  expect(container.textContent).toContain('AAAAA-BBBBB');
  await act(async () => button(container, 'kaydettim')!.click());
  expect(onDone).toHaveBeenCalledWith({ accessToken: 'a', refreshToken: 'r', expiresIn: 900 });
});

it('ticketLifetimeMs: the ticket\'s own duration, null for anything unreadable', () => {
  expect(ticketLifetimeMs(ticketFor(300))).toBe(300_000);
  for (const bad of ['', 'T1', 'a.b.c', `x.${b64({ exp: 5 })}.y`, `x.${b64({ iat: 9, exp: 5 })}.y`]) expect(ticketLifetimeMs(bad), bad).toBeNull();
});
