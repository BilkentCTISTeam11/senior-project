import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { expectHalos, expectNoHalos, setLampGlowGate } from './lampGlowGate';
import path from 'node:path';

test.beforeEach(keepModuleEntries);

/**
 * S7-07d: lighting is shown only in the bake: before one is applied an on lamp looks like an off one; the glow assertions run after the
 * test-only bake-gate flip (`lampGlowGate.ts`, which also dims the rig).
 * CV2-14b/d: `on` fixtures glow, one button turns every lamp on/off. S1-03b: no lamp is a light object in the live view, so the
 * "glow only" marking (lamps outside the 6 light slots) is gone: every on lamp is "on". Uses ONE fixed throwaway account (registered on first run, reused afterwards) and a throwaway room and design
 * that are deleted after each run. Set FIXTURE_GLOW_SHOTS to a directory to also write the evening-preset screenshots.
 *
 * Products are looked up by category (the first 3D product of each), not by id; the spec skips when one is missing.
 * Until the CV2-14a data re-pin lands the flush mount is still `fixtureType NONE` in the dev DB: the product response is
 * rewritten in the browser to PENDANT (no DB write), which is what 14a will make true.
 */
const SHOTS = process.env.FIXTURE_GLOW_SHOTS;
const ACCOUNT = { name: 'Fixture Glow E2E', email: 'fixture-glow-e2e@test.local', password: 'password123' };
const ROOM = { width: 4.6, depth: 3.8, ceilingHeight: 2.7 };

interface Listed {
  id: string;
  name: string;
  width: number;
  depth: number;
  height: number;
  anchorType: string;
  has3d: boolean;
  carriesItems?: boolean;
}
interface Catalogue {
  chandelier: Listed;
  globe: Listed;
  flush: Listed;
  floorLamp: Listed;
  tableLamp: Listed;
  sconce: Listed;
  table: Listed;
}
interface Fixtures {
  designId: string;
  roomId: string;
  headers: { Authorization: string };
  accessToken: string;
  catalogue: Catalogue;
}

async function listed(request: APIRequestContext, category: string): Promise<Listed[]> {
  const response = await request.get(`/api/v1/products?category=${category}`);
  if (!response.ok()) return [];
  return ((await response.json()) as { items: Listed[] }).items.filter((product) => product.has3d);
}

async function catalogue(request: APIRequestContext): Promise<Catalogue | null> {
  const [hung, flush, floor, lamps, sconces, tables] = await Promise.all(
    ['avize-sarkit', 'plafonyer', 'lambader', 'masa-lambasi', 'duvar-aplik', 'sehpa'].map((slug) => listed(request, slug)),
  );
  const ceiling = (hung ?? []).filter((product) => product.anchorType === 'CEILING' && product.height < 1.5);
  const table = (tables ?? []).find((product) => product.carriesItems && product.width <= 1 && product.depth <= 1);
  if (ceiling.length < 2 || !flush?.[0] || !floor?.[0] || !lamps?.[0] || !sconces?.[0] || !table) return null;
  return {
    chandelier: ceiling[0]!,
    globe: ceiling[1]!,
    flush: flush[0],
    floorLamp: floor[0],
    tableLamp: lamps[0],
    sconce: sconces[0],
    table,
  };
}

const item = (id: string, productId: string, x: number, y: number, z: number, extra: object = {}) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...extra,
});

/** The throwaway scene: chandelier, glass-globe chandelier, flush mount, floor lamp, table lamp on a table, sconce. */
function baseItems(c: Catalogue) {
  const top = ROOM.ceilingHeight;
  return [
    item('chandelier', c.chandelier.id, 2.3, top - c.chandelier.height, 1.9, { anchor: 'CEILING' }),
    item('flush', c.flush.id, 0.8, top - c.flush.height, 0.9, { anchor: 'CEILING' }),
    item('globe', c.globe.id, 3.8, top - c.globe.height - 0.04, 0.9, { anchor: 'CEILING' }),
    item('floorlamp', c.floorLamp.id, 4.0, 0, 3.2),
    item('table', c.table.id, 1.4, 0, 3.0),
    item('tablelamp', c.tableLamp.id, 1.4, c.table.height, 3.0, { anchor: 'SURFACE', parentItemId: 'table' }),
    item('sconce', c.sconce.id, ROOM.width - c.sconce.depth / 2 - 0.01, 1.5, 1.8, {
      anchor: 'WALL',
      wallIndex: 1,
      rotationY: Math.PI / 2,
    }),
  ];
}

