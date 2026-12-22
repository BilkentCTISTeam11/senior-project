// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import i18n from '../../i18n';
import tr from '../../i18n/locales/tr.json';
import type * as Access from '../access.api';
import { VendorCredits } from './VendorCredits';

/** OC-36: the credits of a vendor's account page: who sees what, the history, and one key per opened dialog. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ admin: vi.fn(), api: vi.fn(), embedded: false }));
vi.mock('../access.api', async (original) => ({ ...(await original<typeof Access>()), useAdminMe: mocks.admin }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
vi.mock('../../embed/host', async (original) => ({ ...(await original<object>()), isEmbedded: () => mocks.embedded }));

const TR = tr.admin.vendorCredits;
const READ = '/admin/vendors/v1/credits';
const entry = (over: Record<string, unknown>) => ({
  id: 'e', at: '2026-12-22T10:00:00.000Z', kind: 'admin', amount: 50, refunded: false, actorName: null, reason: null, productId: null, productName: null, ...over,
});
const credits = (over: Record<string, unknown> = {}) => ({ balance: 70, plan: 40, granted: 30, monthly: 200, maxPerAction: 1000, history: [], ...over });

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
let answers: Record<string, unknown>;
const flush = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async (vendor: Partial<Parameters<typeof VendorCredits>[0]['vendor']> = {}) => {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter><VendorCredits vendor={{ id: 'v1', companyName: 'Atölye', status: 'APPROVED', isPlatform: false, ...vendor }} /></MemoryRouter>
    </QueryClientProvider>,
  ));
  await flush();
};
const button = (name: string, within: ParentNode = host) => [...within.querySelectorAll('button')].find((b) => b.textContent === name);
const dialog = () => host.querySelector('[role="dialog"]')!;
const click = async (element: Element | null | undefined) => { await act(async () => (element as HTMLElement).click()); await flush(); };
const type = (element: Element, value: string) => act(async () => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const fill = async (amount: string, reason: string) => {
  await type(dialog().querySelector('input')!, amount);
  await type(dialog().querySelector('textarea')!, reason);
};
const posts = () => mocks.api.mock.calls.filter(([, options]) => (options as { method?: string } | undefined)?.method === 'POST') as [string, { body: { amount: number; reason: string; key: string } }][];

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('tr');
  mocks.embedded = false;
  mocks.admin.mockReturnValue({ data: { role: 'SUPER_ADMIN', areas: ['settings'], readOnly: false } });
  answers = { [READ]: credits() };
  mocks.api.mockImplementation(async (path: string) => {
    const answer = answers[path];
    const value = typeof answer === 'function' ? (answer as () => unknown)() : answer;
    if (value instanceof ApiError) throw value;
    return value;
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
});

describe('who sees what', () => {
  it('nothing, and no request, without the settings area or in the phone\'s panel', async () => {
    mocks.admin.mockReturnValue({ data: { role: 'MODERATOR', areas: ['vendors'], readOnly: false } });
    await render();
    expect(host.textContent).toBe('');
    mocks.admin.mockReturnValue({ data: { role: 'SUPER_ADMIN', areas: ['settings'], readOnly: false } });
    mocks.embedded = true;
    await render();
    expect(host.textContent).toBe('');
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('an admin that is not SUPER_ADMIN reads the totals and gets no actions', async () => {
    mocks.admin.mockReturnValue({ data: { role: 'ANALYST', areas: ['settings'], readOnly: true } });
    await render();
    const totals = host.querySelector('[data-testid="vendor-credits-totals"]')!;
    expect([...totals.querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual(['70', '40', '30']);
    expect(button(TR.give)).toBeUndefined();
    expect(button(TR.takeBack)).toBeUndefined();
  });

  it('no actions for the platform\'s own vendor; no giving to a vendor that is not approved; no taking back of nothing', async () => {
    await render({ isPlatform: true });
    expect(button(TR.give)).toBeUndefined();
    answers[READ] = credits({ granted: 0 });
    client.clear();
    await render({ id: 'v1', status: 'SUSPENDED' });
    await act(async () => { await client.refetchQueries(); });
    await flush();
    expect(button(TR.give)!.disabled).toBe(true);
    expect(button(TR.takeBack)!.disabled).toBe(true);
    expect(host.textContent).toContain(TR.notApproved);
  });
});

describe('the history', () => {
  it('says who, what, in or out, given back, why and for which product', async () => {
    answers[READ] = credits({ history: [
      entry({ id: '1', actorName: 'Deniz', reason: 'Erken deneme' }),
      entry({ id: '2', kind: 'photo_model_detailed', amount: -20, refunded: true, productId: 'p1', productName: 'Koltuk' }),
      entry({ id: '3', kind: 'plan', amount: 200 }),
      entry({ id: '4', kind: 'something_new', amount: -3 }),
    ] });
    await render();
    const rows = [...host.querySelectorAll('tbody tr')].map((row) => [...row.querySelectorAll('td')].slice(1).map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['Deniz', TR.kind.admin, '+50', '—', 'Erken deneme', '—'],
      [TR.history.store, TR.kind.photo_model_detailed, '-20', TR.history.givenBack, '—', 'Koltuk'],
      [TR.history.automatic, TR.kind.plan, '+200', '—', '—', '—'],
      [TR.history.store, TR.kind.other, '-3', '—', '—', '—'],
    ]);
    expect(host.querySelector('tbody a')!.getAttribute('href')).toBe('/admin/products/p1');
  });

  it('shows 20 entries, then more', async () => {
    answers[READ] = credits({ history: Array.from({ length: 25 }, (_, index) => entry({ id: String(index) })) });
    await render();
    expect(host.querySelectorAll('tbody tr')).toHaveLength(20);
    await click([...host.querySelectorAll('button')].at(-1));
    expect(host.querySelectorAll('tbody tr')).toHaveLength(25);
  });
});

describe('give and take back', () => {
  it('a double click sends once; the answer replaces the totals and closes the dialog', async () => {
    let answer!: (value: unknown) => void;
    answers[`${READ}/grants`] = () => new Promise((resolve) => { answer = resolve; });
    await render();
    await click(button(TR.give));
    expect(document.activeElement).toBe(dialog().querySelector('input'));
    await fill('50', 'Erken deneme');
    const send = button(TR.give, dialog())!;
    await act(async () => { send.click(); send.click(); });
    await flush();
    expect(posts()).toEqual([[`${READ}/grants`, { method: 'POST', body: { amount: 50, reason: 'Erken deneme', key: expect.stringMatching(/^[0-9a-f-]{36}$/) } }]]);
    await act(async () => { answer(credits({ balance: 120, granted: 80, history: [entry({})] })); });
    await flush();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector('[data-testid="vendor-credits-totals"] dd')!.textContent).toBe('120');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
  });

  it('a retry after a failure sends the same key; a dialog opened again makes a new one', async () => {
    answers[`${READ}/grants`] = new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' });
    await render();
    await click(button(TR.give));
    await fill('50', 'Erken deneme');
    await click(button(TR.give, dialog()));
    expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
    answers[`${READ}/grants`] = credits();
    await click(button(TR.give, dialog()));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await click(button(TR.give));
    await fill('50', 'Erken deneme');
    await click(button(TR.give, dialog()));
    const keys = posts().map(([, options]) => options.body.key);
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('only a whole number from 1 to the limit is sent; a take back stops at the given part', async () => {
    answers[`${READ}/take-backs`] = credits({ granted: 0 });
    await render();
    await click(button(TR.takeBack));
    for (const bad of ['', '0', '1,5', '-3', 'x', '31']) {
      await fill(bad, 'Yanlış verildi');
      await click(button(TR.takeBack, dialog()));
    }
    expect(posts()).toEqual([]);
    expect(dialog().querySelector('input')!.getAttribute('aria-invalid')).toBe('true');
    expect(dialog().textContent).toContain('1 ile 30 arasında');
    await fill('30', 'ab');
    await click(button(TR.takeBack, dialog()));
    expect(posts()).toEqual([]);
    await fill('30', 'Yanlış verildi');
    await click(button(TR.takeBack, dialog()));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]![1].body).toMatchObject({ amount: 30, reason: 'Yanlış verildi' });
  });

  it.each([
    ['SCAN_TAKEBACK_TOO_MUCH', { available: 12 }, 'En çok 12 kredi geri alınabilir.'],
    ['SCAN_OPERATION_CONFLICT', undefined, TR.errors.SCAN_OPERATION_CONFLICT],
    ['VENDOR_NOT_APPROVED', undefined, TR.errors.VENDOR_NOT_APPROVED],
  ])('%s reads as a sentence and the totals are read again', async (code, details, sentence) => {
    answers[`${READ}/take-backs`] = new ApiError({ statusCode: 409, code, message: code, details });
    await render();
    await click(button(TR.takeBack));
    await fill('20', 'Yanlış verildi');
    const reads = () => mocks.api.mock.calls.filter(([path, options]) => path === READ && !options).length;
    const before = reads();
    await click(button(TR.takeBack, dialog()));
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe(sentence);
    expect(reads()).toBe(before + 1);
  });
});
