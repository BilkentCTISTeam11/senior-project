import { expect, test, type Page, type Route } from '@playwright/test';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';

/**
 * M9-4 P3: the "Masa ve raf üstü" and "Işıklar" sections of the scan review sheet in the real editor, and the tray chip they fill. No database or
 * real API: every /api/v1 call is answered here (see playwright.surface.config.ts, own port, web flag on). A scanned room whose sofa was already
 * replaced by a catalogue sofa (a MATCH item, `capturedEdits.replacedByItemId`) and two cushions the phone saw on it: the row shows, the button fills
 * the tray, a chip places a cushion on the sofa.
 */
const ROOM_ID = '0198a000-0000-7000-8000-0000000000a3';
const DESIGN_ID = '0198a000-0000-7000-8000-0000000000b3';
const RUN_ID = '0198a000-0000-7000-8000-0000000000c3';
const SOFA_PRODUCT = '0198a000-0000-7000-8000-0000000000d1';
const CUSHION_A = '0198a000-0000-7000-8000-0000000000d2';
const CUSHION_B = '0198a000-0000-7000-8000-0000000000d3';
const KEY_1 = 's-0198a000-0000-7000-8000-000000000001';
const KEY_2 = 's-0198a000-0000-7000-8000-000000000002';
const SOFA_ITEM = 'sofa-item';

