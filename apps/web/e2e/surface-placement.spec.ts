import { PerspectiveCamera, Vector3 } from 'three';
import { overheadPose } from '../src/editor/three/cameraTransition';
import { topViewDistanceToFit } from '../src/editor/three/zoom';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import type { SceneDocument } from '@keyif/scene-schema';

/** Orchestrator-run only: reviewed /private/tmp/catalog-cv2-08b/stack.cjs.
 * No global admin setup, seed, storage or worker. Every project owns its rows and cleanup ledger.
 * Test GLTF boxes are original procedural meshes intercepted locally; raster is from the engine's
 * owned worker-generated table fixture. Both map and bounds fallback hosts are included.
 */
interface Fixture {
  email: string;
  password: string;
  designId: string;
  scene: SceneDocument;
  ledgerPath: string;
  products: Record<
    string,
    { id: string; name: string; width: number; depth: number; height: number }
  >;
}
const require = createRequire(import.meta.url);
function fixtures(): {
  createFixture: (project: string) => Promise<Fixture>;
  cleanupFixture: (path: string) => Promise<void>;
} {
  if (process.env.CV2_08B_STACK_REVIEWED !== '1')
    throw Error('Run only with the reviewed isolated runner');
  return require('/private/tmp/catalog-cv2-08b/fixtures.cjs');
}

