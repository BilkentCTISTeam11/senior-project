import { expect, test, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODELS = fileURLToPath(new URL('../../../seed/assets/models/', import.meta.url));
const PROFILES_JSON = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../api/prisma/seed/ies/profiles.json', import.meta.url)), 'utf8'),
) as {
  profiles: { id: string; name: { tr: string; en: string }; symmetric: boolean; lumens: number; cct: number }[];
  types: Record<string, string[]>;
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'lp-user', email: 'lp@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'lp-user',
  email: 'lp@test.local',
  name: 'Light Profile Test',
  role: 'USER',
  emailVerified: true,
  onboardingSeen: true,
  locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z',
  vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' },
    rooms: line,
    designs: line,
    placementsPerDesign: line,
    captureEnabled: false,
    aiEnabled: false,
    aiAllowanceRemaining: 0,
    variantsEnabled: false,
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
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
};

function makeProduct(opts: {
  id: string;
  name: string;
  fixtureType: string;
  categorySlug: string;
  anchorType: string;
  recessShape?: string | null;
  lightSpec?: unknown;
}) {
  const glbUrl = 'https://assets.test/lamp.glb';
  return {
    kind: 'OBJECT',
    id: opts.id,
    slug: opts.id,
    name: opts.name,
    price: 1000,
    currency: 'TRY',
    priceIndicative: false,
    displayOnly: false,
    width: 0.3,
    depth: 0.3,
    height: 0.3,
    anchorType: opts.anchorType,
    allowedAnchors: [opts.anchorType],
    mountable: false,
    carriesItems: false,
    acceptsRecessed: false,
    fixtureType: opts.fixtureType,
    categorySlug: opts.categorySlug,
    thumbnailUrl: null,
    available: true,
    lightSpec: opts.lightSpec ?? null,
    vendor: { id: 'v1', slug: 'v1', companyName: 'Test Vendor' },
    variants: [],
    asset: {
      id: `${opts.id}-a`,
      version: 1,
      tier: 'TIER_1',
      glbUrl,
      mobileGlbUrl: glbUrl,
      boundsWidth: 0.3,
      boundsDepth: 0.3,
      boundsHeight: 0.3,
      recessDepth: opts.recessShape === 'CIRCLE' ? 0.05 : null,
      recessShape: opts.recessShape ?? null,
    },
    assetVersions: [{ version: 1, glbUrl, mobileGlbUrl: glbUrl }],
  };
}

const PRODUCTS = [
  makeProduct({
    id: 'p-down',
    name: 'Gömme Spot',
    fixtureType: 'SPOT',
    categorySlug: 'spot',
    anchorType: 'CEILING',
    recessShape: 'CIRCLE',
  }),
  makeProduct({
    id: 'p-floor',
    name: 'Salon Lambaderi',
    fixtureType: 'FLOOR_LAMP',
    categorySlug: 'lambader',
    anchorType: 'FLOOR',
  }),
  makeProduct({
    id: 'p-sconce',
    name: 'Duvar Apliği',
    fixtureType: 'SCONCE',
    categorySlug: 'duvar-aplik',
    anchorType: 'WALL',
  }),
  makeProduct({
    id: 'p-pendant-ies',
    name: 'Üretici Sarkıtı',
    fixtureType: 'PENDANT',
    categorySlug: 'avize-sarkit',
    anchorType: 'CEILING',
    lightSpec: {
      lightType: 'pendant',
      profileId: 'pendant-down',
      lumens: 1400,
      cct: 2700,
      customIes: {
        url: 'https://assets.test/custom.ies',
        filename: 'vendor-pendant.ies',
        sha256: 'a'.repeat(64),
        sourceUrl: 'https://manufacturer.example/vendor-pendant.ies',
        licenceTerms: 'Manufacturer visualisation licence',
        uploadedAt: '2026-12-08T00:00:00.000Z',
      },
    },
  }),
];

