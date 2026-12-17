/* eslint-disable @typescript-eslint/no-explicit-any -- probe: loose three.js access inside page.evaluate */
import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectNoHalos, lightingState, setLightingView, waitFrames } from './lampGlowGate';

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

// pngjs (MIT, a devDependency of the web app) ships no types: required through createRequire with the one call used here.
const { PNG } = createRequire(import.meta.url)('pngjs') as {
  PNG: { sync: { read: (buffer: Buffer) => { width: number; height: number; data: Buffer } } };
};
const MODELS = fileURLToPath(new URL('../../../seed/assets/models/', import.meta.url));

// Optional local regression fixture. Supply the two known-size single-atlas models in this
// directory. CI always uses the redistributable seed. No third-party model is fetched by a test.
const cupDirectory = process.env.DISPLAY_LIGHTING_CUPS;
const chandelierSize = cupDirectory
  ? { width: 0.6344934644, depth: 0.6584104882, height: 1.0311698914 }
  : { width: 0.76, depth: 0.42, height: 0.65 };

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
interface Spec {
  id: string; file: string; name: string; categorySlug: string; width: number; depth: number; height: number;
  fixtureType?: string; anchorType?: string;
}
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
    anchorType: p.anchorType ?? 'FLOOR', fixtureType: p.fixtureType ?? 'NONE', categorySlug: p.categorySlug, thumbnailUrl: null, available: true,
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
/**
 * The negative control of the product separation: a 0.6 m wall-toned panel (the paint's colour and roughness) laid on the left wall
 * from the floor up, per pinned view. Nobody can see it, so its separation must stay under the threshold, or the metric proves nothing.
 */
const CONTROL_PANEL: Record<keyof typeof CAMERAS, [number, number, number]> = { desktop: [0.006, 0.3, 1.2], mobile: [0.006, 0.3, 0.6] };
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
/**
 * Worst case for the wall spread: the sun square on the back wall's room side (azimuth 180: the room-to-sun vector points to +z, so
 * the light falls on the face whose inward normal is +z), stored at 20°, below the key's 40° clamp. The left wall gets no key at all.
 */
