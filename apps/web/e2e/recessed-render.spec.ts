import { PerspectiveCamera, Vector3 } from 'three';
import { overheadPose } from '../src/editor/three/cameraTransition';
import { topViewDistanceToFit } from '../src/editor/three/zoom';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { SceneDocument } from '@keyif/scene-schema';
import type { HarnessConfig, Rgb } from './harness/recessHarness';

/**
 * CV2-09b2 recess rendering, desktop + mobile (Pixel 7) projects. Not part of CI: it runs only inside the reviewed isolated
 * runner `/private/tmp/catalog-cv2-09b2/stack.cjs` (API 3101 with `RECESS_ENABLED=true` for that process only, web 5274,
 * keyif_catalog_e2e, Redis DB 6, bucket keyif-catalog), serially with retries 0. The fixture contract is the 09b1 one
 * (`recessed-placement.spec.ts`) plus `designs`: saved scenarios `two`, `rotated`, `instances`, `colour`, `five` whose
 * items already stand at their derived base. Asset urls point at http://127.0.0.1:5274/cv2-09b2-assets/<name>.glb and are
 * answered below with owned procedural meshes (a tan worktop, a blue bowl floor), so a blue pixel on screen can only be the
 * bowl seen through a hole cut in the worktop.
 *
 * Part 1 (harness): the real recessMaterials.ts in a real WebGL context, pixel probes of the colour pass (lit and unlit)
 * and the directional/spot/point shadow passes with a negative control that skips the discard. Part 2 (editor): the saved
 * scenarios in the real editor, 3D-top and 2D (orthographic remount), picking through the hole, preview and delete/undo.
 */
interface FixtureProduct {
  id: string;
  name: string;
  width: number;
  depth: number;
  height: number;
  recessDepth: number;
}
interface Fixture {
  email: string;
  password: string;
  designId: string;
  scene: SceneDocument;
  designs: Record<'two' | 'rotated' | 'instances' | 'colour' | 'five', { id: string; scene: SceneDocument }>;
  ledgerPath: string;
  products: Record<'worktop' | 'vanity' | 'sink' | 'hob' | 'basin' | 'tap', FixtureProduct>;
}
const require = createRequire(import.meta.url);
function fixtures(): {
  createFixture: (project: string) => Promise<Fixture>;
  cleanupFixture: (path: string) => Promise<void>;
} {
  if (process.env.CV2_09B2_STACK_REVIEWED !== '1')
    throw Error('Run only with the reviewed isolated runner');
  return require('/private/tmp/catalog-cv2-09b2/fixtures.cjs');
}

/** GLB 2.0 with an embedded buffer: owned axis-aligned boxes (centre-bottom origin), one material each. */
function proceduralGlb(boxes: { width: number; height: number; depth: number; y: number; color: [number, number, number] }[]) {
  const primitives: unknown[] = [];
  const materials: unknown[] = [];
  const accessors: unknown[] = [];
  const bufferViews: unknown[] = [];
  const chunks: Buffer[] = [];
  let offset = 0;
  boxes.forEach((box, index) => {
    const w = box.width / 2;
    const d = box.depth / 2;
    const y0 = box.y;
    const y1 = box.y + box.height;
    const points = new Float32Array([-w, y0, -d, w, y0, -d, w, y1, -d, -w, y1, -d, -w, y0, d, w, y0, d, w, y1, d, -w, y1, d]);
    const faces = new Uint16Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
    const pointBuffer = Buffer.from(points.buffer);
    const faceBuffer = Buffer.from(faces.buffer);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: pointBuffer.length, target: 34962 });
    const pointView = bufferViews.length - 1;
    chunks.push(pointBuffer);
    offset += pointBuffer.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: faceBuffer.length, target: 34963 });
    const faceView = bufferViews.length - 1;
    chunks.push(faceBuffer);
    offset += faceBuffer.length;
    accessors.push({ bufferView: pointView, componentType: 5126, count: 8, type: 'VEC3', min: [-w, y0, -d], max: [w, y1, d] });
    accessors.push({ bufferView: faceView, componentType: 5123, count: faces.length, type: 'SCALAR' });
    materials.push({ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [...box.color, 1], metallicFactor: 0, roughnessFactor: 0.8 } });
    primitives.push({ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: index });
  });
  const buffer = Buffer.concat(chunks);
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives }],
    materials,
    buffers: [{ byteLength: buffer.length, uri: 'data:application/octet-stream;base64,' + buffer.toString('base64') }],
    bufferViews,
    accessors,
  });
}
const TAN: [number, number, number] = [0.65, 0.5, 0.3];
const BLUE: [number, number, number] = [0.05, 0.2, 0.9];
function glbFor(name: string, dims: FixtureProduct) {
  // Hosts: one tan body. Recessed products: only the bowl floor (full footprint), so the host top hides it unless it is cut.
  if (name === 'worktop' || name === 'vanity') return proceduralGlb([{ width: dims.width, height: dims.height, depth: dims.depth, y: 0, color: TAN }]);
  if (name === 'sink' || name === 'basin' || name === 'hob') return proceduralGlb([{ width: dims.width, height: 0.03, depth: dims.depth, y: 0, color: BLUE }]);
  return proceduralGlb([{ width: dims.width, height: dims.height, depth: dims.depth, y: 0, color: TAN }]);
}

