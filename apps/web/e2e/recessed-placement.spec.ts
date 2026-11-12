import { PerspectiveCamera, Vector3 } from 'three';
import { overheadPose } from '../src/editor/three/cameraTransition';
import { topViewDistanceToFit } from '../src/editor/three/zoom';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import type { SceneDocument } from '@keyif/scene-schema';

/**
 * CV2-09b1 recessed placement, desktop + mobile (Pixel 7). Not part of CI: it runs only inside the reviewed isolated
 * runner `/private/tmp/catalog-cv2-09b1/stack.cjs` (API 3101 with `RECESS_ENABLED=true` for that process only, web 5274,
 * keyif_catalog_e2e, Redis DB 6, bucket keyif-catalog), serially with retries 0. No seed product is used: every project
 * owns its rows and cleanup ledger (`fixtures.cjs` in the same directory, gated by CV2_09B1_STACK_REVIEWED=1).
 *
 * Fixture contract (createFixture(project) -> Fixture, cleanupFixture(ledgerPath)). Products, each with an owned category
 * + placement rule + current VALIDATED asset (original procedural boxes), recess metadata through the 09a1 asset path:
 *   worktop  FLOOR, 3.0x0.7x0.9, carriesItems + acceptsRecessed, bounds fallback (3 m: every tap target has a >=40 cm window)
 *   vanity   FLOOR, 1.2x0.55x0.85, carriesItems + acceptsRecessed
 *   sink     SURFACE, 0.6x0.4x0.25, recessDepth 0.2, recessShape RECTANGLE
 *   hob      SURFACE, 0.58x0.5x0.06, recessDepth 0.05, recessShape RECTANGLE
 *   basin    SURFACE, 0.45x0.35x0.2, recessDepth 0.15, recessShape RECTANGLE (inset basin)
 *   tap      SURFACE, 0.1x0.1x0.2, ordinary (no recess), standing on the worktop/vanity
 * `recessDepth` on a fixture product is the authored depth (0 = ordinary). Scene: worktop at (3,4), vanity at (6,4).
 * Asset URLs point at http://127.0.0.1:5274/cv2-09b1-assets/<name>.glb, intercepted below.
 * The mobile project drags with real touch events (CDP Input.dispatchTouchEvent).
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
  ledgerPath: string;
  products: Record<'worktop' | 'vanity' | 'sink' | 'hob' | 'basin' | 'tap', FixtureProduct>;
}
const require = createRequire(import.meta.url);
function fixtures(): {
  createFixture: (project: string) => Promise<Fixture>;
  cleanupFixture: (path: string) => Promise<void>;
} {
  if (process.env.CV2_09B1_STACK_REVIEWED !== '1')
    throw Error('Run only with the reviewed isolated runner');
  return require('/private/tmp/catalog-cv2-09b1/fixtures.cjs');
}

/** Valid GLTF2 with an embedded buffer; owned bottom-centred box, no third-party assets. */
function boxGltf(width: number, height: number, depth: number) {
  const w = width / 2;
  const d = depth / 2;
  const points = new Float32Array([-w, 0, -d, w, 0, -d, w, height, -d, -w, height, -d, -w, 0, d, w, 0, d, w, height, d, -w, height, d]);
  const indices = new Uint16Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  const buffer = Buffer.concat([Buffer.from(points.buffer), Buffer.from(indices.buffer)]);
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.65, 0.5, 0.3, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: buffer.length, uri: 'data:application/octet-stream;base64,' + buffer.toString('base64') }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: points.byteLength, target: 34962 },
      { buffer: 0, byteOffset: points.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-w, 0, -d], max: [w, height, d] },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
  });
}