// The Salon's light oak (DISPLAY_LIGHTING_FLOOR=floor/grey-laminate is the darker comparison run in the validation section).
const FLOOR = process.env.DISPLAY_LIGHTING_FLOOR ?? 'floor/oak-light';
const DAY = { azimuth: 180, elevation: 20, intensity: 1, mode: 'SUN' };
const scene = {
  schemaVersion: 1, roomId: 'r1',
  items: ITEMS.map((i) => ({
    id: i.id, productId: i.productId, variantId: null, assetVersion: 1, position: { x: i.x, y: 0, z: i.z }, rotationY: i.rotationY,
    anchor: 'FLOOR', origin: 'MANUAL',
  })),
  floor: { key: FLOOR }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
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

/**
 * S1-03b: the same Salon with 20 lamps (the seed's CC0 lighting GLBs, sizes as in seed/catalog.json): 8 recessed and 2 track spots, 2
 * pendants, a chandelier, 2 floor lamps, 2 table lamps, 2 wall sconces and a ceiling LED strip.
 * Check placement legibility separately from the real light pools in the live view.
 */
const FIXTURE_PRODUCTS: Spec[] = [
  { id: 'p-spot', file: 'spot-recessed.glb', name: 'Gömme spot', categorySlug: 'spot', width: 0.09, depth: 0.09, height: 0.06, fixtureType: 'SPOT', anchorType: 'CEILING' },
  { id: 'p-track', file: 'spot-track.glb', name: 'Ray spot', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.12, fixtureType: 'SPOT', anchorType: 'CEILING' },
  { id: 'p-pendant', file: 'pendant.glb', name: 'Sarkıt', categorySlug: 'avize-sarkit', width: 0.38, depth: 0.38, height: 0.72, fixtureType: 'PENDANT', anchorType: 'CEILING' },
  { id: 'p-chandelier', file: 'chandelier.glb', name: 'Avize', categorySlug: 'avize-sarkit', ...chandelierSize, fixtureType: 'CHANDELIER', anchorType: 'CEILING' },
  { id: 'p-floorlamp', file: 'floor-lamp.glb', name: 'Lambader', categorySlug: 'lambader', width: 0.52, depth: 0.52, height: 1.72, fixtureType: 'FLOOR_LAMP', anchorType: 'FLOOR' },
  { id: 'p-tablelamp', file: 'table-lamp.glb', name: 'Masa lambası', categorySlug: 'masa-lambasi', width: 0.28, depth: 0.28, height: 0.46, fixtureType: 'TABLE_LAMP', anchorType: 'FLOOR' },
  { id: 'p-sconce', file: 'wall-sconce.glb', name: 'Aplik', categorySlug: 'duvar-aplik', width: 0.18, depth: 0.24, height: 0.42, fixtureType: 'SCONCE', anchorType: 'WALL' },
  { id: 'p-strip', file: 'led-strip-ceiling.glb', name: 'LED şerit', categorySlug: 'led-serit', width: 1.5, depth: 0.02, height: 0.02, fixtureType: 'LED_STRIP', anchorType: 'CEILING' },
];
interface FixturePlaced { id: string; productId: string; anchor: string; x: number; y: number; z: number; rotationY?: number; wallIndex?: number }
const FIXTURE_ITEMS: FixturePlaced[] = [
  ...[1.2, 2.2, 3.2, 4.2].flatMap((x, i) => [
    { id: `spot-a${i}`, productId: 'p-spot', anchor: 'CEILING', x, y: H - 0.06, z: 1.3 },
    { id: `spot-b${i}`, productId: 'p-spot', anchor: 'CEILING', x, y: H - 0.06, z: 2.6 },
  ]),
  { id: 'track-0', productId: 'p-track', anchor: 'CEILING', x: 1.6, y: H - 0.12, z: 3.4 },
  { id: 'track-1', productId: 'p-track', anchor: 'CEILING', x: 3.0, y: H - 0.12, z: 3.4 },
  { id: 'pendant-0', productId: 'p-pendant', anchor: 'CEILING', x: 3.6, y: H - 0.72, z: 2.6 },
  { id: 'pendant-1', productId: 'p-pendant', anchor: 'CEILING', x: 2.4, y: H - 0.72, z: 2.0 },
  { id: 'chandelier', productId: 'p-chandelier', anchor: 'CEILING', x: 4.0, y: H - chandelierSize.height, z: 2.0 },
  { id: 'floorlamp-0', productId: 'p-floorlamp', anchor: 'FLOOR', x: 0.4, y: 0, z: 0.4 },
  { id: 'floorlamp-1', productId: 'p-floorlamp', anchor: 'FLOOR', x: 3.15, y: 0, z: 0.35 },
  { id: 'tablelamp-0', productId: 'p-tablelamp', anchor: 'FLOOR', x: 1.6, y: 0, z: 3.3 },
  { id: 'tablelamp-1', productId: 'p-tablelamp', anchor: 'FLOOR', x: 2.9, y: 0, z: 2.6 },
  // On the back wall (z = 0, wall 0) above the sofa and on the left wall (x = 0, wall 3) above the armchair, below the patches.
  { id: 'sconce-0', productId: 'p-sconce', anchor: 'WALL', x: 1.8, y: 1.0, z: 0.12, wallIndex: 0, rotationY: 0 },
  { id: 'sconce-1', productId: 'p-sconce', anchor: 'WALL', x: 0.12, y: 1.0, z: 2.3, wallIndex: 3, rotationY: Math.PI / 2 },
  { id: 'strip', productId: 'p-strip', anchor: 'CEILING', x: 2.0, y: H - 0.02, z: 0.6 },
];
const fixtureScene = {
  ...scene,
  items: [
    ...scene.items,
    ...FIXTURE_ITEMS.map((i) => ({
      id: i.id, productId: i.productId, variantId: null, assetVersion: 1, position: { x: i.x, y: i.y, z: i.z }, rotationY: i.rotationY ?? 0,
      anchor: i.anchor, origin: 'MANUAL', ...(i.wallIndex === undefined ? {} : { wallIndex: i.wallIndex }),
    })),
  ],
};
const fixtureDesign = { ...design, id: 'd2', name: 'Salon lambalar', itemCount: fixtureScene.items.length, scene: fixtureScene };

/**
 * S1-03c: the lamp-lit Salon with one window on the back wall (z = 0, wall 0), placed where both pinned cameras see the whole glass with
 * nothing in front of it (x 0.7-1.7, sill 0.95, top 2.1: over the sofa, left of the 03a back-wall patches). The sconce of the back wall
 * (x 1.8) would sit on the frame, so this room leaves it out. Plain procedural window (style SINGLE: no mullion over the glass).
 */
const WINDOW = { id: 'win-1', wallIndex: 0, type: 'WINDOW', width: 1.0, height: 1.15, sillHeight: 0.95, offset: 0.7, swing: 'NONE' };
const windowRoomDocument = { ...roomDocument, openings: [WINDOW] };
const windowRoom = { ...room, id: 'r2', document: windowRoomDocument };
const windowScene = {
  ...fixtureScene,
  roomId: 'r2',
  items: fixtureScene.items.filter((i) => i.id !== 'sconce-0'),
  openings: [{ openingId: WINDOW.id, style: 'SINGLE' }],
};
const windowDesign = { ...design, id: 'd3', roomId: 'r2', name: 'Salon pencere', itemCount: windowScene.items.length, scene: windowScene };

async function mockApi(page: Page) {
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  const ies = fileURLToPath(new URL('../../api/prisma/seed/ies/', import.meta.url));
  const catalogue = JSON.parse(readFileSync(join(ies, 'profiles.json'), 'utf8'));
  await page.route('https://assets.test/light-profiles/*.ies', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    if (!catalogue.profiles.some((p: { id: string }) => name === p.id + '.ies')) return route.abort();
    return route.fulfill({ contentType: 'text/plain', body: readFileSync(join(ies, name)) });
  });
  const desktop = test.info().project.name === 'desktop';
  await page.route('https://assets.test/*.glb', (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    const local = cupDirectory && file === 'chandelier.glb'
      ? join(cupDirectory, desktop ? 'actual.glb' : 'actual-mobile.glb')
      : join(MODELS, file);
    return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: readFileSync(local) });
  });
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/light-profiles') return json({
      version: 1, licence: 'CC0-1.0', types: catalogue.types,
      profiles: catalogue.profiles.map((p: { id: string }) => ({
        ...p, iesUrl: 'https://assets.test/light-profiles/' + p.id + '.ies', sha256: '0'.repeat(64), licence: 'CC0-1.0', sourceUrl: null,
      })),
    });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (route.request().method() !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1') return json(design);
    if (path === '/designs/d2') return json(fixtureDesign);
    if (path === '/designs/d3') return json(windowDesign);
    if (path === '/rooms/r1') return json(room);
    if (path === '/rooms/r2') return json(windowRoom);
    if (path === '/products/batch') return json([...PRODUCTS, ...FIXTURE_PRODUCTS].map(product));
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

async function open(page: Page, view: keyof typeof CAMERAS, designId = 'd1') {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await mockApi(page);
  // The shared dev box drops module loads now and then (net::ERR_NETWORK_CHANGED when other stacks change interfaces): reload.
  for (let attempt = 0; ; attempt++) {
    await page.goto(`/editor/${designId}`);
    const shown = await page.locator('canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (shown) break;
    if (attempt === 2) throw new Error('the editor canvas did not appear after three loads');
  }
  await expect.poll(() => probe(page), { timeout: 30_000 }).not.toBeNull();
  await hook(page);
  await setLightingView(page, 'placement');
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
  // Three's attributes can alias source buffers. A repeated mount must not translate the ceiling twice.
  const ceilingY = await page.evaluate(() => {
    const ceiling = (window as any).__root().scene.getObjectByName('shell-ceiling');
    const p = ceiling.geometry.getAttribute('position');
    return ceiling.localToWorld(ceiling.position.clone().fromBufferAttribute(p, 0)).y;
  });
  expect(ceilingY).toBeCloseTo(H, 5);
  const restored = await page.evaluate((id) => (window as any).__store.getState().restoreCamera(id), CAMERAS[view].id);
  expect(restored).toMatchObject({ ok: true });
  await settle(page);
  // The view is the pinned one (the rig landed exactly on the saved pose, as in saved-cameras.spec.ts).
  const pose = (await page.evaluate(() => (window as any).__keyifInspect.probe())) as { position: number[]; target: number[]; fov: number };
  expect(pose.position).toEqual(CAMERAS[view].position.map((v) => expect.closeTo(v, 6)));
  expect(pose.target).toEqual(CAMERAS[view].target.map((v) => expect.closeTo(v, 6)));
  expect(pose.fov).toBe(CAMERAS[view].fov);
}

/** The canvas pixels only (the chrome over it hidden), decoded; `scale` = screenshot px per CSS px. */
async function frame(page: Page, label: string | null) {
  const style = await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  const canvas = page.locator('canvas').first();
  const png = await canvas.screenshot({ animations: 'disabled' });
  const box = (await canvas.boundingBox())!;
  await style.evaluate((el) => el.remove());
  if (shots && label) writeFileSync(join(shots, `${test.info().project.name}-${label}.png`), png);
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

const lumaAt = (img: Frame, i: number) => 0.2126 * img.data[i]! + 0.7152 * img.data[i + 1]! + 0.0722 * img.data[i + 2]!;

/** A frame with the named object's meshes drawn flat magenta (unlit, not tone mapped): its visible silhouette, occlusion included. */
async function maskOf(page: Page, name: string): Promise<boolean[]> {
  await page.evaluate((name) => {
    const object = (window as any).__root().scene.getObjectByName(name);
    object.traverse((o: any) => {
      if (!o.isMesh || !o.material) return;
      const one = (m: any) => {
        const flat = m.clone();
        flat.userData = { ...m.userData, maskOriginal: m };
        flat.map = null;
        flat.emissiveMap = null;
        flat.envMap = null;
        flat.color?.set('#000000');
        flat.emissive?.set('#ff00ff');
        flat.emissiveIntensity = 1;
        flat.metalness = 0;
        flat.roughness = 1;
        flat.toneMapped = false;
        flat.transparent = false;
        flat.opacity = 1;
        return flat;
      };
      o.material = Array.isArray(o.material) ? o.material.map(one) : one(o.material);
    });
  }, name);
  await page.waitForTimeout(300);
  const img = await frame(page, null);
  await page.evaluate((name) => {
    (window as any).__root().scene.getObjectByName(name).traverse((o: any) => {
      if (!o.isMesh || !o.material) return;
      const back = (m: any) => m.userData?.maskOriginal ?? m;
      o.material = Array.isArray(o.material) ? o.material.map(back) : back(o.material);
    });
  }, name);
  await page.waitForTimeout(300);
  const mask: boolean[] = [];
  for (let i = 0; i < img.data.length; i += 4) mask.push(img.data[i]! > 200 && img.data[i + 1]! < 60 && img.data[i + 2]! > 200);
  return mask;
}

/** Median and 25th percentile of |luma(a) − luma(b)| over the mask's pixels (all of them, changed or not). */
function maskedSeparation(a: Frame, b: Frame, mask: boolean[]) {
  const diffs: number[] = [];
  mask.forEach((on, p) => {
    if (on) diffs.push(Math.abs(lumaAt(a, p * 4) - lumaAt(b, p * 4)));
  });
  diffs.sort((x, y) => x - y);
  const q = (f: number) => (diffs.length ? diffs[Math.floor(f * (diffs.length - 1))]! : 0);
  return { pixels: diffs.length, separation: q(0.5), p25: q(0.25) };
}

/**
 * Per product: how far it stands out in luminance from what is behind it. A mask pass (the item drawn flat magenta) gives its visible
 * silhouette; the item's group hidden for one frame (its shadow stays: the key's map is redrawn only on store changes) gives the very
 * background each silhouette pixel covers. Separation = median |luma with − luma without| over ALL silhouette pixels, the parts toned
 * like their background included (a median over changed pixels only would drop exactly those). Earlier ring-around-the-box metrics
 * passed an invisible control and misread open pieces. `noise` counts pixels that change between two frames with nothing changed;
 * `control` is the wall-toned panel (`CONTROL_PANEL`), measured the same way, which must FAIL the threshold.
 */
async function productContrast(page: Page, img: Frame, view: keyof typeof CAMERAS) {
  const out: Record<string, { pixels: number; separation: number; p25: number }> = {};
  const repeat = await frame(page, null);
  let changed = 0;
  for (let i = 0; i < img.data.length; i += 4) if (Math.abs(lumaAt(img, i) - lumaAt(repeat, i)) > 2) changed++;
  out.noise = { pixels: changed, separation: 0, p25: 0 };
  for (const item of ITEMS) {
    const name = `placed-item-${item.id}`;
    const mask = await maskOf(page, name);
    const setVisible = (visible: boolean) =>
      page.evaluate(({ name, visible }) => {
        (window as any).__root().scene.getObjectByName(name).visible = visible;
      }, { name, visible });
    await setVisible(false);
    await page.waitForTimeout(300);
    const without = await frame(page, null);
    await setVisible(true);
    await page.waitForTimeout(300);
    const m = maskedSeparation(img, without, mask);
    if (m.pixels >= 500) out[item.id] = m; // the phone frame leaves the bookcase out
  }
  // The negative control: add the panel, take its mask and the frame with it; the frame without it is `img`.
  await page.evaluate(async (at) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const THREE = await import(/* @vite-ignore */ resources.find((n) => /\/deps\/three\.js/.test(n))!);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.6, 0.6), new THREE.MeshStandardMaterial({ color: '#f3f0ea', roughness: 0.95 }));
    panel.name = 'display-control-panel';
    panel.position.set(at[0], at[1], at[2]);
    panel.receiveShadow = true;
    (window as any).__root().scene.add(panel);
  }, CONTROL_PANEL[view]);
  await page.waitForTimeout(300);
  const withPanel = await frame(page, null);
  const panelMask = await maskOf(page, 'display-control-panel');
  out.control = maskedSeparation(withPanel, img, panelMask);
  await page.evaluate(() => {
    const scene = (window as any).__root().scene;
    scene.remove(scene.getObjectByName('display-control-panel'));
  });
  await page.waitForTimeout(300);
  return out;
}

