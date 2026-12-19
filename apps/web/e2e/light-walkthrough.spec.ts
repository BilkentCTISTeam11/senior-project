import { expect, test, type Page, type Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { canonicalBakePayload } from '@keyif/scene-engine';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

// Minimal valid 1x1 lossless WebP (26 bytes) so THREE.TextureLoader decodes it cleanly in Chromium
const WEBP_1X1 = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  'base64',
);

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'walk-user', email: 'walk@test.local', role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };

const me = {
  id: 'walk-user',
  email: 'walk@test.local',
  name: 'Walkthrough Test',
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
  roomId: 'walk-room-1',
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
  .update(canonicalBakePayload(roomDocument, initialScene, { fixtures: [], openings: [], openDoors: {} }))
  .digest('hex');

const design = {
  id: 'walk-design-1',
  roomId: 'walk-room-1',
  name: 'Gezinti Işık Testi',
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

const prebaked = {
  id: 'walk-bake-1',
  designId: design.id,
  designVersion: 1,
  sceneSignature: initialSignature,
  resolution: 1024,
  itemResolution: 0,
  manifest: {
    version: 1,
    day: { shellExposure: 1.5, itemsExposure: 1 },
    night: { shellExposure: 1.0, itemsExposure: 1 },
    shellCharts: [{ key: 'shell:floor:0', u0: 0, v0: 0, u1: 1, v1: 1 }],
    itemCharts: [],
    samplesPerTexel: 32,
    durationMs: 1000,
    nightHasLitFixtures: true,
  },
  dayShellUrl: 'https://assets.test/day-shell.webp',
  nightShellUrl: 'https://assets.test/night-shell.webp',
  dayItemsUrl: null,
  nightItemsUrl: null,
  totalBytes: 2048,
  createdAt: '2026-12-08T00:00:00.000Z',
};

/** S7-07a: the same scene baked with manifest v2, carrying the baked camera's exposure fields. */
const prebakedV2 = {
  ...prebaked,
  id: 'walk-bake-v2',
  manifest: {
    version: 2,
    encoding: { headroom: 8, knee: 4 },
    uvAlgo: 1,
    day: { displayExposure: 0.03, keyIrradiance: 66, adaptation: 1, displayLogLuminance: 0.45, whiteBalance: [1, 1, 1] },
    // S7-07c layout C: night texels at the day key (k = 2 / 40), a day-like log-average; the night share (40 lx → 0.396) is the camera's.
    night: { displayExposure: 0.05, keyIrradiance: 40, adaptation: 0.396, displayLogLuminance: 0.45, whiteBalance: [0.9, 1, 1.3] },
    shellCharts: [{ key: 'shell:floor:0', u0: 0, v0: 0, u1: 1, v1: 1, uv: 'box' }],
    itemCharts: [],
    samplesPerTexel: 32,
    durationMs: 1000,
    nightHasLitFixtures: true,
  },
};

/** three's tone mapping constants (r186). */
const NEUTRAL_TONE_MAPPING = 7;
const ACES_FILMIC_TONE_MAPPING = 4;

async function setupMocks(page: Page, bake: typeof prebaked | typeof prebakedV2 = prebaked) {
  await page.addInitScript((tok: string) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: tok }, version: 0 }));
    localStorage.setItem('keyif.editor.walkthroughHintSeen', 'true');
  }, token);

  await page.route('https://assets.test/**', async (route: Route) => {
    return route.fulfill({
      status: 200,
      contentType: 'image/webp',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: WEBP_1X1,
    });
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
    if (path === `/designs/${design.id}/bakes`) {
      return route.fulfill({
        json: {
          bakes: [bake],
          limits: { maxResolution: 1024, maxPerDesign: 2 },
        },
      });
    }
    return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Not mocked' } });
  });
}

