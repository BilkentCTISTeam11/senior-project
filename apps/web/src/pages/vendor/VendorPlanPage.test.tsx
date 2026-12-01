// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AccountApi from '../../vendor/account.api';
import type { PlanCard, PlanOverview } from '../../vendor/account.api';
import { testI18n } from '../../test-i18n';
import { VendorHomePage } from './VendorHomePage';
import { VendorPlanPage } from './VendorPlanPage';

const mocks = vi.hoisted(() => ({
  plan: null as unknown,
  mutate: vi.fn(),
  status: 'PENDING' as 'PENDING' | 'APPROVED',
  planCode: 'vendor_application',
}));
vi.mock('../../vendor/access', () => ({
  useVendorAccess: () => ({
    isOwner: true,
    canWrite: true,
    status: mocks.status,
    vendor: {
      companyName: 'Atölye',
      slug: 'atolye',
      decisionReason: null,
      locations: [],
      _count: { products: 0, inquiries: 0 },
      entitlements: {
        plan: { code: mocks.planCode, name: mocks.planCode === 'vendor_application' ? 'Başvuru' : 'Satıcı Başlangıç' },
        activeListings: { used: 0, limit: mocks.planCode === 'vendor_application' ? 0 : 10 },
      },
    },
  }),
}));
vi.mock('../../vendor/account.api', async (importOriginal) => ({
  ...(await importOriginal<typeof AccountApi>()),
  useVendorPlan: () => ({ data: mocks.plan, isPending: false, isError: false, refetch: vi.fn() }),
  useSwitchPlan: () => ({ mutate: mocks.mutate, isPending: false, isError: false, variables: undefined }),
}));
vi.mock('../../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
vi.mock('../../vendor/components/VendorDocumentsCard', () => ({ VendorDocumentsCard: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const usage: PlanOverview['usage'] = [
  { key: 'products', used: 0, limit: 0 },
  { key: 'ai', used: 0, limit: 0 },
  { key: 'models', used: 0, limit: 0 },
  { key: 'visualSearch', used: 0, limit: 0 },
];
const card = (code: string, price: number): PlanCard => ({
  id: code, code, name: code, period: price ? 'MONTHLY' : 'NONE', price, currency: 'TRY',
  listingQuota: 10, modelQuota: 1, aiAllowance: 10, visualSearchQuota: 100,
});
const overview = (over: Partial<PlanOverview>): PlanOverview => ({
  currentPlanId: 'vendor_application', currentPlanCode: 'vendor_application', application: true, vendorStatus: 'PENDING',
  period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' }, usage, plans: [], ...over,
});

let root: Root;
let host: HTMLDivElement;
async function render(page: 'plan' | 'home') {
  const i18n = await testI18n('tr');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>{page === 'plan' ? <VendorPlanPage /> : <VendorHomePage />}</MemoryRouter>
      </I18nextProvider>,
    ),
  );
}
beforeEach(() => {
  mocks.mutate.mockReset();
  mocks.status = 'PENDING';
  mocks.planCode = 'vendor_application';
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('P7 (D3): the vendor plan page for an applicant', () => {
  it('says the application is under review and that listing terms come separately; no plan, no price, no button', async () => {
    mocks.plan = overview({});
    await render('plan');
    const state = host.querySelector('[data-testid="plan-application"]');
    expect(state?.textContent).toContain('Başvurun inceleniyor');
    expect(state?.textContent).toContain('Listeleme koşulları ayrıca bildirilecek.');
    expect(host.querySelector('[data-testid="plan-cards"]')).toBeNull();
    expect(host.textContent).not.toMatch(/₺|Ücretsiz|Ödemesiz|karşılaştır|Satıcı Başlangıç|Pro|deneme/i);
    expect(host.textContent).not.toContain('Planı değiştir');
    expect(host.textContent).not.toContain('Bu planı seç');
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('an approved applicant sees that publishing opens with the listing terms', async () => {
    mocks.plan = overview({ vendorStatus: 'APPROVED' });
    await render('plan');
    const state = host.querySelector('[data-testid="plan-application"]');
    expect(state?.textContent).toContain('Başvurun onaylandı');
    expect(state?.textContent).toContain('Listeleme koşulları ayrıca bildirilecek.');
    expect(state?.textContent).not.toContain('inceleniyor');
    expect(host.textContent).not.toMatch(/₺|Ödemesiz|karşılaştır/);
  });

  it('a vendor with a plan (imported / platform) still sees its current plan and the cards', async () => {
    mocks.plan = overview({
      application: false, currentPlanId: 'vendor_free', currentPlanCode: 'vendor_free', vendorStatus: 'APPROVED',
      plans: [card('vendor_free', 0), card('vendor_pro_monthly', 999)],
    });
    await render('plan');
    expect(host.querySelector('[data-testid="plan-application"]')).toBeNull();
    expect(host.querySelector('[data-testid="plan-vendor_free"]')?.textContent).toContain('Mevcut plan');
    expect(host.querySelector('[data-testid="plan-vendor_pro_monthly"]')).not.toBeNull();
  });
});

describe('P7 (D3): the vendor home cards', () => {
  it('an applicant sees "Başvuru aşamasında" instead of a plan name, and no "0 / 0" listings', async () => {
    await render('home');
    expect(host.textContent).toContain('Başvuru aşamasında');
    expect(host.textContent).toContain('Henüz açık değil');
    expect(host.textContent).not.toContain('0 / 0');
    expect(host.textContent).not.toContain('Satıcı Başlangıç');
  });

  it('an approved applicant is not told it can publish', async () => {
    mocks.status = 'APPROVED';
    await render('home');
    expect(host.textContent).toContain('Ürün yayınlama, listeleme koşulları netleştiğinde açılacak.');
    expect(host.textContent).not.toContain('yayınlayabilirsiniz');
  });

  it('a live vendor on vendor_free keeps its plan name and listing count', async () => {
    mocks.status = 'APPROVED';
    mocks.planCode = 'vendor_free';
    await render('home');
    expect(host.textContent).toContain('Satıcı Başlangıç');
    expect(host.textContent).toContain('0 / 10');
    expect(host.textContent).not.toContain('Başvuru aşamasında');
  });
});
