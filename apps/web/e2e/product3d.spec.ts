import { expect, test, type Locator, type Page } from '@playwright/test';

const SLUG = 'ince-ahsap-sandalye';
const LOW_QUERY = 'tier=low';
/**
 * Expected noise when the primary is aborted: Chromium logs the failed request, and R3F v9's root reports the error its
 * UpgradeBoundary caught through `reportError` (its onCaughtError), which surfaces as a pageerror. Nothing else may
 * appear.
 */
const EXPECTED_ABORT_NOISE = [
  /^Failed to load resource: net::ERR_FAILED$/,
  /^Could not load http:\/\/\S+\.glb: Failed to fetch$/,
];

test('public product preview renders a fitted model without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`/embed/product/${SLUG}`);
  await expect(page.getByTestId('product-preview')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByText('46 × 50 × 82 cm')).toBeVisible();
  await expect(page.getByTestId('product-preview-loading')).toHaveCount(0);
  await expect(page.locator('nav')).toHaveCount(0);
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 30, { steps: 8 });
  await page.mouse.up();
  await page.mouse.wheel(0, -150);
  expect(errors).toEqual([]);
});

test('unknown product shows an error page', async ({ page }) => {
  await page.goto('/embed/product/keyif-missing-preview-product');
  await expect(page.getByTestId('product-preview-error')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
});

/**
 * CV2-15 Part B. The e2e seed has no derivatives, so the product JSON gets `mobileGlbUrl = glbUrl + '?tier=low'` and
 * every `?tier=low` request is routed back to the same file: same bytes, distinct cache key. `glbs` records every
 * GLB request in order as 'low' or 'primary'.
 */
async function withDerivative(page: Page, { abortPrimary = false } = {}) {
  const glbs: ('low' | 'primary')[] = [];
  await page.route(
    (url) => url.pathname === `/api/v1/products/${SLUG}`,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        asset: { glbUrl: string; mobileGlbUrl?: string | null };
      };
      body.asset.mobileGlbUrl = `${body.asset.glbUrl}?${LOW_QUERY}`;
      await route.fulfill({ response, json: body });
    },
  );
  await page.route(
    (url) => url.pathname.endsWith('.glb'),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('tier') === 'low') {
        glbs.push('low');
        url.search = '';
        await route.continue({ url: url.toString() });
        return;
      }
      glbs.push('primary');
      if (abortPrimary) await route.abort();
      else await route.continue();
    },
  );
  return glbs;
}

function trackConsoleErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** Lets the initial Bounds fit animation (0.3 s) and the settle window (0.35 s) pass: ~1 s of real frames. */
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

/** Wheel-zooms over the canvas until `tierHost` reports the given tier (or the step budget runs out). */
async function zoomIn(page: Page, canvas: Locator, steps = 12) {
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, -200);
    await frames(page, 4);
  }
  await frames(page, 30);
}

