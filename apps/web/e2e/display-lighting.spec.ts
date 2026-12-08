/* eslint-disable @typescript-eslint/no-explicit-any -- probe: loose three.js access inside page.evaluate */
import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * S1-03a display lighting acceptance (docs/tasks/S1-03-display-lighting.md §4.1): a sealed 5.2 × 4.1 × 2.7 "Salon" with white paint and
 * four products, seen from a pinned saved camera, day and MOON. Fixed wall and ceiling patches (world points projected through the live
 * camera) are sampled from the canvas screenshot: walls 175-225 by day and ≥ 90 at night, the ceiling within 15 of the walls' mean, the
 * two visible walls within 20 of each other. The sun is aimed square at one visible wall from 20° (below the key's 40° clamp), the worst
 * case for the wall spread. Each product must stand out from a ring around its projected box. No database or real API: every /api/v1
 * call is answered here and the models are the seed's CC0 Kenney GLBs (seed/assets/LICENSES.md). Run with
 * `pnpm exec playwright test -c playwright.display-lighting.config.ts`; DISPLAY_LIGHTING_SHOTS=<dir> writes the frames and numbers.
 */
const shots = process.env.DISPLAY_LIGHTING_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

// pngjs is not a dependency of the web app; the workspace has it (a Playwright transitive), pinned by path.
const { PNG } = createRequire(import.meta.url)(fileURLToPath(new URL('../../../node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs', import.meta.url))) as {
  PNG: { sync: { read: (buffer: Buffer) => { width: number; height: number; data: Buffer } } };
};
const MODELS = fileURLToPath(new URL('../../../seed/assets/models/', import.meta.url));

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'light-user', email: 'light@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'light-user', email: 'light@test.local', name: 'Light Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line,
    captureEnabled: false, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false,
  },
  consents: [],
};
const W = 5.2;
const D = 4.1;
const H = 2.7;
const roomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: H, openings: [], capturedObjects: [],
  raisedAreas: [], ceilingAreas: [], floorPolygon: [[0, 0], [W, 0], [W, D], [0, D]],
};
interface Spec { id: string; file: string; name: string; categorySlug: string; width: number; depth: number; height: number }
const PRODUCTS: Spec[] = [
  { id: 'p-sofa', file: 'sofa.glb', name: 'Kanepe', categorySlug: 'kanepe', width: 1.68, depth: 0.88, height: 0.84 },
  { id: 'p-armchair', file: 'armchair.glb', name: 'Koltuk', categorySlug: 'koltuk', width: 0.82, depth: 0.84, height: 0.9 },
  { id: 'p-table', file: 'coffee-table.glb', name: 'Sehpa', categorySlug: 'sehpa', width: 0.88, depth: 0.88, height: 0.42 },
  { id: 'p-bookcase', file: 'bookcase.glb', name: 'Kitaplık', categorySlug: 'kitaplik', width: 0.92, depth: 0.32, height: 1.85 },
];
const product = (p: Spec) => {
  const glbUrl = `https://assets.test/${p.file}`;
  return {
    kind: 'OBJECT', id: p.id, slug: p.id, name: p.name, price: 100, currency: 'TRY', width: p.width, depth: p.depth, height: p.height,
    anchorType: 'FLOOR', fixtureType: 'NONE', categorySlug: p.categorySlug, thumbnailUrl: null, available: true,
    vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
    asset: { id: `${p.id}-a`, version: 1, tier: 'TIER_1', glbUrl, boundsWidth: p.width, boundsDepth: p.depth, boundsHeight: p.height },
    assetVersions: [{ version: 1, glbUrl }],
  };
};
interface Placed { id: string; productId: string; x: number; z: number; rotationY: number }
const ITEMS: Placed[] = [
  { id: 'sofa', productId: 'p-sofa', x: 2.0, z: 0.5, rotationY: 0 },
  { id: 'bookcase', productId: 'p-bookcase', x: 3.95, z: 0.2, rotationY: 0 },
  { id: 'armchair', productId: 'p-armchair', x: 0.55, z: 2.4, rotationY: Math.PI / 2 },
  { id: 'table', productId: 'p-table', x: 2.1, z: 1.75, rotationY: 0 },
];
/**
 * The pinned views: standing in the far corner, looking at the back wall (z = 0) and the left wall (x = 0), ceiling at the top. The
 * phone's portrait frame is narrow (same vertical field of view), so it has its own saved camera aimed nearer the corner.
 */
