import { expect, test, type Page } from '@playwright/test';

const orderId = '019a1122-1234-7123-8123-000000000051';
const ruleId = '019a1122-1234-7123-8123-000000000052';
const categoryId = '019a1122-1234-7123-8123-000000000053';
const userId = '019a1122-1234-7123-8123-000000000054';
const vendorId = '019a1122-1234-7123-8123-000000000055';
const adminAreas = ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'];
const order = {
  id: orderId, state: 'CREATED', currency: 'TRY', createdAt: '2026-12-09T12:00:00Z',
  grossMinor: '14000', commissionMinor: '1280', vendorNetMinor: '12720',
};
const rule = { id: ruleId, vendorId: null, vendorName: null, categoryId, categoryName: 'Sandalyeler', rateBps: 850, revision: 1 };

async function panel(page: Page, role: 'VENDOR_USER' | 'ADMIN', enabled: boolean, superAdmin = true) {
  const claims = Buffer.from(JSON.stringify({
    sub: userId, email: 'sa3-browser@example.test', role,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(role === 'VENDOR_USER' && { vendorId, vendorStatus: 'APPROVED', vendorRole: 'OWNER' }),
  })).toString('base64url');
  await page.addInitScript((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    localStorage.setItem('i18nextLng', 'tr');
  }, `header.${claims}.signature`);
  let writes = 0;
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/admin/me') return route.fulfill({
      json: { id: userId, name: 'Admin', role: superAdmin ? 'SUPER_ADMIN' : 'VENDOR_OPS', areas: adminAreas, readOnly: false, commerceAvailable: enabled && superAdmin },
    });
    if (path === '/api/v1/vendor/me') return route.fulfill({
      json: {
        id: vendorId, companyName: 'SA3 Shop', status: 'APPROVED', slug: 'sa3-shop', memberRole: 'OWNER',
        locations: [], _count: { products: 1, inquiries: 0 }, commerceAvailable: enabled,
        entitlements: { plan: { name: 'Pro', code: 'vendor_pro_monthly' }, activeListings: { used: 1, limit: 100 } },
      },
    });
    if (path === '/api/v1/users/me') return route.fulfill({ json: { id: userId, name: 'SA3', role } });
    if (path === '/api/v1/admin/categories') return route.fulfill({
      json: [{ id: categoryId, name: 'Sandalyeler', slug: 'sandalyeler', children: 0 }],
    });
    if (path === '/api/v1/vendor/commerce/orders') return route.fulfill({ json: { items: [order], hasNext: false } });
    if (path === `/api/v1/vendor/commerce/orders/${orderId}`) return route.fulfill({ json: {
      ...order, lines: [
        { id: 'one', productName: 'Sandalye', variantName: null, quantity: 1, grossMinor: '10000', commissionRateBps: 800, commissionMinor: '800' },
        { id: 'two', productName: 'Kırlent', variantName: null, quantity: 1, grossMinor: '4000', commissionRateBps: 1200, commissionMinor: '480' },
      ],
    } });
    if (path === '/api/v1/admin/commerce/commission-rules') {
      if (route.request().method() === 'PUT') {
        expect(route.request().postDataJSON()).toEqual({ categoryId, rateBps: 850, expectedRevision: 0, note: 'Sandbox oranı' });
        writes++;
        return route.fulfill({ json: rule });
      }
      return route.fulfill({ json: { items: writes ? [rule] : [], hasNext: false, defaultRateBps: 1200 } });
    }
    if (path === `/api/v1/admin/commerce/commission-rules/${ruleId}/history`) return route.fulfill({
      json: { items: [{ id: 'history', note: 'Sandbox oranı', createdAt: order.createdAt, previousRateBps: null, rateBps: 850 }], hasNext: false },
    });
    if (path.endsWith('/unread-count')) return route.fulfill({ json: { unread: 0 } });
    return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Not used by this scenario.' } });
  });
}

test('vendor sees gross, commission and net with an unpaid status and per-line rates', async ({ page }) => {
  await panel(page, 'VENDOR_USER', true);
  await page.goto('/vendor/orders');
  await expect(page.getByRole('heading', { name: 'Siparişler' })).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByText('Ödeme bekleniyor', { exact: true })).toBeVisible();
  await expect(table.getByText(/140,00/)).toBeVisible();
  await expect(table.getByText(/12,80/)).toBeVisible();
  await expect(table.getByText(/127,20/)).toBeVisible();
  await table.getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Sipariş ayrıntıları' })).toBeVisible();
  await expect(page.getByText(/Ödeme bekleniyor\. Net tutar/)).toBeVisible();
  await expect(page.getByText(/8,00.*komisyon.*%8/)).toBeVisible();
});

test('super-admin can save a category rate and see its audit history', async ({ page }) => {
  await panel(page, 'ADMIN', true);
  await page.goto('/admin/settings/commissions');
  await expect(page.getByRole('heading', { name: 'Komisyon kuralları' })).toBeVisible();
  const scope = page.getByRole('combobox', { name: 'Kural kapsamı', exact: true });
  await scope.selectOption('category');
  await expect(scope).toHaveValue('category');
  await page.getByRole('combobox', { name: 'Kategori', exact: true }).selectOption(categoryId);
  await page.getByLabel('Komisyon oranı (%)').fill('8,50');
  await page.getByLabel('Değişiklik nedeni').fill('Sandbox oranı');
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Değişiklik geçmişi' })).toBeVisible();
  await expect(page.getByText('Sandbox oranı', { exact: true })).toBeVisible();
});

test('flag-off vendor has no orders tab and cannot enter the order panel', async ({ page }) => {
  await panel(page, 'VENDOR_USER', false);
  await page.goto('/vendor/orders');
  await expect(page).toHaveURL(/\/vendor$/);
  await expect(page.getByRole('link', { name: 'Siparişler', exact: true })).toHaveCount(0);
});

test('flag-off admin has no commission tab and cannot enter the settings page', async ({ page }) => {
  await panel(page, 'ADMIN', false);
  await page.goto('/admin/settings/commissions');
  await expect(page).toHaveURL(/\/admin\/settings$/);
  await expect(page.getByRole('link', { name: 'Komisyon kuralları', exact: true })).toHaveCount(0);
});

test('other admin roles cannot enter commission settings when commerce is on', async ({ page }) => {
  await panel(page, 'ADMIN', true, false);
  await page.goto('/admin/settings/commissions');
  await expect(page).toHaveURL(/\/admin\/settings$/);
  await expect(page.getByRole('link', { name: 'Komisyon kuralları', exact: true })).toHaveCount(0);
});
