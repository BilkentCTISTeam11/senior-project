import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { alert, cameraAt, DOOR, drag, inPage, label, press, ready, screenOf, select, setup, still, WINDOW, type Opening } from './openingWorld';

/**
 * GENEL-11: a saved door/window is moved by dragging it on its wall (mouse on the desktop project, one CDP finger on the phone
 * project) or with the fields of its card. The pointer events are real; the store is only read. `ACIKLIK_SHOTS=<path prefix>`
 * saves screenshots.
 */
test.beforeEach(keepModuleEntries);
test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 });
});
test.setTimeout(120_000);

const shot = async (page: Page, name: string) => {
  if (process.env.ACIKLIK_SHOTS) await page.screenshot({ path: `${process.env.ACIKLIK_SHOTS}-${page.viewportSize()!.width}-${name}.png` });
};
const OVERLAP = 'Bu konum aynı duvardaki başka bir açıklıkla çakışıyor.';

test('a saved window is dragged along its wall and up; the new place is there after a reload', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  // Not selected: the same movement turns the camera and moves nothing.
  const camera = await cameraAt(page);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.7));
  await still(page);
  expect(await cameraAt(page)).not.toBe(camera);
  expect(await saved()).toEqual(before);

  // Selecting it with a tap moves nothing either.
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  expect(await saved()).toEqual(before);
  await shot(page, 'selected');
  const held = await cameraAt(page);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.7), () => shot(page, 'dragging'));
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(1.2);
  expect(await cameraAt(page)).toBe(held);
  const after = await saved();
  expect(after[0]!.offset).toBeCloseTo(1.3, 1);
  expect(after[0]!.sillHeight).toBeCloseTo(1.2, 1);
  // Only the place changed: the id, the size, the door and everything else are the same.
  expect(after).toEqual([{ ...before[0], offset: after[0]!.offset, sillHeight: after[0]!.sillHeight }, before[1]]);
  await expect(label(page)).toHaveText(/Pencere 1/);
  await shot(page, 'moved');

  await page.reload();
  await ready(page);
  expect(await saved()).toEqual(after);
  expect(await inPage<Opening[]>(page, 'return store.getState().room.openings;')).toMatchObject(after);
  // The product, colour and size stay with it, so the next drag starts from here.
  await select(page, isMobile, after[0]!.offset + 0.6, after[0]!.sillHeight + 0.5, /Pencere 1/);
});

test('dropped on another opening it goes back and says why', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 3.2, 1.4));
  await expect(alert(page, OVERLAP)).toBeVisible();
  await shot(page, 'refused');
  expect(await saved()).toEqual(before);
  expect((await inPage<Opening[]>(page, 'return store.getState().room.openings;'))[0]!.offset).toBe(0.5);
});

test('the card: its numbers follow the drag, and a typed place is saved or refused there', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await page.getByRole('button', { name: 'Ayarlar', exact: true }).click();
  const card = page.getByTestId('opening-card').first();
  // The dev server runs in StrictMode, whose extra unmount lets go of the card the panel opened on: pick it, as a user can.
  await card.getByText('Pencere 1').click();
  await expect(card).toHaveAttribute('aria-current', 'true');
  const left = card.getByLabel('Soldan uzaklık (cm)');
  const sill = card.getByLabel('Yerden yükseklik (cm)');
  await expect(card).toBeVisible();
  await still(page);
  await shot(page, 'card');
  await expect(left).toHaveValue('50');
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.6, 1.4), async () => {
    await expect(left).toHaveValue(/^(9\d|10\d)$/);
    await expect(sill).toHaveValue('90');
    await shot(page, 'card-dragging');
  });
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(0.85);
  await expect(left).toHaveValue(String(Math.round((await saved())[0]!.offset * 100)));

  await left.fill('120');
  await sill.fill('110');
  await card.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(card.getByText('Ölçüler kaydedildi.')).toBeVisible();
  expect((await saved())[0]).toMatchObject({ offset: 1.2, sillHeight: 1.1, width: 1.2, height: 1 });
  await shot(page, 'card-saved');

  await left.fill('200');
  await card.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(card.getByRole('alert')).toHaveText(OVERLAP);
  await shot(page, 'card-refused');
  expect((await saved())[0]!.offset).toBe(1.2);
});