const isBlue = ([r, g, b]: Rgb) => b > r * 1.5 + 15 && b > g + 10;
const isTan = ([r, , b]: Rgb) => r - b > 25;
const isGrey = ([r, , b]: Rgb) => Math.abs(r - b) < 25;
const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Records every shader/program failure the page logs; a compile error in any pass fails the test. */
function watchShaders(page: Page) {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /WebGLProgram|Shader Error|THREE\./.test(message.text())) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

// ---------------------------------------------------------------------------------------------------------------------
// Part 1: shader harness (real WebGL, real recessMaterials.ts)
// ---------------------------------------------------------------------------------------------------------------------
async function openHarness(page: Page) {
  const errors = watchShaders(page);
  await page.goto('/e2e/harness/recess-harness.html');
  await page.waitForFunction(() => 'recessHarness' in window);
  // WebGL availability is asserted first: an unsupported or fallback context can never pass.
  expect(await page.evaluate(() => window.recessHarness.webgl2)).toBe(true);
  return errors;
}
async function probe(page: Page, config: HarnessConfig) {
  return page.evaluate((c) => window.recessHarness.run(c), config);
}
/** Screenshots are attached to the report and kept in the runner's private run directory (evidence for the validation record). */
async function keepShot(info: TestInfo, name: string, body: Buffer) {
  await info.attach(name, { body, contentType: 'image/png' });
  const dir = process.env.CV2_09B2_RUN_DIR;
  if (!dir) return;
  mkdirSync(`${dir}/screenshots`, { recursive: true, mode: 0o700 });
  writeFileSync(`${dir}/screenshots/${info.project.name}-${name}`, body, { mode: 0o600 });
}
async function attachCanvas(page: Page, info: TestInfo, name: string) {
  await keepShot(info, name, await page.locator('canvas').screenshot());
}

