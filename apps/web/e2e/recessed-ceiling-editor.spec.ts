import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { SceneDocument } from '@keyif/scene-schema';

/**
 * CV2-04g S2: the recessed ceiling spot in the real editor. Runs only through the reviewed runner
 * `apps/api/test/run-recessed-ceiling.cjs` (scratch database with `e2e/fixtures/recess-ceiling.sql`, API 3101, web 5274, Redis DB 6).
 * `CV204G_PHASE=on` runs with `RECESS_ENABLED=true` (place + hole + save + reload, drag, stale tab 409); `CV204G_PHASE=off` runs
 * against an API with the flag off (the product is hidden, placement is refused). The fixture's GLB URL is answered here from the
 * committed seed model. The cut hole count and the drag state are read from `document.documentElement.dataset` (`ceilingHoles`,
 * `ceilingDrag`), which the dev server sets and no build does.
 */
const phase = process.env.CV204G_PHASE ?? 'on';
const PRODUCT_ID = '0192f0a1-7c3e-7000-8000-0000004a0001';
const PRODUCT_NAME = 'E2E Gömme Spot Ø100';
const PINNED_Y = 2.7 - 0.068 + 0.065;
const CAPABILITIES = 'custom-furniture-v1,custom-furniture-v2,recess-ceiling-v1';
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
      name: 'E2E Gömme',
      email: `cv204g-${stamp()}@test.local`,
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
async function newDesign(page: Page, headers: Record<string, string>) {
  const room = (await (
    await page.request.post('/api/v1/rooms/rect', {
      headers,
      data: { name: 'E2E Gömme Oda', width: 5, depth: 4, ceilingHeight: 2.7, openings: [] },
    })
  ).json()) as { id: string };
  const design = (await (
    await page.request.post('/api/v1/designs', {
      headers,
      data: { roomId: room.id, name: 'Gömme' },
    })
  ).json()) as { id: string; version: number; scene: SceneDocument };
  return design;
}
/** The number of cut holes (0 while the attribute is absent or the guest is excluded). */
const holes = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset.ceilingHoles ?? 0));
async function addSpot(page: Page) {
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  await page.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill('E2E Gömme Spot');
  return page.getByRole('dialog').locator('button').filter({ hasText: PRODUCT_NAME });
}

test.describe('recessed ceiling spot in the editor (CV2-04g S2), flag on', () => {
  test.beforeEach(() => test.skip(phase !== 'on', 'phase on'));

  test('place: the hole renders; save sends the capability header; reload keeps the hole', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const design = await newDesign(page, headers);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(() => holes(page)).toBe(0);
    const cards = await addSpot(page);
    await expect(cards.first()).toBeVisible();
    await cards.first().click();
    await expect.poll(() => holes(page), { timeout: 20_000 }).toBe(1);

    await page.keyboard.press('Escape');
    const put = page.waitForRequest(
      (r) => r.method() === 'PUT' && r.url().endsWith(`/designs/${design.id}`),
    );
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith(`/designs/${design.id}`),
    );
    await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
    expect((await put).headers()['x-scene-capabilities']).toBe(CAPABILITIES);
    const response = await saved;
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as { scene: SceneDocument; validation: { ok: boolean } };
    expect(body.validation.ok).toBe(true);
    expect(body.scene.items).toHaveLength(1);
    expect(body.scene.items[0]!.productId).toBe(PRODUCT_ID);
    expect(body.scene.items[0]!.position.y).toBeCloseTo(PINNED_Y, 3);
    expect(body.scene.lighting.fixtures?.[0]?.recess).toBeUndefined();

    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(() => holes(page), { timeout: 20_000 }).toBe(1);
  });

  test('drag: the hole is frozen with the preview ring; a drop onto a refused place is rejected with the ceiling notice', async ({
    page,
    isMobile,
  }) => {
    test.skip(
      isMobile,
      'a mouse drag is a desktop gesture; on touch the cue is the same ring colour',
    );
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const design = await newDesign(page, headers);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const cards = await addSpot(page);
    await cards.first().click();
    await expect.poll(() => holes(page), { timeout: 20_000 }).toBe(1);
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '3D üstten', exact: true }).click();
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.waitForTimeout(1500); // camera transition
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 30, cy, { steps: 6 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.ceilingDrag ?? null))
      .toBe('ok');
    // Frozen: the dragged spot's hole is closed for the whole drag and nothing rebuilds on moves.
    await expect.poll(() => holes(page)).toBe(0);
    await page.mouse.move(cx + 60, cy, { steps: 6 });
    expect(await holes(page)).toBe(0);
    // Out past the room edge: the clamp leaves the ring against the wall, which the ceiling rules refuse.
    await page.mouse.move(box.x + box.width - 2, cy, { steps: 20 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.ceilingDrag ?? null))
      .toBe('refused');
    await page.mouse.up();
    await expect(page.getByText(/tavan kenarından, duvardan/)).toBeVisible();
    // The drop was rejected: the spot is back at its last legal place, with its hole.
    await expect.poll(() => holes(page), { timeout: 20_000 }).toBe(1);
    const state = await page.request.get(`/api/v1/designs/${design.id}`, { headers });
    expect(state.ok()).toBe(true);
  });

  test('stale tab: a save without the capability header is refused with 409, with it the save passes', async ({
    page,
  }) => {
    const headers = await freshUser(page);
    const design = await newDesign(page, headers);
    const scene: SceneDocument = {
      ...design.scene,
      items: [
        {
          id: 'spot-1',
          productId: PRODUCT_ID,
          variantId: null,
          assetVersion: 1,
          position: { x: 2.5, y: PINNED_Y, z: 2 },
          rotationY: 0,
          anchor: 'CEILING',
          origin: 'MANUAL',
        },
      ],
    };
    const stale = await page.request.put(`/api/v1/designs/${design.id}`, {
      headers,
      data: { scene, baseVersion: design.version },
    });
    expect(stale.status()).toBe(409);
    expect(((await stale.json()) as { code?: string; message?: string }).code ?? '').toMatch(
      /SCENE_CAPABILITY_REQUIRED/,
    );
    const fresh = await page.request.put(`/api/v1/designs/${design.id}`, {
      headers: { ...headers, 'X-Scene-Capabilities': CAPABILITIES },
      data: { scene, baseVersion: design.version },
    });
    expect(fresh.ok()).toBe(true);
    // The stored scene needs the key too: a later save of an EMPTY scene by an undeclaring tab is refused as well.
    const version = ((await fresh.json()) as { version: number }).version;
    const emptied = await page.request.put(`/api/v1/designs/${design.id}`, {
      headers,
      data: { scene: { ...scene, items: [] }, baseVersion: version },
    });
    expect(emptied.status()).toBe(409);
  });
});