const CAMERAS = {
  desktop: { id: 'cam-h1', name: 'H1', mode: 'ORBIT', position: [4.75, 1.5, 3.8], target: [1.7, 1.3, 0.9], fov: 60 },
  mobile: { id: 'cam-phone', name: 'Telefon', mode: 'ORBIT', position: [5.0, 1.6, 3.95], target: [1.0, 1.15, 0.9], fov: 60 },
};
/** World points of the measured patches, per pinned view (each must project on screen). */
const PATCHES: Record<keyof typeof CAMERAS, Record<'back' | 'left' | 'ceiling', number[][]>> = {
  desktop: {
    back: [[1.0, 2.2, 0], [2.6, 2.2, 0], [3.2, 2.35, 0]],
    left: [[0, 2.2, 1.2], [0, 2.2, 3.3], [0, 1.6, 3.6]],
    ceiling: [[2.0, H, 1.2], [3.0, H, 1.0], [1.2, H, 1.8]],
  },
  mobile: {
    back: [[0.5, 2.2, 0], [0.9, 2.0, 0], [1.3, 2.3, 0]],
    left: [[0, 2.2, 0.5], [0, 2.0, 0.9], [0, 2.3, 1.3]],
    ceiling: [[1.4, H, 1.4], [1.8, H, 1.2], [1.2, H, 1.9]],
  },
};
/** Null controls for the product contrast: an empty wall patch and an empty floor patch, measured like a product. */
const CONTROLS: Record<keyof typeof CAMERAS, Record<string, number[]>> = {
  desktop: { wall: [0, 1.9, 3.4], floor: [3.2, 0, 1.3] },
  mobile: { wall: [0, 1.9, 1.0], floor: [2.4, 0, 2.6] },
};
/**
 * Worst case for the wall spread: the sun square on the back wall's room side (azimuth 180: the room-to-sun vector points to +z, so
 * the light falls on the face whose inward normal is +z), stored at 20°, below the key's 40° clamp. The left wall gets no key at all.
 */
const DAY = { azimuth: 180, elevation: 20, intensity: 1, mode: 'SUN' };
const scene = {
  schemaVersion: 1, roomId: 'r1',
  items: ITEMS.map((i) => ({
    id: i.id, productId: i.productId, variantId: null, assetVersion: 1, position: { x: i.x, y: 0, z: i.z }, rotationY: i.rotationY,
    anchor: 'FLOOR', origin: 'MANUAL',
  })),
  // Grey laminate, not light oak: the Kenney coffee table is light wood, and a light-on-light pair is a material problem no rig fixes.
  floor: { key: 'floor/grey-laminate' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null, exterior: DAY },
  cameras: [CAMERAS.desktop, CAMERAS.mobile],
};
const design = {
  id: 'd1', roomId: 'r1', name: 'Salon', version: 1, itemCount: ITEMS.length, thumbnailUrl: null, scene, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', validation: { ok: true, issues: [], clearances: [] },
  cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
  features: { customFurniture: false, modular: false, savedCameras: true },
};
const room = { id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: W * D, ceilingHeight: H, designCount: 1, document: roomDocument, updatedAt: '2026-01-01T00:00:00.000Z' };

async function mockApi(page: Page) {
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('https://assets.test/*.glb', (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: readFileSync(join(MODELS, file)) });
  });
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (route.request().method() !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1') return json(design);
    if (path === '/rooms/r1') return json(room);
    if (path === '/products/batch') return json(PRODUCTS.map(product));
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
}

