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

// OC-36: the credit lines as they show once the owner has read them.
vi.mock('../../lib/unreadSentences', async (original) => ({ ...(await original<object>()), VENDOR_CREDIT_SENTENCES_RELEASED: true }));


const mocks = vi.hoisted(() => ({
  plan: null as unknown,
  mutate: vi.fn(),
  leave: vi.fn(),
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
}));
vi.mock('../../surface/crossSurface', () => ({ leave: mocks.leave }));
vi.mock('../../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
vi.mock('../../vendor/components/VendorDocumentsCard', () => ({ VendorDocumentsCard: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const usage: PlanOverview['usage'] = [
  { key: 'products', used: 0, limit: 0 },
  { key: 'ai', used: 0, limit: 0 },
  { key: 'models', used: 0, limit: 0 },
  { key: 'visualSearch', used: 0, limit: 0 },
];
const card = (code: string, priceUsdCents: number | null, extra: Partial<PlanCard> = {}): PlanCard => ({
  id: code, code, name: code, period: code.endsWith('annual') ? 'ANNUAL' : priceUsdCents ? 'MONTHLY' : 'NONE', price: 0, currency: 'TRY',
  priceUsdCents, scanCreditsMonthly: 0, listingQuota: 10, modelQuota: 1, aiAllowance: 10, visualSearchQuota: 100, ...extra,
});
const vendorPlans = [
  card('vendor_pro_monthly', 4900, { price: 2499, listingQuota: 200, scanCreditsMonthly: 200 }),
  card('vendor_pro_annual', 49000, { price: 24990, listingQuota: 200, scanCreditsMonthly: 200 }),
  card('vendor_business_monthly', 14900, { price: 7599, listingQuota: 1000, scanCreditsMonthly: 700 }),
  card('vendor_business_annual', 149000, { price: 75990, listingQuota: 1000, scanCreditsMonthly: 700 }),
];
const overview = (over: Partial<PlanOverview>): PlanOverview => ({
  currentPlanId: 'vendor_application', currentPlanCode: 'vendor_application', application: true, vendorStatus: 'PENDING',
  period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' }, usage, scanCredits: null, plans: [], ...over,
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
      scanCredits: { balance: 0, monthly: 0, nextExpiry: null }, plans: [card('vendor_free', null), ...vendorPlans],
    });
    await render('plan');
    expect(host.querySelector('[data-testid="plan-application"]')).toBeNull();
    expect(host.querySelector('[data-testid="plan-vendor_free"]')?.textContent).toContain('Mevcut plan');
    expect(host.querySelector('[data-testid="plan-vendor_free"] [data-testid="plan-price"]')).toBeNull();
    expect(host.querySelector('[data-testid="plan-vendor_pro"]')).not.toBeNull();
  });
});

