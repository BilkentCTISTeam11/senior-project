// @vitest-environment jsdom

import type { PlanList } from '../auth/auth.api';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { PlansPage } from './PlansPage';

type Plan = PlanList['plans'][number];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  useMe: vi.fn(),
  usePrincipal: vi.fn(),
  usePlanCatalogue: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock('../auth/auth.api', () => ({
  useMe: mocks.useMe,
  usePlanCatalogue: mocks.usePlanCatalogue,
  useSwitchPlan: () => ({ mutate: mocks.mutate }),
}));
vi.mock('../auth/auth.store', () => ({ usePrincipal: mocks.usePrincipal }));

const plan = (overrides: Partial<Plan>): Plan => ({
  code: 'user_free',
  name: 'Free',
  period: 'NONE',
  price: 0,
  currency: 'TRY',
  priceUsdCents: null,
  monthlyCredits: 20,
  roomQuota: 3,
  placementQuota: 10,
  placementTotalQuota: 30,
  captureEnabled: false,
  modes: ['fast', 'auto'],
  sortOrder: 0,
  isDefault: true,
  ...overrides,
});

const catalogue: PlanList = {
  plans: [
    plan({}),
    ...['plus', 'pro', 'studio'].flatMap((tier, index) => [
      plan({ code: `user_${tier}_monthly`, period: 'MONTHLY', isDefault: false, price: 499 * (index + 1), priceUsdCents: 999, monthlyCredits: 200, sortOrder: index + 1 }),
      plan({ code: `user_${tier}_annual`, period: 'ANNUAL', isDefault: false, price: 4990 * (index + 1), priceUsdCents: 9900, monthlyCredits: 180, sortOrder: index + 1 }),
    ]),
  ],
  creditCosts: { room_design: { fast: 1, auto: 2 }, realistic_image: { auto: 4 } },
  jobModes: { room_design: ['auto'], realistic_image: [] },
  defaultMode: 'auto',
  addon: { blockCredits: 100, blockPriceTry: 309, blockPriceUsdCents: 600, webUsageCapUsdCents: 2000 },
};
let host: HTMLDivElement;
let root: Root;
const render = async () => {
  await act(async () => { root.render(<MemoryRouter><PlansPage /></MemoryRouter>); });
};
const buttons = () => Array.from(host.querySelectorAll('button'));

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  mocks.useMe.mockReturnValue({});
  mocks.usePrincipal.mockReturnValue(null);
  mocks.usePlanCatalogue.mockReturnValue({ data: catalogue });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('consumer plan comparison', () => {
  it('groups annual and monthly rows and never renders a button for paid tiers', async () => {
    await render();
    expect(Array.from(host.querySelectorAll('section h2')).map((node) => node.textContent)).toEqual(['Free', 'Plus', 'Pro', 'Studio', 'Credits per action']);
    expect(host.textContent).toContain('$9.99');
    expect(host.textContent).toContain('$99.00');
    expect(host.textContent).toContain('200 credits per month');
    const annual = buttons().find((x) => x.textContent === 'Annual')!;
    await act(async () => { annual.click(); });
    expect(host.textContent).toContain('180 credits per month');
    expect(buttons().map((button) => button.textContent)).toEqual(['Monthly', 'Annual', 'Stay on Free']);
    const roomCosts = Array.from(host.querySelectorAll('tbody tr:first-child td'), (cell) => cell.textContent);
    expect(roomCosts).toEqual(['Unavailable', '2', 'Unavailable', 'Unavailable']);
  });

  it('waits for consumer entitlements and dispatches only the confirmed default free code', async () => {
    mocks.usePrincipal.mockReturnValue({ role: 'END_USER' });
    await render();
    expect(buttons()).toHaveLength(2);

    mocks.useMe.mockReturnValue({ data: { role: 'END_USER', entitlements: { plan: { code: 'user_plus_annual' } } } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await render();
    expect(host.textContent).toContain('Current plan · Annual');
    const free = buttons().find((button) => button.textContent === 'Switch to Free')!;
    await act(async () => { free.click(); });
    expect(mocks.mutate).not.toHaveBeenCalled();
    await act(async () => { free.click(); });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith('user_free');
  });
});

it.each([ { data: [] }, { data: { plans: [] } } ])('offers retry for invalid catalogue $data', async ({ data }) => {
  const refetch = vi.fn();
  mocks.usePlanCatalogue.mockReturnValue({ data, refetch });
  await render();
  const retry = buttons().find(button => button.textContent === i18n.t('common.retry'));
  await act(async () => retry?.click());
  expect(refetch).toHaveBeenCalledOnce();
});

it('shows current usage after a room refusal', async () => {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[{ pathname: '/plans', state: { reason: 'quota', used: '3', limit: '3' } }]}>
      <PlansPage />
    </MemoryRouter>
  ));
  expect(host.textContent).toContain('3 / 3');
  expect(host.textContent).not.toContain('limit on the free plan');
});
