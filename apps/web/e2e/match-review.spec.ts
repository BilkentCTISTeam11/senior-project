import { expect, test, type Page, type Route } from '@playwright/test';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { curtainGlb } from './fixtures/curtainGlb';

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

async function mockApi(page: Page, port: string, productExtra: Record<string, unknown> = {}) {
  const calls = { patch: [] as unknown[], put: 0 };
  const scene = JSON.parse(JSON.stringify(emptyScene(ROOM_ID)));
  const design = { id: DESIGN_ID, roomId: ROOM_ID, name: 'Tasarım', version: 1, itemCount: 0, thumbnailUrl: null, scene };
  const evaluation = { validation: { ok: true, issues: [] }, cost: { surfaceLines: [], currency: 'TRY', lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0 }, features: {} };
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
    if (path === `/rooms/${ROOM_ID}`) return json({ id: ROOM_ID, name: 'Salon', source: 'ROOMPLAN', area: 24, ceilingHeight: 2.7, designCount: 1, document: room, updatedAt: '2026-01-01T00:00:00.000Z' });
    if (path === `/rooms/${ROOM_ID}/match`) return json({ stale: false, designs: {}, run: { id: '0198a000-0000-7000-8000-0000000000c1', pass: 'SIZE', status: 'READY', matcherVersion: 'p1b.0', catalogueVersion: null, counts: null, proposal, decisions: {}, errorCode: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z' } });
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
  await page.getByTestId('match-review').click();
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
  await page.getByTestId('match-review').click();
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
  await chairs.getByRole('button', { name: /Göster/ }).click();
  await page.getByRole('button', { name: 'Kapat' }).first().click();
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
  await page.getByTestId('match-review').click();
  await page.getByTestId('match-place-all').click();
  const chairs = page.locator('[data-testid="match-row"][data-captured-id="c1"]');
  await expect(chairs).toHaveAttribute('data-row-state', 'placed');
  await chairs.getByRole('button', { name: /Göster/ }).click();
  await page.getByRole('button', { name: 'Kapat' }).first().click();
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