const sofaBox = { id: 'sofa-1', category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN', width: 1.8, depth: 0.9, height: 0.9, position: { x: 2.5, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: false };
const spotBox = (id: string, x: number) => ({ id, category: 'lighting.spotlight', source: 'DETECTOR', width: 0.1, depth: 0.1, height: 0.03, position: { x, y: 2.6, z: 1 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'CEILING' });
const room = { schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.7, openings: [], capturedObjects: [sofaBox, spotBox('sp1', 1), spotBox('sp2', 2)], raisedAreas: [], ceilingAreas: [] };
const cand = (productId: string, w: number) => ({ productId, score: 0.8, sizeDeltaCm: { w, d: 0 }, fits: true, approximate: true });
const lane = (key: string, local: [number, number]) => ({
  key, itemId: key.slice(2), cls: 'cushion', captureKey: 'textiles.cushion', slug: 'kirlent', carrierId: 'sofa-1', carrierCategory: 'sofa', local, sizeCm: [40, 40],
  candidates: [cand(CUSHION_A, 2), cand(CUSHION_B, -4)], approximate: true, reasonCode: 'SIZE_ONLY',
});
// The scanned spot 'sp1' has an entry (the matcher proposed a product for it); the user already placed it (see the scene below).
const spotEntry = { capturedId: 'sp1', groupId: null, kind: 'replace', tier: 'KEEP', approximate: false, basis: 'size', candidates: [], generic: null, conflict: null, question: null, mergedInto: null, place: null, reasonCode: 'NO_PRODUCT', reasonTr: '' };
const proposal = { version: 1, roomId: ROOM_ID, docHash: 'h', pass: 'SIZE', entries: [spotEntry], openings: [], surface: [lane(KEY_1, [0.3, 0]), lane(KEY_2, [-0.3, 0])] };

const vendor = { id: 'v', slug: 'v', companyName: 'V' };
const base = { kind: 'OBJECT', price: 1000, currency: 'TRY', thumbnailUrl: null, available: true, vendor, variants: [], fixtureType: 'NONE' };
const glb = (id: string) => ({ id: `${id}-a`, version: 1, tier: 'TIER_1', glbUrl: `https://assets.test/${id}.glb` });
const PRODUCTS: Record<string, unknown> = {
  [SOFA_PRODUCT]: { ...base, id: SOFA_PRODUCT, slug: 'sofa', name: 'Kanepe Alfa', width: 1.8, depth: 0.9, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], carriesItems: false, softHostGuests: ['kirlent'], softHostSeatFraction: 0.5, categorySlug: 'kanepe', asset: glb('sofa'), assetVersions: [] },
  [CUSHION_A]: { ...base, id: CUSHION_A, slug: 'cushion-a', name: 'Kırlent Alfa', width: 0.42, depth: 0.4, height: 0.15, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'kirlent', asset: glb('cushion-a'), assetVersions: [] },
  [CUSHION_B]: { ...base, id: CUSHION_B, slug: 'cushion-b', name: 'Kırlent Beta', width: 0.36, depth: 0.4, height: 0.15, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'kirlent', asset: glb('cushion-b'), assetVersions: [] },
};
/** A valid GLB with an empty scene (12-byte header, one JSON chunk padded with spaces to a multiple of 4). */
const EMPTY_GLB = (() => {
  const json = Buffer.from('{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[]}]}');
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); // glTF
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + padded.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // JSON
  return Buffer.concat([header, padded]);
})();
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function mockApi(page: Page) {
  const calls = { patch: [] as { entries: { capturedId: string; state: string }[] }[], put: [] as { scene: { items: { id: string; parentItemId?: string; origin: string }[] } }[] };
  const scene = JSON.parse(JSON.stringify(emptyScene(ROOM_ID)));
  scene.items = [{ id: SOFA_ITEM, productId: SOFA_PRODUCT, variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 2.5, y: 0, z: 2 }, rotationY: 0, origin: 'MATCH' }];
  scene.capturedEdits = [{ capturedId: 'sofa-1', replacedByItemId: SOFA_ITEM }];
  // The scanned spot 'sp1' is also replaced by a matcher item: the lights section counts it as placed.
  scene.items.push({ id: 'spot-item', productId: '0198a000-0000-7000-8000-0000000000d9', variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x: 1, y: 2.6, z: 1 }, rotationY: 0, origin: 'MATCH' });
  scene.capturedEdits.push({ capturedId: 'sp1', replacedByItemId: 'spot-item' });
  const design = { id: DESIGN_ID, roomId: ROOM_ID, name: 'Tasarım', version: 1, itemCount: 2, thumbnailUrl: null, scene };
  const evaluation = { validation: { ok: true, issues: [] }, cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0 }, features: {} };
  const line = { used: 0, limit: null };
  const roomView = { id: ROOM_ID, name: 'Salon', source: 'ROOMPLAN', area: 20, ceilingHeight: 2.7, designCount: 1, document: room, updatedAt: '2026-01-01T00:00:00.000Z' };
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    ['keyif.auth', JSON.stringify({ state: { accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'm@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x` }, version: 0 })],
  );
  // The models are not needed for the placement (the engine reads the product's own size): an empty but valid scene stands in for each.
  await page.route('https://assets.test/*.glb', (route) => route.fulfill({ status: 200, contentType: 'model/gltf-binary', headers: { 'access-control-allow-origin': '*' }, body: EMPTY_GLB }));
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
    if (path === `/designs/${DESIGN_ID}` && method === 'PUT') { const body = route.request().postDataJSON(); calls.put.push(body); return json({ ...design, version: 2, scene: body.scene, ...evaluation }); }
    if (path === `/rooms/${ROOM_ID}`) return json(roomView);
    if (path === `/rooms/${ROOM_ID}/match`) return json({ stale: false, designs: {}, run: { id: RUN_ID, pass: 'SIZE', status: 'READY', matcherVersion: 'p1b.0', catalogueVersion: null, counts: null, proposal, decisions: {}, errorCode: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z' } });
    if (path === `/rooms/${ROOM_ID}/match/decisions`) { calls.patch.push(route.request().postDataJSON()); return json({ entries: {} }); }
    if (path === '/proxy-meshes' || path === '/categories') return json([]);
    if (path === '/products/batch') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      return json(ids.flatMap((id) => (PRODUCTS[id] ? [PRODUCTS[id]] : [])));
    }
    if (method !== 'GET') return json({});
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return calls;
}

/** No horizontal overflow of the document, of the sheet panel and of the sheet's scroll area (the part that can overflow: rows, candidates, long strings). */
async function expectNoHorizontalOverflow(page: Page) {
  const over = await page.evaluate(() => {
    const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const panel = document.querySelector<HTMLElement>('[data-testid="editor-sheet-panel"]');
    const scroller = document.querySelector<HTMLElement>('[data-sheet-content]')?.parentElement ?? null;
    return { doc, panel: panel ? panel.scrollWidth - panel.clientWidth : null, scroller: scroller ? scroller.scrollWidth - scroller.clientWidth : null };
  });
  expect(over.doc).toBeLessThanOrEqual(0);
  expect(over.panel).not.toBeNull();
  expect(over.panel!).toBeLessThanOrEqual(0);
  expect(over.scroller!).toBeLessThanOrEqual(0);
}

/** Runs `fn` with the live editor store (`store`) in the page, as the other editor e2e specs do. */
async function inPage<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (body) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    return new Function('store', body)(useEditorStore);
  }, fn) as Promise<T>;
}

test('surface items: the rows show, one tap fills the tray, a chip places a cushion on the replaced sofa and records the decision', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  // The banner counts the cushion row as open work; the sheet opens from it.
  await expect(page.getByTestId('match-banner')).toHaveText('Taranan eşyalar için öneriler hazır (1)');
  await page.getByTestId('match-review').click();
  const section = page.getByTestId('match-surface');
  await expect(section).toBeVisible();
  const row = page.locator('[data-testid="match-surface-row"][data-surface-cls="cushion"]');
  await expect(row.getByRole('heading', { level: 3 })).toHaveText('Kırlent × 2');
  await expect(row.getByTestId('match-surface-item')).toHaveText(['kanepenin üstünde · 40 × 40 cm · 2 adet']); // equal lines are grouped
  await expect(row.getByTestId('match-surface-candidate')).toHaveCount(2);
  await expect(row.getByTestId('match-surface-candidate').first()).toContainText('Yaklaşık');
  await expectNoHorizontalOverflow(page); // the sheet is open with its rows and candidates

  // The lights: two scanned spots, one replaced by a matcher item; the note is always there; no default spot exists, so no removal button.
  await expect(page.getByTestId('match-light-row')).toHaveText(['Spot: taramada 2 · tavana yerleştirilen 1']);
  await expect(page.getByTestId('match-lights-note')).toHaveText('Algılama gerçek sayıdan az bulabilir; eksik ışıkları Işık aracından ekleyebilirsin');
  await expect(page.getByTestId('match-lights-remove-defaults')).toHaveCount(0);

  // One tap adds a keyed chip per cushion (the second candidate chosen); nothing is placed in the scene.
  await row.getByRole('button', { name: 'Bunu seç: Kırlent Beta (Kırlent × 2)' }).click();
  await row.getByRole('button', { name: "Yerleştirilecekler'e ekle: Kırlent × 2" }).click();
  await expect(page.getByTestId('match-result')).toHaveText("Kırlent × 2: 2 eşya Yerleştirilecekler'e eklendi");
  await expect(row).toHaveAttribute('data-row-state', 'added');
  expect(await inPage<number>(page, 'return store.getState().scene.items.length')).toBe(2);
  expect(await inPage<string[]>(page, 'return store.getState().pendingPlacements.map((e) => e.id)')).toEqual([`pend-${KEY_1}`, `pend-${KEY_2}`]);

  await expectNoHorizontalOverflow(page); // rows after the add (state chips, status line)
  // Close the sheet with its real close button (focus returns to the page), then place the first chip: the cushion goes onto the sofa that replaced
  // the scanned one (MATCH: the cushion is a candidate of that surface entry and the sofa is the MATCH item that replaced its carrier; a SURFACE guest of that item).
  await page.getByRole('dialog').getByRole('button', { name: 'Kapat' }).click();
  await expect(page.getByTestId('match-panel')).toHaveCount(0);
  const chip = page.getByTestId(`pending-place-${CUSHION_B}`).first();
  await expect(chip).toBeVisible();
  await chip.click();
  await expect.poll(() => inPage<number>(page, 'return store.getState().scene.items.length')).toBe(3);
  const guest = await inPage<{ productId: string; parentItemId: string; anchor: string; origin: string; position: { x: number; y: number; z: number } }>(page, 'return store.getState().scene.items.find((i) => i.parentItemId)');
  expect(guest).toMatchObject({ productId: CUSHION_B, parentItemId: SOFA_ITEM, anchor: 'SURFACE', origin: 'MATCH' });
  // Resting on the seat plane of the sofa (half of 0.9 m), at the scanned offset 0.3 m from the sofa centre.
  expect(guest.position.y).toBeCloseTo(0.45, 1);
  expect(guest.position.x).toBeCloseTo(2.8, 1);
  expect(await inPage<string[]>(page, 'return store.getState().pendingPlacements.map((e) => e.key)')).toEqual([KEY_2]);
  // The placed chip took its focus with it: it lands on the chip that took its place (real browser, real tab order).
  await expect(page.locator('[data-pending-place]').first()).toBeFocused();

  // The save the editor sends carries the origin its web rule decided (the server's earned rule accepts a surface guest of a MATCH host: P3 review N2).
  await expect.poll(() => calls.put.some((body) => body.scene.items.some((i) => i.parentItemId === SOFA_ITEM)), { timeout: 15_000 }).toBe(true);
  expect(calls.put.at(-1)!.scene.items.find((i) => i.parentItemId === SOFA_ITEM)).toMatchObject({ origin: 'MATCH' });

  // The placed key is recorded as `accepted` on the run shown (and only that key).
  await expect.poll(() => JSON.stringify(calls.patch)).toContain('"state":"accepted"');
  expect(calls.patch.flatMap((p) => p.entries).map((e) => [e.capturedId, e.state])).toEqual([[KEY_1, 'accepted']]);

  // No horizontal overflow on the phone, with the tray in view.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test('surface items: "Gerek yok" collapses the row without touching the scene, "Yeniden göster" brings it back', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto(`/editor/${DESIGN_ID}`);
  await page.getByTestId('match-review').click();
  const row = page.locator('[data-testid="match-surface-row"][data-surface-cls="cushion"]');
  await expectNoHorizontalOverflow(page);
  await row.getByRole('button', { name: 'Gerek yok: Kırlent × 2' }).click();
  await expect(row).toHaveAttribute('data-row-state', 'kept');
  await expect(page.getByTestId('match-result')).toHaveText('Kırlent × 2: Gerek yok olarak işaretlendi');
  await expectNoHorizontalOverflow(page);
  await expect(row.getByTestId('match-surface-candidate')).toHaveCount(0);
  expect(await inPage<number>(page, 'return store.getState().scene.items.length')).toBe(2);
  await expect.poll(() => calls.patch.flatMap((p) => p.entries).filter((e) => e.state === 'kept').length).toBe(2);
  await row.getByRole('button', { name: 'Yeniden göster: Kırlent × 2' }).click();
  await expect(row).toHaveAttribute('data-row-state', 'open');
  await expect(row.getByTestId('match-surface-candidate')).toHaveCount(2);
  await expect.poll(() => calls.patch.flatMap((p) => p.entries).filter((e) => e.state === 'reverted').length).toBe(2);
});
