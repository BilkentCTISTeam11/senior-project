import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { alert, cameraAt, DOOR, drag, inPage, label, press, ready, screenOf, select, setup, still, WINDOW, type Opening, type Point } from './openingWorld';

/**
 * GENEL-14: a door/window is resized by the handles on its edges (real mouse at 1280 px, one real finger at 390 px). Needs a web server with
 * VITE_OPENING_RESIZE_3D=1: playwright.opening-resize.config.ts. OPENING_RESIZE_SHOTS=<dir> writes pictures.
 */
test.beforeEach(keepModuleEntries);

type Edge = 'left' | 'right' | 'top' | 'bottom';
const shot = async (page: Page, name: string) => {
  if (process.env.OPENING_RESIZE_SHOTS) await page.screenshot({ path: `${process.env.OPENING_RESIZE_SHOTS}/${page.viewportSize()!.width}-${name}.png` });
};
/** The shown handles, by edge, on the screen. */
const handles = (page: Page) =>
  inPage<Partial<Record<Edge, Point>>>(
    page,
    `const r = root.gl.domElement.getBoundingClientRect();
     root.camera.updateMatrixWorld();
     const found = {};
     root.scene.traverse((o) => {
       const edge = /^opening-handle-(left|right|top|bottom)$/.exec(o.name)?.[1];
       if (!edge || !o.visible) return;
       const p = o.position.clone().project(root.camera);
       found[edge] = { x: r.left + ((p.x + 1) * r.width) / 2, y: r.top + ((1 - p.y) * r.height) / 2 };
     });
     return found;`,
  );
const opening = async (page: Page, n = 0) => (await inPage<Opening[]>(page, 'return store.getState().room.openings;'))[n]!;
/** What is drawn, i.e. with the live size. */
const live = (page: Page) => page.getByTestId('opening-resize-size');

/** Drags the handle of an edge by metres along the wall (x) or up (y). The pixels are measured at that edge. */
async function pull(page: Page, touch: boolean, edge: Edge, metres: number, held?: () => Promise<void>, n = 0) {
  const from = (await handles(page))[edge]!;
  expect(from, `the ${edge} handle`).toBeTruthy();
  const o = await opening(page, n);
  const [x, y] = { left: [o.offset, o.sillHeight + o.height / 2], right: [o.offset + o.width, o.sillHeight + o.height / 2], top: [o.offset + o.width / 2, o.sillHeight + o.height], bottom: [o.offset + o.width / 2, o.sillHeight] }[edge] as [number, number];
  const sideways = edge === 'left' || edge === 'right';
  const [a, b] = [await screenOf(page, x, y), await screenOf(page, x + (sideways ? metres : 0), y + (sideways ? 0 : metres))];
  await drag(page, touch, from, { x: from.x + b.x - a.x, y: from.y + b.y - a.y }, held);
}
const whole = (metres: number) => expect(Math.abs(metres * 100 - Math.round(metres * 100))).toBeLessThan(1e-6);