test.describe('shader harness', () => {
  test('colour pass, lit: the hole shows what is below, the rim stays; the negative control shows no hole', async ({ page }, info) => {
    const errors = await openHarness(page);
    const cut = await probe(page, { host: 'slab', light: 'ambient', mask: true });
    expect(cut.unsupported).toBe(0);
    expect(isGrey(cut.probes.hole!), `hole ${cut.probes.hole}`).toBe(true);
    expect(isTan(cut.probes.rim!), `rim ${cut.probes.rim}`).toBe(true);
    expect(isTan(cut.probes.rimX!), `rimX ${cut.probes.rimX}`).toBe(true);
    await attachCanvas(page, info, 'lit-above-with-hole.png');
    const control = await probe(page, { host: 'slab', light: 'ambient', mask: false });
    expect(isTan(control.probes.hole!), `control hole ${control.probes.hole}`).toBe(true);
    await attachCanvas(page, info, 'lit-above-negative-control.png');
    expect(errors).toEqual([]);
  });

  test('colour pass, unlit (MeshBasicMaterial): same hole and rim', async ({ page }) => {
    const errors = await openHarness(page);
    const cut = await probe(page, { host: 'slab-basic', light: 'ambient', mask: true });
    expect(isGrey(cut.probes.hole!)).toBe(true);
    expect(isTan(cut.probes.rim!)).toBe(true);
    expect(isTan((await probe(page, { host: 'slab-basic', light: 'ambient', mask: false })).probes.hole!)).toBe(true);
    expect(errors).toEqual([]);
  });

  test('material arrays (six faces) and a transparent single material are cut the same way', async ({ page }) => {
    const errors = await openHarness(page);
    for (const host of ['slab-six', 'slab-transparent'] as const) {
      const cut = await probe(page, { host, light: 'ambient', mask: true });
      expect(isGrey(cut.probes.hole!), `${host} hole ${cut.probes.hole}`).toBe(true);
      expect(isTan(cut.probes.rim!), `${host} rim ${cut.probes.rim}`).toBe(true);
      expect(isTan((await probe(page, { host, light: 'ambient', mask: false })).probes.hole!), `${host} control`).toBe(true);
    }
    expect(errors).toEqual([]);
  });

  test('a rotated host inside nested transforms: the opening follows the world rectangle', async ({ page }, info) => {
    const errors = await openHarness(page);
    for (const yaw of [0.6, Math.PI / 2, -1.1]) {
      const cut = await probe(page, { host: 'slab', light: 'ambient', mask: true, yaw });
      expect(isGrey(cut.probes.hole!), `yaw ${yaw} hole ${cut.probes.hole}`).toBe(true);
      expect(isTan(cut.probes.rim!), `yaw ${yaw} rim ${cut.probes.rim}`).toBe(true);
      expect(isTan(cut.probes.rimX!), `yaw ${yaw} rimX ${cut.probes.rimX}`).toBe(true);
    }
    await probe(page, { host: 'slab', light: 'ambient', mask: true, yaw: 0.6 });
    await attachCanvas(page, info, 'rotated-above.png');
    expect(errors).toEqual([]);
  });

  test('the bowl is visible through the hole, the cabinet below the band stays, and the band limits the cut', async ({ page }, info) => {
    const errors = await openHarness(page);
    const bowl = await probe(page, { host: 'cabinet-bowl', light: 'ambient', mask: true });
    expect(isBlue(bowl.probes.hole!), `bowl ${bowl.probes.hole}`).toBe(true);
    expect(isTan(bowl.probes.rim!)).toBe(true);
    await attachCanvas(page, info, 'bowl-above.png');
    // Without the discard the host top hides the bowl completely.
    expect(isBlue((await probe(page, { host: 'cabinet-bowl', light: 'ambient', mask: false })).probes.hole!)).toBe(false);
    // Cabinet below the band: inside the hole's rectangle but under yMin the cabinet body is intact (its inside is seen).
    const inside = await probe(page, { host: 'cabinet', light: 'ambient', mask: true, depth: 0.2 });
    expect(isTan(inside.probes.hole!), `cabinet interior ${inside.probes.hole}`).toBe(true);
    // A band reaching the floor removes that cabinet interior too: the band, not the rectangle alone, decides.
    const deep = await probe(page, { host: 'cabinet', light: 'ambient', mask: true, depth: 1.2 });
    expect(isGrey(deep.probes.hole!), `deep band ${deep.probes.hole}`).toBe(true);
    expect(errors).toEqual([]);
  });

  for (const light of ['directional', 'spot', 'point'] as const) {
    test(`${light} shadow pass: light passes through the hole, the shadow side stays dark, the control stays dark`, async ({ page }, info) => {
      const errors = await openHarness(page);
      const cut = await probe(page, { host: 'slab', light, mask: true });
      const lit = luma(cut.probes.patch!);
      const dark = luma(cut.probes.shadow!);
      const darkFar = luma(cut.probes.shadowFar!);
      expect(lit - dark, `${light} patch ${cut.probes.patch} shadow ${cut.probes.shadow}`).toBeGreaterThan(25);
      expect(lit - darkFar, `${light} patch ${cut.probes.patch} shadowFar ${cut.probes.shadowFar}`).toBeGreaterThan(25);
      expect(Math.abs(dark - darkFar)).toBeLessThan(15);
      await attachCanvas(page, info, `${light}-shadow-side-with-hole.png`);
      const control = await probe(page, { host: 'slab', light, mask: false });
      // The very same probes, discard never installed: the hole casts a full shadow, so the patch is as dark as its neighbours.
      expect(luma(control.probes.patch!) - luma(control.probes.shadow!), `${light} control`).toBeLessThan(12);
      expect(Math.abs(luma(control.probes.patch!) - dark)).toBeLessThan(20);
      await attachCanvas(page, info, `${light}-shadow-side-negative-control.png`);
      expect(errors).toEqual([]);
    });
  }

  test('rotated host through the shadow passes', async ({ page }) => {
    const errors = await openHarness(page);
    for (const light of ['directional', 'spot', 'point'] as const) {
      const cut = await probe(page, { host: 'slab', light, mask: true, yaw: 0.35 });
      expect(luma(cut.probes.patch!) - luma(cut.probes.shadow!), `${light} rotated ${cut.probes.patch} ${cut.probes.shadow}`).toBeGreaterThan(20);
    }
    expect(errors).toEqual([]);
  });

  test('resource gates: warmed program count is stable, programs and owned materials are released, frame time recorded', async ({ page }, info) => {
    const errors = await openHarness(page);
    const result = await page.evaluate(() => window.recessHarness.resources());
    await info.attach('recess-resources.json', { body: JSON.stringify({ project: info.project.name, ...result }, null, 2), contentType: 'application/json' });
    console.log(`RESOURCES ${info.project.name} ${JSON.stringify(result)}`);
    if (process.env.CV2_09B2_RUN_DIR)
      writeFileSync(`${process.env.CV2_09B2_RUN_DIR}/resources-${info.project.name}.json`, JSON.stringify(result, null, 2), { mode: 0o600 });
    expect(result.hostOpeningPrograms, 'count/pose changes on the host add no program').toEqual([result.hostOnlyPrograms]);
    expect(result.mountedPrograms, 'every added instance reuses the warmed programs').toEqual([result.withInstancePrograms]);
    expect(result.removedPrograms, 'removing it returns to the host-only set').toEqual([result.afterFirstRemovalPrograms]);
    expect(result.afterFirstRemovalPrograms).toBe(result.hostOnlyPrograms);
    expect(result.ownedWhileMounted).toBeGreaterThan(0);
    expect(result.ownedAfter, 'owned depth/distance materials are disposed').toBe(0);
    expect(result.afterUnmountPrograms, 'programs return to the floor-only baseline after unmount').toBe(result.baselinePrograms);
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Part 2: the real editor
// ---------------------------------------------------------------------------------------------------------------------
interface Cluster {
  cx: number;
  cy: number;
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}
/** Decode a PNG in the page and return the blue connected regions (CSS pixels, relative to the canvas) and a colour sampler. */
async function analyse(page: Page, png: Buffer, samples: { x: number; y: number }[] = []) {
  return page.evaluate(
    async ({ base64, points }) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();
      const surface = document.createElement('canvas');
      surface.width = image.width;
      surface.height = image.height;
      const context = surface.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
      const blue = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) {
        const r = data[i * 4]!;
        const g = data[i * 4 + 1]!;
        const b = data[i * 4 + 2]!;
        blue[i] = b > r * 1.5 + 15 && b > g + 10 ? 1 : 0;
      }
      const seen = new Uint8Array(width * height);
      const clusters: { cx: number; cy: number; area: number; minX: number; maxX: number; minY: number; maxY: number }[] = [];
      for (let start = 0; start < width * height; start++) {
        if (!blue[start] || seen[start]) continue;
        const stack = [start];
        seen[start] = 1;
        let area = 0, sx = 0, sy = 0, minX = width, maxX = 0, minY = height, maxY = 0;
        while (stack.length) {
          const at = stack.pop()!;
          const x = at % width;
          const y = (at / width) | 0;
          area++; sx += x; sy += y;
          if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const next = ny * width + nx;
            if (blue[next] && !seen[next]) { seen[next] = 1; stack.push(next); }
          }
        }
        if (area >= 60) clusters.push({ cx: sx / area, cy: sy / area, area, minX, maxX, minY, maxY });
      }
      const rgb = points.map(({ x, y }) => {
        const at = (Math.round(y) * width + Math.round(x)) * 4;
        return [data[at]!, data[at + 1]!, data[at + 2]!] as [number, number, number];
      });
      return { clusters, rgb, width, height };
    },
    { base64: png.toString('base64'), points: samples },
  );
}
const canvasShot = (page: Page) => page.locator('canvas').screenshot({ scale: 'css' });

async function topScreenPoint(page: Page, x: number, z: number, y: number) {
  const rect = await page.locator('canvas').boundingBox();
  expect(rect).not.toBeNull();
  const aspect = rect!.width / rect!.height;
  const pose = overheadPose([4, 4], 3 + topViewDistanceToFit(8, aspect), 50);
  const camera = new PerspectiveCamera(50, aspect, 0.05, 200);
  camera.position.fromArray(pose.position);
  camera.lookAt(new Vector3(...pose.target));
  camera.updateMatrixWorld();
  const point = new Vector3(x, y, z).project(camera);
  return { x: rect!.x + ((point.x + 1) * rect!.width) / 2, y: rect!.y + ((1 - point.y) * rect!.height) / 2 };
}
async function waitForStableCamera(page: Page) {
  let previous = '';
  let stable = 0;
  await expect
    .poll(
      async () => {
        const frame = (await page.locator('canvas').screenshot()).toString('base64');
        stable = frame === previous ? stable + 1 : 0;
        previous = frame;
        return stable;
      },
      { intervals: [150], timeout: 20_000, message: 'camera render settles' },
    )
    .toBeGreaterThanOrEqual(2);
}
const tapAt = async (page: Page, project: string, point: { x: number; y: number }) =>
  project === 'mobile' ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y);

