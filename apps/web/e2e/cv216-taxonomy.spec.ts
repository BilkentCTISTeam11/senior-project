import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import path from 'node:path';
import { seedVendorPassword } from './seedAccounts';

/**
 * CV2-16a (W0a): the new categories are hidden in the public tree until they hold 2 cards, always offered in the vendor form
 * (`?sparse=1`), PANEL/LINEAR are in the fixture dropdown, and a PANEL light lights the room (desktop `high` = area lights).
 * Reads the categories from the API, so it holds on any database at head; nothing is written except a throwaway room and design.
 * Set CV216_SHOTS to a directory to also write the lighting screenshots.
 */
const SHOTS = process.env.CV216_SHOTS;
const GATED = [
  'tasarim-uygulamalari',
  'lineer-armatur',
  'cam-bolme',
  'gizli-aydinlatma',
  'led-profil',
  'duvar-nisi-ve-raf',
  'tv-dolap-duvari',
  'duvar-paneli-cita',
  'baslik-duvari',
  'hali-kaplama',
  'tas',
  'beton-mikrocement',
  'duvar-kaplama',
  'tavan-kaplama',
  'zemin-kaplama',
];
interface Node {
  slug: string;
  name: string;
  productCount: number;
  children: Node[];
}
const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children)]);
const tree = async (request: APIRequestContext, sparse = false) =>
  flat(
    (await (await request.get(`/api/v1/categories${sparse ? '?sparse=1' : ''}`)).json()) as Node[],
  );

test('thin new categories stay out of the public tree and its filters; ?sparse=1 returns all 15', async ({
  page,
  request,
}) => {
  const sparse = await tree(request, true);
  const pub = await tree(request);
  for (const slug of GATED)
    expect(
      sparse.map((n) => n.slug),
      slug,
    ).toContain(slug);
  const bySlug = new Map(sparse.map((n) => [n.slug, n]));
  const gatedLeaves = GATED.filter((slug) => slug !== 'tasarim-uygulamalari');
  for (const slug of gatedLeaves) {
    const visible = pub.some((n) => n.slug === slug);
    expect(visible, `${slug} (${bySlug.get(slug)!.productCount} cards)`).toBe(
      bySlug.get(slug)!.productCount >= 2,
    );
  }
  const hidden = gatedLeaves
    .filter((slug) => bySlug.get(slug)!.productCount < 2)
    .map((slug) => bySlug.get(slug)!);
  expect(hidden.length).toBeGreaterThan(0);
  // The discover page and the search filters never show a hidden one.
  await page.goto('/search');
  await page.keyboard.press('Escape');
  const filters = await openFilters(page);
  await expect(filters.getByRole('button', { name: 'Aydınlatma', exact: true })).toBeVisible();
  if (!pub.some((n) => n.slug === 'tasarim-uygulamalari'))
    await expect(
      filters.getByRole('button', { name: 'Tasarım Uygulamaları', exact: true }),
    ).toHaveCount(0);
  // A gated leaf with 2 cards is shown like any other category (the test database holds one when prepared: CV2-16a-validation.md).
  const shown = gatedLeaves.filter((slug) => bySlug.get(slug)!.productCount >= 2);
  test.info().annotations.push({
    type: 'gated',
    description: `visible: ${shown.join(', ') || 'none'}; hidden: ${hidden.length}`,
  });
});

async function vendorSession(page: Page) {
  const auth = await page.request.post('/api/v1/auth/login', {
    data: {
      email: process.env.CV216_VENDOR_EMAIL ?? 'lal-ev@vendor.keyif.local',
      password: process.env.CV216_VENDOR_PASSWORD ?? seedVendorPassword(),
    },
  });
  test.skip(!auth.ok(), 'seed vendor account not present');
  const { accessToken } = (await auth.json()) as { accessToken: string };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
}