test.describe('CV2-15 viewer tiers on /embed (browser, not embedded)', () => {
  test('opens on the derivative; a desktop close-up loads the primary exactly once', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'close-up auto-upgrade is desktop only');
    const errors = trackConsoleErrors(page);
    const glbs = await withDerivative(page);
    await page.goto(`/embed/product/${SLUG}`);
    const main = page.getByTestId('product-preview');
    await expect(main).toHaveAttribute('data-state', 'ready');
    await frames(page);
    expect(glbs).toEqual(['low']);
    await expect(main).toHaveAttribute('data-model-tier', 'low');
    await expect(page.getByTestId('product-viewer-hd')).toBeVisible();
    await zoomIn(page, page.locator('canvas'));
    await expect(main).toHaveAttribute('data-model-tier', 'high');
    // CV2-15c: the HD button stays as a pressed toggle after the automatic upgrade.
    await expect(page.getByTestId('product-viewer-hd')).toHaveAttribute('aria-pressed', 'true');
    await frames(page, 30);
    expect(glbs).toEqual(['low', 'primary']);
    await expect(main).toHaveAttribute('data-state', 'ready');
    expect(errors).toEqual([]);
  });

  test('phone browser: zoom never upgrades, the HD button does', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'touch policy');
    expect(await page.evaluate(() => matchMedia('(hover: none), (pointer: coarse)').matches)).toBe(
      true,
    );
    const errors = trackConsoleErrors(page);
    const glbs = await withDerivative(page);
    await page.goto(`/embed/product/${SLUG}`);
    const main = page.getByTestId('product-preview');
    await expect(main).toHaveAttribute('data-state', 'ready');
    await frames(page);
    const canvas = page.locator('canvas');
    const before = await canvas.screenshot();
    await zoomIn(page, canvas);
    // The zoom really moved the camera (the frame changed), yet nothing was upgraded.
    expect((await canvas.screenshot()).equals(before)).toBe(false);
    expect(glbs).toEqual(['low']);
    await expect(main).toHaveAttribute('data-model-tier', 'low');
    await page.getByTestId('product-viewer-hd').tap();
    await expect(main).toHaveAttribute('data-model-tier', 'high');
    await frames(page, 30);
    expect(glbs).toEqual(['low', 'primary']);
    expect(errors).toEqual([]);
  });

  test('a failed primary stays on the derivative with no error', async ({ page }) => {
    const errors = trackConsoleErrors(page);
    const glbs = await withDerivative(page, { abortPrimary: true });
    await page.goto(`/embed/product/${SLUG}`);
    const main = page.getByTestId('product-preview');
    await expect(main).toHaveAttribute('data-state', 'ready');
    await page.getByTestId('product-viewer-hd').click();
    await expect(page.getByTestId('product-viewer-hd')).toHaveCount(0);
    await frames(page, 30);
    expect(glbs).toEqual(['low', 'primary']);
    await expect(main).toHaveAttribute('data-state', 'ready');
    await expect(main).toHaveAttribute('data-model-tier', 'low');
    await expect(page.getByTestId('product-preview-error')).toHaveCount(0);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.filter((e) => !EXPECTED_ABORT_NOISE.some((re) => re.test(e)))).toEqual([]);
  });

  test('the app host gets the derivative only and no HD button', async ({ page }) => {
    const glbs = await withDerivative(page);
    await page.goto(`/embed/product/${SLUG}?host=app`);
    await expect(page.getByTestId('product-preview')).toHaveAttribute('data-state', 'ready');
    await frames(page);
    await zoomIn(page, page.locator('canvas'));
    expect(glbs).toEqual(['low']);
    await expect(page.getByTestId('product-viewer-hd')).toHaveCount(0);
  });
});

test('product page 3D modal: derivative first, one primary on close-up, local lighting, no console errors', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'close-up auto-upgrade is desktop only');
  const errors = trackConsoleErrors(page);
  const remote: string[] = [];
  page.on('request', (request) => {
    if (/\.(hdr|exr)(\?|$)/.test(request.url())) remote.push(request.url());
  });
  const glbs = await withDerivative(page);
  await page.goto(`/p/${SLUG}`);
  await page.getByRole('button', { name: '3D model var' }).click();
  const dialog = page.getByTestId('product-model-viewer');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('product-viewer-hd')).toBeVisible();
  await frames(page);
  expect(glbs).toEqual(['low']);
  await expect(dialog).toHaveAttribute('data-model-tier', 'low');
  await zoomIn(page, dialog.locator('canvas'));
  await expect(dialog).toHaveAttribute('data-model-tier', 'high');
  await frames(page, 30);
  expect(glbs).toEqual(['low', 'primary']);
  await dialog.getByRole('button', { name: 'Kapat' }).click();
  await expect(dialog).toHaveCount(0);
  await frames(page, 10);
  expect(remote).toEqual([]);
  expect(errors).toEqual([]);
});

test('phone browser product page 3D modal: zoom never upgrades, HD does and stays a pressed toggle', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'touch policy');
  const errors = trackConsoleErrors(page);
  const glbs = await withDerivative(page);
  await page.goto(`/p/${SLUG}`);
  await page.getByRole('button', { name: '3D model var' }).click();
  const dialog = page.getByTestId('product-model-viewer');
  const hd = dialog.getByTestId('product-viewer-hd');
  await expect(hd).toBeVisible();
  await expect(hd).toHaveAttribute('aria-label', 'HD – yüksek ayrıntılı model');
  await frames(page);
  await zoomIn(page, dialog.locator('canvas'));
  expect(glbs).toEqual(['low']);
  await hd.focus();
  await hd.tap();
  await expect(dialog).toHaveAttribute('data-model-tier', 'high');
  await expect(hd).toHaveAttribute('aria-pressed', 'true');
  await expect(hd).toBeFocused();
  await expect(dialog.getByTestId('product-viewer-hd-status')).toHaveText(
    'Yüksek ayrıntılı model yüklendi',
  );
  await frames(page, 30);
  expect(glbs).toEqual(['low', 'primary']);
  await dialog.getByRole('button', { name: 'Kapat' }).tap();
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});