test.describe('recessed ceiling spot, flag off (CV2-04g S2)', () => {
  test.beforeEach(() => test.skip(phase !== 'off', 'phase off'));

  test('the product is hidden from the picker and the API, placement is refused, a saved spot renders flush', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const list = (await (
      await page.request.get('/api/v1/products?q=E2E%20G%C3%B6mme', { headers })
    ).json()) as { items: { id: string }[] };
    expect(Array.isArray(list.items)).toBe(true);
    expect(list.items.map((p) => p.id)).not.toContain(PRODUCT_ID);
    const fresh = await page.request.get(`/api/v1/products/batch?ids=${PRODUCT_ID}`, { headers });
    const placed = fresh.ok()
      ? ((await fresh.json()) as
          { id: string; available?: boolean }[] | { items?: { id: string; available?: boolean }[] })
      : [];
    const rows = Array.isArray(placed) ? placed : (placed.items ?? []);
    expect(rows.filter((p) => p.id === PRODUCT_ID && p.available !== false)).toHaveLength(0);
    const savedRows = (await (
      await page.request.get(`/api/v1/products/batch?ids=${PRODUCT_ID}&placement=saved`, {
        headers,
      })
    ).json()) as { id: string; resolvedRecessDepth?: number; recessEligible?: boolean }[];
    expect(savedRows.find((p) => p.id === PRODUCT_ID)).toMatchObject({
      resolvedRecessDepth: 0,
      recessEligible: false,
    });
    const detail = await page.request.get('/api/v1/products/cv204g-gomme-spot-100', { headers });
    expect(detail.status()).toBe(404);

    const design = await newDesign(page, headers);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const cards = await addSpot(page);
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(cards).toHaveCount(0);
    await page.keyboard.press('Escape');

    // A design that already holds the spot still opens (placement=saved), renders without a hole, and keeps the item flush.
    const scene: SceneDocument = {
      ...design.scene,
      items: [
        {
          id: 'spot-1',
          productId: PRODUCT_ID,
          variantId: null,
          assetVersion: 1,
          position: { x: 2.5, y: 2.7 - 0.068, z: 2 },
          rotationY: 0,
          anchor: 'CEILING',
          origin: 'MANUAL',
        },
      ],
    };
    const put = await page.request.put(`/api/v1/designs/${design.id}`, {
      headers,
      data: { scene, baseVersion: design.version },
    });
    expect(put.ok()).toBe(true);
    await page.goto(`/editor/${design.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect(page.locator('canvas').first()).toBeVisible();
    await page.waitForTimeout(3000);
    expect(await holes(page)).toBe(0);
  });
});