test.describe('Işık-5 walkthrough with baked lightmaps & Day/Night switch', () => {
  test('enters walkthrough on desktop and phone, switches Day/Night without invalidating bake', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await setupMocks(page);
    await page.goto(`/editor/${design.id}`);

    // Open Camera menu and enter Walkthrough ("Odada gez")
    const cameraBtn = page.getByRole('button', { name: /Kamera/i }).first();
    await expect(cameraBtn).toBeVisible({ timeout: 30_000 });
    await cameraBtn.click();

    const walkBtn = page
      .getByRole('menuitemradio', { name: /Odada gez/i })
      .or(page.getByRole('menuitem', { name: /Odada gez/i }))
      .first();
    await expect(walkBtn).toBeVisible({ timeout: 10_000 });
    await walkBtn.click();

    // Walkthrough Day/Night toggle is visible and fits within viewport
    const toggle = page.getByTestId('walkthrough-day-night-toggle');
    await expect(toggle).toBeVisible({ timeout: 10_000 });

    const viewport = page.viewportSize()!;
    const box = await toggle.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);

    const dayBtn = page.getByTestId('walkthrough-mode-day');
    const nightBtn = page.getByTestId('walkthrough-mode-night');

    // Localized Turkish labels (not raw i18n keys)
    await expect(dayBtn).toContainText('Gündüz');
    await expect(nightBtn).toContainText('Gece');

    // Verify non-overlap with Top-Right running-total pill and WalkthroughExit
    const totalBox = await page.getByTestId('running-total').boundingBox();
    const exitBox = await page.getByRole('button', { name: /Turdan çık/i }).first().boundingBox();
    const intersects = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    if (totalBox) expect(intersects(box!, totalBox)).toBe(false);
    if (exitBox) expect(intersects(box!, exitBox)).toBe(false);

    // Starts in Day mode
    await expect(dayBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(nightBtn).toHaveAttribute('aria-pressed', 'false');

    // Switch to Night mode -> aria-pressed flips, no stale banner
    await nightBtn.click();
    await expect(nightBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(dayBtn).toHaveAttribute('aria-pressed', 'false');

    // Switch back to Day mode
    await dayBtn.click();
    await expect(dayBtn).toHaveAttribute('aria-pressed', 'true');

    // Exit walkthrough -> verify Day/Night switch did NOT invalidate the bake
    await page.getByRole('button', { name: /Turdan çık/i }).first().click();
    await expect(page.getByTestId('bake-stale-banner')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});

/**
 * Exposes the live R3F root and the editor store on `window` (dev server modules, as in `cv220-baseline.spec.ts`), so the
 * test can read the renderer's tone mapping.
 */
async function installProbe(page: Page) {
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
          const w = window as unknown as Record<string, unknown>;
          w.__store = useEditorStore;
          w.__root = () => _roots.get(document.querySelector('canvas'))?.store.getState();
          return Boolean((w.__root as () => unknown)());
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

const toneMapping = (page: Page) =>
  page.evaluate(() => {
    const root = (window as unknown as { __root: () => { gl: { toneMapping: number; toneMappingExposure: number } } | undefined }).__root();
    return root ? { toneMapping: root.gl.toneMapping, exposure: root.gl.toneMappingExposure } : null;
  });

test.describe('S7-07a baked camera (v2 bake)', () => {
  test('uses ACES at the baked exposure in perspective modes and the walkthrough, Neutral again in the plan view', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await setupMocks(page, prebakedV2);
    await page.goto(`/editor/${design.id}`);
    await installProbe(page);

    // e = 0.18 · 1 / 0.45 = 0.4 by day; the renderer gets 1.21 · e.
    await expect.poll(async () => (await toneMapping(page))?.toneMapping, { timeout: 30_000 }).toBe(ACES_FILMIC_TONE_MAPPING);
    expect((await toneMapping(page))!.exposure).toBeCloseTo(1.21 * 0.4, 6);

    const cameraBtn = page.getByRole('button', { name: /Kamera/i }).first();
    await cameraBtn.click();
    await page
      .getByRole('menuitemradio', { name: /Odada gez/i })
      .or(page.getByRole('menuitem', { name: /Odada gez/i }))
      .first()
      .click();
    await expect(page.getByTestId('walkthrough-day-night-toggle')).toBeVisible({ timeout: 10_000 });
    expect((await toneMapping(page))!.toneMapping).toBe(ACES_FILMIC_TONE_MAPPING);

    // Night: only the exposure changes (e = 0.18 · 0.396 / 0.45 ≈ 0.158, the day's 0.4 times the share).
    await page.getByTestId('walkthrough-mode-night').click();
    await expect.poll(async () => (await toneMapping(page))?.exposure).toBeCloseTo((1.21 * 0.18 * 0.396) / 0.45, 6);
    expect((await toneMapping(page))!.toneMapping).toBe(ACES_FILMIC_TONE_MAPPING);
    await page.getByTestId('walkthrough-mode-day').click();

    await page.getByRole('button', { name: /Turdan çık/i }).first().click();
    // The orthographic plan canvas keeps the legibility rig.
    await page.evaluate(() => (window as unknown as { __store: { getState: () => { setCameraMode: (m: string) => void } } }).__store.getState().setCameraMode('TOP_DOWN'));
    await expect.poll(async () => (await toneMapping(page))?.toneMapping, { timeout: 15_000 }).toBe(NEUTRAL_TONE_MAPPING);
    expect((await toneMapping(page))!.exposure).toBe(1);
    expect(pageErrors).toEqual([]);
  });
});
