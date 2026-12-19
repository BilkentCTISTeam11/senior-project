import { expect, test, type Page, type Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canonicalBakePayload, renderLights } from '@keyif/scene-engine';
import { editorProductIds, expectNoHalos, lightingState, setLightingView, waitForCanvasRoot } from './lampGlowGate';
import { keepModuleEntries } from './moduleEntries';

/** A floor lamp switches between live sources and a real, cached lightmap binding. */
test.beforeEach(keepModuleEntries);

const LAMP_GLB = readFileSync(fileURLToPath(new URL('../../../seed/assets/models/floor-lamp.glb', import.meta.url)));
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);
const lampGlb = 'https://assets.test/floor-lamp.glb';
const lampProduct = {
  kind: 'OBJECT',
  id: 'inv-lamp-product',
  slug: 'inv-lamp-product',
  name: 'Salon Lambaderi',
  price: 1000,
  currency: 'TRY',
  priceIndicative: false,
  displayOnly: false,
  width: 0.4,
  depth: 0.4,
  height: 1.6,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  mountable: false,
  carriesItems: false,
  acceptsRecessed: false,
  fixtureType: 'FLOOR_LAMP',
  categorySlug: 'lambader',
  thumbnailUrl: null,
  available: true,
  lightSpec: null,
  vendor: { id: 'v1', slug: 'v1', companyName: 'Test Vendor' },
  variants: [],
  asset: {
    id: 'inv-lamp-asset',
    version: 1,
    tier: 'TIER_1',
    glbUrl: lampGlb,
    mobileGlbUrl: lampGlb,
    boundsWidth: 0.4,
    boundsDepth: 0.4,
    boundsHeight: 1.6,
    recessDepth: null,
    recessShape: null,
  },
  assetVersions: [{ version: 1, glbUrl: lampGlb, mobileGlbUrl: lampGlb }],
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'inv-user', email: 'inv@test.local', role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };

const me = {
  id: 'inv-user',
  email: 'inv@test.local',
  name: 'Invalidation Test',
  role: 'END_USER',
  emailVerified: true,
  onboardingSeen: true,
  locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z',
  vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'user_free', name: 'Ücretsiz', period: 'NONE' },
    rooms: line,
    designs: line,
    placementsPerDesign: line,
    captureEnabled: false,
    aiEnabled: false,
    aiAllowanceRemaining: 0,
    variantsEnabled: false,
    bakeMaxResolution: 1024,
    bakeMaxPerDesign: 2,
  },
  consents: [],
};

const roomDocument = {
  schemaVersion: 1 as const,
  source: 'CONFIGURATOR_RECT' as const,
  originClass: 'C' as const,
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  floorPolygon: [
    [0, 0] as [number, number],
    [4, 0] as [number, number],
    [4, 3] as [number, number],
    [0, 3] as [number, number],
  ],
};

const initialScene = {
  schemaVersion: 1 as const,
  roomId: 'inv-room-1',
  floor: { key: 'oak-warm' },
  defaultWall: { key: 'white-warm' },
  walls: [],
  openings: [],
  lighting: {
    preset: 'DAYLIGHT' as const,
    fixtureItemId: null,
    exterior: { azimuth: 140, elevation: 45, intensity: 1, mode: 'SUN' as const },
    fixtures: [],
  },
  // S7-07d: one switched-on fixture (the default: no `lighting.fixtures` entry), part of the bake signature below.
  items: [
    {
      id: 'inv-lamp',
      productId: lampProduct.id,
      variantId: null,
      assetVersion: 1,
      position: { x: 1, y: 0, z: 1 },
      rotationY: 0,
      anchor: 'FLOOR' as const,
      origin: 'MANUAL' as const,
    },
  ],
};

const initialSignature = createHash('sha256')
  .update(canonicalBakePayload(roomDocument, initialScene, {
    fixtures: renderLights({ room: roomDocument, scene: initialScene, fixtures: new Map([[lampProduct.id, {
      productId: lampProduct.id, fixtureType: 'FLOOR_LAMP', width: lampProduct.width, height: lampProduct.height,
      depth: lampProduct.depth, categorySlug: lampProduct.categorySlug, anchorType: 'FLOOR',
    }]]) }),
    models: [{ id: 'inv-lamp', assetId: lampProduct.asset.id, version: lampProduct.asset.version, available: true }],
    openings: [], openDoors: {},
  }))
  .digest('hex');

const design = {
  id: 'inv-design-1',
  roomId: 'inv-room-1',
  name: 'Işık Güncellik Testi',
  version: 1,
  updatedAt: '2026-12-08T00:00:00.000Z',
  features: {
    customFurniture: false,
    curtainLayers: false,
    skirting: false,
    materialColor: false,
    designZones: false,
    designWalls: false,
    designOpenings: false,
    designWallOpenings: false,
    wallThickness: false,
    customStorage: false,
    wallTreatments: false,
    savedCameras: false,
    modular: false,
  },
  scene: initialScene,
};

const initialBake = {
  id: 'bake-initial-1',
  designId: design.id,
  designVersion: 1,
  sceneSignature: initialSignature,
  resolution: 1024,
  itemResolution: 0,
  manifest: {
    version: 1,
    day: { shellExposure: 1, itemsExposure: 1 },
    night: { shellExposure: 1, itemsExposure: 1 },
    shellCharts: [],
    itemCharts: [],
    samplesPerTexel: 32,
    durationMs: 1200,
    nightHasLitFixtures: false,
  },
  dayShellUrl: 'https://assets.test/day-shell.webp',
  nightShellUrl: 'https://assets.test/night-shell.webp',
  dayItemsUrl: null,
  nightItemsUrl: null,
  totalBytes: 4096,
  createdAt: '2026-12-08T00:00:00.000Z',
};

