import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { openEditor, openHub, setup, store, viewOffset, waitForR3f } from './storageEditor';

test.beforeEach(keepModuleEntries);

/**
 * CV3-10-5 (spec §8): the wall treatments end to end on the real API (DESIGN_WALLS + WALL_TREATMENTS on, the storage line seeded): the hub's
 * Lambri / Duvar paneli cards are live → Lambri on wall 1, half height, SLAT, LED on top → a niche with 2 shelves → the TV duvarı preset on
 * wall 3 (3 zones + the TV unit, ONE undo step) → the "Gizli LED" switch off / on → `__wallPerf` against the §7 budget with 4 zones → save +
 * reload keeps the zones, the niche, the LED and the switch. Desktop and `iphone` (the phone gate's emulation); the Pixel `mobile` project
 * is the same phone path on another viewport and is not run here.
 */

interface Recess { from: number; to: number; bottom: number; top: number; depth: number; shelves?: number; led?: boolean }
interface Zone { id: string; wallId: string; from: number; to: number; top?: number; bottom?: number; groupId?: string; protrusion?: number; panel: { style: string; led?: string }; recesses?: Recess[] }
interface Perf { zones: number; calls: number; triangles: number; textureBytes: number; byZone: Record<string, { calls: number; triangles: number; panel: number; lining: number; led: number }> }

/** The treated zones (a WALL_ZONE with a panel), in layer order, and the room's wall ids. */
const treated = (page: Page) =>
  store<{ zones: Zone[]; walls: string[] }>(
    page,
    `const st = s.getState();
     return { zones: (st.scene.designZones ?? []).filter((z) => z.kind === 'WALL_ZONE' && z.panel), walls: st.room.walls.map((w) => w.id) };`,
  );
const runs = (page: Page) => store<number>(page, 'return s.getState().scene.items.filter((i) => i.runId).length;');
const history = (page: Page) => store<number>(page, 'return s.getState().past.length;');
const ledFlag = (page: Page) => store<boolean | null>(page, 'return s.getState().scene.lighting.builtInLedOn ?? null;');
const blocks = (page: Page) => store<string[]>(page, "return (s.getState().validation?.issues ?? []).filter((i) => i.severity === 'BLOCK').map((i) => i.code);");

/** A settled `__wallPerf` reading (the zones' meshes mounted and two frames rendered). */
async function wallPerf(page: Page): Promise<Perf> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as { __wallPerf?: Perf }).__wallPerf ?? null)) as Perf);
}

async function closeWallTool(page: Page) {
  const sheet = page.getByTestId('wall-tool-sheet');
  await sheet.getByTestId('wall-tool-done').click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => viewOffset(page)).toBe(0);
}

