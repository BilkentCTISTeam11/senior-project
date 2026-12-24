// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AccountApi from '../../vendor/account.api';
import type { PlanOverview } from '../../vendor/account.api';
import type * as ProductsApi from '../../vendor/products.api';
import type { VendorProductsPage as ProductsPageData } from '../../vendor/products.api';
import { testI18n } from '../../test-i18n';
import { VendorHomePage } from './VendorHomePage';
import { VendorPlanPage } from './VendorPlanPage';
import { VendorProductsPage } from './VendorProductsPage';
import { VendorSettingsPage } from './VendorSettingsPage';

/** S4-01 §2: the panel demo store (`planHidden`) shows no plan name, no price and no way to the plan page. */
const PLAN_NAME = 'Satıcı Pro';
const mocks = vi.hoisted(() => ({ planHidden: true, plan: null as unknown, products: null as unknown }));
const entitlements = () => ({
  plan: { id: 'p', code: 'vendor_pro_monthly', name: 'Satıcı Pro' },
  planHidden: mocks.planHidden,
  activeListings: { used: 0, limit: 200 },
});
vi.mock('../../vendor/vendorModels.api', () => ({ useVendorModelStatuses: () => ({ data: undefined }) }));
vi.mock('../../vendor/access', () => ({
  useVendorAccess: () => ({
    isOwner: true,
    canWrite: true,
    canPublish: true,
    readOnly: false,
    status: 'APPROVED',
    vendor: {
      companyName: 'Renoda Örnek Mağaza',
      slug: 'renoda-ornek-magaza',
      decisionReason: null,
      memberRole: 'OWNER',
      locations: [],
      _count: { products: 0, inquiries: 0 },
      entitlements: entitlements(),
    },
  }),
}));
const query = (data: unknown) => ({ data, isPending: false, isError: false, refetch: vi.fn() });
const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isError: false, variables: undefined });
vi.mock('../../vendor/account.api', async (importOriginal) => ({
  ...(await importOriginal<typeof AccountApi>()),
  useVendorPlan: () => query(mocks.plan),
  useSwitchPlan: () => mutation(),
  useTeam: () => query({ members: [], invites: [] }),
  useInviteMember: () => mutation(),
  useRemoveMember: () => mutation(),
  useResendInvite: () => mutation(),
  useRevokeInvite: () => mutation(),
  useNotificationPrefs: () => query(undefined),
  useSaveNotificationPrefs: () => mutation(),
}));
vi.mock('../../vendor/products.api', async (importOriginal) => ({
  ...(await importOriginal<typeof ProductsApi>()),
  useVendorProducts: () => query(mocks.products),
  useActivateProduct: () => mutation(),
  useDeactivateProduct: () => mutation(),
  useDeleteProduct: () => mutation(),
}));
vi.mock('../../catalog/categories.api', () => ({ useCategoryName: () => () => '' }));
vi.mock('../../auth/SessionsList', () => ({ SessionsList: () => null }));
vi.mock('../../auth/mfa.api', () => ({ useMfaStatus: () => query(undefined) }));
vi.mock('../../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
vi.mock('../../vendor/components/VendorDocumentsCard', () => ({ VendorDocumentsCard: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const overview = (): PlanOverview => ({
  currentPlanId: 'p', currentPlanCode: 'vendor_pro_monthly', application: false, planHidden: mocks.planHidden, vendorStatus: 'APPROVED',
  period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
  usage: [{ key: 'products', used: 0, limit: 200 }, { key: 'ai', used: 0, limit: 30 }, { key: 'models', used: 0, limit: 5 }, { key: 'visualSearch', used: 0, limit: null }],
  scanCredits: null,
  plans: mocks.planHidden ? [] : [{ id: 'p', code: 'vendor_pro_monthly', name: 'Satıcı Pro', period: 'MONTHLY', price: 999, currency: 'TRY', priceUsdCents: null, scanCreditsMonthly: 0, listingQuota: 200, modelQuota: 5, aiAllowance: 30, visualSearchQuota: null }],
});
/** An empty catalogue: the quota notice ("first product … plan …") shows for every vendor but the panel demo store. */
const emptyProducts = (): ProductsPageData => ({
  items: [], page: 1, pageSize: 30, total: 0, counts: { all: 0, DRAFT: 0, ACTIVE: 0, INACTIVE: 0 }, entitlements: entitlements(),
} as unknown as ProductsPageData);

let root: Root;
let host: HTMLDivElement;
async function render(path: string, element: ReactNode) {
  const i18n = await testI18n('tr');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={path} element={element} />
            <Route path="/vendor" element={<p data-testid="vendor-home">home</p>} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
}
const planLinks = () => host.querySelectorAll('a[href="/vendor/plan"]').length;

beforeEach(() => {
  mocks.planHidden = true;
  mocks.plan = overview();
  mocks.products = emptyProducts();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('S4-01 planHidden in the vendor panel', () => {
  for (const hidden of [true, false]) {
    describe(hidden ? 'panel demo store (planHidden)' : 'any other vendor', () => {
      beforeEach(() => {
        mocks.planHidden = hidden;
        mocks.plan = overview();
        mocks.products = emptyProducts();
      });

      it('home: the plan card (name and link) only when the plan is not hidden', async () => {
        await render('/vendor/home', <VendorHomePage />);
        expect(host.textContent?.includes(PLAN_NAME)).toBe(!hidden);
        expect(planLinks()).toBe(hidden ? 0 : 1);
      });

      it('products: the quota notice naming the plan only when the plan is not hidden', async () => {
        await render('/vendor/products', <VendorProductsPage />);
        expect(host.textContent?.includes(PLAN_NAME)).toBe(!hidden);
      });

      it('settings: the plan link only when the plan is not hidden', async () => {
        await render('/vendor/settings', <VendorSettingsPage />);
        expect(planLinks()).toBe(hidden ? 0 : 1);
      });

      it('plan page: redirects to /vendor when hidden, never showing a name or price', async () => {
        await render('/vendor/plan', <VendorPlanPage />);
        expect(host.querySelector('[data-testid="vendor-home"]') !== null).toBe(hidden);
        expect(host.textContent?.includes(PLAN_NAME)).toBe(!hidden);
        expect(/₺|999/.test(host.textContent ?? '')).toBe(!hidden);
      });
    });
  }
});
