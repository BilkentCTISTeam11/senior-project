import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * S1-01 saved cameras (ClickUp v1-7 done criterion): save → change products and lights → restore → two screenshots overlay
 * exactly. No database or real API: every /api/v1 call is answered here (the chairs render as bounding-box proxies). The camera
 * pose is read through the dev probe `window.__keyifInspect.probe()`. Run with
 * `pnpm exec playwright test -c playwright.saved-cameras.config.ts`; SAVED_CAMERA_SHOTS=<dir> writes the frames.
 */
const shots = process.env.SAVED_CAMERA_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'cam-user', email: 'cam@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'cam-user', email: 'cam@test.local', name: 'Camera Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line,
    captureEnabled: false, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false,
  },
  consents: [],
};
const document = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: 2.7, openings: [], capturedObjects: [],
  raisedAreas: [], ceilingAreas: [], floorPolygon: [[0, 0], [5.2, 0], [5.2, 4.1], [0, 4.1]],
};
const chairProduct = {
  kind: 'OBJECT', id: 'p-chair', slug: 'chair', name: 'Sandalye', price: 100, currency: 'TRY', width: 0.5, depth: 0.5, height: 0.9,
  anchorType: 'FLOOR', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [], asset: null, assetVersions: [],
};
const chair = (id: string, x: number, z: number) => ({
  id, productId: 'p-chair', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const scene = {
  schemaVersion: 1, roomId: 'r1', items: [chair('c0', 2.2, 2), chair('c1', 3.4, 2.6)], floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};
const design = {
  id: 'd1', roomId: 'r1', name: 'Salon', version: 1, itemCount: 2, thumbnailUrl: null, scene, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', validation: { ok: true, issues: [], clearances: [] },
  cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
  features: { customFurniture: false, modular: false, savedCameras: true },
};
const room = { id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 21.3, ceilingHeight: 2.7, designCount: 1, document, updatedAt: '2026-01-01T00:00:00.000Z' };

async function mockApi(page: Page) {
  let savedVersion = design.version;
  let savedScene = design.scene;
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    // Answer design autosaves with 200 so a 503 save-error banner never pops up over the top-centre canvas drag.
    if (route.request().method() === 'PUT' && path === '/designs/d1') {
      const body = route.request().postDataJSON() as { scene?: typeof scene; name?: string } | null;
      savedVersion += 1;
      if (body?.scene) savedScene = body.scene;
      return json({ ...design, version: savedVersion, name: body?.name ?? design.name, scene: savedScene, updatedAt: new Date().toISOString() });
    }
    if (route.request().method() !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1') return json({ ...design, version: savedVersion, scene: savedScene });
    if (path === '/rooms/r1') return json(room);
    if (path === '/products/batch') return json([chairProduct]);
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
}

interface Probe {
  position: number[];
  target: number[];
  fov: number;
}
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __keyifInspect: { probe: () => unknown } }).__keyifInspect.probe() as Probe | null);