async function save(page: Page, designId: string) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`) && r.request().postDataJSON()?.autosave !== true);
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok(), `${response.status()} ${await response.text()}`).toBeTruthy();
}

// eslint-disable-next-line no-empty-pattern -- Playwright needs the destructured fixtures argument
test.beforeAll(({}, info) => {
  test.skip(info.project.name === 'mobile', 'the phone path runs on the iphone project');
});

test('Lambri SLAT + LED, a niche with shelves, the TV duvarı preset in one undo step, Gizli LED, the §7 budget, save + reload', async ({ page }, info) => {
  test.setTimeout(240_000);
  const { designId } = await setup(page, { width: 5, depth: 4 });
  await openEditor(page, designId, '?perf=1');

  // The hub: both wall cards are live (no "yakında").
  let hub = await openHub(page);
  for (const card of ['wainscot', 'wallPanel']) {
    await expect(hub.getByTestId(`hub-card-${card}`)).toBeVisible();
    await expect(hub.getByTestId(`hub-card-${card}`)).not.toHaveAttribute('aria-disabled', 'true');
  }

  // Lambri on wall 1: one commit lays a full-height SLAT; then half height, LED on top.
  await hub.getByTestId('hub-card-wainscot').click();
  const sheet = page.getByTestId('wall-tool-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: /^Duvar 1 ·/ }).click();
  await expect.poll(async () => (await treated(page)).zones.length).toBe(1);
  const { walls } = await treated(page);
  let lambri = (await treated(page)).zones[0]!;
  expect(lambri).toMatchObject({ wallId: walls[0], panel: { style: 'SLAT' } });
  await sheet.getByRole('radio', { name: 'Yarım boy' }).click();
  await sheet.getByRole('radio', { name: 'Üstte' }).click();
  await expect.poll(async () => (await treated(page)).zones[0]!.panel.led).toBe('TOP');
  lambri = (await treated(page)).zones[0]!;
  expect(lambri.top).toBeCloseTo(1.0, 6);
  // The tool's estimate line (panel + LED) is in the footer.
  await expect(sheet.getByTestId('wall-tool-footer')).toContainText('₺');

  // A niche with 2 shelves: the lining deepens to 15 cm, the steppers write one commit each.
  await sheet.getByTestId('wall-recess-add').click();
  await expect.poll(async () => (await treated(page)).zones[0]!.recesses?.length ?? 0).toBe(1);
  const shelves = sheet.getByTestId('wall-recess-shelves');
  await shelves.getByRole('button').nth(1).click();
  await shelves.getByRole('button').nth(1).click();
  await expect(sheet.getByTestId('wall-recess-shelves-value')).toHaveText('2');
  lambri = (await treated(page)).zones[0]!;
  expect(lambri.protrusion).toBeCloseTo(0.15, 6);
  expect(lambri.recesses![0]).toMatchObject({ shelves: 2 });
  await expect(sheet.getByTestId('wall-tool-notice')).toHaveCount(0);
  expect(await blocks(page)).toEqual([]);
  await closeWallTool(page);

  // TV duvarı on wall 3: the TV unit, a SLAT centre band and two FLAT side panels, in ONE undo step.
  hub = await openHub(page);
  await hub.getByTestId('hub-card-wainscot').click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: 'TV duvarı' }).click();
  await expect.poll(() => store<string>(page, 'return s.getState().storageCatalog.status;'), { timeout: 30_000 }).toBe('ready');
  const before = await history(page);
  await sheet.getByRole('button', { name: /^Duvar 3 ·/ }).click();
  await expect.poll(async () => (await treated(page)).zones.length).toBe(4);
  const tv = (await treated(page)).zones.filter((z) => z.groupId).sort((a, b) => a.from - b.from);
  expect(tv.map((z) => z.panel.style)).toEqual(['FLAT', 'SLAT', 'FLAT']);
  expect(new Set(tv.map((z) => z.wallId))).toEqual(new Set([walls[2]]));
  expect(await runs(page)).toBe(1);
  expect(await history(page)).toBe(before + 1);
  expect(await blocks(page)).toEqual([]);
  await expect(sheet.getByTestId('wall-tool-group')).toContainText('Orta bant');
  // A part stays on the group's wall (review fix): no "Duvarı değiştir" on a TV duvarı part.
  await expect(sheet.getByRole('button', { name: 'Duvarı değiştir' })).toHaveCount(0);
  await store(page, 's.getState().undo();');
  await expect.poll(async () => (await treated(page)).zones.length).toBe(1);
  expect(await runs(page)).toBe(0);
  await store(page, 's.getState().redo();');
  await expect.poll(async () => (await treated(page)).zones.length).toBe(4);
  expect(await runs(page)).toBe(1);
  await closeWallTool(page);

  // §7 budget with the room cap of 4 treatment zones, LED on.
  await expect.poll(async () => (await wallPerf(page))?.zones ?? 0).toBe(4);
  const on = await wallPerf(page);
  console.log(`[wall-perf ${info.project.name}] on ${JSON.stringify(on)}`);
  for (const [id, z] of Object.entries(on.byZone)) {
    expect(z.calls, `${id} calls (panel 1 + lining/recesses 1 + LED strip and wash 2)`).toBeLessThanOrEqual(4);
    expect(z.panel, `${id} panel tris`).toBeLessThanOrEqual(3000);
    expect(z.lining, `${id} lining + recesses + shelves tris`).toBeLessThanOrEqual(1500);
    expect(z.led, `${id} LED strip + wash tris`).toBeLessThanOrEqual(200);
  }
  expect(on.calls).toBeLessThanOrEqual(16);
  expect(on.triangles).toBeLessThanOrEqual(18_000);
  expect(on.textureBytes).toBeLessThanOrEqual(0.1 * 1024 * 1024);

  // "Gizli LED" (lights sheet): off writes builtInLedOn: false and drops the washes; on removes the key.
  await store(page, "s.getState().openSheet('lighting');");
  const toggle = page.getByRole('switch', { name: "Gizli LED'i aç/kapat" });
  await expect(page.getByTestId('built-in-led')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect.poll(() => ledFlag(page)).toBe(false);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await wallPerf(page)).calls).toBeLessThan(on.calls);
  const off = await wallPerf(page);
  console.log(`[wall-perf ${info.project.name}] off ${JSON.stringify({ calls: off.calls, triangles: off.triangles })}`);
  await toggle.click();
  await expect.poll(() => ledFlag(page)).toBe(null);
  await expect.poll(async () => (await wallPerf(page)).calls).toBe(on.calls);
  // Saved switched off, so the reload proves the flag too.
  await toggle.click();
  await expect.poll(() => ledFlag(page)).toBe(false);
  await store(page, 's.getState().openSheet(null);');

  // Save + reload: the zones, the niche, the LED edge and the switch are back.
  const saved = (await treated(page)).zones;
  await save(page, designId);
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
  await expect.poll(async () => (await treated(page)).zones.length, { timeout: 30_000 }).toBe(4);
  const back = (await treated(page)).zones;
  expect(back).toEqual(saved);
  expect(back.find((z) => z.id === lambri.id)).toMatchObject({ panel: { style: 'SLAT', led: 'TOP' }, recesses: [{ shelves: 2 }] });
  expect(await runs(page)).toBe(1);
  expect(await ledFlag(page)).toBe(false);
  await expect.poll(async () => (await wallPerf(page))?.zones ?? 0).toBe(4);
  // The hub lists the lambri row and one TV duvarı row.
  hub = await openHub(page);
  await expect(hub.getByTestId(`hub-wall-${lambri.id}`)).toBeVisible();
  await expect(hub.getByTestId(`hub-wall-group-${tv[0]!.groupId}`)).toContainText('TV duvarı');
});
