/* eslint-disable @typescript-eslint/no-explicit-any -- the editor store is reached through a dynamic import inside the page, so it is untyped here */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { keepModuleEntries } from './moduleEntries';
import {
  DUVET160,
  DUVET90,
  FIXTURE,
  PILLOW,
  SEAT_FRACTION,
  SHEET160,
  addMemberOnTop,
  approvedVendor,
  blocksOf,
  guestsOf,
  issuesOf,
  openEditor,
  phone360,
  publishProduct,
  routeFixture,
  select,
  stamp,
  storeEval,
  type Headers,
  type Issue,
} from './beddingWorld';

/**
 * Task 66-E E7b: draped bedding end to end (flags: API `BEDDING_DRAPE_ENABLED=true`, web build `VITE_DECLARE_BEDDING_DRAPE=1`).
 * The catalogue window's SIZE-family fixture (`fixtures/bedding-family.sql`, ids `e2e-bedfam-*`, scratch `*_e2e` database only) supplies
 * the duvets (drape version 4 + fold), the fitted sheets, the throws and the pillows; the beds are created here through the vendor API
 * like bedding-fit.spec.ts (approved vendor, parametric model of the exact dimensions; the worker must run). The numbers below are the
 * fixture's measured drape values (side / foot / down) and the engine's seat rule (0.9 x the bed height).
 * Evidence: docs/tasks/66-E-evidence/*.png (the 360 px shots come from the mobile project).
 */
test.beforeEach(keepModuleEntries);
test.beforeEach(({ page }) => routeFixture(page));
test.describe.configure({ mode: 'serial' });

const EVIDENCE = fileURLToPath(new URL('../../../docs/tasks/66-E-evidence/', import.meta.url));
// The drape sits `height - down` above its rest plane.
const DUVET160_ABOVE = DUVET160.height - DUVET160.down;

type BedKey = 'bed160' | 'bed120' | 'bedLow';
const BEDS: Record<BedKey, { width: number; depth: number; height: number }> = {
  bed160: { width: 1.66, depth: 2.05, height: 0.46 }, // seat 0.414
  bed120: { width: 1.26, depth: 2.05, height: 0.46 },
  bedLow: { width: 1.66, depth: 2.05, height: 0.31 }, // seat 0.279
};
const seatOf = (key: BedKey) => SEAT_FRACTION * BEDS[key].height;
const BED = { id: 'bed', x: 2.1, z: 1.8 };
const bedZ = (key: BedKey) => ({ min: BED.z - BEDS[key].depth / 2, max: BED.z + BEDS[key].depth / 2 });

/** The headers of a current client: the capability list the web build declares (`SUPPORTED_SCENE_CAPABILITIES`, flag on). */
const CAPABILITIES = [
  'custom-furniture-v1', 'custom-furniture-v2', 'modular-v1', 'modular-v2', 'recess-ceiling-v1', 'curtain-layers-v1', 'skirting-v1',
  'material-color-v1', 'design-zones-v1', 'design-walls-v1', 'bedding-fold-v1', 'bedding-drape-v1', 'match-origin-v1',
];

interface World {
  beds: Record<BedKey, string>;
  /** The user, room and design of the running test (a free plan allows one design per user, so each test registers its own). */
  token: string;
  auth: Headers;
  roomId: string;
}
let world: World;

const item = (id: string, productId: string, anchor: string, x: number, y: number, z: number, extra: Record<string, unknown> = {}) => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor, origin: 'MANUAL', ...extra,
});
const sceneOf = (items: unknown[]) => ({ schemaVersion: 1, roomId: world.roomId, items });
const bedItem = (key: BedKey) => item(BED.id, world.beds[key], 'FLOOR', BED.x, 0, BED.z);

test.beforeAll(async ({ playwright }, testInfo) => {
  test.setTimeout(300_000);
  const request = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL! });
  const vendor = await approvedVendor(request);
  const run = stamp();
  const beds = {} as Record<BedKey, string>;
  for (const key of Object.keys(BEDS) as BedKey[])
    beds[key] = await publishProduct(request, vendor, 'yatak', 'FLOOR', { name: `E2E Baza ${key} ${run}`, ...BEDS[key] });
  world = { beds, token: '', auth: {}, roomId: '' };
  await request.dispose();
});

