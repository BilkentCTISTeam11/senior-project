import { expect, type CDPSession, type Page } from '@playwright/test';

/** GENEL-11, GENEL-14: a room with doors and windows in the editor, and real mouse or finger drags on its walls. */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export type Opening = { id: string; type: string; width: number; height: number; offset: number; sillHeight: number };
export type Point = { x: number; y: number };

// The room is 4.2 m wide; the opening camera looks at wall 0, whose inner face is the plane z = 0 (x along the wall).
export const WINDOW = { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1, sillHeight: 0.9, offset: 0.5 };
export const DOOR = { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 3, swing: 'INWARD_LEFT' };

export async function setup(page: Page, room: object) {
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
export async function inPage<T>(page: Page, fn: string, arg?: unknown): Promise<T> {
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
export const cameraAt = (page: Page) => inPage<string>(page, 'return root.camera.position.toArray().map((n) => n.toFixed(3)).join(",");');

/** The editor is drawn and its camera stands still, so projected points stay valid. */
export async function ready(page: Page) {
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root?.scene && store.getState().scene);').catch(() => false), { timeout: 40_000 }).toBe(true);
  await still(page);
}
export async function still(page: Page) {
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
export const screenOf = (page: Page, x: number, y: number, z = 0) =>
  inPage<Point>(
    page,
    `const r = root.gl.domElement.getBoundingClientRect();
     root.camera.updateMatrixWorld();
     const p = root.camera.position.clone().set(arg.x, arg.y, arg.z).project(root.camera);
     return { x: r.left + ((p.x + 1) * r.width) / 2, y: r.top + ((1 - p.y) * r.height) / 2 };`,
    { x, y, z },
  );

/** Presses at `from`, moves to `to` in steps, runs `held` with the pointer still down, and lets go. */
export async function drag(page: Page, touch: boolean, from: Point, to: Point, held?: () => Promise<void>) {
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
export const press = (page: Page, touch: boolean, p: Point) => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
export const label = (page: Page) => page.getByTestId('shell-selection-label');
export const alert = (page: Page, text: string | RegExp) => page.getByRole('alert').filter({ hasText: text });

/** Selects the opening drawn at this point of wall 0; its selection stays through the drags that follow. */
export async function select(page: Page, touch: boolean, x: number, y: number, name: RegExp) {
  await press(page, touch, await screenOf(page, x, y));
  await expect(label(page)).toHaveText(name);
  await still(page);
}
