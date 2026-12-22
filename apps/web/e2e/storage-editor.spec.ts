import { expect, test, type Locator, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { openEditor, openHub, openItemIds, setup, startStorage, leafPoint, storageItems, waitForR3f, store, tapItem, tapGroup, viewStore, viewOffset } from './storageEditor';

test.beforeEach(keepModuleEntries);

/**
 * CV3-09k §9 Playwright: the storage tool on a real API with the Renoda storage line seeded and both flags on
 * (CUSTOM_FURNITURE_ENABLED and CUSTOM_STORAGE_ENABLED), on the desktop and mobile projects, one worker.
 */
const toolbarOpen = (page: Page) => page.getByTestId('kitchen-member-toolbar').getByTestId('storage-open-toggle');

async function closeSheet(page: Page) {
  await page.getByTestId('storage-sheet').getByRole('button', { name: 'Kapat', exact: true }).first().click();
  await expect(page.getByTestId('storage-sheet')).toBeHidden();
}

test('hub → hinged wardrobe on a wall → created closed; open and close by button, tap and O; reduced motion', async ({ page }, info) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet = await startStorage(page, 'wardrobe', 1);
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  const items = await storageItems(page);
  expect(items).toHaveLength(4); // 4.0 m wall, 1.0 m modules
  expect(items.every((i) => i.type === 'STORAGE' && i.height === 2.4)).toBe(true);
  expect(await openItemIds(page)).toEqual([]);
  await closeSheet(page);

  // A middle module of the run: on the end module beside the side wall, the corner leaf swings into that wall (its face is nearer
  // than the open leaf), so whether the second tap can reach the leaf depended on which leaf the first tap opened.
  const first = items[1]!.id;
  await store(page, 's.getState().select(arg)', first);
  const button = toolbarOpen(page);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  // Button.
  await button.click();
  await expect.poll(() => openItemIds(page)).toEqual([first]);
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await button.click();
  await expect.poll(() => openItemIds(page)).toEqual([]);
  // Tap: the item is selected already, so a tap on its front toggles it (the first tap on another item only selects).
  const touch = info.project.name === 'mobile';
  await tapItem(page, first, touch);
  await expect.poll(() => openItemIds(page), { timeout: 5_000 }).toEqual([first]);
  // A tap toggles the group under the finger (the nearest part: a swung leaf, or a drawer front behind a swung door). A tap on
  // a point where the leaf the first tap opened is the nearest part closes exactly that group and nothing else.
  const openGroups = () => viewStore<string[]>(page, 'return Object.entries(v.getState().open[arg]?.groups ?? {}).filter(([, on]) => on).map(([k]) => k).sort()', first);
  const byTap = await openGroups();
  expect(byTap.length).toBeGreaterThan(0);
  expect(await tapGroup(page, first, touch, byTap)).toBe(true);
  await expect.poll(openGroups, { timeout: 5_000 }).toEqual([]);
  await viewStore(page, 'v.getState().closeAll()');
  await expect.poll(() => openItemIds(page)).toEqual([]);
  // O (desktop keyboards).
  if (info.project.name !== 'mobile') {
    await page.keyboard.press('o');
    await expect.poll(() => openItemIds(page)).toEqual([first]);
    await page.keyboard.press('o');
    await expect.poll(() => openItemIds(page)).toEqual([]);
  }
  // Opening is view state: no dirty flag, nothing on the undo stack, the scene is untouched.
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(1);
});

test('09m1 creation flow: four steps, "Tavana kadar" default, a "Uzun askı" wardrobe has HANG-only bays, one undo step; the stepper goes back', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const hub = await openHub(page);
  await hub.getByTestId('hub-card-wardrobe').click();
  const sheet = page.getByTestId('storage-sheet');
  const flow = sheet.getByTestId('storage-flow');
  await expect(flow).toHaveAttribute('data-step', '1');
  await sheet.getByRole('button', { name: /^Duvar 1 ·/ }).click();
  await sheet.getByTestId('storage-next').click();
  // Step 2: "Tavana kadar" is the default (the 2.6 m ceiling fits) and the line says how tall that is.
  await expect(flow).toHaveAttribute('data-step', '2');
  await expect(sheet.getByTestId('storage-height').getByRole('radio', { name: 'Tavana kadar' })).toBeChecked();
  await expect(sheet.getByTestId('storage-height-now')).toHaveText('Yükseklik: 259 cm');
  // The width is not the whole wall by default: the standard 240 cm, centred.
  await expect(sheet.getByTestId('storage-width').getByRole('radio', { name: '240 cm' })).toBeChecked();
  await expect(sheet.getByTestId('storage-align').getByRole('radio', { name: 'Orta' })).toBeChecked();
  await sheet.getByTestId('storage-next').click();
  // Step 3: the default card is preselected; "Uzun askı".
  await expect(flow).toHaveAttribute('data-step', '3');
  await expect(sheet.getByTestId('storage-presets').getByRole('radio', { name: /^Askı \+ çekmece/ })).toBeChecked();
  await sheet.getByTestId('storage-presets').getByRole('radio', { name: /^Uzun askı/ }).click();
  await sheet.getByTestId('storage-next').click();
  // Step 4: the one primary button is in view without scrolling the sheet.
  await expect(flow).toHaveAttribute('data-step', '4');
  await expect(sheet.getByTestId('storage-create')).toBeInViewport();
  // The stepper goes back; the choices survive.
  await sheet.getByTestId('storage-stepper').getByRole('button', { name: 'İç düzen adımına dön' }).click();
  await expect(flow).toHaveAttribute('data-step', '3');
  await expect(sheet.getByTestId('storage-presets').getByRole('radio', { name: /^Uzun askı/ })).toBeChecked();
  await sheet.getByTestId('storage-next').click();
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  const items = (await storageItems(page)).filter((i) => i.type === 'STORAGE');
  expect(items).toHaveLength(2); // 2.40 m of the 4.0 m wall: two 1.20 m bölüm
  for (const i of items) {
    const interior = i.interior as { bays: { zones: { kind: string }[] }[] };
    expect(interior.bays.every((b) => b.zones.every((z) => z.kind === 'HANG'))).toBe(true);
  }
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(1);
  await store(page, 's.getState().undo()');
  expect(await storageItems(page)).toEqual([]);
  await expect(sheet.getByTestId('storage-flow')).toHaveAttribute('data-step', '1');
});

