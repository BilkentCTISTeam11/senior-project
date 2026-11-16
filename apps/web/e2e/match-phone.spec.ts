import { expect, test, type Page, type Route } from '@playwright/test';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { curtainGlb } from './fixtures/curtainGlb';

/** The phone review sheet opens collapsed (33 %, compact rows); these specs drive the full rows, so they take the sheet to its tall stop first (the handle's keyboard alternative). */
async function openReview(page: Page, how: 'click' | 'tap' = 'click') {
  await (how === 'tap' ? page.getByTestId('match-review').tap() : page.getByTestId('match-review').click());
  const handle = page.getByTestId('sheet-handle');
  if (await handle.isVisible().catch(() => false)) {
    await handle.focus();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('editor-sheet-panel')).toHaveAttribute('data-snap', 'full');
    await page.waitForTimeout(350);
  }
}

/**
 * M9-5: the scan review on a PHONE (390 x 844, touch), the way the WebView shows the editor. No database or real API: every /api/v1 call is answered
 * here (playwright.match.config.ts, own port, web flag on). Covers the banner clear of the tool rail with a tappable "×", the permanent entry chip, the
 * one "Tümünü geri al" with its "Geri al", the retry of decisions the server did not take, and the size-based automatic placement with its undo.
 * Set MATCH_SHOTS_DIR to also write screenshots of the states (used for the UX review, not in CI).
 */
const ROOM_ID = '0198a000-0000-7000-8000-0000000000a1';
const DESIGN_ID = '0198a000-0000-7000-8000-0000000000b1';
const RUN_ID = '0198a000-0000-7000-8000-0000000000c1';
const CUSHION_A = '0198a000-0000-7000-8000-0000000000d2';
const KEY_1 = 's-0198a000-0000-7000-8000-000000000001';
const SHOTS = process.env.MATCH_SHOTS_DIR;