test('the vendor form offers the thin new categories and the PANEL / LINEAR fixture types', async ({
  page,
}) => {
  await vendorSession(page);
  await page.goto('/vendor/products/new');
  const level1 = page.getByLabel('Kategori', { exact: true }).or(page.locator('select').first());
  await expect(level1.first()).toBeVisible();
  const selects = page.locator('select');
  await selects.first().selectOption({ label: 'Yüzey Malzemeleri' });
  await expect(selects.nth(1).locator('option', { hasText: 'Laminat ve Vinil Zemin' })).toHaveCount(
    1,
  );
  await selects.nth(1).selectOption({ label: 'Laminat ve Vinil Zemin' });
  await selects.first().selectOption({ label: 'Aydınlatma' });
  await expect(selects.nth(1).locator('option', { hasText: 'Lineer Armatür' })).toHaveCount(1);
  await selects.nth(1).selectOption({ label: 'Lineer Armatür' });
  const fixture = page.locator('select', { has: page.locator('option[value="PANEL"]') });
  await expect(fixture).toHaveCount(1);
  await expect(fixture.locator('option[value="PANEL"]')).toHaveText('Panel armatür');
  await expect(fixture.locator('option[value="LINEAR"]')).toHaveText('Lineer armatür');
  await fixture.selectOption('LINEAR');
  await expect(fixture).toHaveValue('LINEAR');
});

/* ------------------------------------------------------------------------------------------------- lighting */

const ACCOUNT = {
  name: 'CV216 Lighting E2E',
  email: 'cv216-lighting-e2e@test.local',
  password: 'password123',
};
const ROOM = { width: 4.2, depth: 3.6, ceilingHeight: 2.7 };
interface Listed {
  id: string;
  height: number;
  width: number;
  depth: number;
  anchorType: string;
  has3d: boolean;
}

async function lightingFixtures(request: APIRequestContext, project: string) {
  // One fixed throwaway account per project (the projects may run in parallel workers), reused across runs: the API has no
  // account-deletion endpoint, so it is not deleted (as in fixture-glow.spec.ts); its room and design are deleted after each run.
  const account = { ...ACCOUNT, email: ACCOUNT.email.replace('@', `-${project}@`) };
  const listed = (await (await request.get('/api/v1/products?category=spot')).json()) as {
    items: Listed[];
  };
  const panel = listed.items.find((p) => p.has3d && p.anchorType === 'CEILING');
  test.skip(!panel, 'no 3D ceiling spot product to stand in for a panel');
  let session = await request.post('/api/v1/auth/login', {
    data: { email: account.email, password: account.password },
  });
  if (!session.ok())
    session = await request.post('/api/v1/auth/register', {
      data: { ...account, privacyConsent: true },
    });
  expect(session.ok(), await session.text()).toBeTruthy();
  const { accessToken } = (await session.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'CV216 panel room', ...ROOM, openings: [] },
  });
  expect(room.ok(), await room.text()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const created = await request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'CV216 panel design' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id: designId, version } = (await created.json()) as { id: string; version: number };
  const saved = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: [
          {
            id: 'panel',
            productId: panel!.id,
            variantId: null,
            assetVersion: 1,
            position: {
              x: ROOM.width / 2,
              y: ROOM.ceilingHeight - panel!.height,
              z: ROOM.depth / 2,
            },
            rotationY: 0,
            anchor: 'CEILING',
            origin: 'MANUAL',
          },
        ],
        lighting: {
          preset: 'DAYLIGHT',
          fixtureItemId: null,
          exterior: { azimuth: 120, elevation: 30, intensity: 0.1, colorTemp: 6500, mode: 'MOON' },
        },
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return { accessToken, headers, designId, roomId, panelId: panel!.id };
}

