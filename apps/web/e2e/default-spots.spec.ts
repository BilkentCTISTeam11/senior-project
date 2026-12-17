import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_SPOT_PRODUCT_ID, defaultSpotLayout } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { expectHalos, setLampGlowGate } from './lampGlowGate';
import { keepModuleEntries } from './moduleEntries';

/**
 * CV2-16c2 §4.4: default ceiling spots in rooms created from a template or the configurator. Runs only through the reviewed
 * runner `apps/api/test/run-default-spots.cjs` (scratch database with `e2e/fixtures/default-spot.sql`, API 3101, web 5274,
 * Redis DB 6). The fixture's GLB URLs are answered here from committed seed models; nothing is fetched from storage.
 * `CV216C2_PHASE=inactive` runs only the deactivated-product case (the runner sets the product INACTIVE first).
 */
const SPOT_NAME = 'Sıva Üstü İnce LED Spot Ø100';
const STOOL_ID = '0192f0a1-7c3e-7000-8000-00000016c2a1';
const SPOT_PRICE = 250;
const SLIM_200_ID = 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952';
const phase = process.env.CV216C2_PHASE ?? 'main';
const model = (name: string) =>
  fileURLToPath(new URL(`../../../seed/assets/models/${name}`, import.meta.url));

test.beforeEach(keepModuleEntries);
test.beforeEach(({ page }) => {
  test.skip(
    process.env.CV216C2_REVIEWED !== '1',
    'Run only with the reviewed runner (apps/api/test/run-default-spots.cjs)',
  );
  return page.route('**/cv216c2-assets/**', (route) =>
    route.fulfill({
      path: model(route.request().url().includes('spot') ? 'spot-recessed.glb' : 'nightstand.glb'),
      contentType: 'model/gltf-binary',
    }),
  );
});