async function chooseMode(page: Page, label: string) {
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  await waitForStableCamera(page);
}

async function openDesign(page: Page, f: Fixture, designId: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/cv2-09b2-assets/*.glb', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)!.replace('.glb', '') as keyof Fixture['products'];
    await route.fulfill({ contentType: 'model/gltf+json', body: glbFor(name, f.products[name]!) });
  });
  const login = await page.request.post('/api/v1/auth/login', { data: { email: f.email, password: f.password } });
  expect(login.ok()).toBe(true);
  const { accessToken } = (await login.json()) as { accessToken: string };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    localStorage.setItem('i18nextLng', 'tr');
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await chooseMode(page, '3D üstten');
}

/** Wait until the canvas shows exactly `count` blue regions (models streamed in, hooks compiled), then return them. */
async function expectClusters(page: Page, count: number, message: string) {
  let last: Cluster[] = [];
  await expect
    .poll(
      async () => {
        last = (await analyse(page, await canvasShot(page))).clusters;
        return last.length;
      },
      { intervals: [300], timeout: 30_000, message },
    )
    .toBe(count);
  await waitForStableCamera(page);
  return (await analyse(page, await canvasShot(page))).clusters;
}

async function withFixture(info: TestInfo, work: (f: Fixture) => Promise<void>) {
  const helper = fixtures();
  let fixture: Fixture | undefined;
  try {
    fixture = await helper.createFixture(info.project.name);
    await work(fixture);
  } finally {
    if (fixture) await helper.cleanupFixture(fixture.ledgerPath);
  }
}
const attachShot = async (page: Page, info: TestInfo, name: string) => keepShot(info, name, await page.screenshot());

test.describe('editor', () => {
  test('two openings: the bowls show through the worktop, the rim stays; pick, delete and undo through the hole', async ({ page }, info) => {
    test.setTimeout(180_000);
    await withFixture(info, async (f) => {
      const errors = watchShaders(page);
      await openDesign(page, f, f.designs.two.id);
      const clusters = await expectClusters(page, 2, 'two bowls are visible through two holes');
      await attachShot(page, info, 'two-holes-above.png');
      // Intact rim: a pixel 14 css px to the right of each region, over the worktop, is tan and not the bowl.
      const rim = await analyse(page, await canvasShot(page), clusters.map((c) => ({ x: c.maxX + 14, y: c.cy })));
      rim.rgb.forEach((colour, index) => expect(isTan(colour), `rim beside hole ${index}: ${colour}`).toBe(true));
      // Pick through the hole (touch tap or mouse click): the recessed sink is selected, the host is not.
      const rect = (await page.locator('canvas').boundingBox())!;
      const target = [...clusters].sort((a, b) => a.cx - b.cx)[0]!;
      await tapAt(page, info.project.name, { x: rect.x + target.cx, y: rect.y + target.cy });
      await page.keyboard.press('Delete');
      await expect(page.getByRole('dialog', { name: 'Ürünü sil', exact: true })).toHaveCount(0); // a sink has no children
      await expectClusters(page, 1, 'deleting the picked sink closes one hole');
      await page.getByRole('button', { name: 'Geri al', exact: true }).click();
      await expectClusters(page, 2, 'undo restores the hole');
      // The rim selects the worktop, which carries two openings: the delete confirmation says so.
      const rimPoint = { x: rect.x + target.maxX + 40, y: rect.y + target.cy };
      await tapAt(page, info.project.name, rimPoint);
      await page.keyboard.press('Delete');
      const confirm = page.getByRole('dialog', { name: 'Ürünü sil', exact: true });
      await expect(confirm).toContainText('Üzerindeki 2 eşya da silinecek');
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      await expectClusters(page, 2, 'cancelling the host delete keeps both holes');
      expect(errors).toEqual([]);
    });
  });

  test('a rotated worktop: the hole is a rotated rectangle', async ({ page }, info) => {
    test.setTimeout(150_000);
    await withFixture(info, async (f) => {
      const errors = watchShaders(page);
      await openDesign(page, f, f.designs.rotated.id);
      const [hole] = await expectClusters(page, 1, 'one rotated hole');
      await attachShot(page, info, 'rotated-above.png');
      const ratio = (hole!.maxX - hole!.minX) / (hole!.maxY - hole!.minY);
      // 0.57 x 0.37 m at 45 degrees has an almost square bounding box; unrotated it would be about 1.5.
      expect(ratio).toBeGreaterThan(0.8);
      expect(ratio).toBeLessThan(1.25);
      expect(errors).toEqual([]);
    });
  });

  test('two independent hosts share one cached model with different holes', async ({ page }, info) => {
    test.setTimeout(150_000);
    await withFixture(info, async (f) => {
      const errors = watchShaders(page);
      await openDesign(page, f, f.designs.instances.id);
      const clusters = await expectClusters(page, 2, 'one hole per worktop');
      await attachShot(page, info, 'instances-above.png');
      const [left, right] = [...clusters].sort((a, b) => a.cx - b.cx);
      expect(left!.area / right!.area).toBeGreaterThan(1.2); // 0.57x0.37 sink on the left worktop, 0.42x0.32 basin on the right
      expect(errors).toEqual([]);
    });
  });

  test('a colour variant keeps its tint around the hole', async ({ page }, info) => {
    test.setTimeout(150_000);
    await withFixture(info, async (f) => {
      const errors = watchShaders(page);
      await openDesign(page, f, f.designs.colour.id);
      const [hole] = await expectClusters(page, 1, 'one hole in the red worktop');
      await attachShot(page, info, 'colour-above.png');
      const rim = await analyse(page, await canvasShot(page), [{ x: hole!.maxX + 14, y: hole!.cy }]);
      const [r, g, b] = rim.rgb[0]!;
      expect(r, `rim ${rim.rgb[0]}`).toBeGreaterThan(g + 50);
      expect(r).toBeGreaterThan(b + 50);
      expect(errors).toEqual([]);
    });
  });

  test('five openings: exactly four are drawn, the ID-order fifth stays closed, and the limitation is shown', async ({ page }, info) => {
    test.setTimeout(150_000);
    await withFixture(info, async (f) => {
      const errors = watchShaders(page);
      await openDesign(page, f, f.designs.five.id);
      const clusters = await expectClusters(page, 4, 'four of five bowls are visible');
      await attachShot(page, info, 'five-above.png');
      await expect(page.getByTestId('recess-overflow')).toHaveText(/Bu yüzeyde en fazla 4 açıklık gösterilebilir/);
      const guests = f.designs.five.scene.items.filter((i) => i.anchor === 'SURFACE').sort((a, b) => (a.id < b.id ? -1 : 1));
      const rect = (await page.locator('canvas').boundingBox())!;
      // Basins stand 0.6 m apart: a region belongs to a basin when it is within a third of that screen spacing.
      const first = await topScreenPoint(page, 1.85, 4, 0.9);
      const second = await topScreenPoint(page, 2.45, 4, 0.9);
      const tolerance = Math.hypot(first.x - second.x, first.y - second.y) / 3;
      const near = async (item: (typeof guests)[number]) => {
        const point = await topScreenPoint(page, item.position.x, item.position.z, 0.9);
        return clusters.some((c) => Math.hypot(rect.x + c.cx - point.x, rect.y + c.cy - point.y) < tolerance);
      };
      for (const item of guests.slice(0, 4)) expect(await near(item), `first four by ascending id: ${item.id}`).toBe(true);
      expect(await near(guests[4]!), 'fifth by id stays closed').toBe(false);
      expect(errors).toEqual([]);
    });
  });

  test('pick preview opens its hole and cancel closes it; the orthographic remount and the walkthrough stay consistent', async ({ page }, info) => {
    test.setTimeout(240_000);
    await withFixture(info, async (f) => {
      const errors = watchShaders(page);
      await openDesign(page, f, f.designs.two.id);
      await expectClusters(page, 2, 'saved holes');
      await page.getByRole('button', { name: /Ürün ekle/ }).click();
      const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
      await catalog.getByRole('searchbox', { name: 'Ara' }).fill(f.products.hob.name);
      await catalog.locator('button').filter({ hasText: f.products.hob.name }).filter({ hasText: 'Yüzey üstü' }).click();
      const status = page.getByTestId('surface-picker');
      await expect(status).toBeVisible();
      await expectClusters(page, 3, 'the derived preview opening is drawn on the active host');
      await attachShot(page, info, 'preview-above.png');
      await status.getByRole('button', { name: 'Vazgeç', exact: true }).click();
      await expectClusters(page, 2, 'cancel leaves no preview mask behind');
      // Orthographic canvas (remounted): the same holes.
      await chooseMode(page, '2D üstten');
      await expectClusters(page, 2, 'holes after the orthographic remount');
      await attachShot(page, info, 'two-holes-topdown.png');
      await chooseMode(page, '3D üstten');
      await expectClusters(page, 2, 'holes after returning to the perspective canvas');
      // Walkthrough: the scene-derived openings do not depend on the mode; only shader/runtime health is asserted here.
      await page.getByRole('button', { name: 'Kamera', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'Odada gez', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Sola dön' })).toBeVisible();
      await page.waitForTimeout(1500);
      await attachShot(page, info, 'walkthrough.png');
      await page.keyboard.press('Escape');
      await chooseMode(page, '3D üstten');
      await expectClusters(page, 2, 'holes after the walkthrough');
      expect(errors).toEqual([]);
    });
  });
});