/** The render state the rig promises: neutral tone mapping at exposure 1, PCF shadows, hemisphere + ambient + one key. */
const rigFacts = (page: Page) =>
  page.evaluate(() => {
    const { gl, scene } = (window as any).__root();
    const lights: Record<string, number> = {};
    let casters = 0;
    let anyCasters = 0;
    let lightCount = 0;
    let mapSize = 0;
    scene.traverse((o: any) => {
      if (!o.isLight) return;
      lightCount++;
      if (o.castShadow) anyCasters++;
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
    return {
      toneMapping: gl.toneMapping, exposure: gl.toneMappingExposure, shadowType: gl.shadowMap.type, lights, casters, mapSize, shellCasters,
      lightCount, anyCasters, programs: gl.info.programs?.length ?? -1,
    };
  });

/**
 * Minimum median luma separation of a product from what is behind it (sRGB levels). 12 levels is ≥ 13 % luminance contrast at the
 * day wall level (~190) and ≥ 19 % at the night level (~110): many times the ≈ 1-2 % Weber threshold, enough to read an outline without
 * any hue cue. The light-wood pieces on light oak / against white paint are the binding cases (see the validation section).
 */
const PRODUCT_SEPARATION_MIN = 12;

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
    // Two frames of the unchanged scene (nearly) agree: the silhouette is the product, not render noise.
    expect(products.noise!.pixels).toBeLessThan(50);
    // The invisible wall-toned panel must not count as a visible product.
    expect(products.control!.pixels, 'control panel silhouette').toBeGreaterThan(500);
    expect(products.control!.separation, 'control panel').toBeLessThan(PRODUCT_SEPARATION_MIN);
    const entries = Object.entries(products).filter(([id]) => id !== 'noise' && id !== 'control');
    expect(entries.length).toBeGreaterThanOrEqual(view === 'desktop' ? ITEMS.length : 2);
    for (const [id, c] of entries) {
      expect(c.pixels, `${id} silhouette`).toBeGreaterThan(500);
      expect(c.separation, id).toBeGreaterThanOrEqual(PRODUCT_SEPARATION_MIN);
    }
  }
});

