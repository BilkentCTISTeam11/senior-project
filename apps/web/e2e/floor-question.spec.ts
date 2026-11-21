import { expect, test, type Page, type Route } from '@playwright/test';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';

/**
 * M9-9 9c "Zemin ne?" (docs/tasks/mobile/M9-9-floor-question-spec.md rev 2): the whole-floor question in the real editor, in the review
 * sheet and in the floor tab, desktop and Pixel 7. No database or real API: every /api/v1 call is answered here
 * (playwright.floor.config.ts: own port 5674, VITE_ROOM_MATCH and VITE_FLOOR_QUESTION on).
 */
const ROOM_ID = '0198a000-0000-7000-8000-0000000000a9';
const DESIGN_ID = '0198a000-0000-7000-8000-0000000000b9';
const DEFAULT_FLOOR = 'cf98bd48-181e-5328-85e8-e6d207f7cbc8';
const CERAMIC = 'acb41f5d-7e67-5b18-bced-9a8b4a04ad12';
const room = {
  schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4), ceilingHeight: 2.7, openings: [],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const surface = (id: string, name: string) => ({
  kind: 'SURFACE', id, slug: id, name, price: 1200, currency: 'TRY', width: 1, depth: 1, height: 0.01, anchorType: 'SURFACE', allowedAnchors: ['SURFACE'],
  fixtureType: 'NONE', thumbnailUrl: null, available: true, carriesItems: false, variants: [], assetVersions: [], vendor: { id: 'v', slug: 'v', companyName: 'V' }, asset: null,
  categorySlug: 'fayans',
  surface: { productId: id, targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1, colorMapUrl: null, normalMapUrl: null, roughnessMapUrl: null, paintHex: null, paintCode: null, coverageM2PerLitre: null, coats: 1 },
});
const PRODUCTS = [surface(DEFAULT_FLOOR, 'Lamine Görünüm Parke – Açık Meşe Tonu'), surface(CERAMIC, 'Porselen Karo 60×60 – Bej')];
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function mockApi(page: Page, opts: { floor?: Record<string, unknown>; run?: boolean; room?: Record<string, unknown>; zones?: boolean; designZones?: unknown[] } = {}) {
  const scene = {
    ...JSON.parse(JSON.stringify(emptyScene(ROOM_ID))), floor: opts.floor ?? { key: 'floor/oak-light', productId: DEFAULT_FLOOR },
    ...(opts.designZones ? { designZones: opts.designZones } : {}),
  };
  const design = { id: DESIGN_ID, roomId: ROOM_ID, name: 'Tasarım', version: 2, itemCount: 0, thumbnailUrl: null, scene };
  const evaluation = { validation: { ok: true, issues: [] }, cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0 }, features: opts.zones ? { designZones: true } : {} };
  const roomDoc = opts.room ?? room;
  const line = { used: 0, limit: null };
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    ['keyif.auth', JSON.stringify({ state: { accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'm@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x` }, version: 0 })],
  );
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me')
      return json({ id: 'u1', email: 'm@test.local', name: 'M', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr', createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
        entitlements: { plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line, captureEnabled: true, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false }, consents: [] });
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (path === `/designs/${DESIGN_ID}` && method === 'GET') return json({ ...design, ...evaluation });
    if (path === `/designs/${DESIGN_ID}` && method === 'PUT') return json({ ...design, version: 3, scene: route.request().postDataJSON().scene, ...evaluation });
    if (path === `/rooms/${ROOM_ID}`) return json({ id: ROOM_ID, name: 'Salon', source: 'ROOMPLAN', area: 24, ceilingHeight: 2.7, designCount: 1, document: roomDoc, updatedAt: '2026-01-01T00:00:00.000Z' });
    if (path === `/rooms/${ROOM_ID}/match`)
      return opts.run === false
        ? json({ stale: false, designs: {}, run: null })
        : json({ stale: false, designs: {}, run: { id: '0198a000-0000-7000-8000-0000000000c9', pass: 'SIZE', status: 'READY', matcherVersion: 'p1b.6', catalogueVersion: null, counts: null, proposal: { version: 1, roomId: ROOM_ID, docHash: 'h', pass: 'SIZE', entries: [] }, decisions: {}, errorCode: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z' } });
    if (path === `/rooms/${ROOM_ID}/match/decisions`) return json({ entries: {} });
    if (path === '/proxy-meshes' || path === '/categories') return json([]);
    if (path === '/products/batch') {
      const ids = (url.searchParams.get('ids') ?? '').split(',');
      return json(PRODUCTS.filter((p) => ids.includes(p.id)));
    }
    if (method !== 'GET') return json({});
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
}

const floorOf = (page: Page) => page.evaluate(async () => {
  const resources = performance.getEntriesByType('resource').map((e) => e.name);
  const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
  return useEditorStore.getState().scene.floor as { key: string; productId?: string };
});
const kitchenZoneOf = (page: Page) => page.evaluate(async () => {
  const resources = performance.getEntriesByType('resource').map((e) => e.name);
  const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
  const zones = (useEditorStore.getState().scene.designZones ?? []) as { id: string; polygon: [number, number][]; finish?: { key: string; productId?: string } }[];
  return zones.find((z) => z.id === 'floorq-kitchen') ?? null;
});
const openSheet = (page: Page, sheet: string) => page.evaluate(async (name) => {
  const resources = performance.getEntriesByType('resource').map((e) => e.name);
  const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
  useEditorStore.getState().openSheet(name);
}, sheet);

/** The phone review sheet opens at 33 %: take it to its tall stop (the handle's keyboard alternative). */
async function openReview(page: Page) {
  await page.getByTestId('match-review').click();
  const handle = page.getByTestId('sheet-handle');
  if (await handle.isVisible().catch(() => false)) {
    await handle.focus();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('editor-sheet-panel')).toHaveAttribute('data-snap', 'full');
    await page.waitForTimeout(350);
  }
}

test('review sheet: the banner asks for the floor, Seramik is one commit and "Geri al" restores the default', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('match-banner')).toHaveText('Zemin türünü seçebilirsiniz');
  await openReview(page);
  const row = page.getByTestId('floor-question-sheet');
  await expect(row).toHaveAttribute('data-state', 'open');
  await expect(row.getByRole('group', { name: 'Zemin ne?' }).getByRole('button')).toHaveText(['Parke', 'Seramik', 'Halıfleks', 'Diğer']);
  await row.getByRole('button', { name: 'Seramik' }).click();
  await expect(row).toHaveAttribute('data-state', 'answered');
  await expect(row.getByRole('button', { name: 'Seramik' })).toHaveAttribute('aria-pressed', 'true');
  await expect(row.getByTestId('floor-question-status')).toContainText('Zemin değişti: Porselen Karo 60×60 – Bej');
  expect(await floorOf(page)).toEqual({ key: 'floor/white-tile', productId: CERAMIC });
  await row.getByTestId('floor-question-undo').click();
  await expect(row).toHaveAttribute('data-state', 'open');
  expect(await floorOf(page)).toEqual({ key: 'floor/oak-light', productId: DEFAULT_FLOOR });
});

test('Parke on the default changes nothing, is answered, and a reload keeps the answer', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page);
  const row = page.getByTestId('floor-question-sheet');
  await row.getByRole('button', { name: 'Parke' }).click();
  await expect(row.getByTestId('floor-question-status')).toContainText('Zemin zaten parke');
  await expect(row).toHaveAttribute('data-state', 'answered');
  expect(await floorOf(page)).toEqual({ key: 'floor/oak-light', productId: DEFAULT_FLOOR });
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  // Nothing open any more: no "ready" banner for the floor; the floor tab shows the answer.
  await expect(page.getByTestId('match-banner')).toHaveCount(0);
  await openSheet(page, 'floor');
  await expect(page.getByTestId('floor-question-tab')).toHaveAttribute('data-state', 'answered');
  await expect(page.getByTestId('floor-question-tab').getByTestId('floor-question-line')).toContainText('Yanıtınız: Parke');
});