describe('S6-5: the vendor plan page with the paid vendor plans', () => {
  it('shows both currencies with listings and monthly scan credits, "3 ay birikir", and no paid switch button', async () => {
    mocks.plan = overview({
      application: false, currentPlanId: 'vendor_pro_monthly', currentPlanCode: 'vendor_pro_monthly', vendorStatus: 'APPROVED',
      scanCredits: { balance: 190, monthly: 200, nextExpiry: { at: '2027-03-01T00:00:00.000Z', amount: 190 } }, plans: vendorPlans,
    });
    await render('plan');
    const cards = host.querySelectorAll('[data-testid="plan-cards"] > article');
    expect(cards).toHaveLength(2);
    const pro = host.querySelector('[data-testid="plan-vendor_pro"]')!;
    const business = host.querySelector('[data-testid="plan-vendor_business"]')!;
    expect(pro.textContent).toContain('Satıcı Pro');
    expect(pro.textContent).toContain('Mevcut plan');
    expect(pro.textContent).toContain('Satıcı Pro (Aylık)');
    expect(pro.querySelector('[data-testid="plan-price"]')?.textContent).toBe('₺2.499 · $49 / ay · ₺24.990 · $490 / yıl');
    expect(pro.textContent).toContain('200 ürün listeleme');
    expect(pro.textContent).toContain('Ayda 200 tarama kredisi');
    expect(pro.textContent).toContain('3 ay birikir');
    expect(business.textContent).toContain('Satıcı Business');
    expect(business.textContent).not.toContain('Mevcut plan');
    expect(business.querySelector('[data-testid="plan-price"]')?.textContent).toBe('₺7.599 · $149 / ay · ₺75.990 · $1.490 / yıl');
    expect(business.textContent).toContain('1.000 ürün listeleme');
    expect(business.textContent).toContain('Ayda 700 tarama kredisi');
    expect(host.textContent).not.toMatch(/Ücretsiz|Bu planı seç|Planı değiştir|Üst planları incele/);
    expect(host.querySelectorAll('[data-testid="plan-cards"] button')).toHaveLength(0);
    expect(host.textContent).toContain('Plan değişikliği için bizimle iletişime geç.');
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('shows the scan-credit balance, the monthly grant and the next expiry', async () => {
    mocks.plan = overview({
      application: false, currentPlanId: 'vendor_pro_monthly', currentPlanCode: 'vendor_pro_monthly', vendorStatus: 'APPROVED',
      scanCredits: { balance: 190, monthly: 200, nextExpiry: { at: '2027-03-01T00:00:00.000Z', amount: 190 } }, plans: vendorPlans,
    });
    await render('plan');
    const scan = host.querySelector('[data-testid="scan-credits"]')!;
    expect(scan.querySelector('[data-testid="scan-balance"]')?.textContent).toBe('190 kredi');
    expect(scan.textContent).toContain('Ayda 200 tarama kredisi');
    expect(scan.textContent).toContain('Kullanılmayan krediler 3 ay birikir');
    expect(scan.textContent).toContain('1 ürün taraması 10 kredi');
    // The grant expires at 1 March 00:00 UTC (exclusive): the last usable day is 28 February.
    expect(scan.querySelector('[data-testid="scan-next-expiry"]')?.textContent).toBe('190 kredi 28 Şubat 2027 tarihine kadar kullanılabilir.');
  });

  it('OC-36: the part our team gave is named, and does not expire', async () => {
    mocks.plan = overview({
      application: false, currentPlanId: 'vendor_pro_monthly', currentPlanCode: 'vendor_pro_monthly', vendorStatus: 'APPROVED',
      scanCredits: { balance: 240, monthly: 200, granted: 50, nextExpiry: { at: '2027-03-01T00:00:00.000Z', amount: 190 } }, plans: vendorPlans,
    });
    await render('plan');
    expect(host.querySelector('[data-testid="scan-granted"]')?.textContent).toBe('50 kredi ekibimizce tanımlandı; süresi dolmaz.');
    expect(host.querySelector('[data-testid="scan-credits"]')?.textContent).toContain('3 ay birikir');
  });

  it('OC-36: an approved applicant with only given credits sees the balance, without the lines on expiry', async () => {
    mocks.plan = overview({ vendorStatus: 'APPROVED', scanCredits: { balance: 50, monthly: 0, granted: 50, nextExpiry: null } });
    await render('plan');
    const scan = host.querySelector('[data-testid="scan-credits"]')!;
    expect(scan.querySelector('[data-testid="scan-balance"]')?.textContent).toBe('50 kredi');
    expect(scan.querySelector('[data-testid="scan-granted"]')).not.toBeNull();
    expect(scan.querySelector('[data-testid="scan-next-expiry"]')).toBeNull();
    expect(scan.textContent).not.toContain('3 ay birikir');
  });

  it('OC-36: an older API without `granted`: no line about it', async () => {
    mocks.plan = overview({ vendorStatus: 'APPROVED', scanCredits: { balance: 50, monthly: 0, nextExpiry: null } });
    await render('plan');
    expect(host.querySelector('[data-testid="scan-granted"]')).toBeNull();
  });

  it('the contact note opens the support page (no self-switch)', async () => {
    mocks.plan = overview({
      application: false, currentPlanId: 'vendor_pro_monthly', currentPlanCode: 'vendor_pro_monthly', vendorStatus: 'APPROVED',
      scanCredits: null, plans: vendorPlans,
    });
    await render('plan');
    const button = host.querySelector<HTMLButtonElement>('[data-testid="plan-contact"]')!;
    expect(button.textContent).toBe('Bizimle iletişime geç');
    act(() => button.click());
    expect(mocks.leave).toHaveBeenCalledWith(expect.stringMatching(/\/support$/), expect.any(Function));
    // A vendor that is not approved has no scan-credit panel.
    expect(host.querySelector('[data-testid="scan-credits"]')).toBeNull();
  });

  it('an applicant sees no scan-credit panel', async () => {
    mocks.plan = overview({});
    await render('plan');
    expect(host.querySelector('[data-testid="scan-credits"]')).toBeNull();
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
