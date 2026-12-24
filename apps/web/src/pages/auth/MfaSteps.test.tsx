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
let client: QueryClient;
const turn = () => act(async () => new Promise((r) => setTimeout(r, 0)));
/** Until no request is running (reading an answer takes a varying number of turns), then once more for the render. A hanging one is left after 20. */
async function flush() {
  await turn();
  for (let i = 0; i < 20 && client.isMutating() + client.isFetching() > 0; i++) await turn();
  await turn();
}

async function mount(Step: typeof MfaCodeStep, ticket: string, responses: Response[] = []) {
  await i18n.changeLanguage('tr');
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const fetcher = vi.fn();
  for (const r of responses) fetcher.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fetcher);
  const on = { onDone: vi.fn(), onRestart: vi.fn(), onBack: vi.fn() };
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={client}>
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
  expect(container.textContent?.includes(NO_CODES)).toBe(Step === MfaEnrollStep); // never on the sign-in code step
  expect(button(container, 'Farklı hesapla giriş yap')).toBeDefined();
  await act(async () => button(container, 'Baştan giriş yap')!.click());
  expect(onRestart).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(calls);
});

// The page cannot know whether the set-up went through when an answer got lost, so the text about the entry in the app is conditional.
const OLD_ENTRY = 'yeni bir kare kod görürsen';
const NO_CODES = 'Kurulum tamamlandıysa ama kurtarma kodlarını görmediysen bir süper admin kurulumu sıfırlayabilir.';

it('an expired set-up: the entry in the app goes only if the next sign-in shows a new QR code', async () => {
  const { container } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  await pass(301_000);
  expect(container.textContent).toContain(OLD_ENTRY);
  expect(container.textContent).toContain('Görmezsen kaydı silme');
});

it('the confirm answer is lost, then the time runs out: the same conditional text', async () => {
  const { container, fetcher } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  fetcher.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await submitCode(container);
  expect(codeField(container)).not.toBeNull(); // can be sent again
  await pass(301_000);
  expect(container.textContent).toContain('süresi doldu');
  expect(container.textContent).toContain('Görmezsen kaydı silme');
  expect(container.textContent).toContain(NO_CODES);
});

