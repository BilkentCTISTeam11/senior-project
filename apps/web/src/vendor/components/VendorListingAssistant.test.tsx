// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../../api/client';
import { planKey, type PlanOverview } from '../account.api';
import { VendorListingAssistant, type ListingDraft } from './VendorListingAssistant';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof ApiClient>(), api: mocks.api,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof ReactI18next>(), useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = document.createElement('div');
const root = createRoot(host);
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('replaces response usage with a refreshed plan after an upgrade or a new month', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const overview = (used: number, limit: number): PlanOverview => ({
    currentPlanId: 'plan', period: { start: '', end: '' }, plans: [], usage: [{ key: 'ai', used, limit }],
  });
  client.setQueryData(planKey, overview(0, 1));
  let plan = overview(1, 1);
  const draft: ListingDraft = { description: 'Öneri', materials: [], colours: [], styleTags: [], usage: { used: 1, limit: 1 } };
  mocks.api.mockImplementation((path: string) => Promise.resolve(path === '/vendor/plan' ? plan : draft));
  function Harness() {
    const [value, setValue] = useState<ListingDraft | null>(null);
    return <VendorListingAssistant productId="p1" draft={value} onDraft={setValue} onApplyDescription={vi.fn()} onApplyTags={vi.fn()} />;
  }
  // Keep the seeded plan fresh until generation explicitly refetches it.
  client.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
  await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
  const generate = () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'vendorProducts.ai.generate')!;
  await act(async () => generate().click());
  await vi.waitFor(() => expect(generate().disabled).toBe(true));
  expect(client.getQueryData<PlanOverview>(planKey)?.usage[0]).toEqual({ key: 'ai', used: 1, limit: 1 });

  plan = overview(1, 10);
  await act(async () => { await client.refetchQueries({ queryKey: planKey }); });
  await vi.waitFor(() => expect(generate().disabled).toBe(false));
  expect(host.textContent).not.toContain('vendorProducts.ai.errors.quota');

  plan = overview(0, 1);
  await act(async () => { await client.refetchQueries({ queryKey: planKey }); });
  await vi.waitFor(() => expect(generate().disabled).toBe(false));
  expect(host.querySelector('textarea')?.value).toBe(draft.description);
});
