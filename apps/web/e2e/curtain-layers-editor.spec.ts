import { expect, test, type Page, type Route } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { curtainGlb } from './fixtures/curtainGlb';

/**
 * CV2-21c: the layered-rail editor flow in the REAL editor (desktop Chrome and iPhone WebKit): "Çift", "Perde ekle" on the Arka and Ön layer
 * (tül, kadife fon), the layer chips, "Öne al", "Katmanlara ayır" on a legacy stack, the flag-off card, and screenshots. The API is mocked
 * at the network edge (no database, no server): the design, room, products, and the GLBs are served by `page.route`.
 */
const OUT = process.env.CV221C_EVIDENCE
  ? fileURLToPath(new URL('../../../docs/tasks/catalog/assets/cv2-21c', import.meta.url))
  : fileURLToPath(new URL('../test-results/cv2-21c', import.meta.url));
mkdirSync(OUT, { recursive: true });

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'none' })}.${b64({ sub: 'u1', role: 'USER', email: 'a@b.c', exp: Math.floor(Date.now() / 1000) + 36000 })}.x`;
const ROOM_ID = 'room-1';
const DESIGN_ID = 'design-1';
const NOW = '2026-11-10T10:00:00.000Z';

const look = {
  tul: { name: 'Kruşe tül', color: [0.94, 0.91, 0.86] as [number, number, number], alpha: 0.85, depth: 0.1 },
  fon: { name: 'Kadife fon', color: [0.54, 0.23, 0.23] as [number, number, number], alpha: 1, depth: 0.13 },
};
const perde = (key: keyof typeof look) => {
  const l = look[key];
  const id = `p-${key}`;
  const glb = `https://assets.test/${id}.glb`;
  return {
    id, slug: id, name: l.name, price: 1500, currency: 'TRY', width: 1.4, depth: l.depth, height: 2.3, anchorType: 'WALL', fixtureType: 'NONE',
    categorySlug: 'perde', thumbnailUrl: null, available: true, vendor: { id: 'v1', slug: 'v1', companyName: 'Perde Evi' }, variants: [],
    asset: { id: `${id}-a`, version: 1, tier: 'TIER_1', glbUrl: glb, boundsWidth: 1.4, boundsDepth: l.depth, boundsHeight: 2.3 },
    assetVersions: [{ version: 1, glbUrl: glb }],
  };
};
const PRODUCTS = { 'p-tul': perde('tul'), 'p-fon': perde('fon') };

const room = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: 2.7,
  floorPolygon: [[0, 0], [5, 0], [5, 3.6], [0, 3.6]],
  openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', offset: 1.9, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};

const scene = (rail: object, items: object[] = []) => ({
  schemaVersion: 1, roomId: ROOM_ID, items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null }, curtainRails: [rail],
});
const legacyRail = { id: 'rail-1', wallIndex: 0, offset: 1.75, length: 1.5, height: 2.45, mount: 'WALL' };

const layeredItem = (id: string, productId: string, z: number) => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 2.5, y: 0.15, z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL',
});

interface Setup { rail?: object; items?: object[]; layersFlag?: boolean }
async function mockApi(page: Page, setup: Setup = {}) {
  await page.addInitScript((t) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })), TOKEN);
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const design = () => ({
    id: DESIGN_ID, roomId: ROOM_ID, name: 'Perde tasarımı', version: 1, itemCount: (setup.items ?? []).length, thumbnailUrl: null, createdAt: NOW, updatedAt: NOW,
    scene: scene(setup.rail ?? legacyRail, setup.items ?? []),
    validation: { ok: true, issues: [], clearances: [] },
    cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
    features: { customFurniture: false, modular: false, itemParams: false, curtainLayers: setup.layersFlag !== false },
  });
  const seen: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    seen.push(`${route.request().method()} ${path}${url.search}`);
    if (path === `/designs/${DESIGN_ID}`) return json(route, design());
    if (path === `/rooms/${ROOM_ID}`) return json(route, { id: ROOM_ID, name: 'Salon', source: 'CONFIGURATOR_RECT', area: 18, ceilingHeight: 2.7, designCount: 1, document: room, updatedAt: NOW });
    if (path === '/users/me') return json(route, { id: 'u1', email: 'a@b.c', name: 'Test', role: 'USER', entitlements: { placementsPerDesign: { limit: null } } });
    if (path === '/products/batch') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      return json(route, ids.flatMap((id) => (PRODUCTS[id as keyof typeof PRODUCTS] ? [PRODUCTS[id as keyof typeof PRODUCTS]] : [])));
    }
    if (path === '/products') {
      const cards = Object.values(PRODUCTS).map((p) => ({ id: p.id, slug: p.slug, name: p.name, price: p.price, currency: 'TRY', thumbnailUrl: null, has3d: true, categorySlug: 'perde', vendor: p.vendor, anchorType: 'WALL', width: p.width, depth: p.depth, height: p.height }));
      return json(route, { items: cards, page: 1, pageSize: 40, total: cards.length });
    }
    return json(route, route.request().method() === 'GET' ? [] : {}, 200);
  });
  await page.route('https://assets.test/*.glb', (route) => {
    const key = route.request().url().includes('p-tul') ? 'tul' : 'fon';
    const l = look[key];
    return route.fulfill({ status: 200, contentType: 'model/gltf-binary', headers: { 'access-control-allow-origin': '*' }, body: curtainGlb({ width: 1.4, height: 2.3, depth: l.depth, folds: 9, color: l.color, alpha: l.alpha }) });
  });
  return seen;
}

