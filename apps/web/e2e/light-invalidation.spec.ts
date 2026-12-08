import { expect, test, type Page, type Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { canonicalBakePayload } from '@keyif/scene-engine';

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
  items: [],
};

const initialSignature = createHash('sha256')
  .update(canonicalBakePayload(roomDocument, initialScene))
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

async function setupMocks(page: Page) {
  await page.addInitScript((tok: string) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: tok }, version: 0 }));
  }, token);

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
}

test.describe('Işık-4 bake invalidation & undo-to-cached-bake', () => {
  test('edit -> stale banner ("Işık güncel değil · Yeniden pişir") -> undo -> cached bake returns', async ({ page }) => {
    await setupMocks(page);
    await page.goto(`/editor/${design.id}`);

    const customizeBtn = page.getByRole('button', { name: /Özelleştir/i }).first();
    await expect(customizeBtn).toBeVisible({ timeout: 30_000 });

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

    // Undo (click Undo button) -> cached bake returns and banner disappears
    const undoBtn = page.getByRole('button', { name: /Geri al/i }).first();
    await expect(undoBtn).toBeEnabled({ timeout: 5_000 });
    await undoBtn.click();
    await expect(banner).toBeHidden({ timeout: 10_000 });

    // Redo -> banner returns; clicking "Yeniden pişir" on non-WebGPU opens Lighting sheet
    const redoBtn = page.getByRole('button', { name: /Yinele/i }).first();
    await expect(redoBtn).toBeEnabled({ timeout: 5_000 });
    await redoBtn.click();
    await expect(banner).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('bake-rebake-btn').click();
    await expect(page.getByTestId('bake-section')).toBeVisible({ timeout: 10_000 });
  });
});
