import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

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

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
type Opening = { id: string; type: string; width: number; height: number; offset: number; sillHeight: number };
type Point = { x: number; y: number };

// The room is 4.2 m wide; the opening camera looks at wall 0, whose inner face is the plane z = 0 (x along the wall).
const WINDOW = { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1, sillHeight: 0.9, offset: 0.5 };
const DOOR = { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 3, swing: 'INWARD_LEFT' };

async function setup(page: Page, room: object) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Opening Move Test', email: `opening-move-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Opening move room', ceilingHeight: 2.7, width: 4.2, depth: 3.6 } });
  const { id: roomId } = (await created.json()) as { id: string };
  const write = async (data: object) => expect((await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data })).ok()).toBeTruthy();
  await write(room);
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Opening move design' } });
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  await page.goto(`/editor/${designId}`);
  await ready(page);
  const saved = async () => {
    const { document } = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
      document: { openings: Opening[]; structureOpenings?: Opening[] };
    };
    return [...document.openings, ...(document.structureOpenings ?? [])];
  };
  return { saved, otherDevice: write };
}

/** Runs `fn` with the editor store and the r3f root, as the other editor specs do. */
async function inPage<T>(page: Page, fn: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = _roots.get(document.querySelector('canvas'))?.store.getState();
      return new Function('store', 'root', 'arg', fn)(useEditorStore, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}
const cameraAt = (page: Page) => inPage<string>(page, 'return root.camera.position.toArray().map((n) => n.toFixed(3)).join(",");');

/** The editor is drawn and its camera stands still, so projected points stay valid. */
async function ready(page: Page) {
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root?.scene && store.getState().scene);').catch(() => false), { timeout: 40_000 }).toBe(true);
  await still(page);
}
async function still(page: Page) {
  let previous = '';
  let same = 0;
  await expect
    .poll(async () => {
      const now = await cameraAt(page);
      same = now === previous ? same + 1 : 0;
      previous = now;
      return same;
    }, { intervals: [200], timeout: 20_000 })
    .toBeGreaterThanOrEqual(3);
}

/** A point of the room on the screen. */
const screenOf = (page: Page, x: number, y: number, z = 0) =>
  inPage<Point>(
    page,
    `const r = root.gl.domElement.getBoundingClientRect();
     root.camera.updateMatrixWorld();
     const p = root.camera.position.clone().set(arg.x, arg.y, arg.z).project(root.camera);
     return { x: r.left + ((p.x + 1) * r.width) / 2, y: r.top + ((1 - p.y) * r.height) / 2 };`,
    { x, y, z },
  );

/** Presses at `from`, moves to `to` in steps, runs `held` with the pointer still down, and lets go. */
async function drag(page: Page, touch: boolean, from: Point, to: Point, held?: () => Promise<void>) {
  const at = (i: number) => ({ x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 });
  let cdp: CDPSession | null = null;
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: Point) =>
    cdp!.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ ...p, id: 1 }] : [] });
  if (touch) {
    cdp = await page.context().newCDPSession(page);
    await send('touchStart', from);
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
  }
  for (let i = 1; i <= 10; i++) {
    await (touch ? send('touchMove', at(i)) : page.mouse.move(at(i).x, at(i).y));
    await page.waitForTimeout(30);
  }
  await held?.();
  await (touch ? send('touchEnd') : page.mouse.up());
  await cdp?.detach();
}
const press = (page: Page, touch: boolean, p: Point) => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
const label = (page: Page) => page.getByTestId('shell-selection-label');
const shot = async (page: Page, name: string) => {
  if (process.env.ACIKLIK_SHOTS) await page.screenshot({ path: `${process.env.ACIKLIK_SHOTS}-${page.viewportSize()!.width}-${name}.png` });
};
const alert = (page: Page, text: string | RegExp) => page.getByRole('alert').filter({ hasText: text });
const OVERLAP = 'Bu konum aynı duvardaki başka bir açıklıkla çakışıyor.';

/** Selects the opening drawn at this point of wall 0; its selection stays through the drags that follow. */
async function select(page: Page, touch: boolean, x: number, y: number, name: RegExp) {
  await press(page, touch, await screenOf(page, x, y));
  await expect(label(page)).toHaveText(name);
  await still(page);
}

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
