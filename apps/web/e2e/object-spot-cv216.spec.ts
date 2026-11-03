import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * CV2-16c1 §6.5: the imported Renoda Stüdyo spots in the editor (web 5274 → API 3101 on the runner's scratch database). Runs ONLY from
 * apps/worker/test/run-catalog-object.cjs (desktop and mobile projects). The spots' GLBs and renders are served from the fixture objects the
 * DB-check uploaded (CV216C_OBJECTS_DIR): the local dev bucket does not publish `catalog/*` (live R2 does), so the browser's requests for
 * `…/keyif-catalog/catalog/objects/…` are answered from those same content-addressed files.
 *
 *  - each spot is placed flush under the ceiling (y + height = ceiling height) and stays there after the editor loads it;
 *  - the Lighting panel lists one lamp row per spot; the master switch turns both off and on;
 *  - evening preset: the viewport is brighter with the spots on than off (the Glow 1/0 uniform itself is unit-tested in fixtureGlow.test.tsx);
 *  - the cost sheet lists each spot with its price and "Tahmini".
 */
const stateDir = process.env.CV216C_STATE_DIR ?? '';
const objectsDir = process.env.CV216C_OBJECTS_DIR ?? '';
const slugs = (process.env.CV216C_SPOT_SLUGS ?? '').split(',').filter(Boolean);
test.skip(!stateDir || !objectsDir || slugs.length !== 2, 'runs only from run-catalog-object.cjs');
const ROOM = { width: 4, depth: 3.6, ceilingHeight: 2.6 };
const MASTER = 'Tüm lambaları aç/kapat';

interface Spot {
  id: string;
  slug: string;
  name: string;
  price: number;
  height: number;
  priceIndicative: boolean;
}

async function luminance(page: Page, png: Buffer) {
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${base64}`)).blob(),
    );
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4)
      sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
    return sum / (data.length / 4);
  }, png.toString('base64'));
}
async function frames(page: Page, count = 6) {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const tick = (left: number) =>
          left === 0 ? resolve() : requestAnimationFrame(() => tick(left - 1));
        tick(n);
      }),
    count,
  );
}
/** The items of the scene the editor store holds (the store module the app itself loaded). */
async function storeItems(page: Page) {
  return page.evaluate(async () => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((name) => /\/src\/editor\/editor\.store\.ts(\?|$)/.test(name));
    const { useEditorStore } = await import(
      /* @vite-ignore */ loaded ?? '/src/editor/editor.store.ts'
    );
    return (useEditorStore.getState().scene?.items ?? []) as {
      id: string;
      productId: string;
      position: { x: number; y: number; z: number };
    }[];
  });
}

test('spots: placed flush, lamp rows, glow on/off in the evening, "Tahmini" in the cost', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const spots: Spot[] = [];
  for (const slug of slugs) {
    const r = await page.request.get(`/api/v1/products/${slug}`);
    expect(r.ok()).toBeTruthy();
    spots.push((await r.json()) as Spot);
  }
  expect(spots.every((s) => s.priceIndicative)).toBe(true);

  // The fixture objects, answered locally (see the header).
  const glbs: string[] = [];
  await page.route('**/keyif-catalog/catalog/objects/**', async (route) => {
    const file = basename(new URL(route.request().url()).pathname);
    if (!/^[a-f0-9]{64}\.(glb|webp)$/.test(file)) return route.fulfill({ status: 404, body: '' });
    if (file.endsWith('.glb')) glbs.push(file);
    await route.fulfill({
      status: 200,
      body: readFileSync(join(objectsDir, file)),
      contentType: file.endsWith('.glb') ? 'model/gltf-binary' : 'image/webp',
      headers: { 'access-control-allow-origin': '*' },
    });
  });

  const stamp = `${Date.now().toString(36)}-${info.project.name}`;
  const registered = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Spot test',
      email: `spot-${stamp}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registered.ok()).toBeTruthy();
  const { accessToken } = (await registered.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Spot odası', ...ROOM, openings: [] },
  });
  expect(room.ok(), await room.text()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const created = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Spot tasarımı' },
  });
  const { id: designId, version } = (await created.json()) as { id: string; version: number };
  const items = spots.map((s, i) => ({
    id: `spot${i}`,
    productId: s.id,
    variantId: null,
    assetVersion: 1,
    position: { x: 1.3 + i * 1.4, y: ROOM.ceilingHeight - s.height, z: 1.8 },
    rotationY: 0,
    anchor: 'CEILING',
    origin: 'MANUAL',
  }));
  const saved = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items,
        lighting: {
          preset: 'DAYLIGHT',
          fixtureItemId: null,
          exterior: { azimuth: 120, elevation: 30, intensity: 0.1, colorTemp: 6500, mode: 'MOON' },
        },
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();

  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  // Both spot models load (primary on desktop, mobile on a phone; either is one of the fixture GLBs).
  await expect.poll(() => new Set(glbs).size, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
  await frames(page);
  await page.waitForTimeout(1500);

  // Flush under the ceiling after the editor loaded and pinned them.
  const placed = await storeItems(page);
  for (const s of spots) {
    const item = placed.find((i) => i.productId === s.id)!;
    expect(item, s.slug).toBeDefined();
    expect(item.position.y + s.height).toBeCloseTo(ROOM.ceilingHeight, 3);
  }
  const on = await page.screenshot({ path: join(stateDir, `spots-on-${info.project.name}.png`) });
  const lumOn = await luminance(page, on);

  // One lamp row per spot; the master switch turns them off.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  await expect(panel.getByRole('switch', { name: /ışığı aç\/kapat$/ })).toHaveCount(2);
  const master = panel.getByRole('button', { name: MASTER });
  await expect(master).toHaveAttribute('aria-pressed', 'true');
  await master.click();
  await expect(master).toHaveAttribute('aria-pressed', 'false');
  await panel.getByRole('button', { name: 'Vazgeç' }).last().click();
  await frames(page);
  await page.waitForTimeout(800);
  const off = await page.screenshot({ path: join(stateDir, `spots-off-${info.project.name}.png`) });
  const lumOff = await luminance(page, off);
  console.log(
    `spots luminance on/off ${lumOn.toFixed(2)} / ${lumOff.toFixed(2)} (${info.project.name})`,
  );
  expect(lumOff).toBeLessThan(lumOn);

  // The cost: each spot with its price and "Tahmini".
  await page.getByTestId('running-total').click();
  const cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  for (const s of spots) {
    const line = cost.getByTestId('cost-line').filter({ hasText: s.name });
    await expect(line).toHaveCount(1);
    await expect(line.getByTestId('price-indicative')).toBeVisible();
    await expect(line).toContainText(String(s.price).replace(/\B(?=(\d{3})+(?!\d))/g, '.'));
  }
  await page.screenshot({ path: join(stateDir, `spots-cost-${info.project.name}.png`) });

  await page.request.delete(`/api/v1/designs/${designId}`, { headers });
  await page.request.delete(`/api/v1/rooms/${roomId}`, { headers });
});