it('the confirm answer is lost, then sent again: "already set up" leads to the sign-in, says how to get recovery codes and nothing about deleting', async () => {
  const { container, fetcher, onRestart } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  fetcher.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(refusal(409, 'MFA_ALREADY_ENABLED'));
  await submitCode(container);
  await submitCode(container);
  const check = () => {
    expect(container.textContent).toContain('zaten kurulu');
    expect(container.textContent).toContain('uygulamandaki Renoda kodunu kullan');
    expect(container.textContent).not.toContain(OLD_ENTRY);
    expect(container.textContent).not.toMatch(/\bsil/);
    expect(container.textContent).toContain(NO_CODES);
  };
  check();
  await pass(301_000); // the ticket's end does not turn it into "expired"
  check();
  await act(async () => button(container, 'Baştan giriş yap')!.click());
  expect(onRestart).toHaveBeenCalledTimes(1);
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

it('who has no recovery code either is told where to write (GENEL-17)', async () => {
  const { container } = await mount(MfaCodeStep, ticketFor(300));
  expect(container.textContent).not.toContain('info@renoda.app');
  await act(async () => button(container, 'kurtarma kodu kullan')!.click());
  expect(container.textContent).toContain('info@renoda.app');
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

/** A request without an answer; `answer` sends one later, even though the page gave the request up. */
function hang(fetcher: ReturnType<typeof vi.fn>) {
  const held: { answer?: (r: Response) => void; signal?: AbortSignal | null } = {};
  fetcher.mockImplementationOnce((_url: string, init: RequestInit) => {
    held.signal = init.signal;
    return new Promise<Response>((resolve) => (held.answer = resolve));
  });
  return held;
}
const TOKENS = { accessToken: 'a', refreshToken: 'r', expiresIn: 900 };
const DONE = { ...TOKENS, recoveryCodes: ['AAAAA-BBBBB'] };

it.each(STEPS)('%s step: no way out while the code is being checked; usable again, with a reason, when no answer comes', async (_name, Step, first) => {
  const { container, fetcher, onBack, onRestart } = await mount(Step, ticketFor(300), first());
  hang(fetcher);
  await submitCode(container);
  await act(async () => button(container, 'Farklı hesapla giriş yap')!.click());
  expect(onBack).not.toHaveBeenCalled();
  await pass(18_000);
  expect(button(container, 'Farklı hesapla giriş yap')!.disabled).toBe(true);
  expect(container.textContent).not.toContain('Yanıt gecikti');
  await pass(4_000);
  expect(container.textContent).toContain('Yanıt gecikti');
  await act(async () => button(container, 'Baştan giriş yap')!.click());
  await act(async () => button(container, 'Farklı hesapla giriş yap')!.click());
  expect(onRestart).toHaveBeenCalledTimes(1);
  expect(onBack).toHaveBeenCalledTimes(1);
});

it('code step: the other kind of code cannot be chosen while one is being checked', async () => {
  const { container, fetcher } = await mount(MfaCodeStep, ticketFor(300));
  hang(fetcher);
  await submitCode(container);
  expect(button(container, 'kurtarma kodu kullan')!.disabled).toBe(true);
});

it('code step: an answer after the person left signs nobody in, and the request is given up so its cookie is not kept', async () => {
  const { container, fetcher, onDone } = await mount(MfaCodeStep, ticketFor(300));
  const held = hang(fetcher);
  await submitCode(container);
  expect(held.signal?.aborted).toBe(false);
  act(() => root?.unmount());
  root = undefined;
  expect(held.signal?.aborted).toBe(true);
  held.answer!(json(200, TOKENS));
  await flush();
  expect(onDone).not.toHaveBeenCalled();
});

it('set-up step: a late answer still shows the recovery codes; before leaving the page says that they may be missed', async () => {
  const { container, fetcher } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  const held = hang(fetcher);
  await submitCode(container);
  await pass(400_000); // past the ticket's end too
  expect(container.textContent).toContain('kurtarma kodlarını göremeyebilirsin');
  expect(container.textContent).toContain('Görmezsen kaydı silme');
  held.answer!(json(200, DONE));
  await flush();
  expect(container.textContent).toContain('AAAAA-BBBBB');
});

it('set-up step: the second code sent after a slow first one gets its own waiting time', async () => {
  const { container, fetcher } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  const held = hang(fetcher);
  await submitCode(container);
  await pass(25_000);
  held.answer!(refusal(401, 'MFA_CODE_INVALID'));
  await flush();
  expect(container.textContent).toContain('Kod doğru değil');
  expect(button(container, 'Farklı hesapla giriş yap')!.disabled).toBe(false);
  hang(fetcher);
  await submitCode(container);
  await pass(5_000);
  expect(button(container, 'Farklı hesapla giriş yap')!.disabled).toBe(true);
});

it('the set-up and the recovery codes start with the focus on their heading: they replace a form', async () => {
  const { container } = await mount(MfaEnrollStep, ticketFor(300), [setup(), json(200, DONE)]);
  expect(document.activeElement).toBe(container.querySelector('h1'));
  await submitCode(container);
  expect(document.activeElement?.textContent).toBe('Kurtarma kodların');
});

it('when the time is up the focused button is described by the reason', async () => {
  const { container } = await mount(MfaEnrollStep, ticketFor(300), [setup()]);
  await pass(301_000);
  const restart = button(container, 'Baştan giriş yap')!;
  expect(document.activeElement).toBe(restart);
  const reason = document.getElementById(restart.getAttribute('aria-describedby')!);
  expect(reason?.textContent).toContain('süresi doldu');
  expect(reason?.textContent).toContain(OLD_ENTRY);
});

it('the recovery codes can be copied and downloaded (GENEL-12)', async () => {
  const codes = ['AAAAA-BBBBB', 'CCCCC-DDDDD'];
  const { container } = await mount(MfaEnrollStep, ticketFor(300), [setup(), json(200, { accessToken: 'a', refreshToken: 'r', expiresIn: 900, recoveryCodes: codes })]);
  await submitCode(container);
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  await act(async () => button(container, 'Kodları kopyala')!.click());
  expect(writeText).toHaveBeenCalledWith(codes.join('\n'));
  expect(container.querySelector('[role="status"]')!.textContent).toBe('Kodlar kopyalandı.');
  await act(async () => button(container, 'Kodları kopyala')!.click());
  expect(container.querySelector('[role="status"]')!.textContent).toContain('Kopyalanamadı');

  const files: Blob[] = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (files.push(b), 'blob:x'), revokeObjectURL: vi.fn() }));
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  await act(async () => button(container, 'Dosya olarak indir')!.click());
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(files).toHaveLength(1);
  clicked.mockRestore();
});