async function readSaved(page: Page, id: string, token: string) {
  const response = await page.request.get(`/api/v1/designs/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  expect(response.ok()).toBe(true);
  return (await response.json()) as { scene: SceneDocument; validation: { ok: boolean; issues: unknown[] }; version: number };
}
async function save(page: Page, id: string) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/designs/' + id));
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect((await response.json()).validation.ok).toBe(true);
}
/** Screen position of a world point under the overhead camera the 3D-top view uses (same pure projection as the view). */
async function topScreenPoint(page: Page, x: number, z: number, y = 0.9) {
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
      { intervals: [150], timeout: 15_000, message: 'camera render settles before projecting host tops' },
    )
    .toBeGreaterThanOrEqual(2);
}
const tapAt = async (page: Page, project: string, point: { x: number; y: number }) =>
  project === 'mobile' ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y);

/** A drag with the project's own pointer: real touch events (CDP) on mobile, the mouse on desktop. */
async function dragAt(page: Page, project: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  if (project !== 'mobile') {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [] });
  await touch('touchStart', from);
  for (let step = 1; step <= 6; step++)
    await touch('touchMove', { x: from.x + ((to.x - from.x) * step) / 6, y: from.y + ((to.y - from.y) * step) / 6 });
  await touch('touchEnd');
  await cdp.detach();
}

async function addFromCatalog(page: Page, product: FixtureProduct) {
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill(product.name);
  await catalog.locator('button').filter({ hasText: product.name }).filter({ hasText: 'Yüzey üstü' }).click();
  await expect(catalog).toHaveCount(0);
  return page.getByTestId('surface-picker');
}

test('recessed basin and hob on a worktop, ordinary tap, drag, delete/undo, save and reload', async ({ page }, info) => {
  test.setTimeout(150_000);
  const helper = fixtures();
  let fixture: Fixture | undefined;
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    fixture = await helper.createFixture(info.project.name);
    const f = fixture;
    await page.route('**/cv2-09b1-assets/*.glb', async (route) => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1)!.replace('.glb', '') as keyof Fixture['products'];
      const dims = f.products[name]!;
      await route.fulfill({ contentType: 'model/gltf+json', body: boxGltf(dims.width, dims.height, dims.depth) });
    });
    const login = await page.request.post('/api/v1/auth/login', { data: { email: f.email, password: f.password } });
    expect(login.ok()).toBe(true);
    const { accessToken } = (await login.json()) as { accessToken: string };
    await page.goto('/');
    await page.evaluate((token) => {
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
      localStorage.setItem('i18nextLng', 'tr');
    }, accessToken);
    await page.goto(`/editor/${f.designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '3D üstten', exact: true }).click();
    await waitForStableCamera(page);

    const worktop = f.scene.items.find((i) => i.productId === f.products.worktop.id)!;
    const vanity = f.scene.items.find((i) => i.productId === f.products.vanity.id)!;
    const topOf = (name: 'worktop' | 'vanity') => f.products[name].height;

    // 1. Basin: deferred add, both roots offered (acceptsRecessed), the tapped root is confirmed, nothing saved before Place.
    const status = await addFromCatalog(page, f.products.sink);
    await expect(status).toBeVisible();
    await expect(status).toContainText('/ 2');
    expect((await readSaved(page, f.designId, accessToken)).scene.items).toHaveLength(f.scene.items.length);
    const hostPoint = await topScreenPoint(page, worktop.position.x - 0.5, worktop.position.z, topOf('worktop'));
    await tapAt(page, info.project.name, hostPoint);
    await expect(status).toContainText(f.products.worktop.name);
    await status.getByRole('button', { name: 'Yerleştir', exact: true }).click();
    await save(page, f.designId);
    let saved = await readSaved(page, f.designId, accessToken);
    const sink = saved.scene.items.find((i) => i.productId === f.products.sink.id)!;
    expect(sink.parentItemId).toBe(worktop.id);
    expect(sink.position.y).toBeCloseTo(topOf('worktop') - f.products.sink.recessDepth, 3);
    expect(saved.validation.ok).toBe(true);

    // 2. Hob: a second opening on the same root, never on the first one's spot.
    const hobStatus = await addFromCatalog(page, f.products.hob);
    await expect(hobStatus).toBeVisible();
    await tapAt(page, info.project.name, await topScreenPoint(page, worktop.position.x + 0.7, worktop.position.z, topOf('worktop')));
    await expect(hobStatus).not.toContainText('Kenardan');
    await hobStatus.getByRole('button', { name: 'Yerleştir', exact: true }).click();
    await save(page, f.designId);
    saved = await readSaved(page, f.designId, accessToken);
    const hob = saved.scene.items.find((i) => i.productId === f.products.hob.id)!;
    expect(hob.parentItemId).toBe(worktop.id);
    expect(hob.position.y).toBeCloseTo(topOf('worktop') - f.products.hob.recessDepth, 3);

    // 3. Ordinary tap on the vanity: an ordinary guest on its top, independent of the recess openings.
    const tapStatus = await addFromCatalog(page, f.products.tap);
    await tapAt(page, info.project.name, await topScreenPoint(page, vanity.position.x, vanity.position.z, topOf('vanity')));
    await tapStatus.getByRole('button', { name: 'Yerleştir', exact: true }).click();
    await save(page, f.designId);
    saved = await readSaved(page, f.designId, accessToken);
    const faucet = saved.scene.items.find((i) => i.productId === f.products.tap.id)!;
    expect(faucet.parentItemId).toBe(vanity.id);
    expect(faucet.position.y).toBeCloseTo(topOf('vanity'), 3);

    // 4. Drag the basin along the worktop: the item stays at its derived base, one undo step.
    const before = saved.scene;
    const grab = await topScreenPoint(page, sink.position.x, sink.position.z, topOf('worktop'));
    const drop = await topScreenPoint(page, sink.position.x - 0.3, sink.position.z, topOf('worktop'));
    // Task 65: a finger on an unselected item belongs to the camera; the basin is selected by a tap first, then dragged.
    if (info.project.name === 'mobile') await tapAt(page, info.project.name, grab);
    await dragAt(page, info.project.name, grab, drop);
    await save(page, f.designId);
    saved = await readSaved(page, f.designId, accessToken);
    const moved = saved.scene.items.find((i) => i.id === sink.id)!;
    expect(moved.position.y).toBeCloseTo(sink.position.y, 3);
    expect(moved.position.x).not.toBeCloseTo(sink.position.x, 2);
    expect(saved.scene.items.find((i) => i.id === worktop.id)!.position).toEqual(before.items.find((i) => i.id === worktop.id)!.position);

    // 5. Deleting the worktop asks once (two openings go with it); undo restores everything, then save and reload.
    await tapAt(page, info.project.name, await topScreenPoint(page, worktop.position.x + 0.1, worktop.position.z + 0.3, topOf('worktop')));
    await page.keyboard.press('Delete');
    const confirm = page.getByRole('dialog', { name: 'Ürünü sil', exact: true });
    await expect(confirm).toContainText('Üzerindeki 2 eşya da silinecek');
    await confirm.getByRole('button', { name: 'Sil', exact: true }).click();
    await save(page, f.designId);
    expect((await readSaved(page, f.designId, accessToken)).scene.items.some((i) => i.id === worktop.id)).toBe(false);
    await page.getByRole('button', { name: 'Geri al', exact: true }).click();
    await save(page, f.designId);
    const restored = await readSaved(page, f.designId, accessToken);
    expect(restored.scene.items).toEqual(saved.scene.items);

    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
    expect((await readSaved(page, f.designId, accessToken)).scene.items).toEqual(restored.scene.items);
    await page.screenshot({ path: info.outputPath('recessed-restored.png') });
  } finally {
    if (fixture) await helper.cleanupFixture(fixture.ledgerPath);
  }
});