test('09w width on the wall: the default covers 240 cm centred; Tüm duvar fills; a chosen width and side are built exactly, in one undo step', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet = await startStorage(page, 'wardrobe', 1, { width: 'default' });
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  // The bölüm of a run stand side by side, so the covered width is the sum of their widths.
  const covered = async () => Math.round((await store<number>(page, 'return s.getState().scene.items.filter((i) => i.runId !== undefined).reduce((sum, i) => sum + i.config.width, 0)')) * 100);
  expect(await storageItems(page)).toHaveLength(2);
  expect(await covered()).toBe(240);
  await store(page, 's.getState().undo()');
  expect(await storageItems(page)).toEqual([]);
  // A chosen width on the left, then Tüm duvar.
  const sheet2 = await startStorage(page, 'wardrobe', 1, { width: 180, setup: (s) => s.getByTestId('storage-align').getByRole('radio', { name: 'Sol' }).click() });
  await sheet2.getByTestId('storage-create').click();
  await expect(sheet2.getByTestId('storage-run')).toBeVisible();
  expect(await covered()).toBe(180);
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(1);
  await store(page, 's.getState().undo()');
  expect(await storageItems(page)).toEqual([]);
  const sheet3 = await startStorage(page, 'wardrobe', 1);
  await sheet3.getByTestId('storage-create').click();
  await expect(sheet3.getByTestId('storage-run')).toBeVisible();
  expect(await covered()).toBe(400);
});

/** Hub → wardrobe on wall 1 → Oluştur → sheet closed; returns the created items. */
async function createWardrobe(page: Page, wall: number | number[] = 1, setup?: (sheet: Locator) => Promise<void>, type?: string) {
  const sheet = await startStorage(page, 'wardrobe', wall, { setup, type });
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  const items = await storageItems(page);
  await closeSheet(page);
  return items;
}

const interiorOf = async (page: Page, id: string) => (await storageItems(page)).find((i) => i.id === id)!.interior as { bays: { zones: { kind: string; n?: number; h?: number; front: string }[] }[] };

test('interior editor: zone select, height stepper, add a zone (phone steppers at 44 px; desktop divider drag, Escape cancels the drag)', async ({ page }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name === 'mobile';
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const [first] = await createWardrobe(page);
  await store(page, 's.getState().select(arg)', first!.id);
  await page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Ayarla' }).click();
  // 09m2: "Ayarla" opens the wardrobe editor (storage-sheet, İç düzen) scoped to that bölüm, not the kitchen module sheet.
  const module = page.getByTestId('storage-sheet');
  await expect(module).toBeVisible();
  await expect(module.getByTestId('storage-run')).toHaveAttribute('data-scope', 'one');
  await expect(module.getByTestId('storage-tab-interior')).toHaveAttribute('aria-selected', 'true');
  await expect(module.getByTestId('storage-module-strip')).toBeVisible();
  await expect(page.getByTestId('kitchen-module-sheet')).toHaveCount(0);
  const editor = module.getByTestId('storage-interior-editor');
  await editor.scrollIntoViewIfNeeded();
  await expect(editor).toHaveAttribute('data-phone', phone ? 'true' : 'false');
  if (phone) {
    // The elevation takes at most 40 % of the viewport height.
    const frame = await module.getByTestId('storage-elevation').boundingBox();
    expect(frame!.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.4 + 2);
  }
  const base = await interiorOf(page, first!.id);
  const past = await store<number>(page, 'return s.getState().past.length');
  // Selecting a zone opens what uncovers it (view state) and shows the zone panel.
  await module.getByTestId('storage-zone-b1z1').click();
  const panel = module.getByTestId('storage-zone-panel');
  await expect(panel).toBeVisible();
  await expect.poll(() => openItemIds(page)).toEqual([first!.id]);
  // Add a zone: drop the top shelf zone, then split the hanging zone (its new neighbour above is a shelf zone).
  const zones = async () => (await interiorOf(page, first!.id)).bays[0]!.zones;
  await module.getByTestId('storage-zone-b1z3').click();
  await panel.getByTestId('storage-remove-zone').click();
  await expect.poll(async () => (await zones()).length).toBe(2);
  await module.getByTestId('storage-zone-b1z2').click();
  await panel.getByTestId('storage-add-zone').click();
  await expect.poll(async () => (await zones()).map((z) => z.kind)).toEqual(['DRAWERS', 'HANG', 'SHELVES']);
  await module.getByTestId('storage-zone-b1z1').click();
  // Height stepper: one press changes the zone height by a step; every control is a 44 px target on a phone.
  const plus = panel.getByTestId('storage-height-stepper-plus');
  await plus.scrollIntoViewIfNeeded();
  if (phone) for (const id of ['storage-height-stepper-plus', 'storage-height-stepper-minus', 'storage-count-plus', 'storage-count-minus']) {
    const box = await panel.getByTestId(id).boundingBox();
    expect(box!.width, id).toBeGreaterThanOrEqual(43.5);
    expect(box!.height, id).toBeGreaterThanOrEqual(43.5);
  }
  const h0 = base.bays[0]!.zones[0]!.h!;
  await plus.click();
  await expect.poll(async () => (await interiorOf(page, first!.id)).bays[0]!.zones[0]!.h).toBeGreaterThan(h0);
  // Drawer count stepper.
  await panel.getByTestId('storage-count-plus').click();
  await expect.poll(async () => (await interiorOf(page, first!.id)).bays[0]!.zones[0]!.n).toBe(3);
  expect(await store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)")).toEqual([]);
  expect(await store<number>(page, 'return s.getState().past.length')).toBeGreaterThan(past);
  // Undo (the button on desktop; on a phone the sheet covers it, so the store action it calls) steps back through the edits.
  const edited = JSON.stringify(await interiorOf(page, first!.id));
  if (phone) await store(page, 's.getState().undo()');
  else await page.getByRole('button', { name: 'Geri al' }).click();
  await expect.poll(async () => JSON.stringify(await interiorOf(page, first!.id))).not.toBe(edited);

  if (!phone) {
    // Desktop: drag the divider above the first zone; the release is one undo step; Escape in a second drag cancels it only.
    const before = await interiorOf(page, first!.id);
    const steps = await store<number>(page, 'return s.getState().past.length');
    const divider = module.getByTestId('storage-divider-h-b1-1');
    await divider.scrollIntoViewIfNeeded();
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(x, y + k * 3);
    await page.mouse.up();
    await expect.poll(async () => JSON.stringify(await interiorOf(page, first!.id))).not.toBe(JSON.stringify(before));
    expect(await store<number>(page, 'return s.getState().past.length')).toBe(steps + 1);
    const dragged = JSON.stringify(await interiorOf(page, first!.id));
    // Escape cancels the drag (not the sheet): the interior is as before the drag and the sheet stays open.
    const box2 = (await divider.boundingBox())!;
    await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2 + k * 3);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(module).toBeVisible();
    expect(JSON.stringify(await interiorOf(page, first!.id))).toBe(dragged);
    expect(await store<number>(page, 'return s.getState().past.length')).toBe(steps + 1);
  }
  // Closing the sheet ("Bitti") closes what the editor opened.
  await module.getByTestId('storage-done').click();
  await expect(module).toBeHidden();
  await expect.poll(() => openItemIds(page)).toEqual([]);
});