async function frames(page: Page, count = 4) {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const tick = (left: number) =>
          left === 0 ? resolve() : requestAnimationFrame(() => tick(left - 1));
        tick(n);
      }),
    count,
  );
}
async function luminance(page: Page, png: Buffer) {
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${base64}`)).blob(),
    );
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4)
      sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
    return sum / (data.length / 4);
  }, png.toString('base64'));
}
/**
 * A settled view: after a lamp change the renderer recompiles its programs and redraws the lamp shadow maps, which on a slow
 * (emulated touch) GPU leaves a few frames with only the background. Shoot until two consecutive views agree.
 */
async function shot(page: Page, name: string) {
  let last = -1;
  let png = Buffer.alloc(0);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await frames(page, 8);
    png = await page.locator('canvas').first().screenshot();
    const value = await luminance(page, png);
    if (Math.abs(value - last) < 0.5) break;
    last = value;
    await page.waitForTimeout(500);
  }
  if (SHOTS)
    await page
      .locator('canvas')
      .first()
      .screenshot({ path: path.join(SHOTS, name) });
  return luminance(page, png);
}

test('a PANEL light lights the room at night; desktop `high` draws it as an area light', async ({
  page,
  request,
}, info) => {
  test.setTimeout(150_000);
  const f = await lightingFixtures(request, info.project.name);
  try {
    // The stand-in ceiling product is typed PANEL in the browser only (no database write), with a 60 cm face.
    await page.route('**/api/v1/products/batch**', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        id: string;
        fixtureType: string;
        width: number;
        depth: number;
      }[];
      await route.fulfill({
        response,
        json: body.map((p) =>
          p.id === f.panelId ? { ...p, fixtureType: 'PANEL', width: 0.6, depth: 0.6 } : p,
        ),
      });
    });
    let pending = 0;
    let finished = 0;
    page.on('request', (r) => /\.glb(\?|$)/.test(r.url()) && pending++);
    page.on('requestfinished', (r) => /\.glb(\?|$)/.test(r.url()) && (pending--, finished++));
    page.on('requestfailed', (r) => /\.glb(\?|$)/.test(r.url()) && (pending--, finished++));
    const desktop = info.project.name === 'desktop';
    await page.goto('/');
    await page.evaluate(
      ({ token }) => {
        localStorage.setItem(
          'keyif.auth',
          JSON.stringify({ state: { accessToken: token }, version: 0 }),
        );
        localStorage.setItem('keyif.editor.lightQuality', 'standard');
      },
      { token: f.accessToken },
    );
    await page.goto(`/editor/${f.designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect
      .poll(() => (pending === 0 ? finished : -1), { timeout: 60_000 })
      .toBeGreaterThanOrEqual(1);
    await frames(page, 8);
    const project = info.project.name;
    const on = await shot(page, `${project}-panel-night-on.png`);
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
    const quality = panel.getByTestId('light-quality');
    if (!desktop) {
      await expect(quality).toHaveCount(0); // never offered on touch
    }
    await panel.getByRole('button', { name: 'Tüm lambaları aç/kapat' }).click();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    const off = await shot(page, `${project}-panel-night-off.png`);
    expect(on, `on ${on.toFixed(2)} vs off ${off.toFixed(2)}`).toBeGreaterThan(off + 1);
    if (desktop) {
      await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
      await panel.getByRole('button', { name: 'Tüm lambaları aç/kapat' }).click();
      await expect(quality).toHaveAttribute('aria-checked', 'false');
      await quality.click();
      await expect(quality).toHaveAttribute('aria-checked', 'true');
      expect(await page.evaluate(() => localStorage.getItem('keyif.editor.lightQuality'))).toBe(
        'high',
      );
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await frames(page, 8);
      const high = await shot(page, `${project}-panel-night-high.png`);
      // The area light must give at least half of the cone's brightening (AREA_LIGHT_GAIN tuning, CV2-16a-validation.md).
      expect(
        high - off,
        `high ${high.toFixed(2)}, on ${on.toFixed(2)}, off ${off.toFixed(2)}`,
      ).toBeGreaterThan(0.5 * (on - off));
      test.info().annotations.push({
        type: 'luminance',
        description: `on ${on.toFixed(2)}, off ${off.toFixed(2)}, high ${high.toFixed(2)}`,
      });
    } else
      test.info().annotations.push({
        type: 'luminance',
        description: `on ${on.toFixed(2)}, off ${off.toFixed(2)}`,
      });
  } finally {
    await request.delete(`/api/v1/designs/${f.designId}`, { headers: f.headers });
    await request.delete(`/api/v1/rooms/${f.roomId}`, { headers: f.headers });
  }
});

/** The listing filters: the left column from md up, the "Filtrele" sheet on phones. */
async function openFilters(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page.getByRole('button', { name: /^Filtrele/ }).click();
    return page.getByRole('dialog', { name: 'Filtreler' });
  }
  return page.getByRole('complementary', { name: 'Filtreler' });
}
