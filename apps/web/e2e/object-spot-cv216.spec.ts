import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { haloCount, setLampGlowGate } from './lampGlowGate';
import { keepModuleEntries } from './moduleEntries';

/**
 * CV2-16c1 §6.5: the imported Renoda Stüdyo spots in the editor (web 5274 → API 3101 on the runner's scratch database). Runs ONLY from
 * apps/worker/test/run-catalog-object.cjs (desktop and mobile projects). The spots' GLBs and renders are served from the fixture objects the
 * DB-check uploaded (CV216C_OBJECTS_DIR): the local dev bucket does not publish `catalog/*` (live R2 does), so the browser's requests for
 * `…/keyif-catalog/catalog/objects/…` are answered from those same content-addressed files.
 *
 *  - each spot is placed flush under the ceiling (y + height = ceiling height) and stays there after the editor loads it;
 *  - the Lighting panel lists one lamp row per spot; the master switch turns both off and on;
 *  - evening preset: the viewport is brighter with the spots on than off (S1-03b: glow and halo only; the Glow 1/0 uniform itself is
 *    unit-tested in fixtureGlow.test.tsx). S7-07d: lighting shows only in a bake, so the spots draw no halo before one and the on/off
 *    comparison runs after the test-only lamp-glow gate flip (`lampGlowGate.ts`; it also dims the live rig, so both shots share it);
 *  - the cost sheet lists each spot with its price and "Tahmini";
 *  - rev 4/5 size family: the editor catalogue shows the slim family as one card; picking its Ø150 swatch places Ø150 flush; the Seçenek
 *    sheet swaps it to Ø80 in place (same item, re-pinned to the new height) and the cost follows the new price.
 *
 * Timing: the file-level timeout (360 s, this file only) absorbs a machine shared with other suites. Every step's duration is written to
 * `durations-<project>-<n>.json` in CV216C_STATE_DIR and collected into the runner's evidence; a single step above 120 s is not "slow CI",
 * it is a finding to investigate (on an idle machine every step takes a few seconds).
 */
const stateDir = process.env.CV216C_STATE_DIR ?? '';
const objectsDir = process.env.CV216C_OBJECTS_DIR ?? '';
const slugs = (process.env.CV216C_SPOT_SLUGS ?? '').split(',').filter(Boolean);
/** Rev 4/5: label → slug of the slim family's members (`Ø80 mm`, …, `Ø200 mm`). */
const slimSlugs = JSON.parse(process.env.CV216C_SLIM_SLUGS ?? '{}') as Record<string, string>;
// The scratch runner shares the machine with other suites: the file-level timeout also covers fixture setup (the page), and screenshots
// get their own longer wait (fonts) below.
test.describe.configure({ timeout: 360_000 });
test.skip(
  !stateDir || !objectsDir || slugs.length !== 2 || !slimSlugs['Ø150 mm'],
  'runs only from run-catalog-object.cjs',
);
test.beforeEach(keepModuleEntries);
const ROOM = { width: 4, depth: 3.6, ceilingHeight: 2.6 };
/** Per-step durations of one test, written to the state directory for the runner's evidence. */
function stepTimer(info: TestInfo, label: string) {
  const steps: { step: string; ms: number }[] = [];
  let last = Date.now();
  return {
    mark(step: string) {
      const now = Date.now();
      steps.push({ step, ms: now - last });
      last = now;
    },
    write() {
      writeFileSync(
        join(stateDir, `durations-${info.project.name}-${label}.json`),
        JSON.stringify({ test: info.title, project: info.project.name, steps }),
      );
    },
  };
}
const MASTER = 'Tüm lambaları aç/kapat';

interface Spot {
  id: string;
  slug: string;
  name: string;
  price: number;
  height: number;
  priceIndicative: boolean;
}