const blocksOf = (page: Page) => store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)");
const exposedOf = (page: Page, id: string) => viewStore<{ groups: Record<string, boolean>; exposedBay: number | null } | null>(page, 'return v.getState().open[arg] ?? null', id);

test('09m2 "Tümü": Raf on zone b1z1 changes all four bölüm in one undo step; a strip chip scopes to one bölüm; the elevation stays pinned', async ({ page }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name === 'mobile';
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const items = await createWardrobe(page);
  const mains = items.filter((i) => i.type === 'STORAGE');
  expect(mains.length).toBe(4);
  await store(page, 's.getState().select(arg)', items[0]!.id);
  await page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Ayarla' }).click();
  const sheet = page.getByTestId('storage-sheet');
  await sheet.getByTestId('storage-strip-all').click();
  await expect(sheet.getByTestId('storage-run')).toHaveAttribute('data-scope', 'all');
  await expect(sheet.getByTestId('storage-scope-hint')).toHaveText('Tüm bölümlere uygulanır');
  const kinds = async () => (await storageItems(page)).filter((i) => i.type === 'STORAGE').map((i) => (i.interior as { bays: { zones: { kind: string }[] }[] }).bays[0]!.zones[0]!.kind);
  expect(new Set(await kinds())).toEqual(new Set(['DRAWERS']));
  const past = await store<number>(page, 'return s.getState().past.length');
  await sheet.getByTestId('storage-zone-b1z1').click();
  await sheet.getByTestId('storage-kind').getByRole('radio', { name: 'Raf' }).click();
  await expect.poll(async () => (await kinds()).join()).toBe('SHELVES,SHELVES,SHELVES,SHELVES');
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(past + 1);
  // The elevation stays in view (pinned) while the toolbar is used; on a phone it is at most 40 % of the screen.
  const elevation = sheet.getByTestId('storage-elevation');
  await expect(elevation).toBeInViewport();
  if (phone) expect((await elevation.boundingBox())!.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.4 + 2);
  // Pinned on a phone only: scrolling the toolbar into reach never takes the picture away.
  await sheet.getByTestId('storage-add-zone').scrollIntoViewIfNeeded();
  if (phone) await expect(elevation).toBeInViewport();
  // One bölüm: only it changes.
  await sheet.getByTestId(`storage-strip-${mains[1]!.id}`).click();
  await expect(sheet.getByTestId('storage-scope-hint')).toHaveText('Sadece 2. bölüm');
  await sheet.getByTestId('storage-zone-b1z1').click();
  await sheet.getByTestId('storage-kind').getByRole('radio', { name: 'Çekmece' }).click();
  await expect.poll(async () => (await kinds()).join()).toBe('SHELVES,DRAWERS,SHELVES,SHELVES');
  // The tabs: Görünüm and Ölçüler hold the run-level controls (no glass colour without a glass front).
  await sheet.getByTestId('storage-strip-all').click();
  await sheet.getByTestId('storage-tab-look').click();
  await expect(sheet.getByTestId('storage-glass')).toHaveCount(0);
  await sheet.getByTestId('storage-tab-size').click();
  await expect(sheet.getByTestId('storage-height')).toBeVisible();
  await sheet.getByTestId('storage-done').click();
  await expect(sheet).toBeHidden();
});