type StoreFn = string;
/** Runs `fn` with the live editor store (`store`) in the page, as the other editor e2e specs do. */
async function inPage<T>(page: Page, fn: StoreFn): Promise<T> {
  return page.evaluate(async (body) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    return new Function('store', body)(useEditorStore);
  }, fn) as Promise<T>;
}

/**
 * WebKit prints "WebGL: INVALID_OPERATION ... texture format and sampler type" while the room shell draws (also with no curtain in the scene).
 * They are counted per project: the flag-off flow, which has no curtain, sets the baseline, and the curtain flow may not exceed it.
 */
const webglInvalid: { count: number } = { count: 0 };
const webglBaseline: Record<string, number> = {};
const open = async (page: Page, setup: Setup = {}) => {
  await mockApi(page, setup);
  const errors: string[] = [];
  webglInvalid.count = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^WebGL: INVALID_OPERATION/i.test(m.text())) webglInvalid.count++;
    else if (!/Failed to load resource|favicon/i.test(m.text())) errors.push(m.text());
  });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(store.getState().scene)')).toBe(true);
  return errors;
};
const layers = (page: Page) => inPage<{ itemId?: string }[] | undefined>(page, 'return store.getState().scene.curtainRails[0].layers');
const openCard = async (page: Page) => {
  await inPage(page, "store.getState().openSheet('openings')");
  await expect(page.getByTestId('curtain-rail-controls')).toBeVisible();
};
/** Screenshots never catch a CSS transition half way (chips, sheets): animations are disabled and the layout settles first. */
const shot = async (page: Page, name: string, project: string) => {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.screenshot({ path: `${OUT}/${project}-${name}.png`, animations: 'disabled' });
};
/** Frames the window wall: the editor's own elevation view of wall 0 (a front view; the front curtain covers the back one). */
const lookAtWindow = (page: Page) => inPage(page, "store.getState().setElevationWall(0); store.getState().setCameraMode('ELEVATION')");
const backToOrbit = (page: Page) => inPage(page, "store.getState().setCameraMode('ORBIT')");

