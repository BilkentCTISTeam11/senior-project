import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3 } from 'three';
import { cameraFromSaved } from '../src/editor/three/lensMath';

/**
 * v1-7a: focal length, camera height and vertical correction in the real editor canvas, in a saved camera and in Render. No database or real
 * API (the mocked-API pattern of saved-cameras.spec.ts). The straight verticals are measured on the pixels of a door jamb.
 * CAMERA_LENS_SHOTS=<dir> writes the pictures.
 */
const shots = process.env.CAMERA_LENS_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'lens-user', email: 'lens@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'lens-user', email: 'lens@test.local', name: 'Lens Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line,
    captureEnabled: false, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false,
  },
  consents: [],
};
/** The door on the back wall (z = 0): its left jamb is the measured edge. */
const DOOR = { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' };
/** Behind the camera's right shoulder: daylight for the traced picture. */
const WINDOW = { id: 'window', wallIndex: 1, type: 'WINDOW', width: 2, height: 1.5, sillHeight: 0.8, offset: 1.2, swing: 'NONE' };
const document = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: 2.7, openings: [DOOR, WINDOW], capturedObjects: [],
  raisedAreas: [], ceilingAreas: [], floorPolygon: [[0, 0], [5.2, 0], [5.2, 4.1], [0, 4.1]],
};
/** Inside the room, about 15 degrees down: verticals converge. */
const START = { id: 'start', name: 'Eğik bakış', mode: 'ORBIT' as const, position: [2.6, 1.7, 3.6] as [number, number, number], target: [1.5, 0.7, 0] as [number, number, number], fov: 50 };
const scene = {
  schemaVersion: 1, roomId: 'r1', items: [], floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null }, cameras: [START],
};
const design = {
  id: 'd1', roomId: 'r1', name: 'Salon', version: 1, itemCount: 0, thumbnailUrl: null, scene, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', validation: { ok: true, issues: [], clearances: [] },
  cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
  features: { customFurniture: false, modular: false, savedCameras: true },
};
const room = { id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 21.3, ceilingHeight: 2.7, designCount: 1, document, updatedAt: '2026-01-01T00:00:00.000Z' };

interface StoredCamera {
  id: string; name: string; mode: 'ORBIT'; position: [number, number, number]; target: [number, number, number]; fov: number; aspect?: number; verticalShift?: number;
}

/** Answers the API; saves are kept (also across a reload) and the capability header of the last one is returned by `header()`. */
async function mockApi(page: Page) {
  let version = 1;
  let stored: Record<string, unknown> = scene;
  let header = '';
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (route.request().method() === 'PUT' && path === '/designs/d1') {
      const body = route.request().postDataJSON() as { scene?: Record<string, unknown> } | null;
      header = route.request().headers()['x-scene-capabilities'] ?? '';
      version += 1;
      if (body?.scene) stored = body.scene;
      return json({ ...design, version, scene: stored });
    }
    if (route.request().method() !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1') return json({ ...design, version, scene: stored });
    if (path === '/rooms/r1') return json(room);
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return { header: () => header, cameras: () => (stored.cameras ?? []) as StoredCamera[] };
}

interface Probe {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  canvas: { width: number; height: number };
  verticalShift: number | null;
}
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __keyifInspect: { probe: () => unknown } }).__keyifInspect.probe() as Probe | null);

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

