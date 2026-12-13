import { expect, test, type Page, type Route } from '@playwright/test';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'bake-user', email: 'bake@test.local', role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };

const me = {
  id: 'bake-user',
  email: 'bake@test.local',
  name: 'Bake Test',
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
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
};

const design = {
  id: 'bake-design-1',
  roomId: 'bake-room-1',
  name: 'Işık Pişirme Testi',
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
  scene: {
    schemaVersion: 1,
    roomId: 'bake-room-1',
    floor: { key: 'oak-warm' },
    defaultWall: { key: 'white-warm' },
    walls: [],
    openings: [],
    lighting: {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      exterior: { azimuth: 140, elevation: 45, intensity: 1, mode: 'SUN' },
      fixtures: [],
    },
    items: [],
  },
};

async function setupMocks(page: Page) {
  await page.addInitScript((tok: string) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: tok }, version: 0 }));
  }, token);

  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/v1/, '');

    if (path === '/users/me') {
      return route.fulfill({ json: me });
    }
    if (path === '/categories/tree') {
      return route.fulfill({ json: { tree: [], categories: [] } });
    }
    if (path === '/light-profiles') {
      return route.fulfill({ json: { profiles: [], types: {} } });
    }
    if (path === `/designs/${design.id}`) {
      return route.fulfill({ json: design });
    }
    if (path === `/rooms/${design.roomId}`) {
      return route.fulfill({
        json: { id: design.roomId, name: 'Test Odası', document: roomDocument, updatedAt: design.updatedAt },
      });
    }
    if (path === '/products/editor-batch') {
      return route.fulfill({ json: { items: [] } });
    }
    if (path === `/designs/${design.id}/bakes`) {
      return route.fulfill({
        json: {
          bakes: [],
          limits: { maxResolution: 1024, maxPerDesign: 2 },
        },
      });
    }
    return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Not mocked' } });
  });
}

async function openLightingSheet(page: Page) {
  const customizeBtn = page.getByRole('button', { name: /Özelleştir/i }).first();
  await expect(customizeBtn).toBeVisible({ timeout: 30_000 });
  await customizeBtn.click();
  const lightingBtn = page
    .getByRole('menuitem', { name: /Aydınlatma/i })
    .or(page.getByRole('button', { name: /Aydınlatma/i }))
    .first();
  await expect(lightingBtn).toBeVisible({ timeout: 10_000 });
  await lightingBtn.click();
}

test.describe('Işık-3 lightmap bake UI', () => {
  test('desktop with WebGPU shows bake button and phone shows desktop-only notice', async ({ page }, testInfo) => {
    const isPhone = testInfo.project.name === 'phone';

    if (!isPhone) {
      // Provide a mocked WebGPU adapter so desktop capability check passes in headless Chromium
      await page.addInitScript(() => {
        const fakeAdapter = {
          features: new Set<string>(),
          limits: {
            maxStorageBuffersPerShaderStage: 16,
            maxStorageBufferBindingSize: 268435456,
          },
          requestDevice: async () => new Promise(() => undefined),
        };
        Object.defineProperty(navigator, 'gpu', {
          configurable: true,
          value: {
            requestAdapter: async () => fakeAdapter,
          },
        });
      });
    } else {
      // Simulate phone coarse pointer + small screen
      await page.addInitScript(() => {
        const origMatchMedia = window.matchMedia.bind(window);
        window.matchMedia = (query: string) => {
          if (query === '(pointer: coarse)') return { matches: true, media: query } as MediaQueryList;
          if (query === '(any-pointer: fine)') return { matches: false, media: query } as MediaQueryList;
          return origMatchMedia(query);
        };
        Object.defineProperty(window.screen, 'width', { configurable: true, value: 412 });
        Object.defineProperty(window.screen, 'height', { configurable: true, value: 915 });
      });
    }

    await setupMocks(page);
    await page.goto(`/editor/${design.id}`);
    await openLightingSheet(page);

    await expect(page.getByTestId('bake-section')).toBeVisible({ timeout: 15_000 });

    if (isPhone) {
      await expect(page.getByTestId('bake-phone-note')).toBeVisible();
      await expect(page.getByTestId('bake-phone-note')).toContainText('bilgisayarda yapılır');
      await expect(page.getByTestId('bake-start-btn')).toHaveCount(0);
    } else {
      const startBtn = page.getByTestId('bake-start-btn');
      await expect(startBtn).toBeVisible();
      await expect(startBtn).toContainText('Işığı pişir');

      // Clicking starts the bake and opens the non-blocking progress HUD with working Cancel
      await startBtn.click();
      await expect(page.getByTestId('bake-progress-hud')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('bake-cancel-btn').click();
      await expect(page.getByTestId('bake-progress-hud')).toBeHidden({ timeout: 5_000 });
      await expect(page.getByTestId('bake-cancelled-note')).toBeVisible();
    }
  });
});
