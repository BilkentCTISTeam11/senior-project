// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import type { AiCostsOverview, CostsOverview } from '../../admin/insights.api';
import en from '../../i18n/locales/en.json';
import { AdminCostsPage } from './AdminCostsPage';
import { formatAiUsd } from './AdminAiUsageSection';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: mocks.api }));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, params?: Record<string, string | number>) => {
      const value = key.split('.').reduce<unknown>((result, part) => (result as Record<string, unknown>)?.[part], en);
      return typeof value === 'string' ? value.replace(/{{(\w+)}}/g, (_all, name: string) => String(params?.[name] ?? '')) : key;
    },
  }),
}));

const overview: CostsOverview = {
  month: '2026-11', units: { visualSearchPer1000: 0, aiPer1000: 0, modelJob: 0, aiBudget: 0 },
  usage: { month: '2026-11', visualSearches: 0, vendorAi: 0, userAi: 0, modelJobs: 0 },
  estimate: { visualSearch: null, ai: null, models: null }, aiBudgetUsedPercent: null,
  trend: [], queue: { waiting: 0, byStatus: {}, failedThisMonth: 0, avgProcessingMs: null }, failed: [],
};
const ledger = (over: Partial<AiCostsOverview> = {}): AiCostsOverview => ({
  month: '2026-11', threshold: 'ok',
  totals: { calls: 4, successfulCalls: 3, costMicroUsd: '123456', inputTokens: 1200, outputTokens: 300, cacheReadTokens: 800, cacheWriteTokens: 400, budgetMicroUsd: '1000000', usedPercent: 12.3 },
  byDay: [{ date: '2026-11-01', calls: 0, costMicroUsd: '0' }, { date: '2026-11-02', calls: 4, costMicroUsd: '123456' }],
  byFeature: [{ feature: 'room', calls: 4, outcomes: { success: 3, refusal: 0, truncated: 0, invalid_output: 1, provider_error: 0, aborted: 0 }, inputTokens: 1200, outputTokens: 300, costMicroUsd: '123456', avgDurationMs: 450 }],
  topUsers: [{ id: 'u1', name: 'Ada', calls: 4, costMicroUsd: '123456' }],
  topVendors: [{ id: 'v1', name: 'Atelier', calls: 2, costMicroUsd: '100000' }],
  recentFailures: [{ createdAt: '2026-11-02T10:00:00Z', feature: 'room', outcome: 'invalid_output', stopReason: 'end_turn', durationMs: 250 }],
  ...over,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const section = () => container.querySelector<HTMLElement>(`section[aria-label="${en.admin.costs.aiUsage.title}"]`)!;
let response: AiCostsOverview | Error | 'pending';

beforeEach(() => {
  response = ledger();
  mocks.api.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/admin/costs/ai?')) {
      if (response === 'pending') return new Promise(() => {});
      if (response instanceof Error) throw response;
      return response;
    }
    if (url.startsWith('/admin/costs?')) return overview;
    if (url === '/admin/system/status') return { services: [] };
    throw new Error(`Unexpected test request: ${url}`);
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); client.clear(); container.remove(); });
const render = async () => {
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><AdminCostsPage /></MemoryRouter></QueryClientProvider>));
  await settle();
};

it('shows measured totals, precise USD, daily zeroes, feature outcomes, leaders and failures', async () => {
  await render();
  const text = section().textContent;
  expect(text).toContain('75%');
  expect(text).toContain('$0.1235');
  expect(text).toContain('$1.00');
  expect(text).toContain('1,200');
  expect(text).toContain('800');
  expect(text).toContain('400');
  expect(text).toContain('Ada');
  expect(text).toContain('Atelier');
  expect(text).toContain('end_turn');
  expect(text).toContain(en.admin.costs.aiUsage.outcomes.invalid_output);
  const bar = section().querySelector('[role="progressbar"]')!;
  expect(bar.getAttribute('aria-valuenow')).toBe('12.3');
  const daily = section().querySelector(`section[aria-label="${en.admin.costs.aiUsage.daily}"]`)!;
  expect(daily.querySelectorAll('tbody tr')).toHaveLength(2);
  expect(daily.querySelector('tbody tr')?.textContent).toContain('$0.0000');
  for (const outcome of Object.values(en.admin.costs.aiUsage.outcomes)) expect(text).toContain(outcome);
});

it.each(['warning', 'exceeded'] as const)('shows the %s budget notice and clamps the budget bar', async (threshold) => {
  response = ledger({ threshold, totals: { ...ledger().totals, usedPercent: threshold === 'warning' ? 80 : 110 } });
  await render();
  expect(section().textContent).toContain(en.admin.costs.aiUsage[threshold]);
  expect(section().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(threshold === 'warning' ? '80' : '100');
  if (threshold === 'exceeded') expect(section().querySelector('[role="alert"]')).not.toBeNull();
});

it('shows an empty state for a month without calls', async () => {
  response = ledger({ totals: { ...ledger().totals, calls: 0, successfulCalls: 0, costMicroUsd: '0' }, byFeature: [], topUsers: [], topVendors: [], recentFailures: [] });
  await render();
  expect(section().textContent).toContain(en.admin.costs.aiUsage.empty);
  expect(section().querySelector('table')).toBeNull();
});

it('shares the existing last-12-month UTC picker and queries the selected month', async () => {
  await render();
  const picker = container.querySelector<HTMLSelectElement>('#cost-month')!;
  expect(picker.options).toHaveLength(12);
  expect(mocks.api).toHaveBeenCalledWith(`/admin/costs/ai?month=${picker.value}`);
  const previous = picker.options[1]!.value;
  await act(async () => { picker.value = previous; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  expect(mocks.api).toHaveBeenCalledWith(`/admin/costs/ai?month=${previous}`);
});

it('keeps the section in a loading state until its response arrives', async () => {
  response = 'pending';
  await render();
  expect(section().querySelector('[role="status"]')?.textContent).toBe(en.common.loading);
});

it('offers a retry after an AI ledger load failure', async () => {
  response = new Error('offline');
  await render();
  expect(section().querySelector('[role="alert"]')).not.toBeNull();
  response = ledger();
  await act(async () => { section().querySelector('button')!.click(); });
  await settle();
  expect(section().textContent).toContain('Ada');
});

it('shows no percent bar when the ceiling is zero', async () => {
  response = ledger({ totals: { ...ledger().totals, budgetMicroUsd: '0', usedPercent: null } });
  await render();
  expect(section().textContent).toContain(en.admin.costs.aiUsage.noBudget);
  expect(section().querySelector('[role="progressbar"]')).toBeNull();
});

it('formats sub-dollar values with four decimals, larger amounts with two and keeps large integer precision', () => {
  expect(formatAiUsd('100', 'en')).toBe('$0.0001');
  expect(formatAiUsd('999999', 'en')).toBe('$1.0000');
  expect(formatAiUsd('1234567', 'en')).toBe('$1.23');
  expect(formatAiUsd('9007199254740993123456', 'en')).toBe('$9,007,199,254,740,993.12');
});
