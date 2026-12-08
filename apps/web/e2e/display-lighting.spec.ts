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

// pngjs (MIT, a devDependency of the web app) ships no types: required through createRequire with the one call used here.
const { PNG } = createRequire(import.meta.url)('pngjs') as {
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