/**
 * Median (and p90) ms of `gl.render` of the live scene, each followed by a 1-pixel readPixels so the GPU work is inside the measurement
 * (rAF is vsync-capped and would hide the difference). The CPU is throttled by the caller.
 */
const renderTimes = (page: Page, runs = 40) =>
  page.evaluate((runs) => {
    const { gl, scene, camera } = (window as any).__root();
    const context = gl.getContext();
    const pixel = new Uint8Array(4);
    const once = () => {
      gl.render(scene, camera);
      context.readPixels(0, 0, 1, 1, context.RGBA, context.UNSIGNED_BYTE, pixel);
    };
    for (let i = 0; i < 5; i++) once();
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      once();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return { median: times[Math.floor(times.length / 2)]!, p90: times[Math.floor(times.length * 0.9)]! };
  }, runs);

/** A canvas frame with the halo mesh hidden (the wall patches read the lit surfaces, not the glow drawn over them). */
async function frameWithoutHalos(page: Page) {
  const setHalos = (visible: boolean) =>
    page.evaluate((visible) => {
      (window as any).__root().scene.getObjectByName('fixture-halos').visible = visible;
    }, visible);
  await setHalos(false);
  await page.waitForTimeout(300);
  const img = await frame(page, null);
  await setHalos(true);
  await page.waitForTimeout(300);
  return img;
}

