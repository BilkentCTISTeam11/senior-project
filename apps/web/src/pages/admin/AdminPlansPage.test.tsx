// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import type { PlanRow, PlansOverview } from '../../admin/insights.api';
import en from '../../i18n/locales/en.json';
import { AdminPlansPage } from './AdminPlansPage';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: mocks.api }));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string) => key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], en) ?? key,
  }),
}));

// S6: an END_USER plan's limits (no aiAllowance, no chat credits; monthly credits and modes instead).
const limits = (over: Partial<PlanRow['limits']> = {}): PlanRow['limits'] => ({
  roomQuota: 10, designQuota: 30, placementQuota: 200, placementTotalQuota: 6000, monthlyCredits: 400, modes: ['fast', 'auto', 'balanced', 'strong'],
  chatEnabled: true, chatTiers: ['fast', 'balanced'], chatDailyMessages: 30,
  aiEnabled: true, captureEnabled: true, aiDailyAttempts: 30, aiMonthlyCostCapCents: 200, ...over,
});
const plan = (id: string, code: string, over: Partial<PlanRow['limits']> = {}): PlanRow => ({
  id, code, name: code, audience: 'END_USER', period: 'MONTHLY', price: 149, currency: 'TRY', isDefault: false,
  limits: limits(over), members: 2, usage: null,
});
const overview: PlansOverview = {
  month: { start: '2026-11-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' },
  plans: [plan('free', 'user_free', { monthlyCredits: 20, modes: ['fast', 'auto'], aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 }), plan('premium', 'user_pro_monthly')],
  endUserAiThisMonth: 0,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const buttons = (text: string) => Array.from(container.querySelectorAll('button')).filter((node) => node.textContent === text);
const click = (node: HTMLElement) => act(async () => { node.click(); });
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const field = (id: string, key: string) => container.querySelector<HTMLInputElement>(`#limit-${id}-${key}`)!;
const publish = () => buttons(en.admin.plans.publish)[0]! as HTMLButtonElement;

beforeEach(async () => {
  mocks.api.mockReset().mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url === '/admin/plans') return overview;
    if (url.endsWith('/preview')) return { members: 2, overLimit: {} };
    if (init?.method === 'PATCH') return { id: 'premium', limits: limits(), impact: { members: 2, overLimit: {} } };
    return {};
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AdminPlansPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
  await click(buttons(en.admin.plans.audience.END_USER)[0]!);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
});

it('AI-12 F5: customer plans show AI attempts / day and the monthly cost cap, never as "Unlimited"', async () => {
  const rows = Array.from(container.querySelectorAll('tbody th')).map((th) => th.textContent);
  expect(rows).toEqual(expect.arrayContaining([en.admin.plans.keys.aiDailyAttempts, en.admin.plans.keys.aiMonthlyCostCapCents]));
  expect(field('premium', 'aiDailyAttempts').value).toBe('30');
  expect(field('premium', 'aiMonthlyCostCapCents').value).toBe('200');
  expect(field('premium', 'aiDailyAttempts').placeholder).toBe('1');
  expect(field('premium', 'aiDailyAttempts').min).toBe('1');
  // the free plan's values are shown as numbers, not "Unlimited"
  expect(buttons('10').length).toBeGreaterThan(0);
  expect(buttons('50').length).toBeGreaterThan(0);
  await click(buttons(en.admin.plans.tabs.ai)[0]!);
  const aiRows = Array.from(container.querySelectorAll('tbody th')).map((th) => th.textContent);
  expect(aiRows).toEqual([en.admin.plans.keys.monthlyCredits, en.admin.plans.keys.modes, en.admin.plans.keys.aiEnabled, en.admin.plans.keys.aiDailyAttempts, en.admin.plans.keys.aiMonthlyCostCapCents, en.admin.plans.keys.chatEnabled, en.admin.plans.keys.chatTiers, en.admin.plans.keys.chatDailyMessages]);
  // The free plan's modes are shown by name; Pro shows all four.
  expect(buttons(`${en.admin.plans.modes.fast}, ${en.admin.plans.modes.auto}`).length).toBeGreaterThan(0);
});

it.each([['empty', ''], ['zero', '0']])('AI-12 F5: an %s AI limit is invalid, previews nothing and cannot be published', async (_label, value) => {
  await type(field('premium', 'aiDailyAttempts'), value);
  await type(container.querySelector<HTMLTextAreaElement>('#plan-note')!, 'Günlük deneme');
  await settle();
  expect(field('premium', 'aiDailyAttempts').getAttribute('aria-invalid')).toBe('true');
  expect(container.textContent).toContain(en.admin.plans.minOne);
  expect(container.textContent).not.toContain(en.admin.plans.unlimited);
  expect(publish().disabled).toBe(true);
  expect(mocks.api.mock.calls.some(([url]) => String(url).endsWith('/preview'))).toBe(false);
});

it('AI-12 F5: a valid change previews and publishes the new value against the old one', async () => {
  await type(field('premium', 'aiMonthlyCostCapCents'), '250');
  await type(container.querySelector<HTMLTextAreaElement>('#plan-note')!, 'Maliyet sınırı');
  await settle();
  expect(field('premium', 'aiMonthlyCostCapCents').getAttribute('aria-invalid')).toBeNull();
  expect(publish().disabled).toBe(false);
  expect(mocks.api).toHaveBeenCalledWith('/admin/plans/premium/preview', expect.objectContaining({ method: 'POST', body: { limits: { aiMonthlyCostCapCents: 250 } } }));
  await click(publish());
  const confirm = buttons(en.admin.plans.publish).at(-1)!;
  await click(confirm);
  await settle();
  expect(mocks.api).toHaveBeenCalledWith('/admin/plans/premium', {
    method: 'PATCH',
    body: { limits: { aiMonthlyCostCapCents: 250 }, expected: { aiMonthlyCostCapCents: 200 }, note: 'Maliyet sınırı' },
  });
});

it('AI-25: edits chat tiers as an array and publishes with an array compare-and-set value', async () => {
  const tier = container.querySelector<HTMLInputElement>('#limit-premium-chatTiers input:last-of-type');
  const tiers = container.querySelectorAll<HTMLInputElement>('#limit-premium-chatTiers input');
  expect(tier).not.toBeNull();
  expect(tiers).toHaveLength(3);
  await click(tiers[2]!);
  await type(container.querySelector<HTMLTextAreaElement>('#plan-note')!, 'Chat tier update');
  await settle();
  expect(mocks.api).toHaveBeenCalledWith('/admin/plans/premium/preview', expect.objectContaining({ body: { limits: { chatTiers: ['fast', 'balanced', 'strong'] } } }));
  await click(publish());
  await click(buttons(en.admin.plans.publish).at(-1)!);
  await settle();
  expect(mocks.api).toHaveBeenCalledWith('/admin/plans/premium', { method: 'PATCH', body: { limits: { chatTiers: ['fast', 'balanced', 'strong'] }, expected: { chatTiers: ['fast', 'balanced'] }, note: 'Chat tier update' } });
});

it('AI-25: returning chat tiers to their original values leaves no pending change', async () => {
  const strong = container.querySelectorAll<HTMLInputElement>('#limit-premium-chatTiers input')[2]!;
  await click(strong);
  await click(strong);
  await type(container.querySelector<HTMLTextAreaElement>('#plan-note')!, 'Chat tier update');
  expect(publish().disabled).toBe(true);
});
