import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { curtainGlb } from './fixtures/curtainGlb';

/** "Göster" selects the placed item, the sheet closes, and the item's toolbar is on the canvas. A phone sheet clears its own highlight when it closes, so the item is picked on the canvas again (as a tap would). */
async function showThenClose(page: Page, row: Locator) {
  await row.getByRole('button', { name: /Göster/ }).click();
  const id = await storeRead(page, (s) => s.selectedId as string | null);
  await page.getByRole('button', { name: 'Kapat' }).first().click();
  if (id) await page.evaluate(async (itemId) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    useEditorStore.getState().select(itemId);
  }, id);
}
const storeRead = <T,>(page: Page, pick: (s: Record<string, unknown>) => T) => page.evaluate(async (src) => {
  const resources = performance.getEntriesByType('resource').map((e) => e.name);
  const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
  return (new Function('s', `return (${src})(s)`))(useEditorStore.getState());
}, pick.toString()) as Promise<T>;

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
 * M9-4 P1c: the scan review sheet in the real editor. No database or real API: every /api/v1 call is answered here (see
 * playwright.match.config.ts, own port, web flag on). The proposal has a chair group, a sofa with an approximate product and an R1 "Hangisi?".
 */
const ROOM_ID = '0198a000-0000-7000-8000-0000000000a1';
const DESIGN_ID = '0198a000-0000-7000-8000-0000000000b1';
const obj = (id: string, category: string, x: number, z: number) => ({
  id, category, source: 'DETECTOR', width: 0.8, depth: 0.8, height: 0.9, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false,
});
const room = {
  schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4), ceilingHeight: 2.7, openings: [],
  capturedObjects: [obj('c1', 'seating.chair', 1, 1), obj('c2', 'seating.chair', 2, 1), obj('sofa', 'seating.sofa', 4, 3), obj('hood', 'appliances.range_hood', 5, 0.5)],
  raisedAreas: [], ceilingAreas: [],
};
const cand = (productId: string, w = 2) => ({ productId, score: 0.7, sizeDeltaCm: { w, d: 0, h: 0 }, fits: true });
const entry = (capturedId: string, patch: Record<string, unknown> = {}) => ({
  capturedId, groupId: null, kind: 'replace', tier: 'CHOOSE', basis: 'size', candidates: [cand('p1')], reasonCode: 'MATCH', reasonTr: 'Fotoğraf yok: sadece ölçü ve renk', ...patch,
});
const HOOD = ['appliances.range_hood', 'climate.air_conditioner', 'none'];
const proposal = {
  version: 1, roomId: ROOM_ID, docHash: 'h', pass: 'SIZE',
  entries: [
    entry('c1', { groupId: 'g' }), entry('c2', { groupId: 'g' }),
    entry('sofa', { approximate: true, candidates: [cand('p2', 14)] }),
    entry('hood', { kind: 'question', tier: 'KEEP', candidates: [], reasonTr: 'Hangisi? Kanıt yetersiz: davlumbaz mı klima mı?', conflict: { rule: 'R1', decision: 'question', chosen: null, default: null, alternatives: HOOD, members: ['hood'] }, question: { key: 'which-one', options: HOOD } }),
  ],
};
const productJson = (id: string, name: string, port: string, extra: Record<string, unknown> = {}) => ({
  kind: 'OBJECT', id, slug: id, name, price: 1000, currency: 'TRY', width: 0.8, depth: 0.8, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  fixtureType: 'NONE', thumbnailUrl: null, available: true, carriesItems: false, variants: [], assetVersions: [],
  vendor: { id: 'v', slug: 'v', companyName: 'V' }, asset: { id: `a-${id}`, version: 1, tier: 'TIER_1', glbUrl: `http://localhost:${port}/mock/${id}.glb` }, ...extra,
});
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function mockApi(page: Page, port: string, productExtra: Record<string, unknown> = {}, override: { room?: unknown; proposal?: unknown; features?: Record<string, boolean> } = {}) {
  const calls = { patch: [] as unknown[], put: 0 };
  const scene = JSON.parse(JSON.stringify(emptyScene(ROOM_ID)));
  const design = { id: DESIGN_ID, roomId: ROOM_ID, name: 'Tasarım', version: 1, itemCount: 0, thumbnailUrl: null, scene };
  const evaluation = { validation: { ok: true, issues: [] }, cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0 }, features: override.features ?? {} };
  const line = { used: 0, limit: null };
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    ['keyif.auth', JSON.stringify({ state: { accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'm@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x` }, version: 0 })],
  );
  await page.route('**/mock/*.glb', (route) => route.fulfill({ contentType: 'model/gltf-binary', body: curtainGlb({ width: 0.8, height: 0.9, depth: 0.05, folds: 3, color: [0.6, 0.5, 0.4], alpha: 1 }) }));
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
    if (path === `/designs/${DESIGN_ID}` && method === 'PUT') { calls.put += 1; return json({ ...design, version: 2, scene: route.request().postDataJSON().scene, ...evaluation }); }
    if (path === `/rooms/${ROOM_ID}`) return json({ id: ROOM_ID, name: 'Salon', source: 'ROOMPLAN', area: 24, ceilingHeight: 2.7, designCount: 1, document: override.room ?? room, updatedAt: '2026-01-01T00:00:00.000Z' });
    if (path === `/rooms/${ROOM_ID}/match`) return json({ stale: false, designs: {}, run: { id: '0198a000-0000-7000-8000-0000000000c1', pass: 'SIZE', status: 'READY', matcherVersion: 'p1b.0', catalogueVersion: null, counts: null, proposal: override.proposal ?? proposal, decisions: {}, errorCode: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z' } });
    if (path === `/rooms/${ROOM_ID}/match/decisions`) { calls.patch.push(route.request().postDataJSON()); return json({ entries: {} }); }
    if (path === '/proxy-meshes' || path === '/categories') return json([]);
    if (path === '/products/batch') return json([productJson('p1', 'Sandalye Alfa', port, productExtra), productJson('p2', 'Koltuk Beta', port, productExtra)]);
    if (method !== 'GET') return json({});
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return calls;
}

test('review sheet: banner, place a group, Hangisi? hide, bulk revert (one undo step each)', async ({ page, baseURL }) => {
  const port = new URL(baseURL!).port;
  const calls = await mockApi(page, port);
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  // The banner says what is open; the sheet opens from it.
  const banner = page.getByTestId('match-banner');
  await expect(banner).toHaveText('Taranan eşyalar için öneriler hazır (3)');
  await openReview(page, 'click');
  const panel = page.getByTestId('match-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('match-row')).toHaveCount(3);
  await expect(page.getByTestId('match-row').first()).toHaveAttribute('data-row-kind', 'question');

  // The sofa is approximate: labelled, one tap places it, the row turns reviewed.
  const sofa = page.locator('[data-testid="match-row"][data-captured-id="sofa"]');
  await expect(sofa).toContainText('Yaklaşık');
  await sofa.getByRole('button', { name: 'Yerleştir: Koltuk Beta' }).click();
  await expect(sofa).toHaveAttribute('data-row-state', 'reviewed');

  // "Tümünü yerleştir" places the chair group (two boxes, one product) as "Onay bekliyor".
  await page.getByTestId('match-place-all').click();
  const chairs = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
  await expect(chairs).toHaveAttribute('data-row-state', 'placed');
  await expect(chairs).toContainText('Onay bekliyor');

  // R1 has no preselected answer; Hiçbiri hides the box.
  const hood = page.locator('[data-testid="match-row"][data-captured-id="hood"]');
  await expect(hood.locator('[data-answer]')).toHaveCount(3);
  await expect(hood.locator('[aria-pressed="true"]')).toHaveCount(0);
  await hood.locator('[data-answer="none"]').click();
  await expect(hood).toHaveAttribute('data-row-state', 'hidden');

  // Tümünü geri al: ONE action returns every matcher item, the sofa the user tapped included; the dialog counts them, the result line can undo it.
  await page.getByTestId('match-revert-all').click();
  await expect(page.getByTestId('match-revert-confirm')).toContainText('Yerleştirilen 3 eşya kaldırılıp taramadaki kutuları geri konsun mu');
  await expect(page.getByTestId('match-revert-confirm')).toContainText('Bunlardan 1 tanesini siz seçmiştiniz');
  await page.getByTestId('match-revert-yes').click();
  await expect(chairs).toHaveAttribute('data-row-state', 'open');
  await expect(sofa).toHaveAttribute('data-row-state', 'open');
  await expect(page.getByTestId('match-result')).toContainText('3 eşya kutularına döndü.');
  await page.getByTestId('match-result-undo').click();
  await expect(sofa).toHaveAttribute('data-row-state', 'reviewed');

  // Review decisions went to the API in batches (sofa accepted, then reverted by the bulk revert, then accepted again by its undo).
  await expect.poll(() => JSON.stringify(calls.patch)).toContain('"state":"accepted"');
  await expect.poll(() => JSON.stringify(calls.patch)).toContain('"state":"reverted"');
  // No horizontal overflow on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

/**
 * M9-7a: "Yönü doğru mu?" in the sheet and "Çevir 180°" on the item toolbar. The chairs are detector boxes in the middle of the room (yaw 0 only because nothing set
 * it), so their facing is unknown and the placed row asks. The toolbar must stay inside the viewport at 360 px.
 */
test('turn 180: the sheet hint turns the placed chairs, the item toolbar turns the selected item, and the toolbar stays inside a 360 px viewport', async ({ page, baseURL }, testInfo) => {
  const port = new URL(baseURL!).port;
  await mockApi(page, port);
  await page.setViewportSize({ width: testInfo.project.name === 'mobile' ? 360 : 1280, height: 800 });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page, 'click');
  await expect(page.getByTestId('match-panel')).toBeVisible();

  await page.getByTestId('match-place-all').click();
  const chairs = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
  await expect(chairs).toHaveAttribute('data-row-state', 'placed');
  const hint = chairs.getByTestId('match-facing');
  await expect(hint).toContainText('Yönü doğru mu?');

  // The row's own button turns the placed chairs (one step) and the question goes away.
  await hint.getByRole('button', { name: /Çevir 180°/ }).click();
  await expect(hint).toHaveCount(0);

  // "Göster" selects the placed item; with the sheet closed its toolbar is on the canvas.
  await showThenClose(page, chairs);
  const toolbar = page.getByRole('toolbar').first();
  await expect(toolbar).toBeVisible();
  const turn = toolbar.getByRole('button', { name: 'Çevir 180°' });
  await expect(turn).toBeVisible();
  const angle = toolbar.getByLabel('Dönüş açısı (derece)');
  await expect(angle).toHaveValue('180');
  await turn.click();
  await expect(angle).toHaveValue('0');
  await turn.click();
  await expect(angle).toHaveValue('180');

  // The toolbar stays inside the viewport (it wraps instead of overflowing), and the page does not scroll sideways.
  const viewport = page.viewportSize()!;
  const box = (await toolbar.boundingBox())!;
  const turnHandle = (await turn.elementHandle())!;
  await turnHandle.evaluate((el) => (el as HTMLElement).style.setProperty('display', 'none')); // measurement only: the same toolbar without the new button
  const without = (await toolbar.boundingBox())!;
  await turnHandle.evaluate((el) => (el as HTMLElement).style.removeProperty('display'));
  console.log(`toolbar ${viewport.width}px (plain product): ${Math.round(box.width)} x ${Math.round(box.height)} px with the new button, ${Math.round(without.height)} px without`);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

/**
 * M9-7a: the widest item toolbar (a product with colour variants and a floor/wall mount switch) at 360 px. The new button must not push it out of the
 * viewport; the number of rows is recorded in the test output (the phone row was meant to be one line, owner test 58.2).
 */
test('turn 180: the toolbar of a product with variants and a mount switch stays inside a 360 px viewport', async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'the 360 px phone width is the question');
  const port = new URL(baseURL!).port;
  await mockApi(page, port, { allowedAnchors: ['FLOOR', 'WALL'], mountable: true, categorySlug: 'tablo', variants: [{ id: 'v1', name: 'Gri', type: 'COLOUR', value: '#999999', priceDelta: 0, available: true }] });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page, 'click');
  await page.getByTestId('match-place-all').click();
  const chairs = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
  await expect(chairs).toHaveAttribute('data-row-state', 'placed');
  await showThenClose(page, chairs);
  const toolbar = page.getByRole('toolbar').first();
  await expect(toolbar.getByRole('button', { name: 'Çevir 180°' })).toBeVisible();
  const box = (await toolbar.boundingBox())!;
  const buttons = await toolbar.getByRole('button').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  const rows = new Set(buttons).size;
  console.log(`toolbar 360px: ${Math.round(box.width)} x ${Math.round(box.height)} px, ${buttons.length} buttons (distinct tops ${rows}, incl. the floating deselect badge)`);
  // For the review: the same toolbar without the new button (removed from the DOM only for this measurement).
  await toolbar.getByRole('button', { name: 'Çevir 180°' }).evaluate((el) => el.remove());
  const without = (await toolbar.boundingBox())!;
  console.log(`toolbar 360px without the new button: ${Math.round(without.width)} x ${Math.round(without.height)} px`);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360 + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

/**
 * M9-7a review C2: the item toolbar is ONE row on a phone from 393 px up. The rows are counted from the toolbar's in-flow children (the floating deselect badge is
 * absolutely positioned and not a row). Two products: a plain one and the widest (colour variants and a floor/wall mount switch).
 */
const PHONE_WIDTHS = [360, 393, 402, 412, 430] as const;
async function toolbarRows(page: Page): Promise<{ rows: number; tops: number[]; width: number; left: number; right: number; buttons: number }> {
  return page.getByRole('toolbar').first().evaluate((el) => {
    const flow = [...el.children].filter((c) => getComputedStyle(c).position !== 'absolute');
    const rects = flow.map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0).sort((a, b) => a.top - b.top);
    // A row is a run of items whose vertical extents overlap (the items are centred, so their tops differ: a 32 px input beside 44 px buttons).
    const tops: number[] = [];
    let bottom = -Infinity;
    for (const r of rects) {
      if (r.top >= bottom - 1) tops.push(Math.round(r.top));
      bottom = Math.max(bottom, r.bottom);
    }
    const box = el.getBoundingClientRect();
    return { rows: tops.length, tops, width: Math.round(box.width), left: Math.round(box.left), right: Math.round(box.right), buttons: el.querySelectorAll('button').length };
  });
}
for (const kind of ['plain', 'widest'] as const) {
  test(`toolbar rows at phone widths (${kind} product)`, async ({ page, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'phone widths');
    const port = new URL(baseURL!).port;
    await mockApi(page, port, kind === 'widest' ? { allowedAnchors: ['FLOOR', 'WALL'], mountable: true, categorySlug: 'tablo', variants: [{ id: 'v1', name: 'Gri', type: 'COLOUR', value: '#999999', priceDelta: 0, available: true }] } : {});
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/editor/${DESIGN_ID}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await openReview(page, 'click');
    await page.getByTestId('match-place-all').click();
    const chairs = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
    await expect(chairs).toHaveAttribute('data-row-state', 'placed');
    await showThenClose(page, chairs);
    const toolbar = page.getByRole('toolbar').first();
    await expect(toolbar).toBeVisible();
    const lines: string[] = [];
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(250);
      const withBtn = await toolbarRows(page);
      const turn = toolbar.getByRole('button', { name: 'Çevir 180°' });
      const handle = (await turn.count()) ? await turn.first().elementHandle() : null;
      // Measurement only: the same toolbar with the turn button taken out of the layout (what it was before M9-7a).
      if (handle) await handle.evaluate((el) => (el as HTMLElement).style.setProperty('display', 'none'));
      await page.waitForTimeout(100);
      const without = await toolbarRows(page);
      if (handle) await handle.evaluate((el) => (el as HTMLElement).style.removeProperty('display'));
      lines.push(`${kind} ${width}px: ${withBtn.rows} row(s) with Çevir 180° (${withBtn.buttons} buttons, ${withBtn.width}px wide), ${without.rows} row(s) without it`);
      // The plain product's phone row is ONE row (the measurement of the review: it was two with the new button at 393 to 430 px). The widest product (variants and
      // a mount switch) never had one row on a phone: it must not be longer than it was without the new button.
      if (kind === 'plain') expect(withBtn.rows, `${width}px`).toBe(1);
      else expect(withBtn.rows, `${width}px`).toBeLessThanOrEqual(Math.max(without.rows, 2));
      expect(withBtn.left, `${width}px`).toBeGreaterThanOrEqual(0);
      expect(withBtn.right, `${width}px`).toBeLessThanOrEqual(width);
      // The angle field floats above the row, left of the deselect badge: both are on screen and they do not overlap.
      const angle = (await page.getByTestId('rotation-angle').boundingBox())!;
      const x = (await toolbar.getByRole('button', { name: 'Seçimi bırak' }).boundingBox())!;
      expect(angle.x, `${width}px angle badge`).toBeGreaterThanOrEqual(0);
      expect(angle.x + angle.width, `${width}px angle badge`).toBeLessThanOrEqual(width);
      expect(angle.x + angle.width <= x.x + 0.5 || x.x + x.width <= angle.x + 0.5 || angle.y + angle.height <= x.y + 0.5 || x.y + x.height <= angle.y + 0.5, `${width}px angle badge and deselect badge overlap`).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px sideways scroll`).toBeLessThanOrEqual(0);
    }
    console.log(lines.join('\n'));
  });
}

/** Review M2: the angle badge is a 44 px target (a label around the field), and both badges stay on screen when the toolbar is dragged to the top edge (they flip below it). */
test('toolbar badges: a 44 px angle target, and both badges flip below the toolbar at the top edge', async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'phone widths');
  const port = new URL(baseURL!).port;
  await mockApi(page, port);
  await page.setViewportSize({ width: 393, height: 800 });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page, 'click');
  await page.getByTestId('match-place-all').click();
  const chairs = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
  await expect(chairs).toHaveAttribute('data-row-state', 'placed');
  await showThenClose(page, chairs);
  const toolbar = page.getByRole('toolbar').first();
  const angleBadge = page.getByTestId('rotation-angle');
  const deselect = toolbar.getByRole('button', { name: 'Seçimi bırak' });
  await expect(toolbar).toBeVisible();
  // A tap on the pill (not on the field's text) focuses the field: the pill is the target.
  const pill = (await angleBadge.boundingBox())!;
  expect(pill.height).toBeGreaterThanOrEqual(44);
  await page.touchscreen.tap(pill.x + 4, pill.y + pill.height / 2);
  await expect(angleBadge.locator('input')).toBeFocused();
  await page.keyboard.press('Escape');
  const above = (await toolbar.boundingBox())!;
  expect((await angleBadge.boundingBox())!.y + pill.height).toBeLessThanOrEqual(above.y + 0.5);
  // Drag the toolbar to the top edge: no room above, so the badges sit below it, on screen.
  const grip = (await toolbar.getByRole('button', { name: /sürükle/i }).boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, 2, { steps: 8 });
  await page.mouse.up();
  const top = (await toolbar.boundingBox())!;
  expect(top.y).toBeLessThan(20);
  const a = (await angleBadge.boundingBox())!;
  const x = (await deselect.boundingBox())!;
  for (const [name, box] of [['angle', a], ['deselect', x]] as const) {
    expect(box.y, `${name} below the toolbar`).toBeGreaterThanOrEqual(top.y + top.height - 0.5);
    expect(box.y + box.height, `${name} on screen`).toBeLessThanOrEqual(800);
    expect(box.x, `${name} on screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${name} on screen`).toBeLessThanOrEqual(393);
  }
});


/** S1c (owner Q1 (c)): the curtain question in the sheet, phone and desktop: three answers that fit the screen, "yes" offers the (approximate) curtain, "no" closes the row. */
const curtainBox = (id: string, x: number, w: number) => ({ id, category: 'textiles.curtain', source: 'DETECTOR', anchor: 'WALL', width: w, depth: 0.15, height: 2.4, position: { x, y: 0, z: 0.075 }, rotationY: 0, visible: true, userCorrected: false });
const curtainRoom = { ...room, capturedObjects: [curtainBox('k1', 1, 1), curtainBox('k2', 2.4, 0.5)] };
const curtainQuestion = {
  ...proposal,
  entries: [
    entry('k1', { groupId: 'g', kind: 'question', tier: 'KEEP', approximate: true, reasonCode: 'CURTAIN_BEHIND', reasonTr: 'Bu perdenin arkasında pencere ya da balkon kapısı var mı?', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] }, place: { x: 1.9, z: 0.075, width: 1.9, members: ['k1', 'k2'] } }),
    entry('k2', { groupId: 'g', mergedInto: 'k1', kind: 'question', tier: 'KEEP', approximate: true, reasonCode: 'CURTAIN_BEHIND', reasonTr: 'x', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] } }),
  ],
};
const PERDE = { categorySlug: 'perde', allowedAnchors: ['WALL'], anchorType: 'WALL', depth: 0.1, height: 2.4, width: 1.6 };
test('curtain question: the answers fit the screen; yes stores the answer and says what is needed (no dead-end placement), no closes the row', async ({ page, baseURL }) => {
  const port = new URL(baseURL!).port;
  await mockApi(page, port, PERDE, { room: curtainRoom, proposal: curtainQuestion });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page, 'click');
  const row = page.locator('[data-testid="match-row"][data-captured-id="k1"]');
  await expect(row).toHaveAttribute('data-row-kind', 'question');
  await expect(row.getByRole('heading')).toHaveText('Arkasında pencere ya da balkon kapısı var mı?');
  const viewport = page.viewportSize()!;
  for (const answer of ['window', 'balcony-door', 'none']) {
    const box = (await row.locator(`[data-answer="${answer}"]`).boundingBox())!;
    expect(box.x, answer).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, answer).toBeLessThanOrEqual(viewport.width + 0.5);
    expect(box.height, `${answer} touch target`).toBeGreaterThanOrEqual(40);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await row.locator('[data-answer="window"]').click();
  await expect(row).toHaveAttribute('data-row-state', 'answered');
  await expect(row.getByTestId('match-curtain-needs')).toHaveText('Perdeyi yerleştirmek için bu duvara pencere eklemen gerekiyor.');
  await expect(row.getByTestId('match-candidate')).toHaveCount(0);
  await expect(row).not.toContainText('Yerleştirilemedi');
  await row.getByRole('button', { name: /Yanıtı değiştir/ }).click();
  await expect(row).toHaveAttribute('data-row-state', 'open');
  await row.locator('[data-answer="none"]').click();
  await expect(row).toHaveAttribute('data-row-state', 'answered');
  await expect(row).toContainText('Yanıtınız: Hayır, kutu kalsın');
});

/** H2: a curtain bound to a window is placed although the design has no rail yet (the apply makes the rail), with a real `perde` product; "Kutuya dön" takes it all back. */
const window0 = { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.6, height: 1.2, sillHeight: 0.9, offset: 2.2, swing: 'NONE' };
const boundRoom = { ...curtainRoom, openings: [window0], capturedObjects: [curtainBox('k1', 3, 0.9), curtainBox('k2', 2.4, 0.4)] };
const boundProposal = {
  ...proposal,
  entries: [
    entry('k1', { groupId: 'g', place: { x: 3, z: 0.075, width: 1.9, members: ['k1', 'k2'] } }),
    entry('k2', { groupId: 'g', mergedInto: 'k1' }),
  ],
};
test('a curtain bound to a window is placed with its rail (a real perde, no rail in the design), and "Kutuya dön" returns the boxes', async ({ page, baseURL }) => {
  const port = new URL(baseURL!).port;
  await mockApi(page, port, PERDE, { room: boundRoom, proposal: boundProposal });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page, 'click');
  const row = page.locator('[data-testid="match-row"][data-captured-id="k1"]');
  await expect(row).toHaveAttribute('data-row-state', 'open');
  await row.getByTestId('match-candidate').getByRole('button', { name: /Yerleştir/ }).click();
  await expect(row).not.toContainText('Yerleştirilemedi');
  await expect(row).toHaveAttribute('data-row-state', 'reviewed');
  await row.getByRole('button', { name: /Kutuya dön/ }).click();
  await expect(row).toHaveAttribute('data-row-state', 'open');
});

/** LV-8f-4 + M9 (owner decision 2026-11-16): "Evet, pencere" adds a window to THIS design with the curtain; "Kutuya dön" takes window, rail and curtain away. The feature bit is mocked on (the capability is declared by default). */
const wallsRoom = { ...curtainRoom, walls: ['a', 'b', 'c', 'd'].map((id) => ({ id })), capturedObjects: [curtainBox('k1', 3, 0.9), curtainBox('k2', 2.4, 0.4)] };
const wallsQuestion = {
  ...proposal,
  entries: [
    entry('k1', { groupId: 'g', kind: 'question', tier: 'KEEP', approximate: true, reasonCode: 'CURTAIN_BEHIND', reasonTr: 'Bu perdenin arkasında pencere ya da balkon kapısı var mı?', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] }, place: { x: 3, z: 0.075, width: 1.9, members: ['k1', 'k2'] } }),
    entry('k2', { groupId: 'g', mergedInto: 'k1', kind: 'question', tier: 'KEEP', approximate: true, reasonCode: 'CURTAIN_BEHIND', reasonTr: 'x', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] } }),
  ],
};
test('curtain question "Evet, pencere": the curtain brings its window and rail, and "Kutuya dön" removes all three', async ({ page, baseURL }) => {
  const port = new URL(baseURL!).port;
  await mockApi(page, port, PERDE, { room: wallsRoom, proposal: wallsQuestion, features: { designWallOpenings: true } });
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await openReview(page, 'click');
  const row = page.locator('[data-testid="match-row"][data-captured-id="k1"]');
  await row.locator('[data-answer="window"]').click();
  await expect(row).toHaveAttribute('data-row-state', 'answered');
  await expect(row.getByTestId('match-curtain-needs')).toHaveCount(0);
  await row.getByTestId('match-candidate').getByRole('button', { name: /Yerleştir/ }).click();
  await expect(row).not.toContainText('Yerleştirilemedi');
  await expect(row).toHaveAttribute('data-row-state', 'reviewed');
  const placed = await storeRead(page, (s) => { const sc = (s as { scene: { items: unknown[]; designZones?: unknown[]; curtainRails?: unknown[] } }).scene; return [sc.items.length, sc.designZones?.length ?? 0, sc.curtainRails?.length ?? 0]; });
  expect(placed).toEqual([1, 1, 1]);
  await row.getByRole('button', { name: /Kutuya dön/ }).click();
  await expect(row).toHaveAttribute('data-row-state', 'open');
  const gone = await storeRead(page, (s) => { const sc = (s as { scene: { items: unknown[]; designZones?: unknown[]; curtainRails?: unknown[] } }).scene; return [sc.items.length, sc.designZones?.length ?? 0, sc.curtainRails?.length ?? 0]; });
  expect(gone).toEqual([0, 0, 0]);
});