const setAllLamps = async (page: Page, on: boolean) => {
  await page.evaluate((on) => (window as any).__store.getState().setAllFixturesOn(on), on);
  await page.waitForTimeout(1200);
};

test('LV-10: 20 fixtures keep placement legible and produce real wall light with bounded live shadows', async ({ page }, info) => {
  const view = info.project.name === 'desktop' ? 'desktop' : 'mobile';
  await open(page, view, 'd2');
  const cdp = await page.context().newCDPSession(page);
  const result: Record<string, unknown> = { project: info.project.name };

  for (const mode of ['day', 'night'] as const) {
    if (mode === 'night') {
      await page.evaluate(() => (window as any).__store.getState().setExteriorLight({ mode: 'MOON', intensity: 0.1, colorTemp: 6500 }, { transient: false }));
      await page.waitForTimeout(1500);
    }
    await setLightingView(page, 'placement');
    await expectNoHalos(page);
    await setAllLamps(page, true);
    const onFacts = await rigFacts(page);
    const onImg = await frame(page, `fixtures-${mode}-plain`);
    const onWalls = await measure(page, onImg, view);
    await setAllLamps(page, false);
    const offFacts = await rigFacts(page);
    const offImg = await frame(page, `fixtures-${mode}-off`);
    const offWalls = await measure(page, offImg, view);
    await setAllLamps(page, true);
    const againFacts = await rigFacts(page);

    await setLightingView(page, 'live');
    await expectNoHalos(page);
    const active = await lightingState(page);
    expect(active).toMatchObject({ bound: false, live: true });
    const points = active!.sources.filter((l) => l.kind === 'PointLight');
    const spots = active!.sources.filter((l) => l.kind === 'SpotLight');
    expect(points).toHaveLength(view === 'desktop' ? 8 : 5);
    expect(spots).toHaveLength(view === 'desktop' ? 4 : 2);
    expect(points.filter((l) => l.shadow)).toHaveLength(view === 'desktop' ? 3 : 1);
    expect(spots.filter((l) => l.shadow)).toHaveLength(1);
    const lit = await rigFacts(page);
    const liveOn = await measure(page, await frame(page, 'fixtures-' + mode + '-live-on'), view);
    await setAllLamps(page, false);
    await expect.poll(() => lightingState(page)).toMatchObject({ live: true, sources: [] });
    await expectNoHalos(page);
    const liveOff = await measure(page, await frame(page, 'fixtures-' + mode + '-live-off'), view);
    await setAllLamps(page, true);
    await expect.poll(async () => (await lightingState(page))?.sources).toEqual(active!.sources);
    const relit = await rigFacts(page);
    expect(relit.programs).toBe(lit.programs);

    let timing: { cpuThrottle: number; onMs: { median: number; p90: number }; offMs: { median: number; p90: number }; deltaMedianMs: number } | undefined;
    if (mode === 'day') {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const on = await renderTimes(page);
      await setAllLamps(page, false);
      const off = await renderTimes(page);
      await setAllLamps(page, true);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      timing = { cpuThrottle: 4, onMs: on, offMs: off, deltaMedianMs: Math.round((on.median - off.median) * 100) / 100 };
    }

    result[mode] = { onFacts, offFacts, againFacts, onWalls, offWalls, active, lit, relit, liveOn, liveOff, timing };
    console.log(JSON.stringify({ view, mode, liveOn, liveOff, timing }));
    if (shots) writeFileSync(join(shots, `${info.project.name}-fixtures-numbers.json`), `${JSON.stringify(result, null, 2)}\n`);

    for (const facts of [onFacts, offFacts, againFacts]) {
      // Hemisphere + ambient + one directional, one shadow caster (the key), its map size as in 03a.
      expect(facts.lightCount).toBe(3);
      expect(facts.lights).toEqual({ HemisphereLight: 1, AmbientLight: 1, DirectionalLight: 1 });
      expect(facts.anyCasters).toBe(1);
      expect(facts.casters).toBe(1);
      expect(facts.mapSize).toBe(info.project.name === 'desktop' ? 2048 : 1024);
    }
    // No shader program is added or dropped by switching 20 lamps (off after on, and on again).
    expect(onFacts.programs).toBeGreaterThan(0);
    expect(offFacts.programs).toBe(onFacts.programs);
    expect(againFacts.programs).toBe(onFacts.programs);
    // Matched wall patches must respond to actual direct light without any screen-space halo.
    expect(liveOn.back - liveOff.back).toBeGreaterThan(5);
    expect(liveOn.left - liveOff.left).toBeGreaterThan(5);
    expect(liveOn.ceiling - liveOff.ceiling).toBeGreaterThan(1);

    const [lo, hi] = mode === 'day' ? [175, 225] : [90, 150];
    for (const walls of [onWalls, offWalls]) {
      for (const wall of [walls.back, walls.left]) {
        expect(wall).toBeGreaterThanOrEqual(lo);
        expect(wall).toBeLessThanOrEqual(hi);
      }
      expect(Math.abs(walls.back - walls.left)).toBeLessThanOrEqual(20);
    }
    // Placement remains independent of lamp switches.
    expect(Math.abs(onWalls.back - offWalls.back)).toBeLessThanOrEqual(3);
    expect(Math.abs(onWalls.left - offWalls.left)).toBeLessThanOrEqual(3);
    // A delta, not a device claim (headless GPU is not throttled): only a loose bound.
    if (timing) expect(timing.onMs.median).toBeLessThanOrEqual(Math.max(timing.offMs.median * 1.5, timing.offMs.median + 4));
  }
});