test('each edge of a window is dragged; the opposite one stays, and the size is there after a reload', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  expect(await handles(page)).toEqual({});
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  expect(Object.keys(await handles(page)).sort()).toEqual(['bottom', 'left', 'right', 'top']);
  await shot(page, 'selected');
  const camera = await cameraAt(page);

  await pull(page, isMobile, 'right', 0.5, async () => {
    // The card is closed: the size stands at the opening, and only the handle in the hand is left.
    await expect(live(page)).toHaveText(/^1(6|7)\d cm$/);
    expect(Object.keys(await handles(page))).toEqual(['right']);
    await shot(page, 'dragging-right');
  });
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBeGreaterThan(1.6);
  let now = (await saved())[0]!;
  expect(now).toEqual({ ...before[0], width: now.width });
  expect(now.width).toBeCloseTo(1.7, 1);
  whole(now.width);
  await still(page);

  await pull(page, isMobile, 'left', 0.3);
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(0.7);
  const right = now.offset + now.width;
  now = (await saved())[0]!;
  expect(now.offset + now.width).toBeCloseTo(right, 6);
  expect(now).toMatchObject({ height: 1, sillHeight: 0.9 });
  await still(page);

  await pull(page, isMobile, 'top', 0.3, () => shot(page, 'dragging-top'));
  await expect.poll(async () => (await saved())[0]!.height, { timeout: 15_000 }).toBeGreaterThan(1.2);
  expect((await saved())[0]).toMatchObject({ offset: now.offset, width: now.width, sillHeight: 0.9 });
  now = (await saved())[0]!;
  await still(page);

  await pull(page, isMobile, 'bottom', -0.4, async () => {
    await expect(page.getByTestId('opening-resize-sill')).toHaveText(/^(4|5)\d cm$/);
    await shot(page, 'dragging-bottom');
  });
  await expect.poll(async () => (await saved())[0]!.sillHeight, { timeout: 15_000 }).toBeLessThan(0.6);
  const after = await saved();
  expect(after[0]!.sillHeight + after[0]!.height).toBeCloseTo(now.sillHeight + now.height, 6);
  expect(after[1]).toEqual(before[1]);
  expect(after[0]).toEqual({ ...before[0], offset: now.offset, width: now.width, height: after[0]!.height, sillHeight: after[0]!.sillHeight });
  expect(await cameraAt(page)).toBe(camera);
  await shot(page, 'resized');

  await page.reload();
  await ready(page);
  expect(await inPage<Opening[]>(page, 'return store.getState().room.openings;')).toMatchObject(after);
});

test('a door has no handle at the floor and stays on it; its size stops at the ceiling and the wall’s end', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [{ ...DOOR, offset: 2.6 }] });
  await select(page, isMobile, 3, 1, /Kapı 1/);
  expect(Object.keys(await handles(page)).sort()).toEqual(['left', 'right', 'top']);
  await shot(page, 'door');
  await pull(page, isMobile, 'top', 1.2);
  await expect.poll(async () => (await saved())[0]!.height, { timeout: 15_000 }).toBe(2.7);
  await still(page);
  await pull(page, isMobile, 'right', 1.2);
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBe(1.55); // 5 cm before the end at 4.2 m
  expect((await saved())[0]).toMatchObject({ offset: 2.6, sillHeight: 0, height: 2.7, swing: 'INWARD_LEFT' });
  await still(page);
  // Pulled past its other side it is as narrow as a door can be.
  await pull(page, isMobile, 'left', 2);
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBe(0.3);
  expect((await saved())[0]!.offset).toBeCloseTo(3.85, 6);
});

test('the four numbers of the card follow the edge, and a size on another opening is refused there', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await page.getByRole('button', { name: 'Ayarlar', exact: true }).click();
  const card = page.getByTestId('opening-card').first();
  await card.getByText('Pencere 1').click();
  await expect(card).toHaveAttribute('aria-current', 'true');
  await expect(page.getByText('Ölçüsünü değiştirmek için seçip kenarındaki noktaları sürükleyin.')).toBeVisible();
  await still(page);
  await shot(page, 'card');
  const field = (name: string) => card.getByLabel(name, { exact: true });
  await pull(page, isMobile, 'left', -0.3, async () => {
    await expect(field('Genişlik (cm)')).toHaveValue(/^1(4|5)\d$/);
    await expect(field('Soldan uzaklık (cm)')).toHaveValue(/^(1|2)\d$/);
    await expect(live(page)).toHaveCount(0);
    await shot(page, 'card-dragging');
  });
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBeGreaterThan(1.4);
  await still(page);
  await pull(page, isMobile, 'bottom', -0.3, async () => {
    await expect(field('Yükseklik (cm)')).toHaveValue(/^1(2|3)\d$/);
    await expect(field('Yerden yükseklik (cm)')).toHaveValue(/^(5|6)\d$/);
  });
  await expect.poll(async () => (await saved())[0]!.height, { timeout: 15_000 }).toBeGreaterThan(1.2);
  await still(page);

  const last = await saved();
  await pull(page, isMobile, 'right', 1.8);
  await expect(card.getByRole('alert')).toHaveText('Bu ölçü aynı duvardaki başka bir açıklıkla çakışıyor.');
  await shot(page, 'card-refused');
  expect(await saved()).toEqual(last);
  expect(last[1]).toEqual(before[1]);
  await expect(field('Genişlik (cm)')).toHaveValue(String(Math.round(last[0]!.width * 100)));
});