/** Mean RGB of the canvas once two consecutive frames are identical (decoded in the page, as `lighting.spec.ts` does). */
async function stableBrightness(page: Page): Promise<number> {
  const canvas = page.locator('canvas').first();
  let previous = '';
  await expect
    .poll(
      async () => {
        const frame = (await canvas.screenshot()).toString('base64');
        const same = frame === previous;
        previous = frame;
        return same;
      },
      { intervals: [500], timeout: 30_000 },
    )
    .toBe(true);
  return page.evaluate(async (base64) => {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('brightness: image failed to load'));
      img.src = `data:image/png;base64,${base64}`;
    });
    const snapshot = document.createElement('canvas');
    snapshot.width = img.naturalWidth;
    snapshot.height = img.naturalHeight;
    const ctx = snapshot.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, snapshot.width, snapshot.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
    return sum / ((data.length / 4) * 3);
  }, previous);
}

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
async function freshUser(page: Page) {
  const email = `cv216c2-${stamp()}@test.local`;
  const response = await page.request.post('/api/v1/auth/register', {
    data: { name: 'E2E Spot Kullanıcısı', email, password: 'password123', privacyConsent: true },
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
const designIdOf = (page: Page) => new URL(page.url()).pathname.split('/').at(-1)!;
async function roomOf(page: Page, headers: Record<string, string>, designId: string) {
  const design = (await (
    await page.request.get(`/api/v1/designs/${designId}`, { headers })
  ).json()) as { roomId: string };
  const room = (await (
    await page.request.get(`/api/v1/rooms/${design.roomId}`, { headers })
  ).json()) as { document: RoomDocument };
  return room.document;
}
/** Closes an open panel first: on a phone the sheet's backdrop covers the save button. */
async function saveDesign(page: Page, designId: string) {
  await closePanel(page);
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith(`/designs/${designId}`),
  );
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  return (await response.json()) as {
    scene: SceneDocument;
    version: number;
    cost: { total: number };
    validation: { ok: boolean };
  };
}
async function closePanel(page: Page) {
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  if (await panel.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  }
}
async function openLighting(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  return page.getByRole('dialog', { name: 'Aydınlatma' });
}
const spotSwitches = (page: Page) =>
  page.getByRole('switch', { name: `${SPOT_NAME} ışığı aç/kapat` });
const warning = (page: Page) => page.getByTestId('low-light-warning');
const price = (value: number) => new Intl.NumberFormat('tr-TR').format(value);

async function fromTemplate(page: Page, place?: string) {
  await page.goto(`/rooms/new/templates${place ? `?place=${place}` : ''}`);
  const template = page
    .locator('main button')
    .filter({ has: page.locator('h2') })
    .first();
  await template.click();
  await page.getByLabel('Oda adı').fill('E2E Spot Şablon');
  await page.getByRole('button', { name: 'Şablonu kullan' }).click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);
  await expect(page.getByTestId('editor')).toBeVisible();
}

test.describe('default ceiling spots (CV2-16c2)', () => {
  test.beforeEach(() => test.skip(phase !== 'main', 'main phase'));

  test('template: N spots, lamp rows, cost; reload; switch; shortcut and undo; warning in day, night and DIM', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    await fromTemplate(page);
    const designId = designIdOf(page);
    const n = defaultSpotLayout(await roomOf(page, headers, designId)).points.length;
    expect(n).toBeGreaterThan(0);
    await expect(page.getByTestId('default-spots-notice')).toContainText(
      `${n} tavan spotu eklendi`,
    );
    await expect(page.getByTestId('running-total')).toContainText(price(n * SPOT_PRICE));
    const panel = await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(n);
    await expect(warning(page)).toHaveCount(0);
    await expect(page.getByTestId('low-light-dot')).toHaveCount(0);

    const first = await saveDesign(page, designId);
    expect(first.validation.ok).toBe(true);
    expect(first.cost.total).toBe(n * SPOT_PRICE);
    expect(first.scene.items.filter((i) => i.productId === DEFAULT_SPOT_PRODUCT_ID)).toHaveLength(
      n,
    );
    expect(first.scene.lighting.defaultSpotIds).toHaveLength(n);
    expect(first.scene.lighting.fixtures?.every((f) => f.colorTemp === 3000)).toBe(true);

    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(n);
    // Night: no daylight through the template's windows (owner O4), so only the lamps count from here on.
    await panel.getByRole('radio', { name: 'Gece' }).click();

    // Off: no light or glow (every spot row reads off), the warning appears, the cost is unchanged.
    await page.getByRole('switch', { name: 'Varsayılan spotları aç/kapat' }).click();
    await expect(
      page.getByRole('switch', { name: 'Varsayılan spotları aç/kapat' }),
    ).toHaveAttribute('aria-checked', 'false');
    for (const row of await spotSwitches(page).all())
      await expect(row).toHaveAttribute('aria-checked', 'false');
    await expect(warning(page)).toContainText('Aydınlatma yetersiz');
    await expect(page.getByTestId('running-total')).toContainText(price(n * SPOT_PRICE));
    const off = await saveDesign(page, designId);
    expect(off.scene.lighting.defaultSpotsOn).toBe(false);
    expect(off.cost.total).toBe(n * SPOT_PRICE);
    await openLighting(page);
    await page.getByRole('switch', { name: 'Varsayılan spotları aç/kapat' }).click();
    await expect(warning(page)).toHaveCount(0);

    // The shortcut removes them all: the warning is back (day and night); undo restores them.
    await page.getByRole('button', { name: 'Varsayılan spotları kaldır' }).click();
    await expect(spotSwitches(page)).toHaveCount(0);
    await expect(warning(page)).toContainText('Aydınlatma yetersiz');
    await panel.getByRole('radio', { name: 'Gece' }).click();
    await expect(warning(page)).toBeVisible();
    await closePanel(page);
    await page.getByRole('button', { name: 'Geri al', exact: true }).click();
    await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(n);
    await expect(warning(page)).toHaveCount(0);

    // Delete them all and save in the DIM preset: the warning shows there too (daylight never counts).
    await page.getByRole('button', { name: 'Varsayılan spotları kaldır' }).click();
    const empty = await saveDesign(page, designId);
    expect(empty.scene.items).toHaveLength(0);
    const dim = { ...empty.scene, lighting: { ...empty.scene.lighting, preset: 'DIM' } };
    const put = await page.request.put(`/api/v1/designs/${designId}`, {
      headers,
      data: { scene: dim, baseVersion: empty.version },
    });
    expect(put.ok()).toBe(true);
    await page.reload();
    await openLighting(page);
    await expect(warning(page)).toContainText('Aydınlatma yetersiz');
    await expect(page.getByTestId('low-light-dot').first()).toBeAttached();
  });

  test('owner O4: spots removed in a room with windows: enough daylight by day, the warning at night', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const headers = await freshUser(page);
    const window = (wallIndex: number) => ({
      wallIndex,
      type: 'WINDOW',
      width: 2,
      height: 1.5,
      sillHeight: 0.9,
      offset: 1,
    });
    const room = (await (
      await page.request.post('/api/v1/rooms/rect', {
        headers,
        data: {
          name: 'E2E Pencereli',
          width: 4,
          depth: 5,
          ceilingHeight: 2.7,
          openings: [window(0), window(2)],
        },
      })
    ).json()) as { id: string; document: RoomDocument };
    const design = (await (
      await page.request.post('/api/v1/designs', {
        headers,
        data: { roomId: room.id, name: 'Pencereli' },
      })
    ).json()) as {
      id: string;
    };
    await page.goto(`/editor/${design.id}?newRoom=1`);
    const panel = await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(defaultSpotLayout(room.document).points.length);
    await page.getByRole('button', { name: 'Varsayılan spotları kaldır' }).click();
    await expect(spotSwitches(page)).toHaveCount(0);
    // Day: 6 m² of glazing on 20 m² ≈ 300 lx of daylight, no warning.
    await expect(warning(page)).toHaveCount(0);
    await panel.getByRole('radio', { name: 'Gece' }).click();
    await expect(warning(page)).toContainText('Aydınlatma yetersiz (≈0 lx');
    await panel.getByRole('radio', { name: 'Gündüz' }).click();
    await expect(warning(page)).toHaveCount(0);
  });

  test('owner O5: a Ø200 renders brighter than a Ø100 at night; dimming every lamp brings the warning', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const headers = await freshUser(page);
    const room = (await (
      await page.request.post('/api/v1/rooms/rect', {
        headers,
        data: { name: 'E2E Parlaklık', width: 4, depth: 5, ceilingHeight: 2.7 },
      })
    ).json()) as { id: string; document: RoomDocument };
    const design = (await (
      await page.request.post('/api/v1/designs', {
        headers,
        data: { roomId: room.id, name: 'Parlaklık' },
      })
    ).json()) as {
      id: string;
      version: number;
      scene: SceneDocument;
    };
    let version = design.version;
    const night = { azimuth: 135, elevation: 35, intensity: 0.1, colorTemp: 6500, mode: 'MOON' };
    const withSpot = async (productId: string, height: number) => {
      const scene = {
        ...design.scene,
        items: [
          {
            id: 'one',
            productId,
            variantId: null,
            assetVersion: 1,
            position: { x: 2, y: 2.7 - height, z: 2.5 },
            rotationY: 0,
            anchor: 'CEILING',
            origin: 'MANUAL',
          },
        ],
        lighting: { ...design.scene.lighting, exterior: night },
      };
      const put = await page.request.put(`/api/v1/designs/${design.id}`, {
        headers,
        data: { scene, baseVersion: version },
      });
      expect(put.ok()).toBe(true);
      version = ((await put.json()) as { version: number }).version;
      await page.goto(`/editor/${design.id}`);
      await expect(page.getByTestId('editor')).toBeVisible();
      // S7-07d: lighting is shown only in the bake; the glow is compared with the test-only bake gate open (it also dims the rig, the
      // same for both spots, and removes the key shadow). Review 2: `setLampGlowGate` waits for the canvas root (BakeLightmapLayer
      // mounts with it and resets the flag) and fails if the flag is reset after the flip; the spot's halo then shows.
      await setLampGlowGate(page, true);
      await expectHalos(page);
      return stableBrightness(page);
    };
    const small = await withSpot(DEFAULT_SPOT_PRODUCT_ID, 0.035);
    const large = await withSpot(SLIM_200_ID, 0.045);
    // S1-03b: no lamp lights the live view any more; the larger downlight reads brighter through its wider glow halo (`haloDiameter`)
    // and its bigger glowing body, not through a light pool (the 2 % margin of the light-object era is not asserted). S7-07d: both read
    // with the bake gate open (before a bake neither glows).
    expect(large).toBeGreaterThan(small);

    // Dimming: the default spots of this room, at night, are enough; every lamp at 0 % is not.
    const other = (await (
      await page.request.post('/api/v1/rooms/rect', {
        headers,
        data: { name: 'E2E Kısık', width: 4, depth: 5, ceilingHeight: 2.7 },
      })
    ).json()) as { id: string };
    const dimDesign = (await (
      await page.request.post('/api/v1/designs', {
        headers,
        data: { roomId: other.id, name: 'Kısık' },
      })
    ).json()) as {
      id: string;
    };
    await page.goto(`/editor/${dimDesign.id}?newRoom=1`);
    const panel = await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(12);
    await panel.getByRole('radio', { name: 'Gece' }).click();
    await expect(warning(page)).toHaveCount(0);
    for (const slider of await page.getByRole('slider', { name: `${SPOT_NAME} parlaklığı` }).all())
      await slider.press('Home');
    await expect(warning(page)).toContainText('Aydınlatma yetersiz (≈0 lx');
  });

  test('quick rect and freeform rooms get spots', async ({ page }) => {
    test.setTimeout(90_000);
    await freshUser(page);
    await page.goto('/rooms/new/configurator');
    await page.getByLabel('Oda adı').fill('E2E Spot Hızlı');
    await page.getByLabel('Genişlik (cm)').fill('400');
    await page.getByLabel('Derinlik (cm)').fill('500');
    await page.getByRole('button', { name: 'Kaydet ve düzenleyiciyi aç' }).click();
    await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);
    await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(12);

    await page.goto('/rooms/new/configurator');
    await page.getByRole('tab', { name: 'Serbest çizim' }).click();
    await page.getByLabel('Oda adı').fill('E2E Spot Serbest');
    const grid = page.getByTestId('freeform-grid');
    for (const [x, y] of [
      [60, 60],
      [260, 60],
      [260, 220],
      [60, 220],
      [60, 60],
    ] as const)
      await grid.click({ position: { x, y } });
    await page.getByRole('button', { name: 'Kaydet ve düzenleyiciyi aç' }).click();
    await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);
    await openLighting(page);
    await expect.poll(() => spotSwitches(page).count()).toBeGreaterThan(0);
  });

  test('newRoom + place: the spots first, then the product; the catalogue and Plans page show 50', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const headers = await freshUser(page);
    await fromTemplate(page, STOOL_ID);
    const designId = designIdOf(page);
    const n = defaultSpotLayout(await roomOf(page, headers, designId)).points.length;
    await expect(page.getByTestId('running-total')).toContainText(price(n * SPOT_PRICE + 1000));
    const saved = await saveDesign(page, designId);
    expect(saved.scene.items).toHaveLength(n + 1);
    expect(
      saved.scene.items.slice(0, n).every((i) => i.productId === DEFAULT_SPOT_PRODUCT_ID),
    ).toBe(true);
    expect(saved.scene.items.at(-1)!.productId).toBe(STOOL_ID);
    expect(saved.scene.lighting.defaultSpotIds).toHaveLength(n);
    // Default spots are free: the catalogue counts only the placed product.
    await page
      .getByRole('button', { name: /Ürün ekle/ })
      .first()
      .click();
    await expect(page.getByText('1 / 50 ürün')).toBeVisible();
    await page.goto('/plans');
    await expect(page.getByText('Tasarım başına 50 ürün').first()).toBeVisible();
  });

  test('no spots: a capture room with ?newRoom=1, and a new design from My Rooms', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const headers = await freshUser(page);
    const room = (await (
      await page.request.post('/api/v1/rooms/rect', {
        headers,
        data: { name: 'E2E Tarama', width: 4, depth: 5, ceilingHeight: 2.7 },
      })
    ).json()) as { id: string };
    const design = (await (
      await page.request.post('/api/v1/designs', {
        headers,
        data: { roomId: room.id, name: 'Tarama' },
      })
    ).json()) as {
      id: string;
    };
    // The room reads as a capture room (the free plan cannot capture; the source is the only thing the guard reads).
    await page.route(`**/api/v1/rooms/${room.id}`, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { document: RoomDocument };
      await route.fulfill({
        response,
        json: { ...body, source: 'CAPTURE', document: { ...body.document, source: 'CAPTURE' } },
      });
    });
    await page.goto(`/editor/${design.id}?newRoom=1`);
    await expect(page).toHaveURL(new RegExp(`/editor/${design.id}$`));
    await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(0);
    await page.unroute(`**/api/v1/rooms/${room.id}`);

    // My Rooms → new design opens the editor without `newRoom`.
    const second = (await (
      await page.request.post('/api/v1/designs', {
        headers,
        data: { roomId: room.id, name: 'İkinci' },
      })
    ).json()) as {
      id: string;
    };
    await page.goto(`/editor/${second.id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await openLighting(page);
    await expect(spotSwitches(page)).toHaveCount(0);
    await expect(warning(page)).toContainText('Aydınlatma yetersiz');
  });
});

test('a deactivated default spot places nothing and shows no error', async ({ page }) => {
  test.skip(phase !== 'inactive', 'inactive phase (the runner deactivates the product first)');
  await freshUser(page);
  await fromTemplate(page);
  const panel = await openLighting(page);
  await panel.getByRole('radio', { name: 'Gece' }).click();
  await expect(spotSwitches(page)).toHaveCount(0);
  await expect(page.getByTestId('default-spots-notice')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(warning(page)).toContainText('Aydınlatma yetersiz');
});