test('09m3/09m4: the new names (Yatay böl, Dikey böl, Kapaksız, Çerçeveli), front-style pictures, and a layout that needs "Üst dolap" at Tavana kadar', async ({ page }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name === 'mobile';
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet0 = await startStorage(page, 'wardrobe', 1, { height: null });
  await sheet0.getByTestId('storage-create').click();
  await expect(sheet0.getByTestId('storage-run')).toBeVisible();
  const sheet = page.getByTestId('storage-sheet');
  // Pictures: every front-style chip carries a drawing and the renamed chip reads "Çerçeveli".
  await sheet.getByTestId('storage-tab-look').click();
  const styles = sheet.getByTestId('storage-front-style');
  await expect(styles.getByRole('radio', { name: 'Çerçeveli' })).toBeVisible();
  await expect(styles.locator('svg')).toHaveCount(await styles.getByRole('radio').count());
  // The zone toolbar and "Daha fazla" use the new words.
  await sheet.getByTestId('storage-tab-interior').click();
  await sheet.getByTestId('storage-zone-b1z2').click();
  const panel = sheet.getByTestId('storage-zone-panel');
  await expect(panel.getByRole('button', { name: 'Yatay böl' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Dikey böl' })).toBeVisible();
  await panel.getByTestId('storage-zone-more').getByRole('button').first().click();
  await expect(panel.getByTestId('storage-front').getByRole('radio', { name: 'Kapaksız' })).toBeVisible();
  // Tavana kadar: "Uzun askı" needs a top cupboard; the card is disabled and one tap adds it and applies the layout (one undo step).
  await sheet.getByTestId('storage-strip-all').click();
  await store(page, 's.getState().setStorageSelection(null)');
  const card = sheet.getByTestId('storage-editor-preset-longHang');
  if (phone) {
    // Phone, Tümü: the cards are a compact row pinned under the picture (no scrolling needed); a card that needs a top cupboard is itself the "Üst dolap ekle" button.
    const footerTop = (await sheet.getByTestId('storage-footer').boundingBox())!.y;
    const elevation = (await sheet.getByTestId('storage-elevation-frame').boundingBox())!;
    expect(elevation.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.4 + 2);
    for (const key of ['longHang', 'shelves']) {
      const box = (await sheet.getByTestId(`storage-editor-preset-${key}`).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(elevation.y + elevation.height - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(footerTop + 1);
    }
    await expect(sheet.getByTestId('storage-editor-preset-needs-longHang')).toHaveText('+ Üst dolap');
  } else {
    await card.scrollIntoViewIfNeeded();
    await expect(card).toHaveAttribute('aria-disabled', 'true');
    await expect(sheet.getByTestId('storage-editor-preset-needs-longHang')).toHaveText('Üst dolap gerekir');
  }
  const past = await store<number>(page, 'return s.getState().past.length');
  await (phone ? card : sheet.getByTestId('storage-editor-preset-addbox-longHang')).click();
  await expect.poll(async () => (await storageItems(page)).filter((i) => i.type === 'STORAGE').every((i) => Number(i.options.topBox) > 0)).toBe(true);
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(past + 1);
  for (const i of (await storageItems(page)).filter((i) => i.type === 'STORAGE')) {
    expect((i.interior as { bays: { zones: { kind: string }[] }[] }).bays.every((b) => b.zones.every((z) => z.kind === 'HANG'))).toBe(true);
  }
  expect(await blocksOf(page)).toEqual([]);
});

test('09m4 phone: the member toolbar does not cover the top buttons while the wardrobe editor is open; the floating estimate pill stays clear of them', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout');
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const [first] = await createWardrobe(page);
  await store(page, 's.getState().select(arg)', first!.id);
  await page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Ayarla' }).click();
  await expect(page.getByTestId('storage-sheet')).toBeVisible();
  await expect(page.getByTestId('kitchen-member-toolbar')).toHaveCount(0);
  // The estimate lives in the footer while the editor is open, not as the floating pill.
  await expect(page.getByTestId('running-total-storage')).toHaveCount(0);
  await expect(page.getByTestId('storage-footer').getByTestId('storage-estimate-line')).toContainText('Tahmini');
  await page.getByTestId('storage-done').click();
  await expect(page.getByTestId('storage-sheet')).toBeHidden();
  // The pill is short below 400 px and no top button of the shell is under it.
  await store(page, 's.getState().select(null)');
  const pill = page.getByTestId('running-total-storage');
  await expect(pill).toBeVisible();
  await expect(pill).toHaveText(/^~₺\d+–\d+ bin$/);
  const box = (await pill.boundingBox())!;
  const others = await page.locator('[data-testid="editor"] button:visible').evaluateAll((els) =>
    els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, id: e.getAttribute('data-testid') ?? e.getAttribute('aria-label') ?? '' }; }),
  );
  for (const o of others) {
    if (o.id === 'running-total-storage' || o.w === 0) continue;
    const overlap = box.x < o.x + o.w && o.x < box.x + box.width && box.y < o.y + o.h && o.y < box.y + box.height;
    expect(overlap, `pill overlaps ${o.id}`).toBe(false);
  }
});

test('sliding wardrobe: Sürgülü type on a wall, created closed, the button exposes one bay at a time and closes', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const items = await createWardrobe(page, 1, undefined, 'Sürgülü');
  expect(items.length).toBeGreaterThan(0);
  expect(items.every((i) => i.type === 'STORAGE_SLIDING')).toBe(true);
  expect(await blocksOf(page)).toEqual([]);
  const first = items[0]!;
  await store(page, 's.getState().select(arg)', first.id);
  const button = toolbarOpen(page);
  await button.click();
  await expect.poll(async () => (await exposedOf(page, first.id))?.exposedBay ?? null).not.toBeNull();
  // A second press exposes the next bay (when there is one) and the last press closes the item.
  for (let k = 0; k < 6 && (await openItemIds(page)).length; k++) await button.click();
  await expect.poll(() => openItemIds(page)).toEqual([]);
});

test('L wardrobe: two adjacent walls give a corner module at the run start, closed, without blocks; its two leaves open from the toolbar', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId } = await setup(page, { width: 4, depth: 3.2 });
  await openEditor(page, designId);
  const items = await createWardrobe(page, [1, 4]);
  const corners = items.filter((i) => i.type === 'STORAGE_CORNER');
  expect(corners).toHaveLength(1);
  expect(new Set(items.map((i) => i.runId)).size).toBe(2);
  expect(await openItemIds(page)).toEqual([]);
  await expect.poll(() => blocksOf(page)).toEqual([]);
  const corner = corners[0]!.id;
  await store(page, 's.getState().select(arg)', corner);
  await toolbarOpen(page).click();
  await expect.poll(() => openItemIds(page)).toEqual([corner]);
  const groups = await viewStore<string[]>(page, 'return Object.entries(v.getState().open[arg]?.groups ?? {}).filter(([, on]) => on).map(([k]) => k).sort()', corner);
  expect(groups).toEqual(expect.arrayContaining(['door-b1-1', 'door-b2-1']));
  await toolbarOpen(page).click();
  await expect.poll(() => openItemIds(page)).toEqual([]);
});

test('"Tavana kadar" and the top box: a 2 m hinged wardrobe offers a 40 cm top box; the ceiling chip fits to the room height', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page, { ceilingHeight: 2.6 });
  await openEditor(page, designId);
  const sheet = await startStorage(page, 'wardrobe', 1, { height: '200 cm' });
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  expect((await storageItems(page)).every((i) => i.height === 2)).toBe(true);
  // Top box: offered on a 2.0 m wardrobe (09i review: the 40 cm box was wrongly refused there); 09m2: on the Ölçüler tab, under "Daha fazla seçenek".
  await sheet.getByTestId('storage-tab-size').click();
  await sheet.getByTestId('storage-size-more').getByRole('button', { name: 'Daha fazla seçenek' }).click();
  const topBox = sheet.getByRole('radio', { name: '40 cm', exact: true }).last();
  await topBox.scrollIntoViewIfNeeded();
  await topBox.click();
  await expect.poll(async () => (await storageItems(page)).map((i) => i.options.topBox)).toEqual([400, 400, 400, 400]);
  expect(await blocksOf(page)).toEqual([]);
  expect(await store<string>(page, 'return s.getState().validation.issues.filter((i) => /^STORAGE_|RUN_/.test(i.code) && i.severity === "BLOCK").map((i) => i.code).join()')).toBe('');
  // "Tavana kadar" in the run sheet: every module is as tall as the room (2.6 m).
  const ceiling = sheet.getByTestId('storage-height').getByRole('radio', { name: 'Tavana kadar' });
  await ceiling.scrollIntoViewIfNeeded();
  await ceiling.click();
  await expect.poll(async () => (await storageItems(page)).map((i) => i.height)).toEqual([2.59, 2.59, 2.59, 2.59]); // the ceiling less the 4 mm gap, on the 1 cm step
  expect(await blocksOf(page)).toEqual([]);
});