test('a tap on a handle changes nothing, and the middle of the window still moves it', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [{ ...WINDOW, width: 0.6, height: 0.6, sillHeight: 1.1, offset: 0.8 }, DOOR] });
  const before = await saved();
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  const spots = await handles(page);
  // A small window keeps all its handles, each 44 px wide, with room to grab the window between them.
  expect(Object.keys(spots)).toHaveLength(4);
  const middle = await screenOf(page, 1.1, 1.4);
  const all = Object.values(spots);
  for (const [i, p] of all.entries()) {
    expect(Math.hypot(p.x - middle.x, p.y - middle.y)).toBeGreaterThan(43);
    for (const q of all.slice(i + 1)) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(44);
  }
  await shot(page, 'small');
  const camera = await cameraAt(page);
  for (const p of all) {
    // Near the rim of the hit area, not on the dot.
    await press(page, isMobile, { x: p.x + 14, y: p.y + 14 });
    await page.waitForTimeout(150);
  }
  await expect(label(page)).toHaveText(/Pencere 1/);
  expect(await saved()).toEqual(before);
  await drag(page, isMobile, middle, await screenOf(page, 1.7, 1.4));
  await expect.poll(async () => (await saved())[0]!.offset, { timeout: 15_000 }).toBeGreaterThan(1.2);
  expect((await saved())[0]).toMatchObject({ width: 0.6, height: 0.6, sillHeight: 1.1 });
  expect(await cameraAt(page)).toBe(camera);
  await still(page);
  await pull(page, isMobile, 'right', 0.3);
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBeGreaterThan(0.8);
});

test('Escape in the middle of a drag puts the size back and frees the camera', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await pull(page, isMobile, 'right', 0.5, async () => {
    await page.keyboard.press('Escape');
    await expect(live(page)).toHaveCount(0);
  });
  await page.waitForTimeout(500);
  expect(await saved()).toEqual(before);
  await expect(label(page)).toHaveText(/Pencere 1/);
  const camera = await cameraAt(page);
  await drag(page, isMobile, await screenOf(page, 2, 0, 2), await screenOf(page, 3, 0, 2));
  await still(page);
  expect(await cameraAt(page)).not.toBe(camera);
});

test('a second finger, or the phone taking the finger away, puts the size back', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'fingers only');
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  await select(page, true, 1.1, 1.4, /Pencere 1/);
  const cdp = await page.context().newCDPSession(page);
  const send = (type: string, ...points: Point[]) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: points.map((p, id) => ({ ...p, id })) });
  const hold = async () => {
    const from = (await handles(page)).right!;
    await send('touchStart', from);
    for (let i = 1; i <= 5; i++) await send('touchMove', { x: from.x + i * 8, y: from.y });
    await expect(live(page)).toBeVisible();
    return { x: from.x + 40, y: from.y };
  };
  const first = await hold();
  const camera = await cameraAt(page);
  const second = { x: first.x - 60, y: first.y + 260 };
  await send('touchStart', first, second);
  await expect(live(page)).toHaveCount(0);
  expect(await inPage<boolean>(page, 'return store.getState().dragging;')).toBe(false);
  for (let i = 1; i <= 8; i++) await send('touchMove', { x: first.x, y: first.y - i * 8 }, { x: second.x, y: second.y + i * 8 });
  await send('touchEnd');
  await still(page);
  expect(await cameraAt(page)).not.toBe(camera); // the pinch went to the camera
  expect(await saved()).toEqual(before);

  await hold();
  await send('touchCancel');
  await expect(live(page)).toHaveCount(0);
  expect(await inPage<boolean>(page, 'return store.getState().dragging;')).toBe(false);
  await page.waitForTimeout(500);
  expect(await saved()).toEqual(before);
});