/** The bake's images wait for `release()`, so the test can observe live lights before the bake is applied. */
async function setupMocks(page: Page) {
  await page.addInitScript((tok: string) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: tok }, version: 0 }));
  }, token);

  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('https://assets.test/**', async (route: Route) => {
    if (route.request().url().endsWith('.glb')) {
      return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: LAMP_GLB, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    await released;
    return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL_PNG, headers: { 'Access-Control-Allow-Origin': '*' } });
  });

  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/v1/, '');

    if (path === '/users/me') return route.fulfill({ json: me });
    if (path === '/categories/tree') return route.fulfill({ json: { tree: [], categories: [] } });
    if (path === '/light-profiles') return route.fulfill({ json: { profiles: [], types: {} } });
    if (path === `/designs/${design.id}`) return route.fulfill({ json: design });
    if (path === `/rooms/${design.roomId}`) {
      return route.fulfill({
        json: { id: design.roomId, name: 'Test Odası', document: roomDocument, updatedAt: design.updatedAt },
      });
    }
    if (path === '/products/editor-batch') return route.fulfill({ json: { items: [] } });
    if (path === '/products/batch') return route.fulfill({ json: [lampProduct] });
    if (path === `/designs/${design.id}/bakes`) {
      return route.fulfill({
        json: {
          bakes: [initialBake],
          limits: { maxResolution: 1024, maxPerDesign: 2 },
        },
      });
    }
    if (path.startsWith('/products')) return route.fulfill({ json: { items: [], total: 0 } });
    return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Not mocked' } });
  });
  return { release };
}

test.describe('Işık-4 bake invalidation & undo-to-cached-bake', () => {
  test('edit -> stale banner ("Işık güncel değil · Yeniden pişir") -> undo -> cached bake returns', async ({ page }) => {
    const { release } = await setupMocks(page);
    await page.goto(`/editor/${design.id}`);

    const customizeBtn = page.getByRole('button', { name: /Özelleştir/i }).first();
    await expect(customizeBtn).toBeVisible({ timeout: 30_000 });

    await waitForCanvasRoot(page);
    await expect.poll(() => editorProductIds(page), { timeout: 30_000 }).toContain(lampProduct.id);
    const live = async () => {
      await expect.poll(() => lightingState(page), { timeout: 30_000 }).toMatchObject({
        applied: false, bound: false, live: true, sources: [expect.objectContaining({ id: 'inv-lamp' })],
      });
      await expectNoHalos(page);
    };
    const baked = async () => {
      await expect.poll(() => lightingState(page), { timeout: 30_000 }).toMatchObject({
        applied: true, bound: true, live: false, sources: [],
      });
      await expectNoHalos(page);
    };
    await live();
    release();
    await baked();
    await setLightingView(page, 'live');
    await live();
    await setLightingView(page, 'automatic');
    await baked();

    // Initial state matches pre-baked signature -> no stale banner
    await expect(page.getByTestId('bake-stale-banner')).toHaveCount(0);

    // Open Lighting sheet -> verify "Güncel" badge on BakeSection
    await customizeBtn.click();
    await page
      .getByRole('menuitem', { name: /Aydınlatma/i })
      .or(page.getByRole('button', { name: /Aydınlatma/i }))
      .first()
      .click();
    await expect(page.getByTestId('bake-fresh-badge')).toBeVisible({ timeout: 10_000 });

    // Toggle "Dış ışık" intensity slider via keyboard/change or switch to Floor tab and pick another material
    await page.getByRole('button', { name: /Kapat/i }).first().click();
    await customizeBtn.click();
    await page
      .getByRole('menuitem', { name: /Zemin/i })
      .or(page.getByRole('button', { name: /Zemin/i }))
      .first()
      .click();

    // Pick a different floor swatch (not currently pressed)
    const unpressedSwatch = page.locator('[role="tabpanel"] button[aria-pressed="false"]').first();
    await expect(unpressedSwatch).toBeVisible({ timeout: 10_000 });
    await unpressedSwatch.click();

    // Stale banner must appear immediately with Turkish copy
    const banner = page.getByTestId('bake-stale-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('Işık güncel değil');
    await expect(page.getByTestId('bake-rebake-btn')).toContainText('Yeniden pişir');
    await live();

    // Undo (click Undo button) -> cached bake returns and banner disappears
    const undoBtn = page.getByRole('button', { name: /Geri al/i }).first();
    await expect(undoBtn).toBeEnabled({ timeout: 5_000 });
    await undoBtn.click();
    await expect(banner).toBeHidden({ timeout: 10_000 });
    await baked();

    // Redo -> banner returns; clicking "Yeniden pişir" on non-WebGPU opens Lighting sheet
    const redoBtn = page.getByRole('button', { name: /Yinele/i }).first();
    await expect(redoBtn).toBeEnabled({ timeout: 5_000 });
    await redoBtn.click();
    await expect(banner).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('bake-rebake-btn').click();
    await expect(page.getByTestId('bake-section')).toBeVisible({ timeout: 10_000 });
  });
});