for (const ceilingHeight of [2.4, 2.6]) {
  test(`bookcase, TV unit and vestiyer on a ${ceilingHeight} m ceiling: created without blockers, tall ones fit to the ceiling`, async ({ page }) => {
    test.setTimeout(180_000);
    const { designId } = await setup(page, { ceilingHeight });
    await openEditor(page, designId);
    const cards = [
      { card: 'bookcase', wall: 1, ceiling: true },
      { card: 'tv', wall: 2, ceiling: false },
      { card: 'vestiyer', wall: 3, ceiling: true },
    ] as const;
    for (const { card, wall, ceiling } of cards) {
      const sheet = await startStorage(page, card, wall, { height: ceiling ? 'Tavana kadar' : null });
      await sheet.getByTestId('storage-create').click();
      await expect(sheet.getByTestId('storage-run')).toBeVisible();
      await closeSheet(page);
    }
    const items = await storageItems(page);
    const runs = new Set(items.map((i) => i.runId));
    expect(runs.size).toBe(3);
    expect(await blocksOf(page)).toEqual([]);
    const heights = Object.fromEntries([...runs].map((r) => [r, Math.max(...items.filter((i) => i.runId === r).map((i) => i.height))]));
    // Fit to ceiling is the ceiling less a 4 mm gap, on the template's 1 cm step.
    const tall = Object.values(heights).filter((h) => h > ceilingHeight - 0.015);
    expect(tall).toHaveLength(2); // bookcase and vestiyer reach the ceiling; the TV unit stays low
    expect(Math.max(...Object.values(heights))).toBeLessThan(ceilingHeight);
  });
}

const transitionFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __storagePerf?: { transitions: { count: number } } }).__storagePerf?.transitions.count ?? 0);
const near = (a: { x: number; y: number } | null, b: { x: number; y: number } | null) => !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < 0.5;

test('reduced motion: an open or close is reached at once (no animated frames); without it the transition runs for several frames', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId, '?perf=1');
  const [first] = await createWardrobe(page);
  await expect.poll(() => viewOffset(page)).toBe(0);
  const toggle = () => viewStore(page, 'v.getState().toggleItem(arg)', first!.id);
  // Normal motion: a 350 ms swing is drawn over several frames and ends at a different place than it started.
  const closedAt = await leafPoint(page, first!.id);
  let before = await transitionFrames(page);
  await toggle();
  await page.waitForTimeout(1500);
  const animated = (await transitionFrames(page)) - before;
  expect(animated).toBeGreaterThanOrEqual(2);
  expect(near(closedAt, await leafPoint(page, first!.id))).toBe(false);
  await toggle();
  await page.waitForTimeout(1500);
  // Reduced motion: no duration, so no animated frames are sampled, and the leaf has not moved from where it ends.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  before = await transitionFrames(page);
  await toggle();
  await page.waitForTimeout(300);
  const instantOpen = await leafPoint(page, first!.id);
  await page.waitForTimeout(1200);
  expect(near(instantOpen, await leafPoint(page, first!.id)), 'open at once').toBe(true);
  await toggle();
  await page.waitForTimeout(300);
  const instantClosed = await leafPoint(page, first!.id);
  await page.waitForTimeout(1200);
  expect(near(instantClosed, await leafPoint(page, first!.id)), 'closed at once').toBe(true);
  expect((await transitionFrames(page)) - before).toBeLessThanOrEqual(2);
  expect(await openItemIds(page)).toEqual([]);
});

test('open items are capped (phone 2, desktop 6): opening one more closes the oldest', async ({ page }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name === 'mobile';
  const { designId } = await setup(page, { width: 6 });
  await openEditor(page, designId);
  await createWardrobe(page, 1);
  const ids = (await storageItems(page)).map((i) => i.id);
  expect(ids.length).toBeGreaterThanOrEqual(5);
  for (const id of ids.slice(0, 3)) await viewStore(page, 'v.getState().toggleItem(arg)', id);
  const cap = phone ? 2 : 6;
  await expect.poll(() => openItemIds(page)).toEqual(ids.slice(0, 3).slice(-cap));
  if (!phone) {
    for (const id of ids.slice(3, 6)) await viewStore(page, 'v.getState().toggleItem(arg)', id);
    await expect.poll(async () => (await openItemIds(page)).length).toBe(Math.min(6, ids.length));
  }
  // "Hepsini kapat" is not needed to recover: toggling an open item closes it.
  await viewStore(page, 'v.getState().closeAll()');
  await expect.poll(() => openItemIds(page)).toEqual([]);
});

test('save and reload: the storage run is back, closed and editable; opening it never dirties the design; the estimate stays on screen and off the wire', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const items = await createWardrobe(page);
  const first = items[0]!;
  const shape = (list: typeof items) => list.map((i) => [i.id, i.width, i.height, i.depth, i.options, i.interior]);
  const before = shape(items);
  // Ctrl+S: the write declares custom-furniture-v3 and carries no estimate.
  const requested = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`));
  const answered = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`));
  await page.keyboard.press('Control+s');
  const request = await requested;
  expect(request.headers()['x-scene-capabilities'] ?? '').toContain('custom-furniture-v3');
  expect(request.postData() ?? '').not.toMatch(/estimate|cardVersion|rateCard|referencePrice/i);
  const response = await answered;
  expect(response.ok()).toBeTruthy();
  expect(await response.text()).not.toMatch(/estimate|cardVersion|rateCard|referencePrice/i);
  await expect.poll(() => store<boolean>(page, 'return s.getState().dirty')).toBe(false);
  // Opening and closing is view state: not dirty, nothing added to undo.
  await store(page, 's.getState().select(arg)', first.id);
  await toolbarOpen(page).click();
  await expect.poll(() => openItemIds(page)).toEqual([first.id]);
  expect(await store<boolean>(page, 'return s.getState().dirty')).toBe(false);
  // Reload: same items, nothing open, and the editor is not read-only (the member toolbar offers editing).
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
  await expect.poll(async () => shape(await storageItems(page)), { timeout: 20_000 }).toEqual(before); // the server stores keys sorted
  expect(await openItemIds(page)).toEqual([]);
  await store(page, 's.getState().select(arg)', first.id);
  await expect(page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Ayarla' })).toBeVisible();
  await expect(toolbarOpen(page)).toHaveAttribute('aria-pressed', 'false');
  // The estimate: chip "+ Dolap ~₺…" and, in the cost sheet, "Dolap (tahmini)" with the disclaimer.
  await store(page, 's.getState().select(null)');
  await expect(page.getByTestId('running-total-storage')).toContainText('Dolap');
  await page.getByRole('button', { name: /^Özet/ }).click();
  const group = page.getByTestId('cost-estimate-storage');
  await group.scrollIntoViewIfNeeded();
  await expect(group).toContainText('Dolap (tahmini)');
  await expect(group.getByTestId('cost-estimate-disclaimer')).toContainText('bağlayıcı değildir');
  await expect(group.getByTestId('cost-estimate-range')).toContainText('₺');
});

