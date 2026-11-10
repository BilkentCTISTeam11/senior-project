import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { SceneDocument } from '@keyif/scene-schema';

/**
 * CV2-04g S2b/S4: Family B (deep anti-glare recessed spots, ring = cut-out + 16 mm, minimum drops 15 / 25 / 40 mm) in the real editor,
 * and the product page and card without a size picker. Runs only through the reviewed runner
 * `apps/api/test/run-recessed-ceiling.cjs` with `CV204G_SPEC=e2e/recessed-deep-spot.spec.ts CV204G_FIXTURES=recess-deep-spot.sql
 * CV204G_PHASES=on` (scratch database, API 3101, web 5274, Redis DB 6). The fixture's GLB URL is answered here from the committed seed model.
 */
const model = (name: string) =>
  fileURLToPath(new URL(`../../../seed/assets/models/${name}`, import.meta.url));

test.beforeEach(({ page }) => {
  test.skip(
    process.env.CV204G_REVIEWED !== '1',
    'Run only with the reviewed runner (apps/api/test/run-recessed-ceiling.cjs)',
  );
  return page.route('**/cv204g-assets/**', (route) =>
    route.fulfill({ path: model('spot-recessed.glb'), contentType: 'model/gltf-binary' }),
  );
});

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
async function freshUser(page: Page) {
  const response = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'E2E Derin',
      email: `cv204g-deep-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = (await response.json()) as { accessToken: string };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem(
      'keyif.auth',
      JSON.stringify({ state: { accessToken: token }, version: 0 }),
    );
    localStorage.setItem('i18nextLng', 'tr');
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  return { Authorization: `Bearer ${accessToken}` };
}
/** A 5 x 4 room, 2.7 m high; `dropMm` > 0 puts a dropped area of that depth over the middle of the room. */
async function newDesign(page: Page, headers: Record<string, string>, dropMm: number) {
  const room = (await (
    await page.request.post('/api/v1/rooms/rect', {
      headers,
      data: {
        name: 'E2E Derin Oda',
        width: 5,
        depth: 4,
        ceilingHeight: 2.7,
        openings: [],
        ...(dropMm > 0
          ? { ceilingAreas: [{ id: 'drop', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: dropMm / 1000 }] }
          : {}),
      },
    })
  ).json()) as { id: string };
  return (await (
    await page.request.post('/api/v1/designs', { headers, data: { roomId: room.id, name: 'Derin' } })
  ).json()) as { id: string; version: number; scene: SceneDocument };
}
const holes = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset.ceilingHoles ?? 0));
async function openCatalogue(page: Page) {
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  await page.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill('E2E Derin Spot');
  return page.getByRole('dialog');
}
async function save(page: Page, designId: string) {
  await page.keyboard.press('Escape');
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith(`/designs/${designId}`),
  );
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  return (await response.json()) as { scene: SceneDocument; validation: { ok: boolean } };
}

test.describe('Family B in the editor (CV2-04g S2b)', () => {
  test('places the default Ø75 under a 20 mm drop: hole shown, pose is plane - height + depth', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const design = await newDesign(page, headers, 20);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const dialog = await openCatalogue(page);
    // one card per family; the card tap places the card's own product (the default member)
    const cards = dialog.locator('[data-product-id]');
    await expect(cards).toHaveCount(1);
    await cards.first().locator('button').first().click();
    await expect.poll(() => holes(page), { timeout: 20_000 }).toBe(1);
    const body = await save(page, design.id);
    expect(body.validation.ok).toBe(true);
    expect(body.scene.items).toHaveLength(1);
    expect(body.scene.items[0]!.position.y).toBeCloseTo(2.7 - 0.02 - 0.098 + 0.095, 3);
  });

  test('refuses every Family B member on a flat ceiling with the drop-only copy', async ({ page }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const design = await newDesign(page, headers, 0);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const dialog = await openCatalogue(page);
    const cards = dialog.locator('[data-product-id]');
    await expect(cards).toHaveCount(1);
    await cards.first().locator('button').first().click();
    await expect(page.getByTestId('placement-notice')).toContainText(
      'Bu spot yalnızca asma tavan altına yerleştirilebilir.',
    );
    for (const size of ['90', '110']) {
      await dialog.getByTestId(`catalog-swatch-cv204g-derin-spot-${size}`).click();
      await expect(page.getByTestId('placement-notice')).toContainText(
        'Bu spot yalnızca asma tavan altına yerleştirilebilir.',
      );
    }
    expect(await holes(page)).toBe(0);
  });

  test('Ø110 under a 20 mm drop falls back to Ø75 and says so', async ({ page }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const design = await newDesign(page, headers, 20);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const dialog = await openCatalogue(page);
    await dialog.getByTestId('catalog-swatch-cv204g-derin-spot-110').click();
    await expect.poll(() => holes(page), { timeout: 20_000 }).toBe(1);
    await expect(page.getByTestId('placement-notice')).toContainText(
      'Seçtiğiniz boyut buraya sığmadı; Ø75 yerleştirildi.',
    );
    const body = await save(page, design.id);
    expect(body.scene.items).toHaveLength(1);
    expect(body.scene.items[0]!.position.y).toBeCloseTo(2.7 - 0.02 - 0.098 + 0.095, 3);
  });
});

test.describe('no size picker outside the editor (CV2-04g S4)', () => {
  test('the API says EDITOR and the page shows no picker, the note and "asma tavan gerektirir"', async ({
    page,
  }) => {
    const detail = await page.request.get('/api/v1/products/cv204g-derin-spot-75');
    expect(detail.ok()).toBe(true);
    const json = (await detail.json()) as { family: { pickerScope: string; members: unknown[] } };
    expect(json.family.pickerScope).toBe('EDITOR');
    expect(json.family.members).toHaveLength(3);

    await page.goto('/p/cv204g-derin-spot-75');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Derin Spot Ø75');
    await expect(page.getByTestId('family-size-in-editor')).toHaveText(
      'Boyut, yerleştirdikten sonra editörde seçilir.',
    );
    await expect(page.getByTestId('needs-drop')).toContainText('asma tavan gerektirir');
    await expect(page.getByRole('radiogroup')).toHaveCount(0);
    await expect(page.getByRole('radio')).toHaveCount(0);
    // the page is the product it was opened for
    await expect(page.getByTestId('product-price')).toContainText('300');
  });

  test('the listing card shows one card with the family "from" price and no swatches', async ({
    page,
  }) => {
    await page.goto('/search?q=E2E%20Derin%20Spot');
    const card = page.locator('a.contents[href^="/p/cv204g-derin-spot-"]');
    await expect(card).toHaveCount(1);
    const wrapper = card.locator('xpath=..');
    await expect(wrapper.getByTestId('card-price')).toContainText("₺300'den");
    await expect(wrapper.getByTestId('card-swatches')).toHaveCount(0);
  });
});