async function load(page: Page) {
  // The shared dev box drops module loads now and then (net::ERR_NETWORK_CHANGED): reload.
  for (let attempt = 0; ; attempt++) {
    await page.goto('/editor/d1');
    const shown = await page.locator('canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (shown) break;
    if (attempt === 2) throw new Error('the editor canvas did not appear after three loads');
  }
  await expect.poll(() => probe(page), { timeout: 30_000 }).not.toBeNull();
  await settle(page);
}
async function open(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const api = await mockApi(page);
  await load(page);
  return api;
}

/** Waits until the camera has not moved for a while, then lets the wall fade finish. */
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

const menuButton = (page: Page) => page.getByRole('button', { name: 'Kamera', exact: true });
async function restoreCamera(page: Page, name: string) {
  await menuButton(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await settle(page);
}
async function openLens(page: Page) {
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Lens ayarları' }).click();
  const panel = page.getByTestId('camera-lens-sheet');
  await expect(panel).toBeVisible();
  return panel;
}
const shot = async (page: Page, label: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${test.info().project.name}-${label}.png`), animations: 'disabled' });
};

/** The canvas pixels only. */
async function frame(page: Page, label: string): Promise<Buffer> {
  const style = await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  const png = await page.locator('canvas').first().screenshot({ animations: 'disabled' });
  await style.evaluate((el) => el.remove());
  if (shots) writeFileSync(join(shots, `${test.info().project.name}-frame-${label}.png`), png);
  return png;
}

/** Where the left door jamb is in the picture: the strongest vertical-ish edge near its projected line, one x per row, in pixels. */
async function jamb(page: Page, png: Buffer, camera: StoredCamera): Promise<number[]> {
  const size = await page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = Object.assign(window.document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    (window as unknown as { __picture: ImageData }).__picture = context.getImageData(0, 0, image.width, image.height);
    return { width: image.width, height: image.height };
  }, png.toString('base64'));
  const lens = cameraFromSaved({ ...camera, aspect: size.width / size.height });
  const at = (y: number) => {
    const p = new Vector3(DOOR.offset, y, 0).project(lens);
    return { x: ((p.x + 1) / 2) * size.width, y: ((1 - p.y) / 2) * size.height };
  };
  const rows = Array.from({ length: 25 }, (_, i) => at(0.25 + (i / 24) * 1.6)).filter((p) => p.y > 4 && p.y < size.height - 4 && p.x > 30 && p.x < size.width - 30);
  expect(rows.length).toBeGreaterThan(12);
  return page.evaluate((points) => {
    const { data, width } = (window as unknown as { __picture: ImageData }).__picture;
    const luma = (x: number, y: number) => {
      let sum = 0;
      for (const dy of [-1, 0, 1]) {
        const i = ((y + dy) * width + x) * 4;
        sum += data[i]! * 0.3 + data[i + 1]! * 0.6 + data[i + 2]! * 0.1;
      }
      return sum / 3;
    };
    const edge = (x: number, y: number) => Math.abs(luma(x + 1, y) - luma(x - 1, y));
    const strongest = (centre: number, y: number, reach: number) => {
      let best = Math.round(centre);
      for (let x = Math.round(centre) - reach; x <= Math.round(centre) + reach; x++) if (edge(x, y) > edge(best, y)) best = x;
      let sum = 0;
      let weight = 0;
      for (let x = best - 2; x <= best + 2; x++) {
        sum += edge(x, y) * x;
        weight += edge(x, y);
      }
      return sum / weight;
    };
    // The middle row finds which edge of the frame is the strongest; the others look close to the same edge, along the projected line.
    const middle = points[Math.floor(points.length / 2)]!;
    const offset = strongest(middle.x, Math.round(middle.y), 20) - middle.x;
    return points.map((p) => strongest(p.x + offset, Math.round(p.y), 5));
  }, rows);
}
const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
/** How far the edge leans over its length, in pixels: the mean of its top third against its bottom third (one row carries pixel noise). */
const lean = (xs: number[]) => {
  const third = Math.floor(xs.length / 3);
  const mean = (part: number[]) => part.reduce((sum, x) => sum + x, 0) / part.length;
  return Math.abs(mean(xs.slice(0, third)) - mean(xs.slice(-third)));
};
const expectStraight = (xs: number[]) => {
  expect(spread(xs)).toBeLessThan(1);
  expect(lean(xs)).toBeLessThan(0.5);
};

/** 28 mm, 1.40 m and correction on, through the panel. */
async function setLens(page: Page) {
  const panel = await openLens(page);
  await panel.getByRole('button', { name: '28 mm' }).click();
  await panel.getByRole('slider', { name: 'Kamera yüksekliği' }).fill('1.4');
  await panel.getByRole('switch', { name: 'Düşey düzeltme' }).click();
  await settle(page);
  return panel;
}

test('lens, height and correction: straight verticals, saved, restored to the same pixels and after a reload', async ({ page }) => {
  const api = await open(page);
  await restoreCamera(page, START.name);
  const tilted = await jamb(page, await frame(page, '1-tilted'), START);
  expect(spread(tilted)).toBeGreaterThan(5); // the control: this measure sees converging verticals

  const panel = await setLens(page);
  await expect(panel.getByText('Odak uzaklığı · 28 mm')).toBeVisible();
  await expect(panel.getByText('Kamera yüksekliği · 1,40 m')).toBeVisible();
  await expect(panel.getByRole('switch', { name: 'Düşey düzeltme' })).toHaveAttribute('aria-checked', 'true');
  await expect(panel.getByRole('slider', { name: 'Dikey kaydırma' })).toBeVisible();
  await shot(page, 'panel-corrected');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  const pose = (await probe(page))!;
  expect(Math.abs(pose.position[1] - 1.4)).toBeLessThan(1e-9);
  expect(Math.abs(pose.target[1] - pose.position[1])).toBeLessThan(1e-9);
  expect(pose.verticalShift).toBeGreaterThan(0.05);
  const live: StoredCamera = { ...START, position: pose.position, target: pose.target, fov: pose.fov, verticalShift: pose.verticalShift! };
  const corrected = await frame(page, '2-corrected');
  expectStraight(await jamb(page, corrected, live));

  // Save, look away with a drag that also goes up (still level), restore: the same picture byte for byte.
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Bu görünümü kaydet' }).click();
  const field = page.getByRole('textbox', { name: 'Kamera adı' });
  await field.fill('Sunum');
  await field.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Sunum', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await restoreCamera(page, 'Sunum');
  const before = await frame(page, '3-saved');
  const restPose = await probe(page);

  const box = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.45, { steps: 12 });
  await page.mouse.up();
  await settle(page);
  const turned = (await probe(page))!;
  expect(turned.position).not.toEqual(restPose!.position);
  expect(Math.abs(turned.target[1] - turned.position[1])).toBeLessThan(1e-9);
  expect(turned.verticalShift).toBe(restPose!.verticalShift);

  await restoreCamera(page, 'Sunum');
  expect(await probe(page)).toEqual(restPose);
  expect((await frame(page, '4-restored')).equals(before)).toBe(true);

  // The save carried the shift and declared the capability; the stored entry alone gives the picture back after a reload.
  await expect.poll(() => api.cameras().find((c) => c.name === 'Sunum')?.verticalShift, { timeout: 20_000 }).toBe(pose.verticalShift);
  expect(api.header().split(',')).toContain('saved-cameras-v2');
  await load(page);
  await restoreCamera(page, 'Sunum');
  expect(await probe(page)).toEqual(restPose);
  expectStraight(await jamb(page, await frame(page, '5-reloaded'), api.cameras().find((c) => c.name === 'Sunum')!));
});

test('default view, correction on, height 1.40 m: the room stays in the picture, and down and back gives the same view', async ({ page }) => {
  await open(page);
  const aim = (await probe(page))!.target;
  const panel = await openLens(page);
  await panel.getByRole('switch', { name: 'Düşey düzeltme' }).click();
  await settle(page);
  const high = (await probe(page))!;
  expect(high.verticalShift).toBeGreaterThan(0.4);
  await frame(page, 'default-corrected');
  const height = panel.getByRole('slider', { name: 'Kamera yüksekliği' });
  await height.fill('1.4');
  await settle(page);
  const low = (await probe(page))!;
  expect(low.position[1]).toBeCloseTo(1.4, 9);
  expect(low.verticalShift).toBeLessThan(high.verticalShift!);
  const camera: StoredCamera = { ...START, position: low.position, target: low.target, fov: low.fov, aspect: low.canvas.width / low.canvas.height, verticalShift: low.verticalShift! };
  expect(Math.abs(new Vector3(...aim).project(cameraFromSaved(camera)).y)).toBeLessThan(1e-6);
  await shot(page, 'default-corrected-140');
  await frame(page, 'default-corrected-140');
  for (const metres of ['0.3', '2.2', '1.4']) await height.fill(metres);
  await settle(page);
  const back = (await probe(page))!;
  [...back.position, ...back.target, back.verticalShift!].forEach((v, i) => expect(v).toBeCloseTo([...low.position, ...low.target, low.verticalShift!][i]!, 9));
});

test('the production controls keep the lock: a vertical drag after two instant restores stays level', async ({ page }) => {
  await open(page);
  const A: StoredCamera = { id: 'a', name: 'A', mode: 'ORBIT', position: [2.6, 1.4, 3.6], target: [1.5, 1.4, 0.4], fov: 50, verticalShift: 0.2 };
  const B: StoredCamera = { id: 'b', name: 'B', mode: 'ORBIT', position: [4, 1.8, 3.4], target: [1.2, 1.8, 0.8], fov: 60, verticalShift: -0.15 };
  await inStore(page, 'const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: [...s.scene.cameras, ...arg] } });', [A, B]);
  const box = (await page.locator('canvas').first().boundingBox())!;
  // Another camera, then the same one twice: the lock's props do not change on the second restore of either pair.
  for (const [first, second] of [[A, B], [B, B]] as const) {
    for (const camera of [first, second]) {
      expect(await inStore(page, 'return store.getState().restoreCamera(arg, { instant: true }).ok;', camera.id)).toBe(true);
      await expect.poll(async () => (await probe(page))?.verticalShift).toBe(camera.verticalShift);
    }
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 12 });
    await page.mouse.up();
    await settle(page);
    const dragged = (await probe(page))!;
    expect(Math.hypot(dragged.position[0] - second.position[0], dragged.position[2] - second.position[2])).toBeGreaterThan(0.05); // the drag arrived
    expect(Math.abs(dragged.target[1] - dragged.position[1])).toBeLessThan(1e-9);
    expect(dragged.position[1]).toBeCloseTo(second.position[1], 9);
    expect(dragged.verticalShift).toBe(second.verticalShift);
  }
});

test('the panel: entry, the default view, another view, a refused correction, reset and the keyboard', async ({ page }) => {
  await open(page);
  await menuButton(page).click();
  await expect(page.getByRole('menuitem', { name: 'Lens ayarları' })).toBeVisible();
  await shot(page, 'menu');
  await page.keyboard.press('Escape');

  const panel = await openLens(page);
  await expect(panel.getByText('tavanın üstünde')).toBeVisible();
  await expect(panel.getByText('Kamera odanın dışında')).toBeVisible();
  await shot(page, 'panel-default-view');
  const width = page.viewportSize()!.width;
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Keyboard: arrows on the slider, Space on the switch, which keeps the focus while the camera flies.
  const focal = panel.getByRole('slider', { name: 'Odak uzaklığı' });
  await focal.focus();
  const mm = Number(await focal.inputValue());
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(focal).toHaveValue(String(mm + 2));
  const correction = panel.getByRole('switch', { name: 'Düşey düzeltme' });
  await correction.focus();
  await page.keyboard.press('Space');
  await expect(correction).toHaveAttribute('aria-checked', 'true');
  await expect(correction).toBeFocused();
  await settle(page);
  await panel.getByRole('button', { name: 'Varsayılana dön' }).click();
  await expect(correction).toHaveAttribute('aria-checked', 'false');
  await settle(page);
  expect((await probe(page))!).toMatchObject({ fov: 50, verticalShift: null });

  await inStore(page, `const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: [...s.scene.cameras, { id: 'steep', name: 'Dik', mode: 'ORBIT', position: [2.6, 2.4, 2.4], target: [2.6, 0, 1.7], fov: 50 }] } }); store.getState().restoreCamera('steep');`);
  await settle(page);
  await correction.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await shot(page, 'panel-too-steep');
  // Tilting the view by hand takes the message away.
  const canvas = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.25, { steps: 8 });
  await page.mouse.up();
  await expect(panel.getByRole('alert')).toBeHidden();

  await inStore(page, `store.getState().setCameraMode('DOLLHOUSE');`);
  await expect(panel.getByText('Lens ayarları yalnızca 3D görünümde çalışır.')).toBeVisible();
  await settle(page);
  await shot(page, 'panel-other-view');
  await panel.getByRole('button', { name: '3D görünüme geç' }).focus();
  await page.keyboard.press('Enter');
  await expect(focal).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Lens ayarları' })).toBeFocused();
});

test('Render gets the corrected camera, from the current view and from a saved one', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Render refuses phones');
  await page.addInitScript(() => {
    const cameras: unknown[] = [];
    Object.assign(window, {
      __renderCameras: cameras,
      __keyifRenderStub: {
        capability: async () => ({ ok: true }),
        start: (prepared: { camera: { projectionMatrix: { elements: number[] }; matrixWorld: { elements: number[] } }; release(): void }) => {
          cameras.push({ projection: [...prepared.camera.projectionMatrix.elements], world: [...prepared.camera.matrixWorld.elements] });
          let finish: (outcome: unknown) => void = () => {};
          const progress = { phase: 'accumulating', samples: 0, targetSamples: 1, seconds: 0, timeCapSeconds: 1, remainingSeconds: null, fraction: 0, waiting: false, previewVersion: 0, denoise: 'pending' };
          return {
            done: new Promise((resolve) => (finish = resolve)), progress: () => progress, stop() {},
            async cancel() { prepared.release(); finish({ status: 'cancelled' }); },
            rgba: () => null, png: () => Promise.reject(new Error('NO_PICTURE')), exposureInfo: () => null,
          };
        },
      },
    });
  });
  await open(page);
  await restoreCamera(page, START.name);
  await setLens(page);
  await page.keyboard.press('Escape');
  const pose = (await probe(page))!;
  const SAVED: StoredCamera = { id: 'square', name: 'Kare', mode: 'ORBIT', position: [2.8, 1.3, 3.5], target: [1.6, 1.3, 0.2], fov: 55, aspect: 1, verticalShift: -0.12 };
  await inStore(page, 'const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: [...s.scene.cameras, arg] } });', SAVED);

  const last = () => page.evaluate(() => (window as unknown as { __renderCameras: { projection: number[]; world: number[] }[] }).__renderCameras.at(-1) ?? null);
  const expectCamera = async (camera: StoredCamera, aspect: number) => {
    const want = cameraFromSaved({ ...camera, aspect });
    await expect.poll(async () => Math.abs(((await last())?.projection[9] ?? 9) - want.projectionMatrix.elements[9]!)).toBeLessThan(1e-9);
    const got = (await last())!;
    // x and y rows of the projection (near and far belong to the canvas), and the pose.
    for (const i of [0, 1, 4, 5, 8, 9]) expect(got.projection[i]).toBeCloseTo(want.projectionMatrix.elements[i]!, 9);
    got.world.forEach((v, i) => expect(v).toBeCloseTo(want.matrixWorld.elements[i]!, 6));
  };
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Render', exact: true }).click();
  const view = page.getByTestId('render-view');
  await expect(view).toBeVisible();
  await expect.poll(last).not.toBeNull();
  const size = async () => Number(await view.getAttribute('data-width')) / Number(await view.getAttribute('data-height'));
  await expectCamera({ ...START, position: pose.position, target: pose.target, fov: pose.fov, verticalShift: pose.verticalShift! }, await size());
  await page.getByTestId('render-camera').selectOption({ label: 'Kare' });
  await expect(view).toHaveAttribute('data-height', '1280');
  await expectCamera(SAVED, 1);
});

test('real GPU: the traced picture of a corrected saved camera has a straight jamb', async ({ page }) => {
  await open(page);
  const adapter = await page.evaluate(async () => {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return (await gpu?.requestAdapter().catch(() => null)) != null;
  });
  test.skip(!adapter, 'no WebGPU adapter on this machine');
  const position: [number, number, number] = [2.6, 1.4, 3.6];
  const LEVEL: StoredCamera = { id: 'level', name: 'Düz', mode: 'ORBIT', position, target: [1.5, 1.4, 0], fov: 50, aspect: 1.6, verticalShift: 0.2 };
  const TILT: StoredCamera = { id: 'tilt', name: 'Eğik', mode: 'ORBIT', position, target: [1.5, 0.7, 0], fov: 50, aspect: 1.6 };
  await inStore(page, 'const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: arg } });', [LEVEL, TILT]);
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Render', exact: true }).click();
  const view = page.getByTestId('render-view');
  for (const camera of [TILT, LEVEL]) {
    await expect(view).not.toHaveAttribute('data-phase', 'checking', { timeout: 30_000 });
    await page.getByTestId('render-camera').selectOption({ label: camera.name });
    await expect(view).toHaveAttribute('data-outcome', '');
    await expect(view).toHaveAttribute('data-outcome', 'done', { timeout: 150_000 });
    const data = await page.getByTestId('render-image').evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL('image/png').split(',')[1]!);
    const png = Buffer.from(data, 'base64');
    if (shots) writeFileSync(join(shots, `gpu-${camera.id}.png`), png);
    const xs = await jamb(page, png, camera);
    console.log(`[camera-lens] traced ${camera.id}: jamb x ${Math.min(...xs).toFixed(2)} to ${Math.max(...xs).toFixed(2)} px over ${xs.length} rows, lean ${lean(xs).toFixed(2)} px`);
    if (camera === TILT) expect(spread(xs)).toBeGreaterThan(5);
    else expectStraight(xs);
  }
});