test('with storage off the Özel tasarım entry opens the kitchen sheet and offers no storage cards', async ({ page }) => {
  test.setTimeout(100_000);
  const { designId } = await setup(page);
  await page.route(`**/api/v1/designs/${designId}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { features?: Record<string, boolean> };
    await route.fulfill({ response, json: { ...body, features: { ...body.features, customStorage: false } } });
  });
  await openEditor(page, designId);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Özel tasarım', exact: true }).click();
  // The kitchen sheet opens as before (not the hub): no storage cards.
  await expect(page.getByTestId('kitchen-sheet')).toBeVisible();
  await expect(page.getByTestId('custom-design-hub')).toHaveCount(0);
  await expect(page.getByTestId('hub-card-wardrobe')).toHaveCount(0);
});

test('kitchen smoke through the hub: the Mutfak card opens the kitchen sheet, an L is created and saved, unchanged by storage', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId } = await setup(page, { width: 4, depth: 3.2 });
  await openEditor(page, designId);
  const hub = await openHub(page);
  await hub.getByTestId('hub-card-kitchen').click();
  const sheet = page.getByTestId('kitchen-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: /^Duvar 1,/ }).click();
  await sheet.getByRole('button', { name: /^Duvar 4,/ }).click();
  await expect(sheet.getByTestId('kitchen-shape')).toHaveText('L mutfak');
  await sheet.getByRole('button', { name: 'Devam' }).click();
  await sheet.getByTestId('kitchen-create').click();
  await expect(sheet.getByTestId('kitchen-done')).toBeVisible();
  expect(await storageItems(page)).toEqual([]);
  expect(await blocksOf(page)).toEqual([]);
  expect(await store<number>(page, "return s.getState().scene.kitchenRuns.length")).toBe(4);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  const requested = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`));
  await page.keyboard.press('Control+s');
  const caps = (await requested).headers()['x-scene-capabilities'] ?? '';
  expect(caps).toContain('custom-furniture-v1');
  expect(caps).toContain('custom-furniture-v2');
});

test('test feedback 1: opening "Daha fazla seçenek" of Görünüm shows its content above the footer (never an empty-looking expander)', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet0 = await startStorage(page, 'wardrobe', 1, { height: null });
  await sheet0.getByTestId('storage-create').click();
  const sheet = page.getByTestId('storage-sheet');
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  await sheet.getByTestId('storage-tab-look').click();
  await sheet.getByTestId('storage-look-more').getByRole('button').first().click();
  const decor = sheet.getByTestId('storage-decor');
  await expect(decor).toBeVisible();
  // The toggle lies fully above the sticky footer, not under it.
  await expect.poll(async () => {
    const d = (await decor.boundingBox())!;
    const f = (await sheet.getByTestId('storage-footer').boundingBox())!;
    return d.y + d.height <= f.y + 1;
  }).toBe(true);
});

