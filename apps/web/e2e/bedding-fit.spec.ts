/* eslint-disable @typescript-eslint/no-explicit-any -- the editor store is reached through a dynamic import inside the page, so it is untyped here */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { keepModuleEntries } from './moduleEntries';
import {
  DUVET120,
  DUVET160,
  FIXTURE,
  PILLOW,
  SEAT_FRACTION,
  addMemberOnTop,
  approvedVendor,
  openEditor as openEditorFor,
  publishProduct,
  replaceBed,
  routeFixture,
  stamp,
  storeEval,
  type Headers,
  type Issue,
} from './beddingWorld';

/**
 * Task 66-D part 5: bedding on a bed (Üstüne ekle, default spots, layers, save), end to end. The world is built through the
 * API like placement-rules.spec.ts: an approved vendor lists a bed, a duvet, a bedspread, a throw and two pillows with
 * generated parametric models (the worker must run). The seeded dining table is the carriesItems host that must refuse a duvet.
 *
 * The SIZE-family cases (180 duvet -> 160 member, 2'li kept, bed replace 160 -> 120 swapping the guests) run on the catalogue window's
 * fixture (`fixtures/bedding-family.sql`, ids `e2e-bedfam-*`, a scratch `*_e2e` database that holds it; no API creates a product family).
 * They need the API flag `BEDDING_DRAPE_ENABLED=true` and the web build flag `VITE_DECLARE_BEDDING_DRAPE=1` (the fixture duvets carry drape
 * data, so the 160 member is placed draped at seat - down); the drape cases themselves are in bedding-drape.spec.ts.
 * Evidence: docs/tasks/66-D-evidence/*.png (the 360 px shot comes from the mobile project).
 */
test.beforeEach(keepModuleEntries);
test.beforeEach(({ page }) => routeFixture(page));
test.describe.configure({ mode: 'serial' });

const EVIDENCE = fileURLToPath(new URL('../../../docs/tasks/66-D-evidence/', import.meta.url));
const EVIDENCE_E = fileURLToPath(new URL('../../../docs/tasks/66-E-evidence/', import.meta.url)); // the size-family cases are 66-E evidence
type Key = 'bed' | 'bed160' | 'bed120' | 'duvet' | 'spread' | 'throw' | 'pillow1' | 'pillow2';
// Dimensions follow the spec: bed 160 mattress = 1.66 x 2.05 x 0.45; duvet outer width mattress + 0.02, length 1.32; bedspread
// length 1.90; pillow 1 adet 0.70 x 0.50 and 2'li 1.42 x 0.50. Width runs along x, depth (the length of the bed) along z.
const DIMS: Record<Key, { slug: string; anchor: string; width: number; depth: number; height: number }> = {
  bed: { slug: 'yatak', anchor: 'FLOOR', width: 1.66, depth: 2.05, height: 0.45 },
  // The SIZE-family cases: beds of height 0.46 (seat 0.414), the 160 and 120 mattress (bbox width + 0.06).
  bed160: { slug: 'yatak', anchor: 'FLOOR', width: 1.66, depth: 2.05, height: 0.46 },
  bed120: { slug: 'yatak', anchor: 'FLOOR', width: 1.26, depth: 2.05, height: 0.46 },
  duvet: { slug: 'yorgan-nevresim', anchor: 'SURFACE', width: 1.62, depth: 1.32, height: 0.1 },
  spread: { slug: 'yatak-ortusu', anchor: 'SURFACE', width: 1.62, depth: 1.9, height: 0.04 },
  throw: { slug: 'battaniye', anchor: 'SURFACE', width: 0.5, depth: 1.3, height: 0.03 },
  pillow1: { slug: 'yastik', anchor: 'SURFACE', width: 0.7, depth: 0.5, height: 0.15 },
  pillow2: { slug: 'yastik', anchor: 'SURFACE', width: 1.42, depth: 0.5, height: 0.15 },
};
const BED_HEIGHT = 0.45;
const KEYS = Object.keys(DIMS) as Key[];