const obj = (id: string, category: string, x: number, z: number) => ({ id, category, source: 'DETECTOR', width: 0.8, depth: 0.8, height: 0.9, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false });
const spot = (id: string, x: number) => ({ id, category: 'lighting.spotlight', source: 'DETECTOR', width: 0.1, depth: 0.1, height: 0.03, position: { x, y: 2.6, z: 1 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'CEILING' });
const door = { id: 'door-1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' };
const win = { id: 'win-1', wallIndex: 1, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
const polygon = rectangularRoomPolygon(6, 4);
const baseRoom = { schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: polygon, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [] };
const cand = (productId: string, w = 2) => ({ productId, score: 0.7, sizeDeltaCm: { w, d: 0, h: 0 }, fits: true });
const entry = (capturedId: string, patch: Record<string, unknown> = {}) => ({ capturedId, groupId: null, kind: 'replace', tier: 'CHOOSE', basis: 'size', candidates: [cand('p1')], reasonCode: 'MATCH', reasonTr: 'Fotoğraf yok: sadece ölçü ve renk', ...patch });
const HOOD = ['appliances.range_hood', 'climate.air_conditioner', 'none'];

const richRoom = { ...baseRoom, openings: [door, win], capturedObjects: [obj('c1', 'seating.chair', 3, 1.5), obj('c2', 'seating.chair', 3.9, 1.5), obj('sofa', 'seating.sofa', 4.5, 3), obj('hood', 'appliances.range_hood', 5.2, 0.5), obj('tbl', 'tables.dining', 1.5, 3), spot('sp1', 1), spot('sp2', 2)] };
const richProposal = {
  version: 1, roomId: ROOM_ID, docHash: 'h', pass: 'SIZE',
  entries: [
    entry('c1', { groupId: 'g' }), entry('c2', { groupId: 'g' }),
    entry('sofa', { approximate: true, candidates: [cand('p2', 14), cand('p3', -6)] }),
    entry('tbl', { tier: 'KEEP', candidates: [], reasonCode: 'NO_PRODUCT', reasonTr: 'Katalogda uygun ürün yok: kutu kalsın' }),
    entry('hood', { kind: 'question', tier: 'KEEP', candidates: [], reasonCode: 'R1', reasonTr: 'Hangisi? Kanıt yetersiz: davlumbaz mı klima mı?', conflict: { rule: 'R1', decision: 'question', chosen: null, default: null, alternatives: HOOD, members: ['hood'] }, question: { key: 'which-one', options: HOOD } }),
  ],
  openings: [
    { key: 'o-door-1', openingId: 'door-1', type: 'DOOR', kind: 'DOOR', widthCm: 90, heightCm: 210, sillCm: 0, candidates: [{ productId: 'door-90', fit: 'EXACT', dWidthCm: 0, dHeightCm: 0, operation: 'SINGLE_LEAF', edits: [] }], reasonCode: 'EXACT_PRODUCT', reasonTr: 'Ölçüsü birebir uyan 1 ürün var' },
    { key: 'o-win-1', openingId: 'win-1', type: 'WINDOW', kind: 'WINDOW', widthCm: 100, heightCm: 120, sillCm: 90, finish: { style: 'SINGLE', reasonCode: 'WINDOW_NARROW', reasonTr: 'Dar pencere: tek kanatlı' }, candidates: [], reasonCode: 'NO_PRODUCT', reasonTr: 'Katalogda bu ölçüye uyan ürün yok: tarama ölçüsüyle çiziliyor' },
  ],
  surface: [{ key: KEY_1, itemId: KEY_1.slice(2), cls: 'cushion', captureKey: 'textiles.cushion', slug: 'kirlent', carrierId: 'sofa', carrierCategory: 'sofa', local: [0.3, 0], sizeCm: [40, 40], candidates: [{ productId: CUSHION_A, score: 0.8, sizeDeltaCm: { w: 2, d: 0 }, fits: true, approximate: true }], approximate: true, reasonCode: 'SIZE_ONLY' }],
};

const autoRoom = { ...baseRoom, openings: [], capturedObjects: [obj('a1', 'seating.sofa', 1, 1), obj('a2', 'seating.chair', 3, 1), obj('a3', 'tables.dining', 4, 3)] };
const autoProposal = {
  version: 1, roomId: ROOM_ID, docHash: 'h', pass: 'SIZE',
  entries: [
    entry('a1', { tier: 'AUTO', autoBasis: 'size', reasonCode: 'AUTO', reasonTr: 'Otomatik: puan onayladığınız eşiğin üstünde' }),
    entry('a2', { tier: 'AUTO', autoBasis: 'size', approximate: true, reasonCode: 'AUTO', reasonTr: 'Otomatik: puan onayladığınız eşiğin üstünde' }), // "Yaklaşık" is never placed by itself
    entry('a3', { tier: 'CHOOSE' }),
  ],
  openings: [], surface: [],
};

const pj = (id: string, name: string, port: string, extra: Record<string, unknown> = {}) => ({ kind: 'OBJECT', id, slug: id, name, price: 1000, currency: 'TRY', width: 0.8, depth: 0.8, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], fixtureType: 'NONE', thumbnailUrl: null, available: true, carriesItems: false, variants: [], assetVersions: [], vendor: { id: 'v', slug: 'v', companyName: 'V' }, asset: { id: `a-${id}`, version: 1, tier: 'TIER_1', glbUrl: `http://localhost:${port}/mock/${id}.glb` }, ...extra });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

interface MockOptions {
  room?: unknown;
  proposal?: unknown;
  /** Items already in the design (a design that is not fresh). */
  items?: unknown[];
  /** The status the next decision PATCHes answer with (shifted per call; 200 when empty). */
  patchStatuses?: number[];
}

async function mockApi(page: Page, port: string, opts: MockOptions = {}) {
  const calls = { patch: [] as { entries: { capturedId: string; state: string }[] }[], put: 0, apply: [] as unknown[] };
  const scene = JSON.parse(JSON.stringify(emptyScene(ROOM_ID)));
  scene.items = opts.items ?? [];
  const room = opts.room ?? richRoom;
  const design = { id: DESIGN_ID, roomId: ROOM_ID, name: 'Tasarım', version: 1, itemCount: scene.items.length, thumbnailUrl: null, scene };
  const evaluation = { validation: { ok: true, issues: [] }, cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0 }, features: {} };
  const line = { used: 0, limit: null };
  const statuses = [...(opts.patchStatuses ?? [])];
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'm@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x` }, version: 0 })]);
  await page.route('**/mock/*.glb', (route) => route.fulfill({ contentType: 'model/gltf-binary', body: curtainGlb({ width: 0.8, height: 0.9, depth: 0.05, folds: 3, color: [0.6, 0.5, 0.4], alpha: 1 }) }));
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json({ id: 'u1', email: 'm@test.local', name: 'M', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr', createdAt: '2026-01-01T00:00:00.000Z', vendor: null, entitlements: { plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line, captureEnabled: true, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false }, consents: [] });
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (path === `/designs/${DESIGN_ID}` && method === 'GET') return json({ ...design, ...evaluation });
    if (path === `/designs/${DESIGN_ID}` && method === 'PUT') { calls.put += 1; return json({ ...design, version: 2, scene: route.request().postDataJSON().scene, ...evaluation }); }
    if (path === `/rooms/${ROOM_ID}`) return json({ id: ROOM_ID, name: 'Salon', source: 'ROOMPLAN', area: 24, ceilingHeight: 2.7, designCount: 1, document: room, updatedAt: '2026-01-01T00:00:00.000Z' });
    // The server stores the claim of an automatic apply and returns it with the decisions (`applied`): the sheet reads it to say a row was placed by itself.
    if (path === `/rooms/${ROOM_ID}/match`) return json({ stale: false, designs: calls.apply.length > 0 ? { [DESIGN_ID]: { applied: { runId: RUN_ID, applyId: 'x', at: '2026-01-01T00:00:00.000Z', designVersion: 1 }, entries: {} } } : {}, run: { id: RUN_ID, pass: 'SIZE', status: 'READY', matcherVersion: 'p1b.0', catalogueVersion: null, counts: null, proposal: opts.proposal ?? richProposal, decisions: {}, errorCode: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z' } });
    if (path === `/rooms/${ROOM_ID}/match/apply`) { calls.apply.push(route.request().postDataJSON()); return json({ claimed: true, runId: RUN_ID, applyId: 'x' }); }
    if (path === `/rooms/${ROOM_ID}/match/decisions`) {
      calls.patch.push(route.request().postDataJSON());
      const status = statuses.shift();
      return status && status >= 400 ? json({ statusCode: status, code: 'X', message: 'x' }, status) : json({ entries: {} });
    }
    if (path === '/proxy-meshes' || path === '/categories') return json([]);
    if (path === '/products/batch') return json([pj('p1', 'Sandalye Alfa', port), pj('p2', 'Üç Kişilik Kanepe Beta Gri Kumaş', port, { width: 2.1 }), pj('p3', 'Koltuk Gama', port, { width: 1.9 }),
      pj('door-90', 'Kapı Alfa', port, { width: 0.9, depth: 0.05, height: 2.1, anchorType: 'WALL', allowedAnchors: ['WALL'], asset: undefined, opening: { productId: 'door-90', openingType: 'DOOR', operation: 'SINGLE_LEAF' } }),
      pj(CUSHION_A, 'Kırlent Alfa', port, { width: 0.42, depth: 0.4, height: 0.15, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], categorySlug: 'kirlent' })]);
    if (method !== 'GET') return json({});
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return calls;
}

const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/phone-${name}.png` }); };
const items = (page: Page) => page.evaluate(async () => {
  const resources = performance.getEntriesByType('resource').map((e) => e.name);
  const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
  return (useEditorStore.getState().scene.items as { origin: string }[]).filter((i) => i.origin === 'MATCH').length;
});
const scrollSheet = (page: Page, fraction: number) => page.getByTestId('match-panel').evaluate((el, f) => { let n: HTMLElement | null = el as HTMLElement; while (n && n.scrollHeight <= n.clientHeight + 2) n = n.parentElement; if (n) n.scrollTop = n.scrollHeight * f; }, fraction);

test.describe('phone 390 x 844, touch', () => {
  test.beforeEach(() => { test.skip(test.info().project.name === 'desktop', 'the phone viewport is set in this block; the Pixel 7 project is enough'); });
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  test('the banner sits clear of the tool rail, its "×" is a 44 pt touch target that works, and the chip keeps the sheet one tap away', async ({ page, baseURL }) => {
    await mockApi(page, new URL(baseURL!).port);
    await page.goto(`/editor/${DESIGN_ID}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const box = page.getByTestId('match-banner-box');
    await expect(box).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, '01-banner');
    // Geometry: no overlap with the rail, the × is >= 44 pt and is the element at its own centre (nothing floats over it).
    const rail = (await page.getByRole('group', { name: 'Araçlar' }).boundingBox())!;
    const b = (await box.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(rail.x);
    const dismiss = page.getByTestId('match-banner-dismiss');
    const d = (await dismiss.boundingBox())!;
    expect(d.width).toBeGreaterThanOrEqual(44);
    expect(d.height).toBeGreaterThanOrEqual(44);
    const topIsDismiss = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid="match-banner-dismiss"]') !== null, [d.x + d.width / 2, d.y + d.height / 2]);
    expect(topIsDismiss).toBe(true);
    await dismiss.tap();
    await expect(box).toHaveCount(0);
    // The sheet is not locked away: the chip is there with the same count, and a tap opens it.
    const chip = page.getByTestId('match-entry');
    await expect(chip).toBeVisible();
    await expect(page.getByTestId('match-entry-count')).toHaveText('6');
    const c = (await chip.boundingBox())!;
    expect(c.height).toBeGreaterThanOrEqual(44);
    expect(c.x + c.width).toBeLessThanOrEqual(rail.x);
    await shot(page, '02-chip');
    await chip.tap();
    await expect(page.getByTestId('match-panel')).toBeVisible();
    await expect(page.getByTestId('match-summary')).toContainText('6 öneri sizi bekliyor');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('the sheet in plain Turkish, "Tümünü yerleştir" and the one "Tümünü geri al" with a visible "Geri al" (no Ctrl+Z)', async ({ page, baseURL }) => {
    await mockApi(page, new URL(baseURL!).port);
    await page.goto(`/editor/${DESIGN_ID}`);
    await openReview(page, 'tap');
    const panel = page.getByTestId('match-panel');
    await expect(panel).toBeVisible();
    await page.waitForTimeout(700);
    await shot(page, '03-sheet-top');
    // The question row is titled neutrally, in the user's words.
    const hood = page.locator('[data-testid="match-row"][data-captured-id="hood"]');
    await expect(hood.getByRole('heading', { level: 3 })).toHaveText('Bu hangisi: davlumbaz veya klima?');
    await expect(hood).not.toContainText('Kanıt');
    await scrollSheet(page, 0.45);
    await page.waitForTimeout(300);
    await shot(page, '04-sheet-middle');
    await scrollSheet(page, 1);
    await page.waitForTimeout(300);
    await shot(page, '05-sheet-bottom');
    await scrollSheet(page, 0);
    // One tap per item the user chooses; "Tümünü yerleştir" places the rest, the result line carries its own "Geri al".
    const sofa = page.locator('[data-testid="match-row"][data-captured-id="sofa"]');
    await sofa.getByRole('button', { name: /Yerleştir: Üç/ }).tap();
    await expect(sofa).toHaveAttribute('data-row-state', 'reviewed');
    await page.getByTestId('match-place-all').tap();
    await expect(page.getByTestId('match-result')).toContainText('2 eşya yerleştirildi');
    await expect(page.getByTestId('match-result-undo')).toBeVisible();
    await scrollSheet(page, 0);
    await shot(page, '06-after-place-all');
    // The one "Tümünü geri al": it names the counts, takes the user's own pick back too, and offers "Geri al".
    await page.getByTestId('match-revert-all').tap();
    const confirm = page.getByTestId('match-revert-confirm');
    await expect(confirm).toContainText('Yerleştirilen 3 eşya kaldırılıp taramadaki kutuları geri konsun mu');
    await expect(confirm).toContainText('Bunlardan 1 tanesini siz seçmiştiniz');
    await expect(confirm).not.toContainText('Ctrl');
    await shot(page, '07-revert-confirm');
    await page.getByTestId('match-revert-yes').tap();
    await expect(page.getByTestId('match-result')).toContainText('3 eşya kutularına döndü.');
    expect(await items(page)).toBe(0);
    await expect(sofa).toHaveAttribute('data-row-state', 'open');
    await shot(page, '08-after-revert');
    await page.getByTestId('match-result-undo').tap();
    expect(await items(page)).toBe(3);
    await expect(sofa).toHaveAttribute('data-row-state', 'reviewed');
  });

  test('the sheet opens at 33 %, the three bulk buttons share one row, a row tap selects its object, and the warning pills stay clear of the tool rail', async ({ page, baseURL }) => {
    // The dining table box sits where the (wide) sofa product will reach: a real new overlap, so a warning pill appears.
    const room = { ...richRoom, capturedObjects: richRoom.capturedObjects.map((o) => (o.id === 'tbl' ? { ...o, position: { x: 5.4, y: 0, z: 3 } } : o)) };
    await mockApi(page, new URL(baseURL!).port, { room });
    await page.goto(`/editor/${DESIGN_ID}`);
    await page.getByTestId('match-review').tap();
    await expect(page.getByTestId('match-panel')).toBeVisible();
    await page.waitForTimeout(700);
    await shot(page, '10-sheet-45');
    const panelBox = (await page.getByTestId('editor-sheet-panel').boundingBox())!;
    expect(panelBox.height).toBeGreaterThan(844 * 0.3);
    expect(panelBox.height).toBeLessThanOrEqual(844 * 0.36);
    // At the collapsed stop the compact rows lead with the products' names; the bulk buttons come first in the scroll box.
    const buttons = await Promise.all(['match-place-all', 'match-accept-all', 'match-revert-all'].map((id) => page.getByTestId(id).boundingBox()));
    for (const b of buttons) expect(Math.abs(b!.y - buttons[0]!.y)).toBeLessThan(2);
    expect(buttons[2]!.x + buttons[2]!.width).toBeLessThanOrEqual(390);
    // A tap on the row's title (not a button) selects its scanned box; the camera frames it above the sheet.
    const sofa = page.locator('[data-testid="match-row"][data-captured-id="sofa"]');
    await sofa.getByRole('heading', { level: 3 }).tap();
    await page.waitForTimeout(1200);
    await shot(page, '11-row-tap-focus');
    await sofa.getByRole('button', { name: /Yerleştir: Üç/ }).tap();
    const pill = page.getByTestId('issue-pill').first();
    await expect(pill).toBeVisible({ timeout: 10_000 });
    await shot(page, '12-pill');
    const rail = (await page.getByRole('group', { name: 'Araçlar' }).boundingBox())!;
    for (const p of await page.getByTestId('issue-pill').all()) {
      const b = (await p.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(rail.x);
    }
  });

  for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
    test.describe(`plan stays visible, ${size.width} x ${size.height}`, () => {
      test.use({ viewport: size, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
      test(`the view above the sheet is >= 60 % at the collapsed stop and >= 28 % at the tall one; a row tap highlights and frames the item; closing clears it`, async ({ page, baseURL }) => {
        await mockApi(page, new URL(baseURL!).port);
        await page.goto(`/editor/${DESIGN_ID}`);
        await page.getByTestId('match-review').tap();
        const panel = page.getByTestId('editor-sheet-panel');
        await expect(page.getByTestId('match-panel')).toBeVisible();
        await page.waitForTimeout(700);
        await expect(panel).toHaveAttribute('data-snap', 'half');
        const vh = size.height;
        const topOf = async () => (await panel.boundingBox())!.y;
        expect(await topOf()).toBeGreaterThanOrEqual(vh * 0.6);
        // List header and at least two rows show inside the collapsed sheet.
        const rows = page.getByTestId('match-row');
        if (size.width === 390) { await page.waitForTimeout(300); if (SHOTS) await page.screenshot({ path: `${SHOTS}/sheet-collapsed-390x844.png` }); }
        for (const i of [0, 1]) {
          const b = (await rows.nth(i).boundingBox())!;
          expect(b.y + 30).toBeLessThanOrEqual(vh);
        }
        await expect(rows.first()).toHaveAttribute('data-compact', 'true');
        // A row tap: the item is selected, the row marked, the camera asked to frame it.
        const sofa = page.locator('[data-testid="match-row"][data-captured-id="sofa"]');
        const read = () => page.evaluate(async () => {
          const resources = performance.getEntriesByType('resource').map((e) => e.name);
          const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
          const s = useEditorStore.getState();
          return { captured: s.selectedCapturedId as string | null, item: s.selectedId as string | null, camera: s.cameraRequest?.kind as string | undefined, nonce: (s.cameraRequest?.nonce ?? 0) as number };
        });
        const before = await read();
        await sofa.getByRole('heading', { level: 3 }).tap();
        await expect(sofa).toHaveAttribute('data-focused', 'true');
        await expect(sofa).not.toHaveAttribute('data-compact', 'true');
        const afterTap = await read();
        expect(afterTap.captured).toBe('sofa');
        expect(afterTap.camera).toBe('focus');
        expect(afterTap.nonce).toBeGreaterThan(before.nonce);
        // Another row moves the highlight.
        const chair = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
        await chair.getByRole('heading', { level: 3 }).tap();
        await expect(chair).toHaveAttribute('data-focused', 'true');
        await expect(sofa).not.toHaveAttribute('data-focused', 'true');
        expect((await read()).captured).toBe('c1');
        // Tall stop by the handle's keyboard alternative: the sheet stays below 70 % of the viewport.
        const handle = page.getByTestId('sheet-handle');
        const hb = (await handle.boundingBox())!;
        expect(hb.width).toBeGreaterThanOrEqual(44);
        expect(hb.height).toBeGreaterThanOrEqual(44);
        await handle.focus();
        await page.keyboard.press('ArrowUp');
        await expect(panel).toHaveAttribute('data-snap', 'full');
        await page.waitForTimeout(500);
        expect(await topOf()).toBeGreaterThanOrEqual(vh * 0.28);
        await expect(rows.first()).not.toHaveAttribute('data-compact', 'true');
        if (size.width === 390) await shot(page, 'sheet-tall');
        if (size.width === 390 && SHOTS) await page.screenshot({ path: `${SHOTS}/sheet-tall-390x844.png` });
        // Closing the sheet clears the highlight.
        await page.getByRole('button', { name: 'Kapat' }).tap();
        await expect(page.getByTestId('match-panel')).toHaveCount(0);
        const closed = await read();
        expect(closed.captured).toBeNull();
        expect(closed.item).toBeNull();
      });
    });
  }

  test('decisions the server did not take are kept, said so quietly and sent again: nothing a user tapped is lost', async ({ page, baseURL }) => {
    const calls = await mockApi(page, new URL(baseURL!).port, { patchStatuses: [503, 503] });
    await page.goto(`/editor/${DESIGN_ID}`);
    await openReview(page, 'tap');
    const sofa = page.locator('[data-testid="match-row"][data-captured-id="sofa"]');
    await sofa.getByRole('button', { name: /Yerleştir: Üç/ }).tap();
    await expect(page.getByTestId('match-unsaved')).toContainText('Seçimler kaydedilemedi', { timeout: 10_000 });
    await shot(page, '09-unsaved');
    // Still his: the row stays reviewed whatever the poll says.
    await expect(sofa).toHaveAttribute('data-row-state', 'reviewed');
    await page.getByTestId('match-unsaved-retry').tap(); // the second 503 (retry), then the line stays
    await expect(page.getByTestId('match-unsaved')).toBeVisible();
    await page.getByTestId('match-unsaved-retry').tap(); // now the server answers
    await expect(page.getByTestId('match-unsaved')).toHaveCount(0);
    expect(calls.patch.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(calls.patch.at(-1))).toContain('"state":"accepted"');
    await expect(sofa).toHaveAttribute('data-row-state', 'reviewed');
  });

  test('size-based AUTO on a fresh design: placed on the first open, ONE "Geri al", "Yaklaşık" never by itself, rows say how', async ({ page, baseURL }) => {
    const calls = await mockApi(page, new URL(baseURL!).port, { room: autoRoom, proposal: autoProposal });
    await page.goto(`/editor/${DESIGN_ID}`);
    const banner = page.getByTestId('match-banner');
    await expect(banner).toHaveText(/^1 eşya taramanıza göre yerleştirildi( · \d+ öneri sizi bekliyor)?$/, { timeout: 20_000 });
    await expect(page.getByTestId('match-banner-box').getByRole('button')).toHaveText(['Geri al', 'İncele']);
    await expect(page.getByTestId('match-banner-box').getByRole('button', { name: 'Geri al' })).toHaveCount(1);
    expect(calls.apply).toHaveLength(1);
    expect(await items(page)).toBe(1); // a1 only: a2 is approximate, a3 is a choice
    const rail = (await page.getByRole('group', { name: 'Araçlar' }).boundingBox())!;
    const b = (await page.getByTestId('match-banner-box').boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(rail.x);
    await expect.poll(() => calls.put).toBeGreaterThan(0); // saved with the claim, as the apply requires
    await page.waitForTimeout(500);
    await shot(page, '10-auto-banner');
    await openReview(page, 'tap');
    const a1 = page.locator('[data-testid="match-row"][data-captured-id="a1"]');
    await expect(a1).toContainText('Ölçüye göre yerleştirildi');
    await expect(a1).toHaveAttribute('data-row-state', 'placed');
    await expect(page.locator('[data-testid="match-row"][data-captured-id="a2"]')).toHaveAttribute('data-row-state', 'open');
    await shot(page, '11-auto-sheet');
    // Returned to its box like any other row.
    await a1.getByRole('button', { name: /Kutuya dön/ }).tap();
    await expect(a1).toHaveAttribute('data-row-state', 'open');
    expect(await items(page)).toBe(0);
  });

  test('AUTO banner "Geri al" brings the boxes back', async ({ page, baseURL }) => {
    await mockApi(page, new URL(baseURL!).port, { room: autoRoom, proposal: autoProposal });
    await page.goto(`/editor/${DESIGN_ID}`);
    await expect(page.getByTestId('match-banner')).toHaveText(/^1 eşya taramanıza göre yerleştirildi( · \d+ öneri sizi bekliyor)?$/, { timeout: 20_000 });
    expect(await items(page)).toBe(1);
    await page.getByTestId('match-auto-undo').tap();
    expect(await items(page)).toBe(0);
    await expect(page.getByTestId('match-auto-undo')).toHaveCount(0);
  });

  test('a design that already has items is never auto-applied', async ({ page, baseURL }) => {
    const existing = { id: 'mine', productId: 'p1', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 5, y: 0, z: 3.5 }, rotationY: 0, origin: 'MANUAL' };
    const calls = await mockApi(page, new URL(baseURL!).port, { room: autoRoom, proposal: autoProposal, items: [existing] });
    await page.goto(`/editor/${DESIGN_ID}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect(page.getByTestId('match-entry').or(page.getByTestId('match-banner-box'))).toBeVisible();
    await page.waitForTimeout(2500);
    expect(calls.apply).toHaveLength(0);
    expect(await items(page)).toBe(0);
  });
});

test.describe('desktop is unchanged', () => {
  test.beforeEach(() => { test.skip(test.info().project.name !== 'desktop', 'desktop project only'); });
  test.use({ viewport: { width: 1280, height: 800 } });
  test('the card keeps its 420 px width at the right, no snap, every row full; a row tap still selects and focuses', async ({ page, baseURL }) => {
    await mockApi(page, new URL(baseURL!).port);
    await page.goto(`/editor/${DESIGN_ID}`);
    await page.getByTestId('match-review').click();
    const panel = page.getByTestId('editor-sheet-panel');
    await expect(page.getByTestId('match-panel')).toBeVisible();
    await expect(panel).not.toHaveAttribute('data-snap', /.+/);
    await expect(page.getByTestId('sheet-handle')).toHaveCount(0);
    const b = (await panel.boundingBox())!;
    expect(Math.round(b.width)).toBe(420);
    expect(b.x + b.width).toBeLessThan(1280);
    await expect(page.getByTestId('match-row').first()).not.toHaveAttribute('data-compact', 'true');
    const sofa = page.locator('[data-testid="match-row"][data-captured-id="sofa"]');
    await sofa.getByRole('heading', { level: 3 }).click();
    await expect(sofa).toHaveAttribute('data-focused', 'true');
  });
});