test('test feedback 1: the bookcase shows its books from the first render, on creation and after a reload', async ({ page }) => {
  test.setTimeout(120_000);
  const fillMeshes = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const { scene } = _roots.get(document.querySelector('canvas')).store.getState();
      let shown = 0;
      scene.traverse((o: { name?: string; count?: number }) => {
        if (o.name?.startsWith('storage-fill-')) shown += o.count ?? 0;
      });
      return shown;
    });
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet0 = await startStorage(page, 'bookcase', 1);
  await sheet0.getByTestId('storage-create').click();
  await expect(page.getByTestId('storage-sheet').getByTestId('storage-run')).toBeVisible();
  await expect.poll(fillMeshes).toBeGreaterThan(0);
  // Save, reload: the books are there again without touching anything.
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`));
  await page.keyboard.press('Control+s');
  expect((await saved).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
  await expect.poll(fillMeshes).toBeGreaterThan(0);
});

test('test feedback 1: the editor and a picker frame the whole wardrobe from the front inside the part of the canvas the sheets leave free', async ({ page }, info) => {
  test.setTimeout(150_000);
  const phone = info.project.name === 'mobile';
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet0 = await startStorage(page, 'wardrobe', 1, { height: null });
  await sheet0.getByTestId('storage-create').click();
  const sheet = page.getByTestId('storage-sheet');
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  /** The wardrobe's front corners on the screen (CSS px) and the canvas rect. */
  const projected = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const canvas = document.querySelector('canvas')!;
      const { camera } = _roots.get(canvas).store.getState();
      const rect = canvas.getBoundingClientRect();
      const V = camera.position.constructor;
      const items = useEditorStore.getState().scene.items.filter((i: { runId?: string }) => i.runId);
      const pts: { x: number; y: number }[] = [];
      for (const i of items)
        for (const lx of [-i.config.width / 2, i.config.width / 2])
          for (const y of [0, i.config.height]) {
            const v = new V(i.position.x + lx * Math.cos(i.rotationY) + (i.config.depth / 2) * Math.sin(i.rotationY), y, i.position.z - lx * Math.sin(i.rotationY) + (i.config.depth / 2) * Math.cos(i.rotationY)).project(camera);
            pts.push({ x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height });
          }
      return { x0: Math.min(...pts.map((p) => p.x)), x1: Math.max(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)), y1: Math.max(...pts.map((p) => p.y)) };
    });
  const inside = async (coverLeft: number | null, coverTop: number | null) => {
    await expect
      .poll(async () => {
        const b = await projected();
        const vp = page.viewportSize()!;
        const right = coverLeft ?? vp.width;
        const bottom = coverTop ?? vp.height;
        return b.x0 >= 0 && b.x1 <= right && b.y0 >= 0 && b.y1 <= bottom;
      }, { timeout: 8_000 })
      .toBe(true);
  };
  if (!phone) {
    // Desktop: the editor is a card on the right; the whole wardrobe lies to its left, on the Görünüm tab too.
    const left = (await sheet.boundingBox())!.x;
    await inside(left, null);
    await sheet.getByTestId('storage-tab-look').click();
    await sheet.getByTestId('storage-look-rows').getByRole('button').first().click();
    await expect(page.getByTestId('kitchen-picker-sheet')).toBeVisible();
    await inside((await page.getByTestId('kitchen-picker-sheet').boundingBox())!.x, null);
  } else {
    // Phone: the editor sheet is full height; a picker steps it down and the wardrobe is whole above the picker.
    await sheet.getByTestId('storage-tab-look').click();
    await sheet.getByTestId('storage-look-rows').getByRole('button').first().click();
    const picker = page.getByTestId('kitchen-picker-sheet');
    await expect(picker).toBeVisible();
    await inside(null, (await picker.boundingBox())!.y);
  }
});

/**
 * 09w / 09m: where a run stands along wall 1 (the room's first edge), in metres from its start, measured three ways: the ghost the creation
 * flow draws, the built meshes in the 3D scene, and the scene items (their positions and widths). `side` is the signed distance of the run's
 * centre from the wall's centre, positive to the right of someone inside the room facing the wall (the "Sağ" side).
 */
async function wallExtents(page: Page, source: 'ghost' | 'meshes' | 'items') {
  return page.evaluate(
    async ({ source }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const st = useEditorStore.getState();
      const poly = st.room.floorPolygon as [number, number][];
      const [a, b] = [poly[0]!, poly[1]!];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const dir: [number, number] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
      let n: [number, number] = [-dir[1], dir[0]];
      if ((cx - mid[0]) * n[0] + (cz - mid[1]) * n[1] < 0) n = [-n[0], -n[1]];
      const right: [number, number] = [n[1], -n[0]];
      const along = (x: number, z: number) => (x - a[0]) * dir[0] + (z - a[1]) * dir[1];
      const us: number[] = [];
      if (source === 'items') {
        for (const i of st.scene.items.filter((i: { runId?: string }) => i.runId !== undefined)) {
          const w = i.config.width / 2;
          const c = along(i.position.x, i.position.z);
          // The module's own x axis runs along the wall.
          const ax = Math.cos(i.rotationY), az = -Math.sin(i.rotationY);
          const half = Math.abs(ax * dir[0] + az * dir[1]) * w;
          us.push(c - half, c + half);
        }
      } else {
        const scene = _roots.get(document.querySelector('canvas'))?.store.getState().scene;
        const roots: { updateMatrixWorld: (f: boolean) => void; traverse: (fn: (o: any) => void) => void }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any -- three.js objects inside page.evaluate
        if (source === 'ghost') {
          const g = scene.getObjectByName('kitchen-ghost');
          if (g) roots.push(g);
        } else scene.traverse((o: { name: string }) => { if (o.name === 'storage-item') roots.push(o as never); });
        for (const r of roots) {
          r.updateMatrixWorld(true);
          r.traverse((o: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any -- three.js objects inside page.evaluate
            // The interior fill is instanced (its geometry is a unit box): not a measure of the run.
            if (!o.isMesh || o.isInstancedMesh || o.userData?.pickBox || !o.geometry || o.name === 'touch-hit-box') return;
            o.geometry.computeBoundingBox();
            const bb = o.geometry.boundingBox;
            for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
              const p = o.localToWorld(new o.position.constructor(x, y, z));
              us.push(along(p.x, p.z));
            }
          });
        }
      }
      if (!us.length) return null;
      const u0 = Math.min(...us), u1 = Math.max(...us);
      const side = (u0 + u1) / 2 - len / 2;
      // Which way "along" runs against the viewer's right: +1 when the wall's own direction is the viewer's right.
      const sign = dir[0] * right[0] + dir[1] * right[1];
      return { u0, u1, wall: len, side: side * sign };
    },
    { source },
  );
}

test('09m bölüm count: the choices are only buildable counts, the default is selected, a chosen count builds equal narrower bölüm of the same width in one undo step', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet = await startStorage(page, 'wardrobe', 1, { width: 'default', setup: async (s) => {
    const count = s.getByTestId('storage-count');
    await expect(count.getByRole('radio')).toHaveText(['2 bölüm · 120 cm', '3 bölüm · 80 cm', '4 bölüm · 60 cm', '5 bölüm · 48 cm', '6 bölüm · 40 cm']);
    await expect(count.getByRole('radio', { name: '2 bölüm · 120 cm' })).toBeChecked();
    await count.getByRole('radio', { name: '3 bölüm · 80 cm' }).click();
    await expect(count.getByRole('radio', { name: '3 bölüm · 80 cm' })).toBeChecked();
    await expect(s.getByTestId('storage-fit')).toHaveText('2,40 m genişliğe 3 bölüm');
    // 44 px targets, nothing past the sheet edge.
    for (const radio of await count.getByRole('radio').all()) expect((await radio.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    // The ghost already shows the choice: the same 240 cm.
    const ghost = (await wallExtents(page, 'ghost'))!;
    expect(ghost.u1 - ghost.u0).toBeGreaterThan(2.35);
    expect(ghost.u1 - ghost.u0).toBeLessThan(2.5);
  } });
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  const items = (await storageItems(page)).filter((i) => i.type === 'STORAGE');
  expect(items.map((i) => Math.round(i.width * 100))).toEqual([80, 80, 80]);
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(1);
  await store(page, 's.getState().undo()');
  expect(await storageItems(page)).toEqual([]);
});

test('09w ghost = 3D = built run (width and place), and Sol / Sağ are as seen from inside the room', async ({ page }) => {
  test.setTimeout(180_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  for (const [align, sign] of [['Sol', -1], ['Sağ', 1], ['Orta', 0]] as const) {
    const sheet = await startStorage(page, 'wardrobe', 1, { width: 180, setup: (s) => s.getByTestId('storage-align').getByRole('radio', { name: align }).click() });
    const ghost = (await wallExtents(page, 'ghost'))!;
    await sheet.getByTestId('storage-create').click();
    await expect(sheet.getByTestId('storage-run')).toBeVisible();
    // Let the built meshes mount.
    await expect.poll(async () => (await wallExtents(page, 'meshes')) !== null).toBe(true);
    const items = (await wallExtents(page, 'items'))!;
    const meshes = (await wallExtents(page, 'meshes'))!;
    expect(items.u1 - items.u0).toBeCloseTo(1.8, 2);
    // The ghost and the meshes carry plinth and handles; the along-wall ends agree within 4 cm.
    for (const other of [ghost, meshes]) {
      expect(other.u0).toBeGreaterThan(items.u0 - 0.04);
      expect(other.u0).toBeLessThan(items.u0 + 0.04);
      expect(other.u1).toBeGreaterThan(items.u1 - 0.04);
      expect(other.u1).toBeLessThan(items.u1 + 0.04);
    }
    // 4.0 m wall, 1.8 m run: 1.1 m off the centre to the chosen side, none for Orta.
    if (sign === 0) expect(Math.abs(items.side)).toBeLessThan(0.02);
    else expect(items.side * sign).toBeGreaterThan(1.05);
    await store(page, 's.getState().undo()');
    await closeSheet(page);
  }
});

test('09w L / U: two walls fill and step 2 says why there is no width choice', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet = await startStorage(page, 'wardrobe', [1, 2], { width: 'default' });
  await sheet.getByTestId('storage-stepper').getByRole('button', { name: 'Tür ve ölçü adımına dön' }).click();
  await expect(sheet.getByTestId('storage-width-multi')).toContainText('Köşeli yerleşimde seçtiğin duvarların tamamı kullanılır');
  await expect(sheet.getByTestId('storage-width-stepper')).toHaveCount(0);
  await expect(sheet.getByTestId('storage-count')).toHaveCount(0);
});

test('09w / 09m phone 390x844: step 2 (width, side, bölüm count) fits above the sticky footer and every target is 44 px', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout');
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const hub = await openHub(page);
  await hub.getByTestId('hub-card-wardrobe').click();
  const sheet = page.getByTestId('storage-sheet');
  await sheet.getByRole('button', { name: /^Duvar 1 ·/ }).click();
  await sheet.getByTestId('storage-next').click();
  await expect(sheet.getByTestId('storage-flow')).toHaveAttribute('data-step', '2');
  await expect(sheet.getByTestId('storage-count')).toBeVisible();
  const footer = (await sheet.getByTestId('storage-footer').boundingBox())!;
  const targets = sheet.locator('[data-testid="storage-flow"] button:visible, [data-testid="storage-flow"] [role="radio"]:visible');
  for (const el of await targets.all()) {
    const box = (await el.boundingBox())!;
    const label = (await el.getAttribute('data-testid')) ?? (await el.textContent());
    expect(box.height, label ?? '').toBeGreaterThanOrEqual(43.5);
    expect(box.x, label ?? '').toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, label ?? '').toBeLessThanOrEqual(390.5);
  }
  // The scrolling area ends above the sticky footer: its last control can be scrolled fully above it.
  const last = sheet.getByTestId('storage-fit');
  await last.scrollIntoViewIfNeeded();
  const fit = (await last.boundingBox())!;
  expect(fit.y + fit.height).toBeLessThanOrEqual(footer.y + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '../../docs/tasks/catalog/CV3-09m-after/count-mobile-step2.png' });
});

test('09r-1 owner re-check: Görünüm of the 2nd bölüm changes only that bölüm (config and rendered materials); "Dolabın görünümüne dön" restores it; night dims the white front', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const sheet0 = await startStorage(page, 'wardrobe', 1, { height: null, width: 'default' });
  await sheet0.getByTestId('storage-create').click();
  const sheet = page.getByTestId('storage-sheet');
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  const ids = (await storageItems(page)).filter((i) => i.type === 'STORAGE').map((i) => i.id);
  expect(ids.length).toBe(2);
  const looks = () =>
    store<string[]>(page, 'return arg.map((id) => { const c = s.getState().scene.items.find((i) => i.id === id).config; return [c.frontFinish, c.handle, c.carcass, c.options.frontStyle, c.options.metal].join(); })', ids);
  /** Colour and environment strength of the front, carcass and handle meshes of each bölüm as drawn. */
  const drawn = () =>
    page.evaluate(async (ids) => {
      const r = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ r.find((n) => n.includes('/@react-three_fiber.js'))!);
      const { scene } = _roots.get(document.querySelector('canvas')).store.getState();
      return ids.map((id) => {
        const out: Record<string, string> = {};
        scene.getObjectByName(`placed-item-${id}`)?.traverse((o: { isMesh?: boolean; name: string; material?: { color?: { getHexString(): string }; envMapIntensity?: number } }) => {
          if (o.isMesh && ['cabinet-front', 'cabinet-carcass', 'cabinet-handle'].includes(o.name) && o.material?.color) out[o.name] = `${o.material.color.getHexString()}@${(o.material.envMapIntensity ?? 0).toFixed(3)}`;
        });
        return out;
      });
    }, ids);
  const lookBefore = await looks();
  const drawnBefore = await drawn();
  expect(lookBefore[0]).toBe(lookBefore[1]);
  await sheet.getByTestId(`storage-strip-${ids[1]}`).click();
  await sheet.getByTestId('storage-tab-look').click();
  await expect(sheet.getByTestId('storage-look-scope')).toHaveText('Sadece 2. bölüm değişir');
  const grid = page.getByTestId('kitchen-picker-grid');
  for (const kind of ['frontFinish', 'handle', 'carcass']) {
    await sheet.getByTestId(`picker-row-${kind}`).click();
    await grid.locator('[data-card][aria-checked="false"]').nth(1).click();
    await expect(grid).toBeVisible();
    await page.getByTestId('kitchen-picker-done').click();
  }
  for (const row of ['storage-front-style', 'storage-metal']) await sheet.getByTestId(row).locator('[role=radio][aria-checked="false"]').first().click();
  // Only the 2nd bölüm: its five look values and its drawn front, carcass and handle change; the 1st stays as it was.
  await expect.poll(async () => (await looks())[0]).toBe(lookBefore[0]);
  const lookAfter = await looks();
  lookAfter[1]!.split(',').forEach((v, i) => expect(v).not.toBe(lookBefore[1]!.split(',')[i]));
  await expect.poll(async () => (await drawn())[1]!['cabinet-front']).not.toBe(drawnBefore[1]!['cabinet-front']);
  const drawnAfter = await drawn();
  expect(drawnAfter[0]).toEqual(drawnBefore[0]);
  for (const mesh of ['cabinet-carcass', 'cabinet-handle']) expect(drawnAfter[1]![mesh]).not.toBe(drawnBefore[1]![mesh]);
  // "Dolabın görünümüne dön" brings the bölüm back to the run's look, config and drawing.
  await sheet.getByTestId('storage-look-reset').click();
  await expect.poll(looks).toEqual(lookBefore);
  await expect.poll(drawn).toEqual(drawnBefore);
  await expect(sheet.getByTestId('storage-look-reset')).toHaveCount(0);
  // 07bd3d36: at night the white matte front takes far less of the room environment than by day (no glow).
  const day = Number(drawnBefore[0]!['cabinet-front']!.split('@')[1]);
  await store(page, 'const st = s.getState(); s.setState({ scene: { ...st.scene, lighting: { ...st.scene.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 1, mode: "MOON" } } } })');
  await expect.poll(async () => Number((await drawn())[0]!['cabinet-front']!.split('@')[1])).toBeLessThan(day * 0.25);
});