interface World {
  auth: Headers;
  token: string;
  roomId: string;
  designId: string;
  version: number;
  ids: Record<Key | 'table', string>;
  names: Record<Key, string>;
}
let world: World;
const BED = { id: 'bed', x: 2.1, z: 1.8 };
const bedZ = () => ({ min: BED.z - DIMS.bed.depth / 2, max: BED.z + DIMS.bed.depth / 2 }); // every bed here is 2.05 deep

const item = (id: string, productId: string, anchor: string, x: number, y: number, z: number, extra: Record<string, unknown> = {}) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor,
  origin: 'MANUAL',
  ...extra,
});
const sceneOf = (items: unknown[]) => ({ schemaVersion: 1, roomId: world.roomId, items });
const bed = (key: 'bed' | 'bed160' | 'bed120' = 'bed') => item(BED.id, world.ids[key], 'FLOOR', BED.x, 0, BED.z);

test.beforeAll(async ({ playwright }, testInfo) => {
  test.setTimeout(300_000);
  const request = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL! });
  const vendor = await approvedVendor(request);
  const run = stamp();
  const names = Object.fromEntries(KEYS.map((k) => [k, `E2E Yatak ${k} ${run}`])) as Record<Key, string>;
  const ids = {} as Record<Key | 'table', string>;
  for (const key of KEYS) {
    const d = DIMS[key];
    ids[key] = await publishProduct(request, vendor, d.slug, d.anchor, { name: names[key], width: d.width, depth: d.depth, height: d.height });
  }
  ids.table = ((await (await request.get('/api/v1/products/liman-alti-kisilik-yemek-masasi')).json()) as { id: string }).id;
  const registration = await request.post('/api/v1/auth/register', {
    data: { name: 'Bedding Test', email: `e2e-bedding-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: { name: 'Yatak odası', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await request.post('/api/v1/designs', { headers: auth, data: { roomId, name: 'Yatak' } });
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  world = { auth, token: accessToken, roomId, designId, version, ids, names };
  await request.dispose();
});

async function saveScene(request: APIRequestContext, items: unknown[]) {
  const checked = await request.post(`/api/v1/designs/${world.designId}/check`, { headers: world.auth, data: { scene: sceneOf(items) } });
  expect(checked.ok(), await checked.text()).toBeTruthy();
  const { validation } = (await checked.json()) as { validation: { issues: Issue[] } };
  expect(validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  const saved = await request.put(`/api/v1/designs/${world.designId}`, {
    headers: world.auth,
    data: { scene: sceneOf(items), baseVersion: world.version },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  world.version = ((await saved.json()) as { version: number }).version;
}

const openEditor = (page: Page) => openEditorFor(page, world.token, world.designId);
// On touch a finger on an unselected item orbits the camera (task 65): the host is selected through the store, as guest-list.spec.ts does.
const select = (page: Page, id: string) => storeEval(page, (s: any, id: string) => s.getState().select(id), id);
const isMobile = () => test.info().project.name === 'mobile';
const shotE = (page: Page, name: string) => page.screenshot({ path: `${EVIDENCE_E}${name}-${test.info().project.name}.png` });
const shot = (page: Page, name: string) => page.screenshot({ path: `${EVIDENCE}${name}-${test.info().project.name}.png` });

/** The guests of the bed in the store, with the dims the editor holds for their products. */
const guests = (page: Page) =>
  storeEval(page, (s: any) => {
    const state = s.getState();
    return state.scene.items
      .filter((i: any) => i.parentItemId === 'bed')
      .map((i: any) => {
        const p = state.products[i.productId];
        return { id: i.id, productId: i.productId, fold: i.fold === true, x: i.position.x, y: i.position.y, z: i.position.z, width: p.width, depth: p.depth, height: p.height };
      });
  });
const issues = (page: Page) => storeEval(page, (s: any) => s.getState().validation.issues.map((i: any) => ({ code: i.code, severity: i.severity })));

/** "Üstüne ekle" through the guest list and the filtered catalogue. */
async function addOnTop(page: Page, key: Key) {
  const panel = page.getByTestId('guests-panel');
  if (!(await panel.isVisible())) await page.getByTestId('guests-button').click();
  const before = await page.getByTestId('guest-row').count();
  await page.getByTestId('guest-add').click();
  const search = page.getByRole('searchbox');
  await expect(search).toBeVisible();
  await search.fill(world.names[key]);
  await page.locator(`[data-product-id="${world.ids[key]}"]`).getByRole('button').first().click();
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('guest-row')).toHaveCount(before + 1);
}
const phone360 = async (page: Page) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(800);
};
const overlaps = (a: any, b: any) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 1e-6 && Math.abs(a.z - b.z) < (a.depth + b.depth) / 2 - 1e-6;

test('160 bed: the duvet goes to the foot edge (bbox.zmax), centred', async ({ page, request }) => {
  await saveScene(request, [bed()]);
  await openEditor(page);
  if (isMobile()) await phone360(page);
  await select(page, BED.id);
  await addOnTop(page, 'duvet');
  const [duvet] = await guests(page);
  expect(duvet!.productId).toBe(world.ids.duvet);
  expect(duvet!.z + duvet!.depth / 2).toBeCloseTo(bedZ().max, 2);
  expect(duvet!.x).toBeCloseTo(BED.x, 2);
  expect(duvet!.y).toBeGreaterThan(DIMS.bed.height - 0.3); // on the mattress, not on the floor
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await shot(page, 'duvet-foot-spot' + (isMobile() ? '-360' : ''));
});

test('180 duvet family: "Üstüne ekle" with the 180 member places the 160 member draped at seat - down, foot edge at the bed end', async ({ page, request }) => {
  await saveScene(request, [bed('bed160')]);
  await openEditor(page);
  if (isMobile()) await phone360(page);
  await select(page, BED.id);
  const added = await addMemberOnTop(page, BED.id, FIXTURE.duvet(180));
  expect(added.result.ok, JSON.stringify(added)).toBe(true);
  const [duvet] = await guests(page);
  expect(duvet!.productId).toBe(FIXTURE.duvet(160));
  expect(duvet!.fold).toBe(false); // draped, not folded
  expect(duvet!.y).toBeCloseTo(SEAT_FRACTION * 0.46 - DUVET160.down, 4); // seat 0.414 - down
  expect(duvet!.x).toBeCloseTo(BED.x, 3);
  // The support foot edge (outer centre - foot / 2 + support depth / 2) is flush with the bed bbox end.
  expect(duvet!.z - DUVET160.foot / 2 + (DUVET160.depth - DUVET160.foot) / 2).toBeCloseTo(bedZ().max, 3);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await shotE(page, 'fit-duvet-180-picks-160-draped' + (isMobile() ? '-360' : ''));
});

test('pillows: the head edge sits at bbox.zmin + 0.10; a second pillow does not overlap the first', async ({ page, request }) => {
  await saveScene(request, [bed()]);
  await openEditor(page);
  await select(page, BED.id);
  await addOnTop(page, 'pillow2');
  const [first] = await guests(page);
  expect(first!.productId).toBe(world.ids.pillow2);
  expect(first!.z - first!.depth / 2).toBeCloseTo(bedZ().min + 0.1, 2);
  expect(first!.x).toBeCloseTo(BED.x, 2);

  await addOnTop(page, 'pillow1');
  const both = await guests(page);
  expect(both).toHaveLength(2);
  expect(overlaps(both[0], both[1])).toBe(false);
  expect((await issues(page)).filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await shot(page, 'pillows-head-spot');
});

test("2'li pillow family: the 2'li stays 2'li on the 160 bed, head edge at zmin + 0.10", async ({ page, request }) => {
  await saveScene(request, [bed('bed160')]);
  await openEditor(page);
  await select(page, BED.id);
  const added = await addMemberOnTop(page, BED.id, FIXTURE.pillow2);
  expect(added.result.ok, JSON.stringify(added)).toBe(true);
  const [pillow] = await guests(page);
  expect(pillow!.productId).toBe(FIXTURE.pillow2); // not swapped for the 1 adet
  expect(pillow!.z - PILLOW.depth / 2).toBeCloseTo(bedZ().min + 0.1, 3);
  expect(pillow!.x).toBeCloseTo(BED.x, 3);
  expect(pillow!.y).toBeCloseTo(SEAT_FRACTION * 0.46, 3);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
});

test('a bedspread under pillows: no ITEM_OVERLAP, the pillows rest above it, deleting the bedspread lowers them', async ({ page, request }) => {
  await saveScene(request, [bed()]);
  await openEditor(page);
  if (isMobile()) await phone360(page);
  await select(page, BED.id);
  await addOnTop(page, 'spread');
  await addOnTop(page, 'throw');
  await addOnTop(page, 'pillow2');
  const all = await guests(page);
  const of = (key: Key) => all.find((g: any) => g.productId === world.ids[key])!;
  // The layers really overlap in plan (that is the point), yet nothing warns.
  expect(overlaps(of('spread'), of('pillow2'))).toBe(true);
  expect((await issues(page)).filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  // Upper rests on lower: bedspread below the throw, the throw not above the pillow, all inside the soft host's seat range
  // (beddingLayerY clamps to it): the lift is real but capped, see the strict test below.
  const seat = of('spread').y;
  const ceilingY = BED_HEIGHT * 0.95; // SOFT_SEAT_MAX_FRACTION of the 0.45 bed
  expect(of('throw').y).toBeGreaterThan(seat);
  expect(of('pillow2').y).toBeGreaterThanOrEqual(of('throw').y);
  expect(of('pillow2').y).toBeLessThanOrEqual(ceilingY + 0.001);
  await shot(page, 'layers-bedspread-throw-pillows' + (isMobile() ? '-360' : ''));

  const pillowBefore = of('pillow2').y;
  const throwBefore = of('throw').y;
  const spreadId = of('spread').id;
  await storeEval(page, (s: any, id: string) => s.getState().removeItem(id), spreadId);
  const after = await guests(page);
  const pillowAfter = after.find((g: any) => g.productId === world.ids.pillow2)!;
  const throwAfter = after.find((g: any) => g.productId === world.ids.throw)!;
  expect(after.some((g: any) => g.productId === world.ids.spread)).toBe(false);
  // Lower layers gone: both are re-seated on the seat plane the bedspread rested on, in the same commit.
  expect(throwAfter.y).toBeLessThan(throwBefore);
  expect(pillowAfter.y).toBeLessThan(pillowBefore);
  expect(throwAfter.y).toBeCloseTo(seat, 3);
  expect(pillowAfter.y).toBeCloseTo(seat, 3);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await shot(page, 'layers-bedspread-deleted');
});

// Spec R5: an upper layer's y = seat + the largest height of the lower layers it overlaps, capped at the seat range (95 % of the host
// height, shared with server validation). On the 0.45 bed that leaves 0.0225 m of headroom above the 0.405 m seat plane, so under a
// 0.04 m test bedspread the pillow sinks 0.0175 m into it (a soft layer compresses; a real bedspread is at most 0.012 m thick, which
// fits). Decision: the cap stays (v1 limit, written in docs/tasks/66-D-bedding-fit.md); this test pins the clamped behaviour.
test('R5: the pillow rests above the bedspread seat and never above the seat range', async ({ page, request }) => {
  await saveScene(request, [bed()]);
  await openEditor(page);
  await select(page, BED.id);
  await addOnTop(page, 'spread');
  await addOnTop(page, 'pillow2');
  const all = await guests(page);
  const spread = all.find((g: any) => g.productId === world.ids.spread)!;
  const pillow = all.find((g: any) => g.productId === world.ids.pillow2)!;
  expect(pillow.y).toBeGreaterThan(spread.y);
  expect(pillow.y).toBeLessThanOrEqual(DIMS.bed.height * 0.95 + 1e-6);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
});

test("bed replace 160 -> 120: the duvet becomes the 120 member, the 2'li becomes 1 adet, one undo restores all", async ({ page, request }) => {
  await saveScene(request, [bed('bed160')]);
  await openEditor(page);
  if (isMobile()) await phone360(page);
  await select(page, BED.id);
  await addMemberOnTop(page, BED.id, FIXTURE.duvet(160));
  await addMemberOnTop(page, BED.id, FIXTURE.pillow2);
  const dressed = await guests(page);
  expect(dressed.map((g: any) => g.productId).sort()).toEqual([FIXTURE.duvet(160), FIXTURE.pillow2].sort());
  const hostBefore = await storeEval(page, (s: any) => s.getState().scene.items.find((i: any) => i.id === 'bed').productId);
  expect(hostBefore).toBe(world.ids.bed160);

  const replaced = await replaceBed(page, BED.id, world.ids.bed120);
  expect(replaced.result.ok, JSON.stringify(replaced.result)).toBe(true);
  expect(replaced.pastAfter).toBe(replaced.pastBefore + 1); // the bed and its guests are ONE history entry
  const after = await guests(page);
  const duvet = after.find((g: any) => g.productId === FIXTURE.duvet(120));
  const pillow = after.find((g: any) => g.productId === FIXTURE.pillow1);
  expect(duvet, `guests after: ${JSON.stringify(after.map((g: any) => g.productId))}`).toBeTruthy();
  expect(pillow).toBeTruthy();
  expect(after).toHaveLength(2);
  expect(duvet!.fold).toBe(false);
  expect(duvet!.y).toBeCloseTo(SEAT_FRACTION * 0.46 - DUVET120.down, 4);
  expect(pillow!.z - PILLOW.depth / 2).toBeCloseTo(bedZ().min + 0.1, 3);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await shotE(page, 'fit-bed-replace-160-to-120' + (isMobile() ? '-360' : ''));

  // One undo: the 160 bed, the 160 duvet and the 2'li come back exactly.
  await storeEval(page, (s: any) => s.getState().undo());
  expect(await storeEval(page, (s: any) => s.getState().scene.items.find((i: any) => i.id === 'bed').productId)).toBe(world.ids.bed160);
  expect(await guests(page)).toEqual(dressed);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
});

test('a desk-like host (dining table, carriesItems) refuses a duvet', async ({ page, request }) => {
  const table = item('table', world.ids.table, 'FLOOR', 2.1, 0, 2.4);
  await saveScene(request, [table]);
  // The server: a duvet on a carriesItems host is a BLOCK, and the scene cannot be saved.
  const onTable = [table, item('d', world.ids.duvet, 'SURFACE', 2.1, 0.75, 2.4, { parentItemId: 'table' })];
  const checked = await request.post(`/api/v1/designs/${world.designId}/check`, { headers: world.auth, data: { scene: sceneOf(onTable) } });
  const { validation } = (await checked.json()) as { validation: { issues: Issue[] } };
  expect(validation.issues.filter((i) => i.severity === 'BLOCK').length).toBeGreaterThan(0);

  await openEditor(page);
  await select(page, 'table');
  const refused = await storeEval(
    page,
    async (store: any, duvetId: string) => {
      const [product] = await (await fetch(`/api/v1/products/batch?ids=${duvetId}`)).json();
      const before = store.getState().scene.items.length;
      const result = store.getState().addOnTop('table', product);
      return { result, before, after: store.getState().scene.items.length };
    },
    world.ids.duvet,
  );
  expect(refused.result.ok).toBe(false);
  expect(refused.after).toBe(refused.before);
  // And the catalogue opened from the table's list does not offer it.
  await page.getByTestId('guests-button').click();
  await page.getByTestId('guest-add').click();
  await page.getByRole('searchbox').fill(world.names.duvet);
  await expect(page.locator(`[data-product-id="${world.ids.duvet}"]`)).toHaveCount(0);
  await shot(page, 'desk-refuses-duvet');
});

test('a dressed bed saves with no BLOCK and reloads the same', async ({ page, request }) => {
  await saveScene(request, [bed()]);
  await openEditor(page);
  await select(page, BED.id);
  await addOnTop(page, 'spread');
  await addOnTop(page, 'pillow2');
  await addOnTop(page, 'throw'); // a duvet is the bedspread's own layer: it is refused with "boş yer yok" (checked in the app)
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await page.keyboard.press('Escape'); // closes the list; the Kaydet button is in the header
  const saved = page.waitForResponse((r) => r.url().endsWith(`/designs/${world.designId}`) && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect.poll(() => storeEval(page, (s) => !!s.getState().scene), { timeout: 20_000 }).toBe(true);
  expect(await guests(page)).toHaveLength(3);
  expect((await issues(page)).filter((i) => i.severity === 'BLOCK')).toEqual([]);
});