test('an inset basin and an ordinary tap both stand on the vanity, never the tap on the basin', async ({ page }, info) => {
  test.setTimeout(120_000);
  const helper = fixtures();
  let fixture: Fixture | undefined;
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    fixture = await helper.createFixture(info.project.name);
    const f = fixture;
    await page.route('**/cv2-09b1-assets/*.glb', async (route) => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1)!.replace('.glb', '') as keyof Fixture['products'];
      const dims = f.products[name]!;
      await route.fulfill({ contentType: 'model/gltf+json', body: boxGltf(dims.width, dims.height, dims.depth) });
    });
    const login = await page.request.post('/api/v1/auth/login', { data: { email: f.email, password: f.password } });
    const { accessToken } = (await login.json()) as { accessToken: string };
    await page.goto('/');
    await page.evaluate((token) => {
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
      localStorage.setItem('i18nextLng', 'tr');
    }, accessToken);
    await page.goto(`/editor/${f.designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '3D üstten', exact: true }).click();
    await waitForStableCamera(page);
    const vanity = f.scene.items.find((i) => i.productId === f.products.vanity.id)!;
    const point = await topScreenPoint(page, vanity.position.x, vanity.position.z, f.products.vanity.height);

    const basinStatus = await addFromCatalog(page, f.products.basin);
    await tapAt(page, info.project.name, point);
    await basinStatus.getByRole('button', { name: 'Yerleştir', exact: true }).click();
    const tapStatus = await addFromCatalog(page, f.products.tap);
    // The basin is not a host: the tap list offers the roots that carry ordinary items, and the basin is never one of them.
    await expect(tapStatus).toContainText('/ 2');
    await tapAt(page, info.project.name, await topScreenPoint(page, vanity.position.x + 0.45, vanity.position.z, f.products.vanity.height));
    await tapStatus.getByRole('button', { name: 'Yerleştir', exact: true }).click();
    await save(page, f.designId);
    const saved = await readSaved(page, f.designId, accessToken);
    const guests = saved.scene.items.filter((i) => i.anchor === 'SURFACE');
    expect(guests).toHaveLength(2);
    expect(guests.map((g) => g.parentItemId)).toEqual([vanity.id, vanity.id]);
    expect(guests.find((g) => g.productId === f.products.basin.id)!.position.y).toBeCloseTo(f.products.vanity.height - f.products.basin.recessDepth, 3);
    expect(guests.find((g) => g.productId === f.products.tap.id)!.position.y).toBeCloseTo(f.products.vanity.height, 3);
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
  } finally {
    if (fixture) await helper.cleanupFixture(fixture.ledgerPath);
  }
});
