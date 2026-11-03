import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * CV2-15c: the product viewer's HD button is a real toggle. Self-contained: the product JSON is answered here and both
 * tiers are served from a repo GLB (the derivative URL carries `?tier=low`, so the two have distinct cache keys). Every
 * other `/api/**` request is answered 404 by the route, so no API, database, Redis or object storage is involved.
 */
const SLUG = 'cv2-15c-hd-toggle';
const GLB = readFileSync(
  fileURLToPath(new URL('../../../seed/proxy-meshes/chair.glb', import.meta.url)),
);
const PRIMARY = '/cv2-15c/chair.glb';

async function stubProduct(page: Page) {
  const glbs: ('low' | 'primary')[] = [];
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `/api/v1/products/${SLUG}`) {
        await route.fulfill({
          json: {
            slug: SLUG,
            name: 'HD toggle chair',
            width: 0.46,
            depth: 0.5,
            height: 0.82,
            asset: { glbUrl: PRIMARY, mobileGlbUrl: `${PRIMARY}?tier=low` },
          },
        });
        return;
      }
      await route.fulfill({ status: 404, json: { message: 'not stubbed' } });
    },
  );
  await page.route(
    (url) => url.pathname === PRIMARY,
    async (route) => {
      glbs.push(
        new URL(route.request().url()).searchParams.get('tier') === 'low' ? 'low' : 'primary',
      );
      await route.fulfill({ body: GLB, contentType: 'model/gltf-binary' });
    },
  );
  return glbs;
}

async function frames(page: Page, count = 60) {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let left = n;
        const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
        requestAnimationFrame(step);
      }),
    count,
  );
}

async function zoomIn(page: Page, canvas: Locator, steps = 12) {
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, -200);
    await frames(page, 4);
  }
  await frames(page, 30);
}

async function zoomOut(page: Page, canvas: Locator, steps = 12) {
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 200);
    await frames(page, 4);
  }
  await frames(page, 40);
}

function trackConsoleErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function press(page: Page, hd: Locator) {
  if (test.info().project.name === 'mobile') await hd.tap();
  else await hd.click();
}

test('HD toggles on and off and on again without errors', async ({ page }) => {
  const errors = trackConsoleErrors(page);
  const glbs = await stubProduct(page);
  await page.goto(`/embed/product/${SLUG}`);
  const main = page.getByTestId('product-preview');
  await expect(main).toHaveAttribute('data-state', 'ready');
  const hd = page.getByTestId('product-viewer-hd');
  const status = page.getByTestId('product-viewer-hd-status');
  await expect(hd).toHaveAttribute('aria-pressed', 'false');
  await expect(hd).toHaveAttribute('aria-label', 'HD – yüksek ayrıntılı model');
  await frames(page);
  expect(glbs).toEqual(['low']);

  await press(page, hd);
  await expect(main).toHaveAttribute('data-model-tier', 'high');
  await expect(hd).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toHaveText('Yüksek ayrıntılı model yüklendi');
  expect(glbs).toEqual(['low', 'primary']);

  // Off: back to the cached derivative, no new request, the button stays.
  await press(page, hd);
  await expect(main).toHaveAttribute('data-model-tier', 'low');
  await expect(hd).toHaveAttribute('aria-pressed', 'false');
  await expect(hd).not.toHaveAttribute('aria-disabled', 'true');
  await expect(status).toHaveText('Standart model gösteriliyor');
  await frames(page, 30);
  expect(glbs).toEqual(['low', 'primary']);
  await expect(main).toHaveAttribute('data-state', 'ready');

  // On again: the released primary is loaded again (its cache entry was cleared).
  await press(page, hd);
  await expect(main).toHaveAttribute('data-model-tier', 'high');
  await expect(hd).toHaveAttribute('aria-pressed', 'true');
  expect(glbs.filter((g) => g === 'low')).toEqual(['low']);
  expect(errors).toEqual([]);
});

test('desktop: an explicit off wins over the close-up auto-upgrade', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'close-up auto-upgrade is desktop only');
  const errors = trackConsoleErrors(page);
  const glbs = await stubProduct(page);
  await page.goto(`/embed/product/${SLUG}`);
  const main = page.getByTestId('product-preview');
  await expect(main).toHaveAttribute('data-state', 'ready');
  await frames(page);
  const canvas = page.locator('canvas');
  const hd = page.getByTestId('product-viewer-hd');
  await zoomIn(page, canvas);
  await expect(main).toHaveAttribute('data-model-tier', 'high');
  await expect(hd).toHaveAttribute('aria-pressed', 'true');

  await hd.click();
  await expect(main).toHaveAttribute('data-model-tier', 'low');
  const requests = glbs.length;
  await zoomOut(page, canvas);
  await zoomIn(page, canvas);
  await frames(page, 30);
  await expect(main).toHaveAttribute('data-model-tier', 'low');
  await expect(hd).toHaveAttribute('aria-pressed', 'false');
  expect(glbs.length).toBe(requests);

  await hd.click();
  await expect(main).toHaveAttribute('data-model-tier', 'high');
  expect(errors).toEqual([]);
});