test('floor tab without a run: the card asks; "Diğer" brings the picker; a user floor needs "Yine de değiştir"', async ({ page }) => {
  await mockApi(page, { run: false, floor: { key: 'floor/walnut' } });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openSheet(page, 'floor');
  const card = page.getByTestId('floor-question-tab');
  await expect(card).toHaveAttribute('data-state', 'own');
  await expect(card.getByTestId('floor-question-line')).toContainText('Kendi seçiminiz: ');
  await expect(card.getByRole('group')).toHaveCount(0);
  await card.getByRole('button', { name: 'Yine de değiştir' }).click();
  await card.getByRole('button', { name: 'Diğer' }).click();
  await expect(page.getByTestId('floor-picker')).toBeFocused();
  expect(await floorOf(page)).toEqual({ key: 'floor/walnut' });
  await card.getByRole('button', { name: 'Halıfleks' }).click();
  await expect(card).toHaveAttribute('data-state', 'answered');
  // The carpet product is not in the mocked catalogue: its built-in key is used and the row says so.
  await expect(card.getByTestId('floor-question-status')).toContainText('Ürün şu an yok');
  expect(await floorOf(page)).toEqual({ key: 'floor/carpet-beige' });
});

test.describe('phone 360 px', () => {
  test.beforeEach(() => { test.skip(test.info().project.name === 'desktop', 'the phone viewport is set in this block'); });
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  test('the four chips wrap 2 x 2 and each is a 44 px target; no sideways scroll', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/editor/${DESIGN_ID}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await openReview(page);
    const chips = page.getByTestId('floor-question-sheet').getByRole('group').getByRole('button');
    await chips.first().scrollIntoViewIfNeeded();
    const boxes = await Promise.all([0, 1, 2, 3].map(async (i) => (await chips.nth(i).boundingBox())!));
    expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(2);
    expect(Math.abs(boxes[2]!.y - boxes[3]!.y)).toBeLessThan(2);
    expect(boxes[2]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.height - 1);
    for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('the kitchen row: five 44 px chips in two columns, the stepper with its area, no sideways scroll', async ({ page }) => {
    await mockApi(page, { room: openPlan, zones: true });
    await page.goto(`/editor/${DESIGN_ID}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await openReview(page);
    const kitchen = page.getByTestId('floor-question-kitchen-sheet');
    const chips = kitchen.getByRole('group', { name: 'Mutfak tarafı' }).getByRole('button');
    await expect(chips).toHaveCount(5);
    await chips.first().scrollIntoViewIfNeeded();
    const boxes = await Promise.all([0, 1, 2, 3, 4].map(async (i) => (await chips.nth(i).boundingBox())!));
    expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(2);
    expect(boxes[2]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.height - 1);
    for (const b of boxes) {
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.x + b.width).toBeLessThanOrEqual(360);
    }
    await kitchen.getByRole('button', { name: 'Seramik' }).click();
    await expect(kitchen.getByTestId('floor-kitchen-area')).toHaveText(/^Mutfak alanı: \d+,\d m²$/);
    for (const id of ['floor-kitchen-narrow', 'floor-kitchen-widen', 'floor-kitchen-single']) expect((await kitchen.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
});

/**
 * 9d: the owner's flat (an open-plan salon): parquet in the salon, cream ceramic in the kitchen. An 8 × 5 m RoomPlan-only room whose kitchen run
 * stands in the back-left corner (generic cabinets next to an oven, a dishwasher on the side wall); the zones feature is mocked on.
 */
const box = (id: string, category: string, x: number, z: number, width: number, rotationY: number) =>
  ({ id, category, source: 'ROOMPLAN', width, depth: 0.6, height: 0.9, position: { x, y: 0, z }, rotationY, visible: true, userCorrected: false });
const openPlan = {
  ...room, floorPolygon: rectangularRoomPolygon(8, 5),
  capturedObjects: [
    box('cab1', 'storage.cabinet', 2.4, 4.7, 0.8, Math.PI), box('oven', 'appliances.oven', 1.7, 4.7, 0.6, Math.PI), box('cab2', 'storage.cabinet', 0.7, 4.7, 1.4, Math.PI),
    box('dw', 'appliances.dishwasher', 0.3, 4.5, 0.6, Math.PI / 2), box('sofa', 'seating.sofa', 5, 1.5, 2.2, 0),
  ],
};

test('open-plan kitchen: the salon and the kitchen are asked separately; steps and the answer are one "Geri al"', async ({ page }) => {
  await mockApi(page, { room: openPlan, zones: true });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('match-banner')).toHaveText('Zemin türünü seçebilirsiniz');
  await openReview(page);
  const card = page.getByTestId('floor-question-sheet');
  await expect(card.getByRole('group', { name: 'Salon tarafı' })).toBeVisible();
  const kitchen = card.getByTestId('floor-question-kitchen-sheet');
  await expect(kitchen).toHaveAttribute('data-state', 'open');
  await expect(kitchen.getByRole('group', { name: 'Mutfak tarafı' }).getByRole('button')).toHaveText(['Parke', 'Seramik', 'Halıfleks', 'Diğer', 'Salonla aynı']);
  // Salon: Parke on the default changes nothing; the kitchen stays open.
  await card.getByRole('group', { name: 'Salon tarafı' }).getByRole('button', { name: 'Parke' }).click();
  await expect(card).toHaveAttribute('data-state', 'answered');
  await expect(kitchen).toHaveAttribute('data-state', 'open');
  expect(await kitchenZoneOf(page)).toBeNull();
  // Kitchen: Seramik writes the floorq-kitchen zone, the salon keeps its parquet.
  await kitchen.getByRole('button', { name: 'Seramik' }).click();
  await expect(kitchen).toHaveAttribute('data-state', 'answered');
  await expect(kitchen.getByTestId('floor-kitchen-status')).toContainText('Mutfak zemini değişti: Porselen Karo 60×60 – Bej');
  const written = await kitchenZoneOf(page);
  expect(written?.finish).toEqual({ key: 'floor/white-tile', productId: CERAMIC });
  expect(await floorOf(page)).toEqual({ key: 'floor/oak-light', productId: DEFAULT_FLOOR });
  // The stepper appears only now; one Genişlet moves the strip, and one "Geri al" reverts the step and the answer.
  const stepper = kitchen.getByTestId('floor-kitchen-stepper');
  await expect(stepper).toHaveAttribute('data-step', '2');
  await kitchen.getByRole('button', { name: 'Genişlet' }).click();
  await expect(stepper).toHaveAttribute('data-step', '3');
  expect(JSON.stringify((await kitchenZoneOf(page))?.polygon)).not.toBe(JSON.stringify(written?.polygon));
  await kitchen.getByTestId('floor-kitchen-undo').click();
  await expect(kitchen).toHaveAttribute('data-state', 'open');
  expect(await kitchenZoneOf(page)).toBeNull();
  expect(await floorOf(page)).toEqual({ key: 'floor/oak-light', productId: DEFAULT_FLOOR });
});

test('open-plan kitchen in the floor tab: the plan outlines the kitchen area while choosing', async ({ page }) => {
  await mockApi(page, { room: openPlan, zones: true, run: false });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    useEditorStore.getState().setCameraMode('FLOOR_PLAN');
  });
  await openSheet(page, 'floor');
  const kitchen = page.getByTestId('floor-question-kitchen-tab');
  await expect(kitchen).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('floor-plan')).toBeVisible();
  await expect(page.getByTestId('floor-question-kitchen-outline')).toHaveCount(1);
  // The kitchen's "Diğer" points the picker below at the kitchen side, and back.
  await kitchen.getByRole('button', { name: 'Diğer' }).click();
  await expect(page.getByTestId('floor-picker')).toHaveAttribute('data-area', 'kitchen');
  await expect(page.getByTestId('floor-picker-kitchen')).toContainText('Seçtiğiniz zemin mutfak tarafına konur.');
  await page.getByRole('button', { name: 'Salon tarafı için seç' }).click();
  await expect(page.getByTestId('floor-picker')).toHaveAttribute('data-area', 'floor');
  await kitchen.getByRole('button', { name: 'Salonla aynı' }).click();
  await expect(kitchen).toHaveAttribute('data-state', 'same');
  expect(await kitchenZoneOf(page)).toBeNull();
});

test('a stored kitchen zone with the zones feature off is read-only: only "Tek zemin yap"', async ({ page }) => {
  const zone = { id: 'floorq-kitchen', kind: 'FLOOR_ZONE', name: 'Mutfak', polygon: [[0, 3], [3, 3], [3, 5], [0, 5]], finish: { key: 'floor/white-tile', productId: CERAMIC } };
  await mockApi(page, { room: openPlan, zones: false, run: false, designZones: [zone] });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openSheet(page, 'floor');
  const kitchen = page.getByTestId('floor-question-kitchen-tab');
  await expect(kitchen).toHaveAttribute('data-readonly', 'true');
  await expect(kitchen.getByTestId('floor-question-kitchen-line')).toContainText('Yanıtınız: Seramik');
  await expect(kitchen.getByTestId('floor-question-kitchen-readonly')).toBeVisible();
  await expect(kitchen.getByRole('group')).toHaveCount(0);
  await expect(kitchen.getByTestId('floor-kitchen-stepper')).toHaveCount(0);
  await kitchen.getByRole('button', { name: 'Tek zemin yap' }).click();
  expect(await kitchenZoneOf(page)).toBeNull();
  await expect(page.getByTestId('floor-question-kitchen-tab')).toHaveCount(0);
  // Evidence remains, the zones are off: the hint.
  await expect(page.getByTestId('floor-question-nozones')).toBeVisible();
});
