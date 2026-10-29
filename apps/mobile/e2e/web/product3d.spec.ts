import { expect, test } from '@playwright/test';

// Product-preview checks are read-only even if a viewer later adds view analytics.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) await route.continue();
    else await route.fulfill({ status: 204 });
  });
});

test('3D badge opens the isolated iframe, receives ready and switches back to photos', async ({
  page,
}) => {
  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await expect(page.getByTestId('product-detail')).toBeVisible();
  await expect(page.getByTestId('view-in-ar')).toHaveCount(0);
  await page.getByTestId('product-3d-badge').click();
  await expect(page.getByTestId('view-in-ar')).toHaveCount(0);
  await expect(page.getByTestId('media-mode-3d')).toHaveAttribute('aria-selected', 'true');
  const frame = page.getByTestId('product-3d-frame');
  await expect(frame).toHaveAttribute('src', /\/embed\/product\/ince-ahsap-sandalye\?host=app-web/);
  await expect(
    page.frameLocator('[data-testid="product-3d-frame"]').locator('canvas'),
  ).toBeVisible();
  await expect(page.getByTestId('product-3d-loading')).toHaveCount(0);
  await expect(page.getByTestId('product-3d-error')).toHaveCount(0);
  await expect(page.getByTestId('media-photos')).toHaveCount(0);
  await page.getByTestId('media-mode-photos').click();
  await expect(frame).toHaveCount(0);
  await expect(page.getByTestId('media-photos')).toBeVisible();
  await page.getByTestId('close-media').click();
  await expect(page.getByTestId('product-detail')).toBeVisible();
});

test('product without a model has neither a badge nor a 3D segment', async ({ page, request }) => {
  const response = await request.get('http://localhost:5173/api/v1/products?pageSize=40');
  const products = (await response.json()) as {
    items: { slug: string; has3d: boolean; images: unknown[] }[];
  };
  const product = products.items.find((p) => !p.has3d && p.images.length > 0)!;
  expect(product).toBeTruthy();
  await page.goto(`http://localhost:8081/product/${product.slug}`);
  await expect(page.getByTestId('product-detail')).toBeVisible();
  await expect(page.getByTestId('product-3d-badge')).toHaveCount(0);
  await page.getByTestId('product-photo-0').click();
  await expect(page.getByTestId('media-viewer')).toBeVisible();
  await expect(page.getByTestId('media-mode-3d')).toHaveCount(0);
  await expect(page.getByTestId('product-3d-frame')).toHaveCount(0);
});
