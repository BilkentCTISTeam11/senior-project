import { expect, test, type Page, type Route } from '@playwright/test';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';

/**
 * M9-4 P2: the doors and windows section of the scan review sheet in the real editor. No database or real API: every /api/v1 call is
 * answered here (see playwright.openings.config.ts, own port, web flag on). A scanned room with no detected objects, one door with a fitting
 * product and one narrow window with a style suggestion.
 */
const ROOM_ID = '0198a000-0000-7000-8000-0000000000a2';
const DESIGN_ID = '0198a000-0000-7000-8000-0000000000b2';
const door = { id: 'door-1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' };
const win = { id: 'win-1', wallIndex: 1, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
const room = { schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4), ceilingHeight: 2.7, openings: [door, win], capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
const proposal = {
  version: 1, roomId: ROOM_ID, docHash: 'h', pass: 'SIZE', entries: [],
  openings: [
    { key: 'o-door-1', openingId: 'door-1', type: 'DOOR', kind: 'DOOR', wallIndex: 0, widthCm: 90, heightCm: 210, sillCm: 0, candidates: [{ productId: 'door-90', fit: 'EXACT', dWidthCm: 0, dHeightCm: 0, operation: 'SINGLE_LEAF', edits: [] }], reasonCode: 'EXACT_PRODUCT', reasonTr: 'Ölçüsü birebir uyan 1 ürün var' },
    { key: 'o-win-1', openingId: 'win-1', type: 'WINDOW', kind: 'WINDOW', wallIndex: 1, widthCm: 100, heightCm: 120, sillCm: 90, finish: { style: 'SINGLE', reasonCode: 'WINDOW_NARROW', reasonTr: 'Dar pencere: tek kanatlı' }, candidates: [], reasonCode: 'NO_PRODUCT', reasonTr: 'Katalogda bu ölçüye uyan ürün yok: tarama ölçüsüyle çiziliyor' },
  ],
};
const doorProduct = {
  kind: 'OBJECT', id: 'door-90', slug: 'door-90', name: 'Kapı Alfa', price: 1000, currency: 'TRY', width: 0.9, depth: 0.05, height: 2.1, anchorType: 'WALL', allowedAnchors: ['WALL'],
  fixtureType: 'NONE', thumbnailUrl: null, available: true, carriesItems: false, variants: [], assetVersions: [], vendor: { id: 'v', slug: 'v', companyName: 'V' },
  opening: { productId: 'door-90', openingType: 'DOOR', operation: 'SINGLE_LEAF' },
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function mockApi(page: Page) {
  const calls = { patch: [] as unknown[], pick: [] as unknown[], put: [] as unknown[] };
  const scene = JSON.parse(JSON.stringify(emptyScene(ROOM_ID)));
  const design = { id: DESIGN_ID, roomId: ROOM_ID, name: 'Tasarım', version: 1, itemCount: 0, thumbnailUrl: null, scene };
  const evaluation = { validation: { ok: true, issues: [] }, cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0 }, features: {} };
  const line = { used: 0, limit: null };
  const roomView = { id: ROOM_ID, name: 'Salon', source: 'ROOMPLAN', area: 24, ceilingHeight: 2.7, designCount: 1, document: room, updatedAt: '2026-01-01T00:00:00.000Z' };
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
        entitlements: { plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line, captureEnabled: true, aiEnabled: false, credits: { plan: { limit: 0, used: 0, remaining: 0, periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-02-01T00:00:00.000Z' }, promo: 0, addon: 0, total: 0 }, modes: ['fast', 'auto'], variantsEnabled: false }, consents: [] });
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (path === `/designs/${DESIGN_ID}` && method === 'GET') return json({ ...design, ...evaluation });
    if (path === `/designs/${DESIGN_ID}` && method === 'PUT') { const body = route.request().postDataJSON(); calls.put.push(body); return json({ ...design, version: 2, scene: body.scene, ...evaluation }); }
    if (path === `/designs/${DESIGN_ID}/opening-product`) {
      const body = route.request().postDataJSON();
      calls.pick.push(body);
      return json({ design: { ...design, version: 2, scene: { ...scene, openings: [{ openingId: body.openingId, productId: body.productId }] }, ...evaluation }, room: roomView });
    }
    if (path === `/rooms/${ROOM_ID}`) return json(roomView);
    if (path === `/rooms/${ROOM_ID}/match`) return json({ stale: false, designs: {}, run: { id: '0198a000-0000-7000-8000-0000000000c2', pass: 'SIZE', status: 'READY', matcherVersion: 'p1b.0', catalogueVersion: null, counts: null, proposal, decisions: {}, errorCode: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z' } });
    if (path === `/rooms/${ROOM_ID}/match/decisions`) { calls.patch.push(route.request().postDataJSON()); return json({ entries: {} }); }
    if (path === '/proxy-meshes' || path === '/categories') return json([]);
    if (path === '/products/batch') return json([doorProduct]);
    if (method !== 'GET') return json({});
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return calls;
}

test('doors and windows: an openings-only proposal is reviewable; apply a style, fit a product (decision after the apply)', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  // No scanned object, yet the banner counts the two openings and the sheet opens from it.
  await expect(page.getByTestId('match-banner')).toHaveText('Kapı ve pencereler için öneriler hazır (2)');
  await page.getByTestId('match-review').click();
  await expect(page.getByTestId('match-row')).toHaveCount(0);
  await expect(page.getByTestId('match-openings')).toBeVisible();
  await expect(page.getByTestId('match-openings-summary')).toHaveText('2 kapı/pencere önerisi');
  const rows = page.getByTestId('match-opening-row');
  await expect(rows).toHaveCount(2);

  // The window: one tap applies the suggested style (a design change; the room is untouched) and the row stays as "Uygulandı".
  const window = page.locator('[data-testid="match-opening-row"][data-opening-key="o-win-1"]');
  await expect(window).toContainText('Şu an: Çift kanat');
  await window.getByRole('button', { name: /Uygula: Tek kanat/ }).click();
  await expect(window).toHaveAttribute('data-row-state', 'applied');
  await expect(window).toContainText('Uygulandı');

  // The door: the exact product goes through the existing atomic pick with no room patch; the decision follows.
  const doorRow = page.locator('[data-testid="match-opening-row"][data-opening-key="o-door-1"]');
  await expect(doorRow).toContainText('Ölçü birebir');
  await doorRow.getByRole('button', { name: /Yerleştir: Kapı Alfa/ }).click();
  await expect(doorRow).toHaveAttribute('data-row-state', 'applied');
  expect(calls.pick).toHaveLength(1);
  expect(calls.pick[0]).toMatchObject({ openingId: 'door-1', productId: 'door-90' });
  expect((calls.pick[0] as { patch?: unknown }).patch).toBeUndefined();
  await expect.poll(() => JSON.stringify(calls.patch)).toContain('"state":"swapped"');
  expect(JSON.stringify(calls.patch)).toContain('"capturedId":"o-win-1"');

  // No horizontal overflow on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