/** The editor store and the R3F root through the dev server's module graph (the pattern of the other editor specs). */
async function hook(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const resources = performance.getEntriesByType('resource').map((e) => e.name);
          const fiber = resources.find((n) => n.includes('/@react-three_fiber.js'));
          const storePath = resources.find((n) => n.includes('/src/editor/editor.store.ts'));
          if (!fiber || !storePath) return false;
          const { _roots } = await import(/* @vite-ignore */ fiber);
          const { useEditorStore } = await import(/* @vite-ignore */ storePath);
          const w = window as any;
          w.__store = useEditorStore;
          w.__root = () => _roots.get(document.querySelector('canvas'))?.store.getState();
          return !!w.__root()?.scene && !!useEditorStore.getState().scene;
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

const probe = (page: Page) =>
  page.evaluate(() => (window as unknown as { __keyifInspect: { probe: () => unknown } }).__keyifInspect.probe() as { position: number[] } | null);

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

async function open(page: Page, view: keyof typeof CAMERAS) {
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
  await hook(page);
  // Every product model has loaded (no loading / placeholder box left) and each item has meshes.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          let boxes = 0;
          (window as any).__root().scene.traverse((o: any) => {
            if (o.userData?.renderPlaceholder) boxes++;
          });
          return boxes;
        }),
      { timeout: 60_000 },
    )
    .toBe(0);
  await page.evaluate((id) => (window as any).__store.getState().restoreCamera(id), CAMERAS[view].id);
  await settle(page);
}

/** The canvas pixels only (the chrome over it hidden), decoded; `scale` = screenshot px per CSS px. */
async function frame(page: Page, label: string) {
  const style = await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  const canvas = page.locator('canvas').first();
  const png = await canvas.screenshot({ animations: 'disabled' });
  const box = (await canvas.boundingBox())!;
  await style.evaluate((el) => el.remove());
  if (shots) writeFileSync(join(shots, `${test.info().project.name}-${label}.png`), png);
  const image = PNG.sync.read(png);
  return { ...image, scale: image.width / box.width };
}
type Frame = Awaited<ReturnType<typeof frame>>;

/** Rec. 709 luma of the sRGB values, averaged over a rectangle (screenshot px). */
function meanLuma(img: Frame, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let n = 0;
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(img.height, Math.round(y1)); y++)
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(img.width, Math.round(x1)); x++) {
      const i = (y * img.width + x) * 4;
      sum += 0.2126 * img.data[i]! + 0.7152 * img.data[i + 1]! + 0.0722 * img.data[i + 2]!;
      n++;
    }
  return n ? sum / n : Number.NaN;
}
/**
 * Separation of a region from the ring around it (between `pad0` and `pad1` outside it): the mean absolute luma difference between the
 * region's mean and each ring pixel. A plain mean of the ring would call an orange sofa invisible when half its ring is a white wall and
 * half a grey floor (the two average to the sofa's tone); per pixel, it is clearly apart from both.
 */
function ringSeparation(img: Frame, inner: Rect, pad0: number, pad1: number, tone: number): { ring: number; separation: number } {
  const outer = { x0: inner.x0 - pad1, y0: inner.y0 - pad1, x1: inner.x1 + pad1, y1: inner.y1 + pad1 };
  const hole = { x0: inner.x0 - pad0, y0: inner.y0 - pad0, x1: inner.x1 + pad0, y1: inner.y1 + pad0 };
  let sum = 0;
  let diff = 0;
  let n = 0;
  for (let y = Math.max(0, Math.round(outer.y0)); y < Math.min(img.height, Math.round(outer.y1)); y++)
    for (let x = Math.max(0, Math.round(outer.x0)); x < Math.min(img.width, Math.round(outer.x1)); x++) {
      if (x >= hole.x0 && x < hole.x1 && y >= hole.y0 && y < hole.y1) continue;
      const i = (y * img.width + x) * 4;
      const v = 0.2126 * img.data[i]! + 0.7152 * img.data[i + 1]! + 0.0722 * img.data[i + 2]!;
      sum += v;
      diff += Math.abs(v - tone);
      n++;
    }
  return n ? { ring: sum / n, separation: diff / n } : { ring: Number.NaN, separation: Number.NaN };
}
interface Rect { x0: number; y0: number; x1: number; y1: number }