/** A fresh user, room and design holding `items` (each test owns all three, so none depends on a sibling's leftovers). */
async function freshDesign(request: APIRequestContext, items: unknown[]) {
  const registration = await request.post('/api/v1/auth/register', {
    data: { name: 'Drape Test', email: `e2e-drape-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  const { accessToken } = (await registration.json()) as { accessToken: string };
  world.token = accessToken;
  world.auth = { Authorization: `Bearer ${accessToken}` };
  const room = await request.post('/api/v1/rooms/rect', {
    headers: world.auth,
    data: { name: 'Yatak odası', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  world.roomId = ((await room.json()) as { id: string }).id;
  const created = await request.post('/api/v1/designs', { headers: world.auth, data: { roomId: world.roomId, name: `Drape ${stamp()}` } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id, version } = (await created.json()) as { id: string; version: number };
  if (items.length) {
    const saved = await request.put(`/api/v1/designs/${id}`, {
      headers: { ...world.auth, 'X-Scene-Capabilities': CAPABILITIES.join(',') },
      data: { scene: sceneOf(items), baseVersion: version },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
    return { designId: id, version: ((await saved.json()) as { version: number }).version };
  }
  return { designId: id, version };
}
async function start(page: Page, request: APIRequestContext, key: BedKey) {
  const { designId } = await freshDesign(request, [bedItem(key)]);
  await openEditor(page, world.token, designId);
  if (isMobile()) await phone360(page);
  await select(page, BED.id);
  return designId;
}
const isMobile = () => test.info().project.name === 'mobile';
const shot = (page: Page, name: string) => page.screenshot({ path: `${EVIDENCE}${name}-${test.info().project.name}.png` });
const phoneShot = async (page: Page, name: string) => {
  if (!isMobile()) return shot(page, name);
  return shot(page, `${name}-360`);
};
const pastLength = (page: Page) => storeEval(page, (s: any) => s.getState().past.length);
const notice = (page: Page) => storeEval(page, (s: any) => s.getState().placementNotice);
const openGuests = async (page: Page) => {
  const panel = page.getByTestId('guests-panel');
  if (!(await panel.isVisible())) await page.getByTestId('guests-button').click();
  await expect(panel).toBeVisible();
};
const add = async (page: Page, productId: string, prefetch = true) => {
  const r = await addMemberOnTop(page, BED.id, productId, prefetch);
  expect(r.result.ok, JSON.stringify(r)).toBe(true);
  return r;
};
/** The support foot edge (along the bed, +Z) of a guest, from its outer position and the support depth. */
const footEdge = (g: { z: number }, supportDepth: number, foot: number) => g.z - foot / 2 + supportDepth / 2;
const serverCheck = async (request: APIRequestContext, designId: string, items: unknown[], declare = true) => {
  const response = await request.post(`/api/v1/designs/${designId}/check`, {
    headers: { ...world.auth, ...(declare ? { 'X-Scene-Capabilities': CAPABILITIES.join(',') } : {}) },
    data: { scene: sceneOf(items) },
  });
  return { status: response.status(), body: (await response.json()) as { validation?: { issues: Issue[] }; code?: string; details?: { missing?: string[] } } };
};
const sceneItems = (page: Page) => storeEval(page, (s: any) => s.getState().scene.items);

test('a 160 duvet on the 160 bed is draped: y = seat - down, the support foot edge at the bed end, no BLOCK in the editor or on the server', async ({ page, request }) => {
  const designId = await start(page, request, 'bed160');
  await add(page, FIXTURE.duvet(180)); // asked with the 180 member: the pick gives the 160 one (bedding-fit.spec.ts covers the family pick)
  const [duvet] = await guestsOf(page);
  expect(duvet!.productId).toBe(FIXTURE.duvet(160));
  expect(duvet!.fold).toBe(false);
  expect(duvet!.y).toBeCloseTo(seatOf('bed160') - DUVET160.down, 4);
  expect(duvet!.x).toBeCloseTo(BED.x, 3);
  expect(footEdge(duvet!, DUVET160.depth - DUVET160.foot, DUVET160.foot)).toBeCloseTo(bedZ('bed160').max, 3);
  expect(await blocksOf(page)).toEqual([]);
  const checked = await serverCheck(request, designId, await sceneItems(page));
  expect(checked.status, JSON.stringify(checked.body)).toBe(201);
  expect(checked.body.validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await phoneShot(page, 'drape-160-on-160');
});

test('a 90 duvet chosen on a 160 bed is folded at the foot at the seat plane; with the family read the pick gives the 160 member draped', async ({ page, request }) => {
  const designId = await start(page, request, 'bed160');
  // Family uncached: the chosen member is placed as it is. 90 is more than 0.12 m narrower than the 160 mattress -> never draped, folded.
  await add(page, FIXTURE.duvet(90), false);
  const [folded] = await guestsOf(page);
  expect(folded!.productId).toBe(FIXTURE.duvet(90));
  expect(folded!.fold).toBe(true);
  expect(folded!.y).toBeCloseTo(seatOf('bed160'), 4);
  expect(folded!.z + DUVET90.fold.depth / 2).toBeCloseTo(bedZ('bed160').max, 3);
  expect(await blocksOf(page)).toEqual([]);
  const checked = await serverCheck(request, designId, await sceneItems(page));
  expect(checked.body.validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  await shot(page, 'drape-90-folded-on-160');
  // The same member through the family pick: the 160 member, draped.
  await storeEval(page, (s: any, id: string) => s.getState().removeItem(id), folded!.id);
  await add(page, FIXTURE.duvet(90), true);
  const [picked] = await guestsOf(page);
  expect(picked!.productId).toBe(FIXTURE.duvet(160));
  expect(picked!.fold).toBe(false);
  expect(picked!.y).toBeCloseTo(seatOf('bed160') - DUVET160.down, 4);
});

test('low bed (seat 0.279): the 160 duvet still drapes (down 0.0966); "Katlı göster" folds it and back in one undo entry each', async ({ page, request }) => {
  await start(page, request, 'bedLow');
  await add(page, FIXTURE.duvet(160));
  const [draped] = await guestsOf(page);
  expect(draped!.fold).toBe(false);
  expect(draped!.y).toBeCloseTo(seatOf('bedLow') - DUVET160.down, 4);
  expect(await notice(page)).toBeNull();
  await openGuests(page);
  const toggle = page.getByTestId('guest-fold');
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const pastBefore = await pastLength(page);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const [folded] = await guestsOf(page);
  expect(folded!.fold).toBe(true);
  expect(folded!.y).toBeCloseTo(seatOf('bedLow'), 4); // the folded model rests on the seat plane
  expect(folded!.z + DUVET160.fold.depth / 2).toBeCloseTo(bedZ('bedLow').max, 3);
  expect(await pastLength(page)).toBe(pastBefore + 1);
  expect(await blocksOf(page)).toEqual([]);
  expect(await notice(page)).toBeNull(); // a chosen state is not announced
  await phoneShot(page, 'folded-toggle-low-bed');
  // One undo restores the draped guest exactly; the toggle follows.
  await storeEval(page, (s: any) => s.getState().undo());
  expect(await guestsOf(page)).toEqual([draped]);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await toggle.click();
  expect(await guestsOf(page)).toEqual([draped]);
  expect(await pastLength(page)).toBe(pastBefore + 2); // the two clicks are two entries
});

// The fixture duvets drape 0.0966 (the 180: 0.0988) below the seat; a soft host is at least 0.30 high (seat 0.27), so the floor clearance
// (seat - down >= 0.02) never forces a fold on the fixture: the automatic fold comes from the size (here the 180 duvet, as chosen, on a 120 bed).
test('a 180 duvet chosen on a 120 bed is placed folded with the notice and cannot be draped there', async ({ page, request }) => {
  const designId = await start(page, request, 'bed120');
  const r = await add(page, FIXTURE.duvet(180), false);
  expect(r.notice).toBe('editor.bedding.folded');
  const [folded] = await guestsOf(page);
  expect(folded!.productId).toBe(FIXTURE.duvet(180));
  expect(folded!.fold).toBe(true);
  expect(folded!.y).toBeCloseTo(seatOf('bed120'), 4);
  expect(folded!.z + 0.6 / 2).toBeCloseTo(bedZ('bed120').max, 3); // the 180 fold footprint is 1.10 x 0.60
  await expect(page.getByText('Yorgan katlı gösterildi')).toBeVisible();
  await expect(page.getByText('Bu yorgan bu yatakta katlı gösterilmeli')).toHaveCount(0); // the refusal reason is not shown for an automatic fold
  await phoneShot(page, 'folded-180-on-120'); // the evidence shows the "shown folded" notice, taken before the refused un-fold below
  expect(await blocksOf(page)).toEqual([]);
  const checked = await serverCheck(request, designId, await sceneItems(page));
  expect(checked.body.validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  // Draping it is refused, nothing changes.
  const result = await storeEval(page, (s: any, id: string) => s.getState().setBeddingFold(id, false), folded!.id);
  expect(result.ok).toBe(false);
  expect(await guestsOf(page)).toEqual([folded]);
  await expect(page.getByText('Bu yorgan bu yatakta katlı gösterilmeli')).toBeVisible(); // a genuinely refused un-fold keeps its reason
});

test('a fitted sheet of the bed width rests at seat - down; a pillow over it rests at the seat plane (the sheet lifts nothing)', async ({ page, request }) => {
  await start(page, request, 'bed160');
  await add(page, FIXTURE.sheet(160));
  const [sheet] = await guestsOf(page);
  expect(sheet!.fold).toBe(false);
  expect(sheet!.y).toBeCloseTo(seatOf('bed160') - SHEET160.down, 4);
  expect(footEdge(sheet!, SHEET160.depth, 0)).toBeCloseTo(bedZ('bed160').max, 3);
  await add(page, FIXTURE.pillow2);
  const guests = await guestsOf(page);
  const pillow = guests.find((g: any) => g.productId === FIXTURE.pillow2)!;
  expect(pillow.y).toBeCloseTo(seatOf('bed160'), 3);
  expect(pillow.z - PILLOW.depth / 2).toBeCloseTo(bedZ('bed160').min + 0.1, 3);
  // The sheet and the pillow overlap in plan, yet nothing warns and nothing blocks.
  expect((await issuesOf(page)).filter((i: any) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  expect(await blocksOf(page)).toEqual([]);
  await phoneShot(page, 'sheet-and-pillow');
});

test('a second top cover replaces the first with the notice (one duvet stays)', async ({ page, request }) => {
  await start(page, request, 'bed160');
  await add(page, FIXTURE.duvet(160));
  const [first] = await guestsOf(page);
  const r = await add(page, FIXTURE.duvet(160));
  expect(r.notice).toBe('editor.bedding.topReplaced');
  const after = await guestsOf(page);
  expect(after).toHaveLength(1);
  expect(after[0]!.id).not.toBe(first!.id);
  expect(after[0]!.y).toBeCloseTo(seatOf('bed160') - DUVET160.down, 4);
  await expect(page.getByText('Üst örtü değiştirildi')).toBeVisible();
  expect(await blocksOf(page)).toEqual([]);
});

test('D1: a throw over a draped duvet rests on its top (seat + the cover height above its rest plane), not sunk into it', async ({ page, request }) => {
  await start(page, request, 'bed160');
  await add(page, FIXTURE.duvet(160));
  await add(page, FIXTURE.throwBig);
  const guests = await guestsOf(page);
  const duvet = guests.find((g: any) => g.productId === FIXTURE.duvet(160))!;
  const blanket = guests.find((g: any) => g.productId === FIXTURE.throwBig)!;
  const overlap = Math.abs(duvet.x - blanket.x) < (2.028999 - 2 * 0.202 + blanket.width) / 2 && Math.abs(duvet.z - 0.0833 - blanket.z) < (DUVET160.depth - DUVET160.foot + blanket.depth) / 2;
  expect(overlap, `the throw's default spot overlaps the duvet in plan: duvet z ${duvet.z}, throw z ${blanket.z}`).toBe(true);
  const duvetTop = seatOf('bed160') + DUVET160_ABOVE; // = duvet.y + its height
  expect(duvet.y + duvet.height).toBeCloseTo(duvetTop, 4);
  expect(blanket.y).toBeCloseTo(duvetTop, 3);
  expect(blanket.y).toBeGreaterThan(seatOf('bed160') + 0.1); // the old seat-range cap would have left it ~0.02 above the seat
  expect(await blocksOf(page)).toEqual([]);
  await phoneShot(page, 'throw-over-draped-duvet');
  // Deleting the duvet lowers the throw back to the seat plane in the same commit.
  await storeEval(page, (s: any, id: string) => s.getState().removeItem(id), duvet.id);
  const [left] = await guestsOf(page);
  expect(left!.y).toBeCloseTo(seatOf('bed160'), 3);
});

test('save -> reload keeps y and the folded state of draped, folded and layered guests', async ({ page, request }) => {
  const designId = await start(page, request, 'bed160');
  await add(page, FIXTURE.sheet(160));
  await add(page, FIXTURE.duvet(160));
  await add(page, FIXTURE.throwBig);
  await add(page, FIXTURE.pillow1);
  const before = await guestsOf(page);
  expect(before).toHaveLength(4);
  expect(await blocksOf(page)).toEqual([]);
  await page.keyboard.press('Escape');
  const saved = page.waitForResponse((r) => r.url().endsWith(`/designs/${designId}`) && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect.poll(() => storeEval(page, (s) => !!s.getState().scene), { timeout: 20_000 }).toBe(true);
  await expect.poll(async () => (await guestsOf(page)).length, { timeout: 20_000 }).toBe(4);
  const after = await guestsOf(page);
  for (const g of before) {
    const same = after.find((a: any) => a.id === g.id)!;
    expect(same, g.productId).toBeTruthy();
    expect(same.y, `${g.productId} y`).toBeCloseTo(g.y, 6);
    expect(same.z, `${g.productId} z`).toBeCloseTo(g.z, 6);
    expect(same.fold).toBe(g.fold);
  }
  expect(await blocksOf(page)).toEqual([]);
});

test('API flag on: a client that does not declare bedding-drape-v1 gets 409 on a draped scene (write and read-modify), a declaring one saves it', async ({ request }) => {
  const seat = seatOf('bed160');
  const z = bedZ('bed160').max + DUVET160.foot / 2 - (DUVET160.depth - DUVET160.foot) / 2;
  const duvet = item('duvet', FIXTURE.duvet(160), 'SURFACE', BED.x, seat - DUVET160.down, z, { parentItemId: BED.id });
  const items = [bedItem('bed160'), duvet];
  const { designId: id, version } = await freshDesign(request, []);
  // Not declared: refused, nothing written.
  const refused = await request.put(`/api/v1/designs/${id}`, {
    headers: { ...world.auth, 'X-Scene-Capabilities': CAPABILITIES.filter((c) => !c.startsWith('bedding-')).join(',') },
    data: { scene: sceneOf(items), baseVersion: version },
  });
  expect(refused.status()).toBe(409);
  const body = (await refused.json()) as { code: string; details: { missing: string[] } };
  expect(body.code).toBe('SCENE_CAPABILITY_REQUIRED');
  expect(body.details.missing).toContain('bedding-drape-v1');
  const unchecked = await serverCheck(request, id, items, false);
  expect(unchecked.status).toBe(409);
  // Declared (the web build with the flag): the same scene saves and validates with no BLOCK.
  const checked = await serverCheck(request, id, items, true);
  expect(checked.status).toBe(201);
  expect(checked.body.validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  const saved = await request.put(`/api/v1/designs/${id}`, {
    headers: { ...world.auth, 'X-Scene-Capabilities': CAPABILITIES.join(',') },
    data: { scene: sceneOf(items), baseVersion: version },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  // The stored draped scene now needs the capability from an old client too (it would float the duvet), even for an unrelated edit.
  const old = await request.put(`/api/v1/designs/${id}`, {
    headers: { ...world.auth, 'X-Scene-Capabilities': CAPABILITIES.filter((c) => !c.startsWith('bedding-')).join(',') },
    data: { scene: sceneOf([bedItem('bed160')]), baseVersion: ((await saved.json()) as { version: number }).version },
  });
  expect(old.status()).toBe(409);
});

test('the scratch fixture is the one the specs expect (drape version 4 metadata on the 160 duvet and sheet)', async ({ request }) => {
  const r = await request.get(`/api/v1/products/batch?ids=${FIXTURE.duvet(160)},${FIXTURE.sheet(160)}`);
  const products = (await r.json()) as { id: string; currentValidatedAsset?: { drape?: { down: number; version: number } } }[];
  const drapeOf = (id: string) => products.find((p) => p.id === id)?.currentValidatedAsset?.drape;
  expect(drapeOf(FIXTURE.duvet(160))).toMatchObject({ version: 4, down: DUVET160.down });
  expect(drapeOf(FIXTURE.sheet(160))).toMatchObject({ version: 4, down: SHEET160.down });
});