test('LV-10 inspection: local time, solo, profiles, keyboard workplane and five distinct Kelvin-controlled sources', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const view = info.project.name === 'desktop' ? 'desktop' : 'mobile';
  await open(page, view, 'd2');
  const saved = () => page.evaluate(() => {
    const { scene, version } = (window as any).__store.getState();
    return JSON.stringify({ scene, version });
  });
  const before = await saved();
  await page.getByRole('button', { name: /Özelleştir/i }).first().click();
  await page.getByRole('menuitem', { name: /Aydınlatma/i }).or(page.getByRole('button', { name: /Aydınlatma/i })).first().click();
  const inspection = page.getByTestId('lighting-inspection');
  await expect(inspection).toBeVisible();
  await inspection.getByRole('button', { name: 'Canlı', exact: true }).click();
  await inspection.getByRole('button', { name: 'Gece', exact: true }).click();
  await expect(inspection.locator('[data-light-mode]')).toHaveAttribute('data-light-mode', 'live');
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, info.project.name + '-inspection-' + name + '.png'), scale: 'css' });
  };
  await waitFrames(page);
  await shot('overview');
  await inspection.getByTestId('workplane-toggle').click();
  const map = page.getByTestId('workplane-map');
  await expect(map).toBeVisible();
  await expect(map).toContainText(/IES profili kullanılan armatür sayısı [1-9]\d* \/ 20/, { timeout: 15_000 });
  const active = map.locator('[role="gridcell"][aria-selected="true"]');
  const current = await active.getAttribute('aria-label');
  await active.press('ArrowDown');
  await expect(active).not.toHaveAttribute('aria-label', current!);
  await expect(active).toBeFocused();
  const height = map.getByRole('slider');
  await expect(height).toHaveValue('75');
  const stats = await map.locator('b').last().textContent();
  await map.getByRole('button', { name: '90 cm', exact: true }).click();
  await expect(height).toHaveValue('90');
  await expect(map.locator('b').last()).not.toHaveText(stats!);
  await map.getByRole('grid').scrollIntoViewIfNeeded();
  expect(await map.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await shot('map');
  await inspection.getByTestId('workplane-toggle').click();
  const item = page.locator('section').filter({ has: page.getByText('Avize', { exact: true }) }).last();
  const solo = item.getByTestId('lighting-solo');
  await solo.click();
  await expect(solo).toHaveAttribute('aria-pressed', 'true');
  const sources = async () => (await lightingState(page))?.sources ?? [];
  await expect.poll(sources).toHaveLength(5);
  const initial = await sources();
  expect(initial.every((s) => s.id === 'chandelier')).toBe(true);
  expect(new Set(initial.map((s) => s.position.join(','))).size).toBe(5);
  expect(initial.every(({ position: [x, , z] }) => Math.hypot(x! - 4, z! - 2) > 0.06)).toBe(true);
  await expectNoHalos(page);
  expect(await saved()).toBe(before);
  await item.getByRole('button', { name: /2700 K/ }).click();
  await expect(item.getByTestId('fixture-flux')).toContainText('2700 K');
  await expect.poll(async () => (await sources())[0]?.colour[2]).toBeLessThan(0.6);
  const warm = await sources();
  const inspectCups = () => page.evaluate(() => {
    const group = (window as any).__root().scene.getObjectByName('placed-item-chandelier');
    const shade = group?.getObjectByName('inferred-opal-cups');
    if (!shade) return null;
    return {
      emit: shade.material.emissive.toArray(), glow: shade.material.emissiveIntensity,
      opal: shade.geometry.index.count / 3, hardware: shade.parent.geometry.index.count / 3,
      shadow: [shade.castShadow, shade.parent.castShadow], metalGlow: shade.parent.material.emissive.getHex(),
    };
  });
  const amber = cupDirectory ? await inspectCups() : null;
  if (cupDirectory) {
    expect(amber).toMatchObject({ shadow: [false, true], metalGlow: 0 });
    expect(amber!.opal + amber!.hardware).toBe(view === 'desktop' ? 50_000 : 25_000);
    expect(amber!.glow).toBeGreaterThan(0);
    // The asset's pivot and the centre of its five cups differ by 25.7 mm in X.
    for (const { position: [x, y, z] } of warm) {
      expect(Math.hypot(x! - 4 + 0.0257, z! - 2)).toBeCloseTo(0.257, 2);
      expect(y).toBeCloseTo(H - chandelierSize.height + 0.15169, 3);
    }
    await frame(page, 'cups-2700K');
  }
  await shot('2700K');
  await item.getByRole('button', { name: '6500 K', exact: true }).click();
  await expect(item.getByTestId('fixture-flux')).toContainText('6500 K');
  await expect.poll(async () => (await sources())[0]?.colour[2]).toBeGreaterThan(0.8);
  const cold = await sources();
  expect(cold.map((s) => s.position)).toEqual(warm.map((s) => s.position));
  expect(cold.map((s) => s.intensity)).toEqual(warm.map((s) => s.intensity));
  expect(cold.every((s, i) => s.colour[2]! > warm[i]!.colour[2]!)).toBe(true);
  expect(await item.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  if (cupDirectory) {
    const white = await inspectCups();
    expect(white!.emit[2]).toBeGreaterThan(amber!.emit[2]);
    expect(white!.glow).toBeCloseTo(amber!.glow);
    await frame(page, 'cups-6500K');
    if (shots) writeFileSync(join(shots, view + '-cups.json'), JSON.stringify({ warm, cold, amber, white }, null, 2));
  }
  await shot('6500K');
  await solo.click();
  await expect.poll(async () => (await sources()).some((s) => s.id !== 'chandelier')).toBe(true);
  // Re-selecting the already saved time cancels a local override without a new design command.
  const afterEdit = await saved();
  await page.getByRole('radio', { name: 'Gündüz', exact: true }).click();
  await expect(inspection.getByRole('button', { name: 'Tasarım', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await saved()).toBe(afterEdit);
  expect(errors).toEqual([]);
});

/**
 * The window's glass as seen through the live camera: the pane inside the frame (`OPENING_FRAME_WIDTH` 0.06 m) inset 3 cm more, on the
 * wall's room-side plane, as a CSS-px quad (null when a corner is off screen).
 */
const GLASS_INSET = 0.06 + 0.03;
const glassQuad = (page: Page) =>
  project(page, [
    [WINDOW.offset + GLASS_INSET, WINDOW.sillHeight + GLASS_INSET, 0],
    [WINDOW.offset + WINDOW.width - GLASS_INSET, WINDOW.sillHeight + GLASS_INSET, 0],
    [WINDOW.offset + WINDOW.width - GLASS_INSET, WINDOW.sillHeight + WINDOW.height - GLASS_INSET, 0],
    [WINDOW.offset + GLASS_INSET, WINDOW.sillHeight + WINDOW.height - GLASS_INSET, 0],
  ]);

/** Every pixel (screenshot px) inside a convex CSS-px quad: min luma, mean RGB, count. */
function quadPixels(img: Frame, quad: [number, number][]) {
  const pts = quad.map(([x, y]) => [x * img.scale, y * img.scale] as [number, number]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const inside = (x: number, y: number) => {
    let sign = 0;
    for (let k = 0; k < pts.length; k++) {
      const [ax, ay] = pts[k]!;
      const [bx, by] = pts[(k + 1) % pts.length]!;
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (cross === 0) continue;
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
    return true;
  };
  let n = 0;
  let minLuma = Infinity;
  const sum = [0, 0, 0];
  for (let y = Math.ceil(Math.min(...ys)); y < Math.floor(Math.max(...ys)); y++)
    for (let x = Math.ceil(Math.min(...xs)); x < Math.floor(Math.max(...xs)); x++) {
      if (!inside(x + 0.5, y + 0.5)) continue;
      const i = (y * img.width + x) * 4;
      minLuma = Math.min(minLuma, lumaAt(img, i));
      sum[0] += img.data[i]!;
      sum[1] += img.data[i + 1]!;
      sum[2] += img.data[i + 2]!;
      n++;
    }
  const mean = sum.map((v) => Math.round((v / n) * 10) / 10) as [number, number, number];
  return { pixels: n, minLuma: Math.round(minLuma * 10) / 10, mean, meanLuma: Math.round((0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2]) * 10) / 10 };
}

/** The window night sky cards in the scene, and how many of them are drawn now (every ancestor visible). */
const nightSkyCards = (page: Page) =>
  page.evaluate(() => {
    let total = 0;
    let shown = 0;
    (window as any).__root().scene.traverse((o: any) => {
      if (o.name !== 'window-night-sky') return;
      total++;
      let visible = true;
      for (let c = o; c; c = c.parent) visible &&= c.visible;
      if (visible) shown++;
    });
    return { total, shown };
  });

const MOON = { mode: 'MOON', intensity: 0.1, colorTemp: 6500 };
/**
 * The day glass of this room before S1-03c: mean sRGB over `glassQuad`, halos hidden, measured on 8fc79ee8d with this same test
 * (2026-12-08). Night then read 161 / 164 / 166 (desktop): the grey scene background through 35 % glass.
 */
const DAY_GLASS_BEFORE_03C: Record<keyof typeof CAMERAS, [number, number, number]> = { desktop: [211.4, 216, 219.6], mobile: [211, 215.5, 218.9] };

test('S1-03c night look: the window shows a deep-blue night sky with no near-black pixel; by day it is unchanged', async ({ page }, info) => {
  const view = info.project.name === 'desktop' ? 'desktop' : 'mobile';
  await open(page, view, 'd3');
  await setAllLamps(page, true);
  const quad = await glassQuad(page);
  for (const [k, p] of quad.entries()) expect(p, `glass corner ${k} on screen`).not.toBeNull();
  const corners = quad as [number, number][];

  const dayCards = await nightSkyCards(page);
  await frame(page, '03c-day');
  const day = quadPixels(await frameWithoutHalos(page), corners);

  await page.evaluate((moon) => (window as any).__store.getState().setExteriorLight(moon, { transient: false }), MOON);
  await page.waitForTimeout(1500);
  const nightCards = await nightSkyCards(page);
  await frame(page, '03c-night');
  const night = quadPixels(await frameWithoutHalos(page), corners);

  await page.evaluate(() => (window as any).__store.getState().setExteriorLight({ mode: 'SUN', intensity: 1, colorTemp: null }, { transient: false }));
  await page.waitForTimeout(1500);
  const dayAgain = quadPixels(await frameWithoutHalos(page), corners);
  const dayAgainCards = await nightSkyCards(page);

  const result = { project: info.project.name, quad: corners, cards: { day: dayCards, night: nightCards, dayAgain: dayAgainCards }, day, night, dayAgain };
  console.log(JSON.stringify(result));
  if (shots) writeFileSync(join(shots, `${info.project.name}-03c-numbers.json`), `${JSON.stringify(result, null, 2)}\n`);

  expect(day.pixels).toBeGreaterThan(500);
  // Night: one card per window, drawn; every glass pixel at luma ≥ 10 and the glass blue-dominant on average.
  expect(nightCards).toEqual({ total: 1, shown: 1 });
  expect(night.minLuma).toBeGreaterThanOrEqual(10);
  expect(night.mean[2]).toBeGreaterThan(night.mean[0]);
  expect(night.mean[2]).toBeGreaterThan(night.mean[1]);
  // Day: no card at all, before and after a night, and the glass reads as it did before 03c (measured on 8fc79ee8d, ± 2 levels).
  expect(dayCards.total).toBe(0);
  expect(dayAgainCards.total).toBe(0);
  for (let c = 0; c < 3; c++) {
    expect(Math.abs(dayAgain.mean[c]! - day.mean[c]!)).toBeLessThanOrEqual(1);
    expect(Math.abs(day.mean[c]! - DAY_GLASS_BEFORE_03C[view][c]!)).toBeLessThanOrEqual(2);
  }
});