/** CSS px of world points through the live camera (null when behind it, or off screen unless `offScreen`). */
const project = (page: Page, points: number[][], offScreen = false) =>
  page.evaluate(({ pts, offScreen }) => {
    const root = (window as any).__root();
    const { camera, size } = root;
    camera.updateMatrixWorld();
    return pts.map(([x, y, z]) => {
      const v = camera.position.clone().set(x, y, z).project(camera);
      if (v.z < -1 || v.z > 1 || (!offScreen && (Math.abs(v.x) > 0.98 || Math.abs(v.y) > 0.98))) return null;
      return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height] as [number, number];
    });
  }, { pts: points, offScreen });

/** Patch half-size in CSS px. */
const HALF = 7;

async function measure(page: Page, img: Frame, view: keyof typeof CAMERAS) {
  const out: Record<string, number> = {};
  for (const [name, points] of Object.entries(PATCHES[view])) {
    const at = await project(page, points);
    const values = at.map((p, k) => {
      expect(p, `${name} patch ${k} is on screen`).not.toBeNull();
      const [x, y] = p!.map((c) => c * img.scale) as [number, number];
      const h = HALF * img.scale;
      return meanLuma(img, x - h, y - h, x + h, y + h);
    });
    out[name] = values.reduce((a, b) => a + b, 0) / values.length;
    out[`${name}Patches`] = values as never;
  }
  return out as { back: number; left: number; ceiling: number };
}

/** Per product on screen: the middle of its projected box against a ring 6-18 CSS px outside the box; plus the null controls. */
async function productContrast(page: Page, img: Frame, view: keyof typeof CAMERAS) {
  const out: Record<string, { product: number; ring: number; separation: number }> = {};
  for (const [name, point] of Object.entries(CONTROLS[view])) {
    const [p] = await project(page, [point]);
    expect(p, `control ${name} on screen`).not.toBeNull();
    const [x, y] = p!.map((c) => c * img.scale) as [number, number];
    // A box of a small product's size (60 CSS px) on an empty surface.
    const h = 30 * img.scale;
    const box = { x0: x - h, y0: y - h, x1: x + h, y1: y + h };
    const tone = meanLuma(img, x - 0.4 * h, y - 0.4 * h, x + 0.4 * h, y + 0.4 * h);
    out[`control:${name}`] = { product: tone, ...ringSeparation(img, box, 6 * img.scale, 18 * img.scale, tone) };
  }
  for (const item of ITEMS) {
    const spec = PRODUCTS.find((p) => p.id === item.productId)!;
    const c = Math.cos(item.rotationY);
    const s = Math.sin(item.rotationY);
    const corners: number[][] = [];
    for (const dx of [-spec.width / 2, spec.width / 2])
      for (const dz of [-spec.depth / 2, spec.depth / 2])
        for (const y of [0, spec.height]) corners.push([item.x + dx * c + dz * s, y, item.z - dx * s + dz * c]);
    const at = (await project(page, corners, true)).filter((p): p is [number, number] => p !== null);
    if (at.length < 8) continue;
    const xs = at.map((p) => p[0] * img.scale);
    const ys = at.map((p) => p[1] * img.scale);
    const full = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    // The part of the box inside the frame (the phone's narrow frame cuts the sofa and the armchair); at least a third of it.
    const box = { x0: Math.max(0, full.x0), y0: Math.max(0, full.y0), x1: Math.min(img.width, full.x1), y1: Math.min(img.height, full.y1) };
    if ((box.x1 - box.x0) * (box.y1 - box.y0) < ((full.x1 - full.x0) * (full.y1 - full.y0)) / 3) continue;
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    // The middle 40 % of the box: inside the silhouette for these solid pieces, whatever the outline.
    const product = meanLuma(img, box.x0 + 0.3 * w, box.y0 + 0.3 * h, box.x1 - 0.3 * w, box.y1 - 0.3 * h);
    out[item.id] = { product, ...ringSeparation(img, box, 6 * img.scale, 18 * img.scale, product) };
  }
  return out;
}