/** Five more floor lamps: 11 lamps compete for the 6 light slots. */
const spareLamps = (c: Catalogue) =>
  Array.from({ length: 5 }, (_, i) => item(`spare${i}`, c.floorLamp.id, 0.5 + i * 0.6, 0, 3.62));

async function account(request: APIRequestContext) {
  let session = await request.post('/api/v1/auth/login', { data: { email: ACCOUNT.email, password: ACCOUNT.password } });
  if (!session.ok()) {
    const registration = await request.post('/api/v1/auth/register', { data: { ...ACCOUNT, privacyConsent: true } });
    expect(registration.ok(), await registration.text()).toBeTruthy();
    session = registration;
  }
  const { accessToken } = (await session.json()) as { accessToken: string };
  return accessToken;
}

async function cleanup(request: APIRequestContext, ids: { designId: string; roomId: string; headers: { Authorization: string } }) {
  await request.delete(`/api/v1/designs/${ids.designId}`, { headers: ids.headers });
  await request.delete(`/api/v1/rooms/${ids.roomId}`, { headers: ids.headers });
}

async function setup(request: APIRequestContext, mode: 'MOON' | 'SUN' = 'MOON', spares = true): Promise<Fixtures> {
  const found = await catalogue(request);
  test.skip(!found, 'seed lighting products not present');
  const c = found!;
  const accessToken = await account(request);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await request.post('/api/v1/rooms/rect', { headers, data: { name: 'Glow room', ...ROOM, openings: [] } });
  expect(room.ok(), await room.text()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const created = await request.post('/api/v1/designs', { headers, data: { roomId, name: 'Glow design' } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id: designId, version } = (await created.json()) as { id: string; version: number };
  const ids = { designId, roomId, headers };
  const saved = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: spares ? [...baseItems(c), ...spareLamps(c)] : baseItems(c),
        // Evening preset: the Gece mode (MOON) with its NIGHT_PRESET values; day: the Gündüz defaults.
        lighting: {
          preset: 'DAYLIGHT',
          fixtureItemId: null,
          exterior:
            mode === 'MOON'
              ? { azimuth: 120, elevation: 30, intensity: 0.1, colorTemp: 6500, mode: 'MOON' }
              : { azimuth: 120, elevation: 55, intensity: 1, mode: 'SUN' },
        },
      },
    },
  });
  if (!saved.ok()) {
    const detail = await saved.text();
    await cleanup(request, ids);
    throw new Error(`design save failed: ${detail}`);
  }
  return { ...ids, accessToken, catalogue: c };
}

/** Resolves once `frames` animation frames have been presented (the render loop is running continuously). */
async function frames(page: Page, count = 3) {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const tick = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => tick(left - 1)));
        tick(n);
      }),
    count,
  );
}