test('a door with a catalogue product has a locked size, so it has no handles', async ({ page }) => {
  const list = await page.request.get('/api/v1/products?category=kapi&has3d=true&pageSize=1');
  const door = ((await list.json()) as { items: { name: string; width: number; height: number }[] }).items[0]!;
  expect(door, 'the seeded catalogue has no door with a 3D model').toBeTruthy();
  await setup(page, { openings: [{ ...DOOR, width: door.width, height: door.height }] });
  const pick = () => inPage(page, 'const s = store.getState(); s.selectShell({ kind: "opening", id: s.room.openings[0].id }); return null;');
  const count = async () => Object.keys(await handles(page)).length;
  await pick();
  await expect.poll(count).toBe(3);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const panel = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await panel.getByRole('button', { name: 'Ürünle değiştir' }).click();
  await panel.getByRole('button', { name: new RegExp(door.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await expect.poll(() => inPage<number>(page, 'return (store.getState().scene.openings ?? []).filter((o) => o.productId).length;'), { timeout: 15_000 }).toBe(1);
  await pick();
  await expect.poll(count).toBe(0);
  expect(await inPage(page, 'return store.getState().selectedShell?.kind ?? null;')).toBe('opening');
});

test('no handles in the other views, while a wall is picked, or for a viewer', async ({ page, isMobile }) => {
  await setup(page, { openings: [WINDOW, DOOR] });
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  const count = async () => Object.keys(await handles(page)).length;
  const set = (code: string) => inPage(page, `store.setState(${code}); return null;`);
  await expect.poll(count).toBe(4);
  for (const mode of ['FLOOR_PLAN', 'WALKTHROUGH']) {
    await inPage(page, 'store.getState().setCameraMode(arg); return null;', mode);
    await page.waitForTimeout(400);
    expect(await inPage<number>(page, 'let n = 0; root?.scene.traverse((o) => { if (o.name.startsWith("opening-handle")) n++; }); return n;')).toBe(0);
  }
  await inPage(page, 'store.getState().setCameraMode("ORBIT"); return null;');
  await ready(page); // the plan has no canvas: a new one is made
  await inPage(page, 'const o = store.getState().room.openings[0]; store.getState().selectShell({ kind: "opening", id: o.id }); return null;');
  await expect.poll(count).toBe(4);
  await set('{ wallPick: true }');
  await expect.poll(count).toBe(0);
  await set('{ wallPick: false }');
  await expect.poll(count).toBe(4);
  await inPage(page, 'return store.getState().enterPresentation();');
  await expect.poll(count).toBe(0);
  await inPage(page, 'store.getState().exitPresentation(); return null;');
  await inPage(page, 'const s = store.getState(); s.selectShell({ kind: "opening", id: s.room.openings[0].id }); return null;');
  await expect.poll(count).toBe(4);
  // A viewer: the shared link of this design, with the same window selected.
  const { token, id } = await inPage<{ token: string; id: string }>(page, 'const s = store.getState(); return { token: JSON.parse(localStorage.getItem("keyif.auth")).state.accessToken, id: s.designId };');
  const share = await page.request.post(`/api/v1/designs/${id}/shares`, { headers: { Authorization: `Bearer ${token}` }, data: {} });
  expect(share.ok(), await share.text()).toBe(true);
  await page.goto(`/share/${((await share.json()) as { token: string }).token}`);
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root?.scene && store.getState().readOnly);').catch(() => false), { timeout: 40_000 }).toBe(true);
  await inPage(page, 'const s = store.getState(); s.selectShell({ kind: "opening", id: s.room.openings[0].id }); return null;');
  await page.waitForTimeout(1000);
  expect(await count()).toBe(0);
});

test('a room changed on another device, and no connection: the size goes back with the message', async ({ page, isMobile, context }) => {
  const { saved, otherDevice } = await setup(page, { openings: [WINDOW] });
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await otherDevice({ ceilingHeight: 2.65 });
  await pull(page, isMobile, 'right', 0.5);
  await expect(page.getByRole('alert').first()).toBeVisible();
  await shot(page, 'conflict');
  expect((await saved())[0]!.width).toBe(1.2);
  await expect.poll(async () => (await opening(page)).width).toBe(1.2);
  await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 10_000 });
  await still(page);

  await context.setOffline(true);
  await pull(page, isMobile, 'right', 0.5);
  await expect(page.getByRole('alert').first()).toBeVisible();
  await context.setOffline(false);
  await page.waitForTimeout(1500);
  expect((await saved())[0]!.width).toBe(1.2);
  await still(page);

  await pull(page, isMobile, 'right', 0.5);
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBeGreaterThan(1.6);
});