/** The render state the rig promises: neutral tone mapping at exposure 1, PCF shadows, hemisphere + ambient + one key. */
const rigFacts = (page: Page) =>
  page.evaluate(() => {
    const { gl, scene } = (window as any).__root();
    const lights: Record<string, number> = {};
    let casters = 0;
    let mapSize = 0;
    scene.traverse((o: any) => {
      if (!o.isLight) return;
      lights[o.type] = (lights[o.type] ?? 0) + 1;
      if (o.isDirectionalLight && o.castShadow) {
        casters++;
        mapSize = o.shadow.mapSize.x;
      }
    });
    let shellCasters = 0;
    scene.traverse((o: any) => {
      if (o.name === 'shell-shadow-caster' || (o.isRectAreaLight && o.name === 'window-fill')) shellCasters++;
    });
    return { toneMapping: gl.toneMapping, exposure: gl.toneMappingExposure, shadowType: gl.shadowMap.type, lights, casters, mapSize, shellCasters };
  });

/** Minimum separation of a product from the ring around it, and its margin over the null controls: see the spec's validation section. */
const PRODUCT_SEPARATION_MIN = 20;

test('display lighting: white walls by day and at night from a pinned camera, products stand out', async ({ page }, info) => {
  const view = info.project.name === 'desktop' ? 'desktop' : 'mobile';
  await open(page, view);
  const facts = await rigFacts(page);
  expect(facts.toneMapping).toBe(7); // THREE.NeutralToneMapping
  expect(facts.exposure).toBe(1);
  expect(facts.shadowType).toBe(1); // THREE.PCFShadowMap
  expect(facts.lights.HemisphereLight).toBe(1);
  expect(facts.lights.AmbientLight).toBe(1);
  expect(facts.lights.DirectionalLight).toBe(1);
  expect(facts.casters).toBe(1);
  expect(facts.mapSize).toBe(info.project.name === 'desktop' ? 2048 : 1024);
  expect(facts.shellCasters).toBe(0);

  const day = await frame(page, 'day');
  const dayWalls = await measure(page, day, view);
  const dayProducts = await productContrast(page, day, view);

  await page.evaluate(() => (window as any).__store.getState().setExteriorLight({ mode: 'MOON', intensity: 0.1, colorTemp: 6500 }, { transient: false }));
  await page.waitForTimeout(1500);
  const night = await frame(page, 'night');
  const nightWalls = await measure(page, night, view);
  const nightProducts = await productContrast(page, night, view);

  const result = { project: info.project.name, facts, day: { walls: dayWalls, products: dayProducts }, night: { walls: nightWalls, products: nightProducts } };
  if (shots) writeFileSync(join(shots, `${info.project.name}-numbers.json`), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));

  for (const wall of [dayWalls.back, dayWalls.left]) {
    expect(wall).toBeGreaterThanOrEqual(175);
    expect(wall).toBeLessThanOrEqual(225);
  }
  expect(Math.abs(dayWalls.back - dayWalls.left)).toBeLessThanOrEqual(20);
  expect(Math.abs(dayWalls.ceiling - (dayWalls.back + dayWalls.left) / 2)).toBeLessThanOrEqual(15);

  for (const wall of [nightWalls.back, nightWalls.left]) {
    expect(wall).toBeGreaterThanOrEqual(90);
    expect(wall).toBeLessThanOrEqual(150);
  }
  expect(Math.abs(nightWalls.back - nightWalls.left)).toBeLessThanOrEqual(20);
  expect(Math.abs(nightWalls.ceiling - (nightWalls.back + nightWalls.left) / 2)).toBeLessThanOrEqual(15);

  for (const products of [dayProducts, nightProducts]) {
    const entries = Object.entries(products).filter(([id]) => !id.startsWith('control:'));
    expect(entries.length).toBeGreaterThanOrEqual(view === 'desktop' ? ITEMS.length : 2);
    const noise = Math.max(...Object.entries(products).filter(([id]) => id.startsWith('control:')).map(([, c]) => c.separation));
    for (const [id, c] of entries) {
      expect(c.separation, id).toBeGreaterThanOrEqual(PRODUCT_SEPARATION_MIN);
      expect(c.separation, `${id} vs the empty-surface noise ${noise}`).toBeGreaterThanOrEqual(2 * noise);
    }
  }
});