async function open(page: Page, fixtures: Fixtures) {
  const c = fixtures.catalogue;
  // The flush mount is NONE until CV2-14a; make the browser see it as PENDANT (what 14a pins).
  await page.route('**/api/v1/products/batch**', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { id: string; fixtureType: string }[];
    await route.fulfill({
      response,
      json: body.map((product) => (product.id === c.flush.id ? { ...product, fixtureType: 'PENDANT' } : product)),
    });
  });
  // Render-ready signal: every GLB the scene needs has been requested and finished.
  let pending = 0;
  let finished = 0;
  const isGlb = (url: string) => /\.glb(\?|$)/.test(url);
  page.on('request', (request) => isGlb(request.url()) && pending++);
  page.on('requestfinished', (request) => isGlb(request.url()) && (pending--, finished++));
  page.on('requestfailed', (request) => isGlb(request.url()) && (pending--, finished++));
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    fixtures.accessToken,
  );
  await page.goto(`/editor/${fixtures.designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const models = new Set([c.chandelier, c.globe, c.flush, c.floorLamp, c.tableLamp, c.sconce, c.table].map((product) => product.id)).size;
  await expect.poll(() => (pending === 0 ? finished : -1), { timeout: 60_000 }).toBeGreaterThanOrEqual(models);
  await frames(page, 6);
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await frames(page);
  await page.screenshot({ path: path.join(SHOTS, name) });
}

/** Mean luminance (0..255) of a screenshot, decoded in the page so the spec needs no image library. */
async function luminance(page: Page, png: Buffer) {
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
    return sum / (data.length / 4);
  }, png.toString('base64'));
}

/** Runs a function on the editor store the app itself loaded (the Vite dev server may serve it with a ?t= stamp). */
async function onStore(page: Page, action: 'select' | 'camera', value: string | number | null) {
  await page.evaluate(
    async ({ action: what, value: arg }) => {
      const loaded = performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .find((name) => /\/src\/editor\/editor\.store\.ts(\?|$)/.test(name));
      const { useEditorStore } = await import(/* @vite-ignore */ loaded ?? '/src/editor/editor.store.ts');
      const store = useEditorStore.getState();
      if (what === 'select') store.select(arg as string | null);
      else {
        store.setCameraMode('ELEVATION');
        store.setElevationWall(arg as number);
      }
    },
    { action, value },
  );
}

async function openLamps(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  return page.getByRole('dialog', { name: 'Aydınlatma' });
}

const MASTER = 'Tüm lambaları aç/kapat';

test('evening preset: S7-07d plain lamps before a bake; with the bake gate open lamps glow when on and not when off; no "glow only" state', async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const fixtures = await setup(request);
  try {
    await open(page, fixtures);
    // S7-07d: no bake applied: every lamp is on, none glows (no halo).
    await expectNoHalos(page);
    await shot(page, 'evening-on-plain.png');
    // The canvas only (review 2): the plain on/off comparison must not depend on the page around it.
    const plainOn = await luminance(page, await page.locator('canvas').first().screenshot());

    // The selection toolbar's bulb says on or off (S1-03b: no lamp is a light object, so "casts light" and "glow only" are one state).
    for (const id of ['chandelier', 'sconce', 'tablelamp']) {
      await onStore(page, 'select', id);
      await expect(page.locator('[data-light-state]')).toHaveAttribute('data-light-state', 'on');
    }
    await expect(page.getByRole('button', { name: /Işığı aç\/kapat: açık/ })).toBeVisible();
    await shot(page, 'evening-toolbar-on.png');
    await onStore(page, 'select', null);

    // 11 lamps: no "glow only" badge and no light-slot rule any more (S1-03b), the master button.
    const panel = await openLamps(page);
    const master = panel.getByRole('button', { name: MASTER });
    await expect(master).toHaveAttribute('aria-pressed', 'true');
    const hint = panel.getByTestId('lamp-priority-hint');
    const badges = panel.getByTestId('glow-only-badge');
    await expect(hint).toHaveCount(0);
    await expect(badges).toHaveCount(0);
    await expect(panel.getByTestId('light-quality')).toHaveCount(0);
    await shot(page, 'evening-panel.png');

    // One press turns all lamps off, and on again.
    await master.click();
    await expect(master).toHaveAttribute('aria-pressed', 'false');
    for (const toggle of await panel.getByRole('switch', { name: /ışığı aç\/kapat$/ }).all())
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await shot(page, 'evening-panel-off.png');

    // A partly-on room reports "mixed" and one press switches the rest on.
    await panel.getByRole('switch', { name: /ışığı aç\/kapat$/ }).first().click();
    await expect(master).toHaveAttribute('aria-pressed', 'mixed');
    await master.click();
    await expect(master).toHaveAttribute('aria-pressed', 'true');
    await expect(badges).toHaveCount(0);
    await master.click();
    await expect(master).toHaveAttribute('aria-pressed', 'false');
    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
    // Review 2: the sheet must be gone before the canvas is compared with the plain "on" shot.
    await expect(page.getByRole('dialog', { name: 'Aydınlatma' })).toBeHidden();
    await frames(page, 6);
    await shot(page, 'evening-off-plain.png');
    const plainOff = await luminance(page, await page.locator('canvas').first().screenshot());
    // S7-07d: before a bake an on lamp looks exactly like the same lamp off.
    expect(Math.abs(plainOff - plainOn)).toBeLessThan(0.5);

    // The bake gate opened (test-only flip; it also dims the rig, so only same-gate states are compared): the glow follows on/off.
    await setLampGlowGate(page, true);
    await frames(page, 6);
    const wholeOff = await luminance(page, await page.screenshot());
    const lamps = await openLamps(page);
    await lamps.getByRole('button', { name: MASTER }).click();
    await lamps.getByRole('button', { name: 'Kapat', exact: true }).last().click();
    await expectHalos(page);
    await frames(page, 6);
    await shot(page, 'evening-on.png');
    const wholeOn = await luminance(page, await page.screenshot());
    // Evening preset only (CV2-14 §5): tone mapping and SwiftShader make daylight luminance meaningless.
    expect(wholeOff).toBeLessThan(wholeOn);
    console.log(`luminance whole viewport plain on/off ${plainOn.toFixed(1)} / ${plainOff.toFixed(1)}; gate open on/off ${wholeOn.toFixed(1)} / ${wholeOff.toFixed(1)}`);

    // Side views of the ceiling fixtures (evidence for the flush disc and the glowing hung fixtures; the gate is open, lamps on).
    if (SHOTS) {
      for (const wall of [0, 1, 2, 3]) {
        await onStore(page, 'camera', wall);
        await shot(page, `evening-elevation-wall${wall}.png`);
      }
    }
  } finally {
    await cleanup(request, fixtures);
  }
});

test.describe('390 px phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('evening preset at 390 px: glow and the Lamps panel', async ({ page, request }) => {
    test.setTimeout(150_000);
    const fixtures = await setup(request);
    try {
      await open(page, fixtures);
      // S7-07d: plain before a bake, glowing with the bake gate open (phones follow the same rule, owner 2026-12-14).
      await expectNoHalos(page);
      await setLampGlowGate(page, true);
      await expectHalos(page);
      await shot(page, 'evening-on-390.png');
      const panel = await openLamps(page);
      const master = panel.getByRole('button', { name: MASTER });
      await master.scrollIntoViewIfNeeded();
      await expect(master).toBeVisible();
      // S1-03b: no "glow only" badge (every on lamp glows the same way).
      await expect(panel.getByTestId('glow-only-badge')).toHaveCount(0);
      await shot(page, 'evening-panel-390.png');
    } finally {
      await cleanup(request, fixtures);
    }
  });
});

// Manual evidence (no assertion on pixels): the same room in daylight, lamps on and all off.
test('day preset screenshots (manual evidence)', async ({ page, request }) => {
  test.skip(!SHOTS, 'screenshots only');
  test.setTimeout(150_000);
  const fixtures = await setup(request, 'SUN', false);
  try {
    await open(page, fixtures);
    await shot(page, 'day-on-plain.png');
    await setLampGlowGate(page, true);
    await shot(page, 'day-on.png');
    const panel = await openLamps(page);
    await panel.getByRole('button', { name: MASTER }).click();
    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
    await shot(page, 'day-off.png');
  } finally {
    await cleanup(request, fixtures);
  }
});