/** The fixture objects, answered locally (see the header); returns the GLB files the page asked for. */
async function serveObjects(page: Page) {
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
  return glbs;
}
/** A fresh account, an empty rectangular room and its design; the page is logged in. */
async function freshDesign(page: Page, label: string, scene: (roomId: string) => object | null) {
  const stamp = `${Date.now().toString(36)}-${label}`;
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
  const body = scene(roomId);
  if (body) {
    const saved = await page.request.put(`/api/v1/designs/${designId}`, {
      headers,
      data: { baseVersion: version, scene: body },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
  }
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { designId, roomId, headers };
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
  test.setTimeout(360_000);
  const timer = stepTimer(info, 'lamps');
  const spots: Spot[] = [];
  for (const slug of slugs) {
    const r = await page.request.get(`/api/v1/products/${slug}`);
    expect(r.ok()).toBeTruthy();
    spots.push((await r.json()) as Spot);
  }
  expect(spots.every((s) => s.priceIndicative)).toBe(true);

  const glbs = await serveObjects(page);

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
  timer.mark('setup');
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  timer.mark('editor');
  // Both spot models load (primary on desktop, mobile on a phone; either is one of the fixture GLBs).
  await expect.poll(() => new Set(glbs).size, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
  await frames(page);
  await page.waitForTimeout(1500);

  // Flush under the ceiling after the editor loaded and pinned them.
  timer.mark('models');
  const placed = await storeItems(page);
  for (const s of spots) {
    const item = placed.find((i) => i.productId === s.id)!;
    expect(item, s.slug).toBeDefined();
    expect(item.position.y + s.height).toBeCloseTo(ROOM.ceilingHeight, 3);
  }
  // S7-07d: before a bake the switched-on spots are plain (no halo); the glow comparison below runs with the gate open (the flip also
  // dims the live rig, so the on and off shots are taken in the same gate state).
  expect(await haloCount(page)).toBe(0);
  await setLampGlowGate(page, true);
  await expect.poll(() => haloCount(page), { timeout: 10_000 }).toBeGreaterThan(0);
  await frames(page);
  const on = await page.screenshot({
    path: join(stateDir, `spots-on-${info.project.name}.png`),
    timeout: 90_000,
  });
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
  await expect(page.getByRole('dialog')).toHaveCount(0);
  timer.mark('lamps-off');
  // State wait (no fixed sleep): the viewport darkens once the switched-off spots are rendered (S1-03b: their glow and halo go; the
  // live view has no lamp light any more).
  await expect
    .poll(async () => luminance(page, await page.screenshot({ timeout: 90_000 })), {
      timeout: 60_000,
    })
    .toBeLessThan(lumOn);
  timer.mark('darkened');
  const off = await page.screenshot({
    path: join(stateDir, `spots-off-${info.project.name}.png`),
    timeout: 90_000,
  });
  const lumOff = await luminance(page, off);
  console.log(
    `spots luminance on/off ${lumOn.toFixed(2)} / ${lumOff.toFixed(2)} (${info.project.name})`,
  );
  expect(lumOff).toBeLessThan(lumOn);
  timer.mark('luminance');

  // The cost: each spot with its price and "Tahmini".
  await page.getByTestId('running-total').click();
  const cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  for (const s of spots) {
    const line = cost.getByTestId('cost-line').filter({ hasText: s.name });
    await expect(line).toHaveCount(1);
    await expect(line.getByTestId('price-indicative')).toBeVisible();
    await expect(line).toContainText(String(s.price).replace(/\B(?=(\d{3})+(?!\d))/g, '.'));
  }
  await page.screenshot({
    path: join(stateDir, `spots-cost-${info.project.name}.png`),
    timeout: 90_000,
  });

  timer.mark('cost');
  timer.write();
  await page.request.delete(`/api/v1/designs/${designId}`, { headers });
  await page.request.delete(`/api/v1/rooms/${roomId}`, { headers });
});

test('size family: pick Ø150 on the slim card, place it flush, swap to Ø80 in place (re-pinned, cost follows)', async ({
  page,
}, info) => {
  test.setTimeout(360_000);
  const timer = stepTimer(info, 'swap');
  const ø150 = slimSlugs['Ø150 mm']!;
  const ø80 = slimSlugs['Ø80 mm']!;
  expect(ø150 && ø80).toBeTruthy();
  const product = async (slug: string) =>
    (await (await page.request.get(`/api/v1/products/${slug}`)).json()) as Spot;
  const [big, small] = [await product(ø150), await product(ø80)];
  expect([big.price, small.price, big.height, small.height]).toEqual([550, 200, 0.04, 0.03]);
  await serveObjects(page);
  const { designId, roomId, headers } = await freshDesign(
    page,
    `swap-${info.project.name}`,
    () => null,
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  timer.mark('setup+editor');
  // The editor catalogue shows the slim family once; its Ø150 swatch adds that member.
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('LED Spot');
  await expect(dialog.getByTestId(`catalog-swatch-${ø150}`)).toBeVisible();
  await dialog.getByTestId(`catalog-swatch-${ø150}`).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const saved = async () => {
    await page
      .getByRole('button', { name: 'Kaydet' })
      .click()
      .catch(() => undefined);
    await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
    const r = await page.request.get(`/api/v1/designs/${designId}`, { headers });
    return (
      (await r.json()) as {
        scene: {
          items: { id: string; productId: string; anchor: string; position: { y: number } }[];
        };
      }
    ).scene.items;
  };
  let items = await saved();
  expect(items).toHaveLength(1);
  expect(items[0]!.productId).toBe(big.id);
  expect(items[0]!.anchor).toBe('CEILING');
  expect(items[0]!.position.y + big.height).toBeCloseTo(ROOM.ceilingHeight, 3);
  const itemId = items[0]!.id;
  await page.screenshot({
    path: join(stateDir, `swap-150-${info.project.name}.png`),
    timeout: 90_000,
  });

  timer.mark('pick-150');
  // Swap to Ø80 in place: the same item, re-pinned flush to the new height.
  await page.getByRole('button', { name: 'Seçenek', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Seçenek' });
  await expect(sheet.getByRole('radio', { name: 'Ø150 mm', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await sheet.getByRole('radio', { name: 'Ø80 mm', exact: true }).click();
  if (info.project.name !== 'mobile') {
    await expect(sheet.getByRole('radio', { name: 'Ø80 mm', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await sheet.getByRole('button', { name: 'Vazgeç' }).click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  items = await saved();
  expect(items).toHaveLength(1);
  expect(items[0]!.id).toBe(itemId);
  expect(items[0]!.productId).toBe(small.id);
  expect(items[0]!.position.y + small.height).toBeCloseTo(ROOM.ceilingHeight, 3);

  timer.mark('swap-80');
  // The cost follows the new member's price ("Tahmini").
  await page.getByTestId('running-total').click();
  const cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  const line = cost.getByTestId('cost-line').filter({ hasText: 'Ø80' });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText('200');
  await expect(line.getByTestId('price-indicative')).toBeVisible();
  await expect(cost.getByTestId('cost-line').filter({ hasText: 'Ø150' })).toHaveCount(0);
  await page.screenshot({
    path: join(stateDir, `swap-80-${info.project.name}.png`),
    timeout: 90_000,
  });
  timer.mark('cost');
  timer.write();
  await page.request.delete(`/api/v1/designs/${designId}`, { headers });
  await page.request.delete(`/api/v1/rooms/${roomId}`, { headers });
});