/** Valid GLTF2 with an embedded buffer; owned bottom-centred box, no third-party assets. */
function boxGltf(width: number, height: number, depth: number) {
  const points = new Float32Array([
    -width / 2,
    0,
    -depth / 2,
    width / 2,
    0,
    -depth / 2,
    width / 2,
    height,
    -depth / 2,
    -width / 2,
    height,
    -depth / 2,
    -width / 2,
    0,
    depth / 2,
    width / 2,
    0,
    depth / 2,
    width / 2,
    height,
    depth / 2,
    -width / 2,
    height,
    depth / 2,
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2,
    6, 1, 6, 5,
  ]);
  const buffer = Buffer.concat([Buffer.from(points.buffer), Buffer.from(indices.buffer)]);
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [
      {
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: [0.65, 0.5, 0.3, 1],
          metallicFactor: 0,
          roughnessFactor: 0.8,
        },
      },
    ],
    buffers: [
      {
        byteLength: buffer.length,
        uri: 'data:application/octet-stream;base64,' + buffer.toString('base64'),
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: points.byteLength, target: 34962 },
      { buffer: 0, byteOffset: points.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 8,
        type: 'VEC3',
        min: [-width / 2, 0, -depth / 2],
        max: [width / 2, height, depth / 2],
      },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
  });
}
async function readSaved(page: Page, id: string, token: string) {
  const response = await page.request.get(`/api/v1/designs/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as {
    scene: SceneDocument;
    validation: { ok: boolean };
    version: number;
  };
}
async function save(page: Page, id: string) {
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/designs/' + id),
  );
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect((await response.json()).validation.ok).toBe(true);
}
async function topScreenPoint(page: Page, x: number, z: number, y = 0.8) {
  const rect = await page.locator('canvas').boundingBox();
  expect(rect).not.toBeNull();
  const aspect = rect!.width / rect!.height;
  const pose = overheadPose([4, 4], 3 + topViewDistanceToFit(8, aspect), 50);
  const camera = new PerspectiveCamera(50, aspect, 0.05, 200);
  camera.position.fromArray(pose.position);
  camera.lookAt(new Vector3(...pose.target));
  camera.updateMatrixWorld();
  const point = new Vector3(x, y, z).project(camera);
  return {
    x: rect!.x + ((point.x + 1) * rect!.width) / 2,
    y: rect!.y + ((1 - point.y) * rect!.height) / 2,
  };
}

/** Observe consecutive identical rendered frames after camera mode change; no editor mutation/test bridge. */
async function waitForStableCamera(page: Page) {
  let previous = '',
    stable = 0;
  await expect
    .poll(
      async () => {
        const frame = (await page.locator('canvas').screenshot()).toString('base64');
        stable = frame === previous ? stable + 1 : 0;
        previous = frame;
        return stable;
      },
      {
        intervals: [150],
        timeout: 15_000,
        message: 'camera render settles before projecting host tops',
      },
    )
    .toBeGreaterThanOrEqual(2);
}

test('surface lamp: host pick, carry, cascade/undo, server save and reload', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const helper = fixtures();
  let fixture: Fixture | undefined;
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    fixture = await helper.createFixture(info.project.name);
    const f = fixture;
    await page.route('**/cv2-08b-assets/*.glb', async (route) => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1)!.replace('.glb', '');
      const dims = f.products[name]!;
      await route.fulfill({
        contentType: 'model/gltf+json',
        body: boxGltf(dims.width, dims.height, dims.depth),
      });
    });
    const login = await page.request.post('/api/v1/auth/login', {
      data: { email: f.email, password: f.password },
    });
    expect(login.ok()).toBe(true);
    const { accessToken } = (await login.json()) as { accessToken: string };
    await page.goto('/');
    await page.evaluate((token) => {
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      );
      localStorage.setItem('i18nextLng', 'tr');
    }, accessToken);
    await page.goto(`/editor/${f.designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '3D üstten', exact: true }).click();
    await waitForStableCamera(page);
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
    await catalog.getByRole('searchbox', { name: 'Ara' }).fill(f.products.lamp!.name);
    // The fixture category chip carries the same text; only the product card shows the surface hint.
    const card = catalog
      .locator('button')
      .filter({ hasText: f.products.lamp!.name })
      .filter({ hasText: 'Yüzey üstü' });
    await expect(card).toContainText('Yüzey üstü');
    await card.click();
    await expect(catalog).toHaveCount(0);
    const status = page.getByTestId('surface-picker');
    await expect(status).toBeVisible();
    // Sofa is never a candidate: exactly the two carrying hosts are keyboard/touch-accessible.
    await expect(status).toContainText('/ 2');
    const sofa = await topScreenPoint(page, 6, 4);
    if (info.project.name === 'mobile') await page.touchscreen.tap(sofa.x, sofa.y);
    else await page.mouse.click(sofa.x, sofa.y);
    await expect(status).toBeVisible();
    await expect(status).toContainText('Vurgulanan bir yüzeye dokunun');
    await expect(status.getByRole('button', { name: 'Yerleştir', exact: true })).toBeDisabled();
    expect((await readSaved(page, f.designId, accessToken)).scene.items).toHaveLength(3);
    await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
    const nightstand = await topScreenPoint(
      page,
      f.scene.items[0]!.position.x,
      f.scene.items[0]!.position.z,
    );
    if (info.project.name === 'mobile') await page.touchscreen.tap(nightstand.x, nightstand.y);
    else await page.mouse.click(nightstand.x, nightstand.y);
    await expect(status).toContainText(f.products.nightstand!.name);
    await status.getByRole('button', { name: 'Yerleştir', exact: true }).click();
    await save(page, f.designId);
    let saved = await readSaved(page, f.designId, accessToken);
    let guest = saved.scene.items.find((i) => i.anchor === 'SURFACE')!;
    expect(guest.parentItemId).toBe(f.scene.items[0]!.id);
    expect(guest.position.y).toBeCloseTo(0.8);
    const before = saved.scene;
    // The lamp sits on the first supported spot (E6), not necessarily the centre: grab the host on the
    // opposite side of its centre, using the same pure camera projection as the view.
    const host0 = before.items.find((i) => i.id === f.scene.items[0]!.id)!;
    const awayX = host0.position.x - Math.sign(guest.position.x - host0.position.x || 1) * 0.4;
    const awayZ = host0.position.z - Math.sign(guest.position.z - host0.position.z || 1) * 0.3;
    const start = await topScreenPoint(page, awayX, awayZ);
    const end = await topScreenPoint(page, awayX, awayZ + 0.6);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    await save(page, f.designId);
    saved = await readSaved(page, f.designId, accessToken);
    const movedHost = saved.scene.items.find((i) => i.id === f.scene.items[0]!.id)!;
    guest = saved.scene.items.find((i) => i.anchor === 'SURFACE')!;
    expect(
      Math.hypot(
        movedHost.position.x - before.items[0]!.position.x,
        movedHost.position.z - before.items[0]!.position.z,
      ),
    ).toBeGreaterThan(0.05);
    const previousHost = before.items.find((item) => item.id === movedHost.id)!;
    const previousGuest = before.items.find((item) => item.id === guest.id)!;
    expect(guest.position.x - movedHost.position.x).toBeCloseTo(
      previousGuest.position.x - previousHost.position.x,
      3,
    );
    expect(guest.position.z - movedHost.position.z).toBeCloseTo(
      previousGuest.position.z - previousHost.position.z,
      3,
    );
    await page.keyboard.press('Delete');
    const confirm = page.getByRole('dialog', { name: 'Ürünü sil', exact: true });
    await expect(confirm).toContainText('Üzerindeki 1 eşya da silinecek');
    await confirm.getByRole('button', { name: 'Sil', exact: true }).click();
    await save(page, f.designId);
    expect((await readSaved(page, f.designId, accessToken)).scene.items).toHaveLength(2);
    await page.getByRole('button', { name: 'Geri al', exact: true }).click();
    await save(page, f.designId);
    const restored = await readSaved(page, f.designId, accessToken);
    expect(restored.scene.items).toEqual(saved.scene.items);
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
    expect((await readSaved(page, f.designId, accessToken)).scene.items).toEqual(
      restored.scene.items,
    );
    await page.screenshot({ path: info.outputPath('surface-restored.png') });
  } finally {
    if (fixture) await helper.cleanupFixture(fixture.ledgerPath);
  }
});