/** The editor store through the dev server's module graph (the pattern of the other editor specs). */
async function inStore<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('store', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

async function open(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await mockApi(page);
  // The shared dev box drops module loads now and then (net::ERR_NETWORK_CHANGED when other stacks change interfaces): reload.
  for (let attempt = 0; ; attempt++) {
    await page.goto('/editor/d1');
    const shown = await page.locator('canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (shown) break;
    if (attempt === 2) throw new Error('the editor canvas did not appear after three loads');
  }
  await expect.poll(() => probe(page), { timeout: 30_000 }).not.toBeNull();
  await expect.poll(() => inStore<number, void>(page, 'return store.getState().scene?.items.length ?? 0'), { timeout: 30_000 }).toBe(2);
  await settle(page);
}

/** Waits until the camera has not moved for a while (flight landed, damping done), then lets the wall fade finish. */
async function settle(page: Page) {
  let last = JSON.stringify(await probe(page));
  let still = 0;
  for (let i = 0; i < 80 && still < 4; i++) {
    await page.waitForTimeout(150);
    const now = JSON.stringify(await probe(page));
    still = now === last ? still + 1 : 0;
    last = now;
  }
  expect(still).toBeGreaterThanOrEqual(4);
  await page.waitForTimeout(800);
}

const cameraMenu = (page: Page) => page.getByRole('button', { name: 'Kamera', exact: true });

async function saveCamera(page: Page, name: string) {
  await cameraMenu(page).click();
  await page.getByRole('menuitem', { name: 'Bu görünümü kaydet' }).click();
  const field = page.getByRole('textbox', { name: 'Kamera adı' });
  await field.fill(name);
  await field.press('Enter');
  await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
}

async function restoreCamera(page: Page, name: string) {
  await cameraMenu(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await settle(page);
}

/** Orbits the camera away with a mouse drag high on the canvas (the wall and ceiling, no furniture). */
async function moveCameraAway(page: Page) {
  const box = (await page.locator('canvas').first().boundingBox())!;
  const before = await probe(page);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.25, { steps: 15 });
  await page.mouse.up();
  await settle(page);
  expect(await probe(page)).not.toEqual(before);
}

/** The canvas pixels only: the editor chrome over it (toasts, undo/redo state) is hidden for the shot (S1-02 makes this a mode). */
async function frame(page: Page, label: string): Promise<Buffer> {
  const style = await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  const png = await page.locator('canvas').first().screenshot({ animations: 'disabled' });
  await style.evaluate((el) => el.remove());
  if (shots) writeFileSync(join(shots, `${test.info().project.name}-${label}.png`), png);
  return png;
}

test.describe('saved cameras', () => {
  test('restore lands on the exact pose after products and lights change, and the frames overlay pixel for pixel', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'the pixel pair is taken at the fixed desktop size');
    await open(page);
    await saveCamera(page, 'H1');
    const saved = await inStore<{ position: number[]; target: number[]; fov: number }, void>(page, 'return store.getState().scene.cameras[0]');

    // A: restored, original scene.
    await moveCameraAway(page);
    await restoreCamera(page, 'H1');
    const poseA = (await probe(page))!;
    expect(poseA.position).toEqual(saved.position.map((v) => expect.closeTo(v, 9)));
    expect(poseA.target).toEqual(saved.target.map((v) => expect.closeTo(v, 9)));
    expect(poseA.fov).toBe(saved.fov);
    const a = await frame(page, 'A-original');

    // Products and lights change, the camera moves, restore: the same pose.
    await inStore(page, `const s = store.getState(); s.commit((sc) => ({ ...sc, items: sc.items.map((i) => (i.id === 'c1' ? { ...i, position: { ...i.position, x: 1.2 } } : i)) }));`);
    await inStore(page, `store.getState().setExteriorLight({ azimuth: 200, elevation: 20, intensity: 0.4, mode: 'MOON' });`);
    await moveCameraAway(page);
    await restoreCamera(page, 'H1');
    expect((await probe(page))!).toEqual(poseA);
    const changed = await frame(page, 'B-changed');
    expect(changed.equals(a)).toBe(false); // the change is visible from the same camera

    // Undo both changes (the camera survives undo, spec D2), switch to another view, restore across modes: pixel-identical to A.
    await inStore(page, 'store.getState().undo(); store.getState().undo();');
    expect(await inStore<number, void>(page, 'return store.getState().scene.cameras?.length ?? 0')).toBe(1);
    await inStore(page, `store.getState().setCameraMode('DOLLHOUSE');`);
    await settle(page);
    await restoreCamera(page, 'H1');
    expect((await probe(page))!).toEqual(poseA);
    const c = await frame(page, 'C-undone');
    expect(c.equals(a)).toBe(true);
  });

  test('the phone menu saves and restores a camera', async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile', 'phone layout');
    await open(page);
    await saveCamera(page, 'Gece');
    const saved = await inStore<{ position: number[] }, void>(page, 'return store.getState().scene.cameras[0]');
    await inStore(page, `store.getState().requestCamera('zoomIn');`);
    await settle(page);
    await restoreCamera(page, 'Gece');
    expect((await probe(page))!.position).toEqual(saved.position.map((v) => expect.closeTo(v, 9)));
    // The menu stays inside the screen.
    await cameraMenu(page).click();
    const menu = page.getByRole('menu');
    const box = (await menu.boundingBox())!;
    const width = page.viewportSize()!.width;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  });
});