test('the first press in a card that is not picked yet reaches its button', async ({ page }) => {
  await setup(page, { openings: [WINDOW, DOOR] });
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const card = page.getByTestId('opening-card').nth(1);
  await card.getByRole('button', { name: 'Ürünle değiştir' }).click();
  await expect(card.getByRole('button', { name: 'Ürünle değiştir' })).toHaveAttribute('aria-expanded', 'true');
});

test('a room changed on another device: the drop goes back with the message, and works after that', async ({ page, isMobile }) => {
  const { saved, otherDevice } = await setup(page, { openings: [WINDOW] });
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await otherDevice({ ceilingHeight: 2.65 });
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.4));
  await expect(page.getByRole('alert').first()).toBeVisible();
  await shot(page, 'conflict');
  expect((await saved())[0]!.offset).toBe(0.5);
  await still(page);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.4));
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(1.2);
});

test('without a connection the drop goes back with a message, and nothing is sent when the network returns', async ({ page, isMobile, context }) => {
  const { saved } = await setup(page, { openings: [WINDOW] });
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  // The browser knows it is offline: React Query would hold a request back then, without an answer or a message.
  await context.setOffline(true);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.4));
  await expect(page.getByRole('alert').first()).toBeVisible();
  expect((await saved())[0]!.offset).toBe(0.5);
  await shot(page, 'offline');
  await expect.poll(async () => (await inPage<Opening[]>(page, 'return store.getState().room.openings;'))[0]!.offset).toBe(0.5);
  await context.setOffline(false);
  await page.waitForTimeout(1500);
  expect((await saved())[0]!.offset).toBe(0.5);
  await still(page);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.4));
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(1.2);
});

test('a door in an interior wall is dragged too', async ({ page, isMobile }) => {
  const { saved } = await setup(page, {
    structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.1, z: 1.2, width: 3, depth: 0.1, rotationY: 0 }],
    structureOpenings: [{ id: 'in', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.3, swing: 'NONE' }],
  });
  // The wall runs from x = 0.6 at z = 1.25 (the face the camera sees).
  await press(page, isMobile, await screenOf(page, 1.3, 1.2, 1.25));
  await expect(label(page)).toHaveText(/Kapı 1/);
  await still(page);
  await drag(page, isMobile, await screenOf(page, 1.3, 1.2, 1.25), await screenOf(page, 2.3, 1.2, 1.25), () => shot(page, 'interior'));
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(1.1);
  expect((await saved())[0]).toMatchObject({ sillHeight: 0, width: 0.8 });
});

test('in presentation mode the selected window stays where it is', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW] });
  const before = await saved();
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  expect(await inPage<boolean>(page, 'return store.getState().enterPresentation();')).toBe(true);
  await still(page);
  await drag(page, isMobile, await screenOf(page, 1.1, 1.4), await screenOf(page, 1.9, 1.4));
  await page.waitForTimeout(500);
  expect(await saved()).toEqual(before);
  expect((await inPage<Opening[]>(page, 'return store.getState().room.openings;'))[0]!.offset).toBe(0.5);
});

test('without the build flag of GENEL-14 a selected window has no edge handles', async ({ page, isMobile }) => {
  await setup(page, { openings: [WINDOW] });
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  expect(await inPage<number>(page, 'let n = 0; root.scene.traverse((o) => { if (o.name.startsWith("opening-handle")) n++; }); return n;')).toBe(0);
  await page.getByRole('button', { name: 'Ayarlar', exact: true }).click();
  await expect(page.getByTestId('opening-card')).toBeVisible();
  await expect(page.getByText('kenarındaki noktaları')).toHaveCount(0);
});
