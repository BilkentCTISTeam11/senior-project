import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * S5 (Decision 7): the product page of a display product (Renoda Açık Katalog / ABO, CC BY 4.0) shows the
 * "Gösterim ürünü · satışta değil" badge and no "Satıcıya sor" action (desktop row or phone sticky bar) and no
 * vendor-site link; an ordinary product keeps them. The product detail, its credits (by slug) and its reviews (by
 * product id) are answered by `page.route`, so the spec needs no seeded catalogue; anything else the page asks for
 * (categories, session) goes to the dev API.
 */
const DISPLAY = 's5-e2e-display-chair';
const ORDINARY = 's5-e2e-ordinary-chair';
const DISPLAY_ID = '019a1122-1234-7123-8123-000000000001';
const ORDINARY_ID = '019a1122-1234-7123-8123-000000000002';

const detail = (slug: string, displayOnly: boolean) => ({
  id: displayOnly ? DISPLAY_ID : ORDINARY_ID,
  slug,
  name: displayOnly ? 'S5 gösterim sandalyesi' : 'S5 sandalye',
  description: 'E2E fixture',
  kind: 'OBJECT',
  price: 1250,
  currency: 'TRY',
  priceIndicative: true,
  displayOnly,
  width: 0.5,
  depth: 0.5,
  height: 0.9,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  carriesItems: false,
  materials: [],
  colours: [],
  styleTags: [],
  externalUrl: 'https://vendor.example/item',
  averageScore: 0,
  reviewCount: 0,
  images: [],
  variants: [],
  asset: null,
  vendor: {
    id: '019a1122-1234-7123-8123-0000000000aa',
    slug: displayOnly ? 'renoda-acik-katalog' : 's5-e2e-vendor',
    companyName: displayOnly ? 'Renoda Açık Katalog' : 'S5 Mağaza',
    description: null,
    websiteUrl: null,
    averageRating: 0,
    ratingCount: 0,
    contactPrefs: { inquiry: true, directions: true, website: true },
    locations: [],
  },
  category: { id: '019a1122-1234-7123-8123-0000000000cc', slug: 'sandalye', name: 'Sandalye', parent: null },
  otherFromVendor: [],
  family: null,
  modular: null,
  isBundle: false,
  bundleMembers: [],
});

async function mockProducts(page: Page, commerceEnabled = false) {
  // ReviewsSection reads `/products/<product id>/reviews` (and `/mine` when signed in).
  await page.route(
    (url) => new RegExp(`/api/v1/products/(${DISPLAY_ID}|${ORDINARY_ID})/reviews`).test(url.pathname),
    (route: Route) =>
      route.fulfill(
        route.request().url().includes('/mine') ? { json: { review: null } } : { json: [] },
      ),
  );
  await page.route(
    (url) => /\/api\/v1\/products\/s5-e2e-[a-z-]+(\/|$)/.test(url.pathname),
    async (route: Route) => {
      const path = new URL(route.request().url()).pathname;
      const [, slug, sub] = /\/products\/([^/]+)(?:\/(.+))?$/.exec(path)!;
      if (sub === 'credits')
        return route.fulfill({ json: { productSlug: slug, productName: slug, models: [], textures: [] } });
      if (sub === 'reviews') return route.fulfill({ json: [] });
      if (sub) return route.fulfill({ status: 404, json: { statusCode: 404, code: 'NOT_FOUND', message: 'Not found' } });
      return route.fulfill({
        json: { ...detail(slug!, slug === DISPLAY), ...(commerceEnabled && { commerceAvailable: true, commerceVariantIds: [] }) },
      });
    },
  );
}

test('a display product shows the badge and offers no ask-vendor action or vendor-site link', async ({ page }) => {
  await mockProducts(page);
  await page.goto(`/p/${DISPLAY}`);
  await expect(page.getByRole('heading', { level: 1, name: 'S5 gösterim sandalyesi' })).toBeVisible();
  await expect(page.getByTestId('display-only')).toBeVisible();
  await expect(page.getByTestId('display-only')).toContainText('Gösterim ürünü · satışta değil');
  // The display badge replaces "Tahmini" (whose hint says "ask the vendor for a quote").
  await expect(page.getByTestId('price-indicative')).toHaveCount(0);
  await expect(page.getByTestId('ask-vendor')).toHaveCount(0);
  await expect(page.getByTestId('ask-vendor-bar')).toHaveCount(0);
  await expect(page.getByTestId('vendor-site')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sepete ekle', exact: true })).toHaveCount(0);
});

test('an ordinary product keeps the ask-vendor action and shows no display badge', async ({ page, isMobile }) => {
  await mockProducts(page);
  await page.goto(`/p/${ORDINARY}`);
  await expect(page.getByRole('heading', { level: 1, name: 'S5 sandalye', exact: true })).toBeVisible();
  await expect(page.getByTestId('display-only')).toHaveCount(0);
  await expect(page.getByTestId('price-indicative')).toBeVisible();
  await expect(page.getByTestId(isMobile ? 'ask-vendor-bar' : 'ask-vendor')).toBeVisible();
  await expect(page.getByTestId('vendor-site')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sepete ekle', exact: true })).toHaveCount(0);
});

test('enabled commerce adds an eligible product using the current cart revision', async ({ page }) => {
  await mockProducts(page, true);
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'E2E Sepet', email: `sa1-cart-${stamp}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.status()).toBe(201);
  const { accessToken } = await registration.json() as { accessToken: string };
  await page.addInitScript((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  await page.route('**/api/v1/commerce/cart', (route) => route.fulfill({ json: { revision: 4, lines: [] } }));
  await page.route('**/api/v1/commerce/cart/lines', (route) => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toEqual({ productId: ORDINARY_ID, quantity: 1, revision: 4 });
    return route.fulfill({ json: { revision: 5, lines: [] } });
  });
  await page.goto(`/p/${ORDINARY}`);
  await page.getByRole('button', { name: 'Sepete ekle', exact: true }).click();
  await expect(page.getByText('Sepete eklendi.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Satın al', exact: true })).toHaveCount(0);
  await page.goto(`/p/${DISPLAY}`);
  await expect(page.getByTestId('display-only')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sepete ekle', exact: true })).toHaveCount(0);
});
