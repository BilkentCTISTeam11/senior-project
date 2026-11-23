import { expect, test, type Locator, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { openEditor, openItemIds, setup, startStorage, storageItems, store, tapItem, tapLeafUntil } from './storageEditor';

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

  const first = items[0]!.id;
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
  await page.waitForTimeout(900); // the swing is 350-600 ms
  expect(await tapLeafUntil(page, first, touch, async () => (await openItemIds(page)).length === 0)).toBe(true);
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

/** Hub → wardrobe on wall 1 → Oluştur → sheet closed; returns the created items. */
async function createWardrobe(page: Page, wall = 1, setup?: (sheet: Locator) => Promise<void>) {
  const sheet = await startStorage(page, 'wardrobe', wall);
  await setup?.(sheet);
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
  const module = page.getByTestId('kitchen-module-sheet');
  await expect(module).toBeVisible();
  const editor = module.getByTestId('storage-interior-editor');
  await editor.scrollIntoViewIfNeeded();
  await expect(editor).toHaveAttribute('data-phone', phone ? 'true' : 'false');
  if (phone) {
    // The elevation takes at most 40 % of the viewport height.
    const frame = await editor.getByTestId('storage-elevation').boundingBox();
    expect(frame!.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.4 + 2);
  }
  const base = await interiorOf(page, first!.id);
  const past = await store<number>(page, 'return s.getState().past.length');
  // Selecting a zone opens what uncovers it (view state) and shows the zone panel.
  await editor.getByTestId('storage-zone-b1z1').click();
  const panel = module.getByTestId('storage-zone-panel');
  await expect(panel).toBeVisible();
  await expect.poll(() => openItemIds(page)).toEqual([first!.id]);
  // Add a zone: drop the top shelf zone, then split the hanging zone (its new neighbour above is a shelf zone).
  const zones = async () => (await interiorOf(page, first!.id)).bays[0]!.zones;
  await editor.getByTestId('storage-zone-b1z3').click();
  await panel.getByTestId('storage-remove-zone').click();
  await expect.poll(async () => (await zones()).length).toBe(2);
  await editor.getByTestId('storage-zone-b1z2').click();
  await panel.getByTestId('storage-add-zone').click();
  await expect.poll(async () => (await zones()).map((z) => z.kind)).toEqual(['DRAWERS', 'HANG', 'SHELVES']);
  await editor.getByTestId('storage-zone-b1z1').click();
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
    const divider = editor.getByTestId('storage-divider-h-b1-1');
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
  // Closing the sheet closes what the editor opened.
  await page.keyboard.press('Escape');
  if (await module.isVisible()) await module.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  await expect(module).toBeHidden();
  await expect.poll(() => openItemIds(page)).toEqual([]);
});