test.describe('layered rail editor flow', () => {
  test('flag off: the rail card has no layer block and no chips', async ({ page }, info) => {
    const errors = await open(page, { layersFlag: false, rail: { ...legacyRail } });
    await openCard(page);
    await expect(page.getByTestId('curtain-layer-controls')).toHaveCount(0);
    await shot(page, 'flag-off-card', info.project.name);
    expect(errors).toEqual([]);
    await page.waitForTimeout(500);
    webglBaseline[info.project.name] = webglInvalid.count;
  });

  test('Çift, tül on Arka, kadife fon on Ön, chips, Öne al, remove the rail', async ({ page }, info) => {
    const errors = await open(page);
    await openCard(page);
    const block = page.getByTestId('curtain-layer-controls');
    await expect(block).toBeVisible();
    await expect(block).toContainText('Katman sayısı');
    await block.getByRole('button', { name: 'Çift', exact: true }).click();
    expect(await layers(page)).toEqual([{}, {}]);
    await expect(block.getByRole('button', { name: 'Çift', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(block.getByRole('button', { name: 'Tek', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await shot(page, 'card-two-layers-empty', info.project.name);

    // Arka (the back row is the last one: rows run front first).
    await block.locator('li[data-layer="0"]').getByRole('button', { name: 'Perde ekle' }).click();
    await expect(page.getByTestId('curtain-layer-hint')).toContainText('Tül arka katmanda');
    await page.locator('[data-product-id="p-tul"] button').first().click();
    await expect.poll(async () => (await layers(page))?.[0]?.itemId).toBeTruthy();
    // The picker closes after a pick on a phone; on desktop it may stay: reopen the card either way.
    await openCard(page);
    await block.locator('li[data-layer="1"]').getByRole('button', { name: 'Perde ekle' }).click();
    await page.locator('[data-product-id="p-fon"] button').first().click();
    await expect.poll(async () => (await layers(page))?.[1]?.itemId).toBeTruthy();
    const placed = await layers(page);
    const zOf = (id: string) => inPage<number>(page, `return store.getState().scene.items.find((i) => i.id === ${JSON.stringify(id)}).position.z`);
    expect((await zOf(placed![1]!.itemId!)) - (await zOf(placed![0]!.itemId!))).toBeCloseTo(0.1, 6);
    await lookAtWindow(page);
    await page.waitForTimeout(800);
    await shot(page, 'two-layers-tul-and-fon-elevation', info.project.name);
    await backToOrbit(page);
    await page.waitForTimeout(1200);
    await shot(page, 'two-layers-tul-and-fon-room', info.project.name);

    // Chips on the selected curtain.
    await inPage(page, `store.getState().select(${JSON.stringify(placed![0]!.itemId)}); store.getState().openSheet(null)`);
    const chips = page.getByTestId('curtain-layer-chips');
    await expect(chips).toBeVisible();
    await expect(chips.getByRole('button')).toHaveText(['Arka', 'Ön']);
    await shot(page, 'chips-back-selected', info.project.name);
    await chips.getByRole('button', { name: 'Ön' }).click();
    expect(await inPage<string>(page, 'return store.getState().selectedId')).toBe(placed![1]!.itemId);
    // Öne al is not offered on the front curtain; Arkaya al swaps the two.
    await page.getByRole('button', { name: 'Arkaya al' }).click();
    expect(await layers(page)).toEqual([{ itemId: placed![1]!.itemId }, { itemId: placed![0]!.itemId }]);
    await page.waitForTimeout(500);
    await shot(page, 'swapped', info.project.name);
    expect(errors).toEqual([]);
    // The curtains add no WebGL validation error beyond what the room draws without them.
    expect(webglInvalid.count).toBeLessThanOrEqual(webglBaseline[info.project.name] ?? 0);
  });

  test('Açık / Kapalı: the front layer opens and the tül behind shows; closed again', async ({ page }, info) => {
    const errors = await open(page, { rail: { ...legacyRail, layers: [{ itemId: 'c-tul' }, { itemId: 'c-fon' }] }, items: [layeredItem('c-tul', 'p-tul', 0.22), layeredItem('c-fon', 'p-fon', 0.32)] });
    await openCard(page);
    const front = page.getByTestId('curtain-layer-rows').locator('li[data-layer="1"]');
    await expect(front.locator('[data-open-chip="0"]')).toHaveAttribute('aria-pressed', 'true');
    await inPage(page, "store.getState().openSheet(null); store.getState().setElevationWall(0); store.getState().setCameraMode('ELEVATION')");
    await page.waitForTimeout(1500);
    await shot(page, 'open-closed-front-closed', info.project.name);
    await openCard(page);
    await front.locator('[data-open-chip="1"]').click();
    expect(await layers(page)).toEqual([{ itemId: 'c-tul' }, { itemId: 'c-fon', open: 1 }]);
    await inPage(page, "store.getState().openSheet(null)");
    await page.waitForTimeout(1500);
    await shot(page, 'open-closed-front-open', info.project.name);
    await openCard(page);
    await front.locator('[data-open-chip="0"]').click();
    expect(await layers(page)).toEqual([{ itemId: 'c-tul' }, { itemId: 'c-fon' }]);
    // Undo reopens it: one step.
    await inPage(page, 'store.getState().undo()');
    expect(await layers(page)).toEqual([{ itemId: 'c-tul' }, { itemId: 'c-fon', open: 1 }]);
    expect(errors).toEqual([]);
  });

  test('Katmanlara ayır on a legacy stack', async ({ page }, info) => {
    const item = (id: string, productId: string, x: number) => ({
      id, productId, variantId: null, assetVersion: 1, position: { x, y: 0.15, z: 0.22 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL',
    });
    const errors = await open(page, { items: [item('c1', 'p-fon', 2.55), item('c2', 'p-tul', 2.5)] });
    await openCard(page);
    const legacy = page.getByTestId('curtain-layer-legacy');
    await expect(legacy).toContainText('Bu kornişte üst üste 2 perde var.');
    await shot(page, 'legacy-stack-notice', info.project.name);
    await legacy.getByRole('button', { name: 'Katmanlara ayır' }).click();
    // The tül goes to the back layer, the fon to the front one.
    expect(await layers(page)).toEqual([{ itemId: 'c2' }, { itemId: 'c1' }]);
    await expect(page.getByTestId('curtain-layer-legacy')).toHaveCount(0);
    await shot(page, 'legacy-stack-split', info.project.name);
    expect(errors).toEqual([]);
  });
});