test('a size that reaches another opening goes back, and the reason stands above the room', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const before = await saved();
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await pull(page, isMobile, 'right', 1.6);
  await expect(alert(page, 'Bu ölçü aynı duvardaki başka bir açıklıkla çakışıyor.')).toBeVisible();
  await shot(page, 'refused');
  expect(await saved()).toEqual(before);
  expect((await opening(page)).width).toBe(1.2);
});

test('a door in an interior wall is resized too', async ({ page, isMobile }) => {
  const { saved } = await setup(page, {
    structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.1, z: 1.2, width: 3, depth: 0.1, rotationY: 0 }],
    structureOpenings: [{ id: 'in', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.3, swing: 'NONE' }],
  });
  await press(page, isMobile, await screenOf(page, 1.3, 1.2, 1.25));
  await expect(label(page)).toHaveText(/Kapı 1/);
  await still(page);
  const from = (await handles(page)).right!;
  const [a, b] = [await screenOf(page, 1.7, 1, 1.25), await screenOf(page, 2.2, 1, 1.25)];
  await drag(page, isMobile, from, { x: from.x + b.x - a.x, y: from.y + b.y - a.y }, () => shot(page, 'interior'));
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBeGreaterThan(1.1);
  expect((await saved())[0]).toMatchObject({ offset: 0.3, sillHeight: 0, height: 2 });
});

test('an unconfirmed window is resized before it is confirmed; nothing is sent until then', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [{ ...DOOR, wallIndex: 1, offset: 1 }] });
  await inPage(page, 'store.getState().addOpeningDraft(0, "WINDOW"); return null;');
  await expect.poll(async () => Object.keys(await handles(page)).length).toBe(4);
  const draft = await opening(page, 1);
  await pull(page, isMobile, 'right', 0.4, () => shot(page, 'draft'), 1);
  await expect.poll(async () => (await opening(page, 1)).width).toBeGreaterThan(draft.width + 0.3);
  const sized = await opening(page, 1);
  expect(sized).toEqual({ ...draft, width: sized.width });
  expect(await saved()).toHaveLength(1);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  await page.getByTestId('opening-card').first().getByRole('button', { name: 'Onayla' }).click();
  await expect.poll(async () => (await saved()).length, { timeout: 15_000 }).toBe(2);
  expect((await saved())[1]).toMatchObject({ width: sized.width, offset: sized.offset, height: sized.height });
});

test('the curtain rail and the colour stay with the window', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { openings: [WINDOW, DOOR] });
  const { id } = (await saved())[0]!;
  await inPage(page, 'const s = store.getState(); s.addCurtainRail(arg, "CEILING"); s.setOpeningFinish(arg, { color: "anthracite" }); return null;', id);
  const looks = () => inPage<{ rails: { id: string }[]; openings: object[] }>(page, 'const { scene } = store.getState(); return { rails: scene.curtainRails, openings: scene.openings };');
  const before = await looks();
  expect(before.rails).toHaveLength(1);
  await expect.poll(() => inPage<boolean>(page, 'return store.getState().dirty;'), { timeout: 30_000 }).toBe(false);
  await select(page, isMobile, 1.1, 1.4, /Pencere 1/);
  await pull(page, isMobile, 'right', 0.5);
  await expect.poll(async () => (await saved())[0]!.width, { timeout: 15_000 }).toBeGreaterThan(1.6);
  await shot(page, 'rail');
  const after = await looks();
  expect(after.rails.map((r) => r.id)).toEqual(before.rails.map((r) => r.id));
  expect(after.openings).toEqual(before.openings);
  await page.reload();
  await ready(page);
  expect(await looks()).toEqual(after);
});