const INITIAL_SCENE = {
  schemaVersion: 1,
  roomId: 'r1',
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  ceiling: { key: 'ceiling/paint-white' },
  walls: [],
  items: [
    { id: 'i-down', productId: 'p-down', variantId: null, assetVersion: 1, position: { x: 0.6, y: 2.7, z: 2.0 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' },
    { id: 'i-floor', productId: 'p-floor', variantId: null, assetVersion: 1, position: { x: 1.5, y: 0, z: 1.5 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
    { id: 'i-sconce', productId: 'p-sconce', variantId: null, assetVersion: 1, position: { x: 2.5, y: 1.6, z: 0.05 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' },
    { id: 'i-pendant', productId: 'p-pendant-ies', variantId: null, assetVersion: 1, position: { x: 2.5, y: 2.4, z: 2.0 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' },
  ],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [] },
};

test('S7-02 editor shows only allowed profiles per fixture type, supports manufacturer IES, and persists profileId', async ({ page }) => {
  const glbBytes = readFileSync(`${MODELS}/coffee-table.glb`);
  let lastSavedScene: Record<string, unknown> | null = null;
  let lastCapabilitiesHeader: string | undefined;

  await page.addInitScript((tok: string) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: tok }, version: 0 }));
    localStorage.setItem('keyif.lang', 'tr');
  }, token);

  await page.route('https://assets.test/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glbBytes }),
  );

  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api\/v1/, '');

    if (path === '/users/me') return route.fulfill({ json: me });
    if (path === '/light-profiles') {
      return route.fulfill({
        json: {
          version: 1,
          licence: 'CC0-1.0',
          profiles: PROFILES_JSON.profiles.map((p) => ({
            ...p,
            iesUrl: `https://assets.test/light-profiles/${p.id}.ies`,
            sha256: '0'.repeat(64),
            licence: 'CC0-1.0',
            sourceUrl: null,
          })),
          types: PROFILES_JSON.types,
        },
      });
    }
    if (path === '/rooms/r1') {
      return route.fulfill({
        json: { id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 20, ceilingHeight: 2.7, document: roomDocument, designs: [] },
      });
    }
    if (path === '/designs/d1' && req.method() === 'GET') {
      return route.fulfill({
        json: {
          id: 'd1',
          roomId: 'r1',
          name: 'Test',
          version: 1,
          itemCount: INITIAL_SCENE.items.length,
          thumbnailUrl: null,
          scene: INITIAL_SCENE,
          createdAt: '2026-12-08T00:00:00.000Z',
          updatedAt: '2026-12-08T00:00:00.000Z',
          validation: { valid: true, issues: [] },
          cost: { total: 4000, currency: 'TRY', lines: [], missingPrices: 0 },
          features: { customFurniture: false, modular: false, lightProfiles: true },
        },
      });
    }
    if (path === '/designs/d1' && req.method() === 'PUT') {
      lastCapabilitiesHeader = req.headers()['x-scene-capabilities'];
      const body = req.postDataJSON() as { scene: Record<string, unknown> };
      lastSavedScene = body.scene;
      return route.fulfill({
        json: {
          id: 'd1',
          roomId: 'r1',
          name: 'Test',
          version: 2,
          itemCount: INITIAL_SCENE.items.length,
          thumbnailUrl: null,
          scene: body.scene,
          createdAt: '2026-12-08T00:00:00.000Z',
          updatedAt: '2026-12-08T00:00:00.000Z',
          validation: { valid: true, issues: [] },
          cost: { total: 4000, currency: 'TRY', lines: [], missingPrices: 0 },
          features: { customFurniture: false, modular: false, lightProfiles: true },
        },
      });
    }
    if (path === '/products/batch') {
      return route.fulfill({ json: PRODUCTS });
    }
    if (path.startsWith('/categories')) {
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/editor/d1');
  await expect(page.locator('canvas')).toBeVisible({ timeout: 25_000 });

  // Open the Lighting sheet via the Customize ("Özelleştir") menu
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: /Aydınlatma/i }).or(page.getByRole('button', { name: /Aydınlatma/i })).first().click();

  const floorSection = page.locator('section', { hasText: 'Salon Lambaderi' });
  await expect(floorSection).toBeVisible();
  const floorProfileIds = await floorSection
    .locator('button[data-profile-id]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.profileId));
  expect(floorProfileIds).toEqual(PROFILES_JSON.types['floor-lamp']);

  const downSection = page.locator('section', { hasText: 'Gömme Spot' });
  const downProfileIds = await downSection
    .locator('button[data-profile-id]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.profileId));
  expect(downProfileIds).toEqual(PROFILES_JSON.types.downlight);

  const sconceSection = page.locator('section', { hasText: 'Duvar Apliği' });
  const sconceProfileIds = await sconceSection
    .locator('button[data-profile-id]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.profileId));
  expect(sconceProfileIds).toEqual(PROFILES_JSON.types['wall-sconce']);

  const pendantSection = page.locator('section', { hasText: 'Üretici Sarkıtı' });
  const pendantProfileIds = await pendantSection
    .locator('button[data-profile-id]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.profileId));
  expect(pendantProfileIds).toEqual(['custom', ...PROFILES_JSON.types.pendant]);
  await expect(pendantSection.locator('button[data-profile-id="custom"]')).toHaveAttribute('aria-pressed', 'true');

  // Switch floor lamp to uplight-floor and pendant to globe-omni
  await floorSection.locator('button[data-profile-id="uplight-floor"]').click();
  await expect(floorSection.locator('button[data-profile-id="uplight-floor"]')).toHaveAttribute('aria-pressed', 'true');

  await pendantSection.locator('button[data-profile-id="globe-omni"]').click();
  await expect(pendantSection.locator('button[data-profile-id="globe-omni"]')).toHaveAttribute('aria-pressed', 'true');

  // Wait for autosave or click Save
  const saveBtn = page.getByRole('button', { name: /Kaydet/i }).first();
  if (await saveBtn.isVisible()) await saveBtn.click();

  await expect.poll(() => lastSavedScene, { timeout: 15_000 }).not.toBeNull();
  expect(lastCapabilitiesHeader).toContain('light-profiles-v1');
  const savedFixtures = (lastSavedScene as { lighting: { fixtures: { itemId: string; profileId?: string }[] } }).lighting.fixtures;
  expect(savedFixtures.find((f) => f.itemId === 'i-floor')?.profileId).toBe('uplight-floor');
  expect(savedFixtures.find((f) => f.itemId === 'i-pendant')?.profileId).toBe('globe-omni');
});
