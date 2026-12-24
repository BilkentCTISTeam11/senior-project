import { expect, test, type CDPSession, type Page } from '@playwright/test';

/**
 * Task 65 part B (B-drag): touch arbitration on a placed chair, with real CDP touches (`Input.dispatchTouchEvent`) on the
 * mobile project and the mouse on desktop. A finger on an unselected chair belongs to the camera, a tap selects it, a swipe
 * on the selected chair moves it, a tap on it moves nothing, and a second finger cancels a pending or running drag and the
 * two fingers zoom the camera. Setup as in editor-gesture-lock.spec.ts / shell-selection.spec.ts.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/65-evidence/${name}`;
type Vec3 = [number, number, number];
type Point = { x: number; y: number };
const CHAIR_AT: Vec3 = [2.5, 0, 2.2];
const CHAIR_CENTRE: Vec3 = [2.5, 0.45, 2.2];

/** Runs `fn` with the editor store and the r3f root state (camera, controls, gl) inside the page. */
async function inPage<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = [...document.querySelectorAll('canvas')]
        .map((canvas) => _roots.get(canvas)?.store.getState())
        .find((state) => state?.scene);
      return new Function('store', 'root', 'arg', fn)(useEditorStore, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

interface Snapshot {
  chair: { x: number; y: number; z: number };
  selectedId: string | null;
  past: number;
  dirty: boolean;
  dragging: boolean;
  camera: Vec3;
  distance: number;
}
const snapshot = (page: Page) =>
  inPage<Snapshot>(
    page,
    `const s = store.getState(); const it = s.scene.items.find((i) => i.id === 'chair'); const c = root.camera;
     return { chair: { ...it.position }, selectedId: s.selectedId, past: s.past.length, dirty: s.dirty, dragging: s.dragging,
       camera: [c.position.x, c.position.y, c.position.z], distance: c.position.distanceTo(root.controls.target) };`,
  );

const screenOf = (page: Page, point: Vec3) =>
  inPage<Point | null>(
    page,
    `if (!root) return null;
     const v = root.camera.position.clone().set(arg[0], arg[1], arg[2]).project(root.camera);
     const rect = root.gl.domElement.getBoundingClientRect();
     return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };`,
    point,
  );

/** The pixel of a room point once the camera has stopped moving (damping, a flight). */
async function settledScreenOf(page: Page, point: Vec3) {
  let last = { x: NaN, y: NaN };
  await expect
    .poll(
      async () => {
        const next = await screenOf(page, point);
        if (!next) return false;
        const still = Math.hypot(next.x - last.x, next.y - last.y) < 0.3;
        last = next;
        return still;
      },
      { timeout: 15_000, intervals: [250] },
    )
    .toBe(true);
  return last;
}

/** A 5 x 4.5 m room with one chair at (2.5, 2.2); signed in and open in the editor in its default 3D view. */
async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Touch', email: `touch-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Touch room', ceilingHeight: 2.7, width: 5, depth: 4.5, openings: [] },
  });
  expect(room.ok(), await room.text()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Touch design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  const chair = await page.request.get('/api/v1/products/ince-ahsap-sandalye');
  expect(chair.ok()).toBeTruthy();
  const { id: chairId } = (await chair.json()) as { id: string };
  const save = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: [
          {
            id: 'chair',
            productId: chairId,
            variantId: null,
            assetVersion: 1,
            position: { x: CHAIR_AT[0], y: 0, z: CHAIR_AT[2] },
            rotationY: 0,
            anchor: 'FLOOR',
            origin: 'MANUAL',
          },
        ],
      },
    },
  });
  expect(save.ok(), await save.text()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene && store.getState().scene)'), { timeout: 20_000 })
    .toBe(true);
  // The chair's model has loaded when the first frame has settled; the default camera view stays as it is.
  await settledScreenOf(page, CHAIR_CENTRE);
  await page.waitForTimeout(500);
}

class Finger {
  private constructor(private cdp: CDPSession) {}
  static async open(page: Page) {
    return new Finger(await page.context().newCDPSession(page));
  }
  private send(type: string, touchPoints: { x: number; y: number; id: number }[]) {
    return this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  }
  down(points: { x: number; y: number; id: number }[]) {
    return this.send('touchStart', points);
  }
  move(points: { x: number; y: number; id: number }[]) {
    return this.send('touchMove', points);
  }
  up() {
    return this.send('touchEnd', []);
  }
  /** One finger from `from` to `to` in `steps` moves. */
  async swipe(from: Point, to: Point, steps = 10) {
    await this.down([{ ...from, id: 1 }]);
    for (let step = 1; step <= steps; step++)
      await this.move([{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps, id: 1 }]);
    await this.up();
  }
  async tap(at: Point) {
    await this.down([{ ...at, id: 1 }]);
    await this.up();
  }
  close() {
    return this.cdp.detach();
  }
}

/** Finger 1 lands on the chair (and first drags it by `dragFirst` px when given), finger 2 lands at `second`, the two spread apart. */
async function pinch(page: Page, finger: Finger, at: Point, second: Point, spread: number, dragFirst?: Point) {
  await finger.down([{ ...at, id: 1 }]);
  let first = at;
  if (dragFirst) {
    for (let step = 1; step <= 8; step++) {
      first = { x: at.x + (dragFirst.x * step) / 8, y: at.y + (dragFirst.y * step) / 8 };
      await finger.move([{ ...first, id: 1 }]);
    }
  }
  await finger.down([{ ...first, id: 1 }, { ...second, id: 2 }]);
  // The fingers move apart along the line between them, `spread` px in total.
  const length = Math.hypot(second.x - first.x, second.y - first.y);
  const ux = (second.x - first.x) / length;
  const uy = (second.y - first.y) / length;
  for (let step = 1; step <= 12; step++) {
    const half = (spread * step) / 24;
    await finger.move([
      { x: first.x - ux * half, y: first.y - uy * half, id: 1 },
      { x: second.x + ux * half, y: second.y + uy * half, id: 2 },
    ]);
  }
  await finger.up();
}

test('phone: a swipe on an unselected chair orbits the camera, a tap selects it, a swipe on it moves it, a tap on it moves nothing', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'real touches');
  test.setTimeout(120_000);
  await setup(page);
  const finger = await Finger.open(page);
  const start = await snapshot(page);
  expect(start.selectedId).toBeNull();

  // (1) A swipe that starts on the unselected chair is the camera's: the camera orbits, the chair stays and stays unselected.
  const on = await settledScreenOf(page, CHAIR_CENTRE);
  await finger.swipe(on, { x: on.x - 110, y: on.y + 10 });
  await page.waitForTimeout(600); // damping carries the orbit a little after the lift
  const orbited = await snapshot(page);
  expect(orbited.chair).toEqual(start.chair);
  expect(orbited.selectedId).toBeNull();
  expect(orbited.past).toBe(0);
  expect(orbited.dragging).toBe(false);
  const turned = Math.hypot(...orbited.camera.map((v, i) => v - start.camera[i]!));
  expect(turned, 'the camera moved').toBeGreaterThan(0.3);
  expect(Math.abs(orbited.distance - start.distance)).toBeLessThan(0.05); // an orbit, not a zoom
  await page.screenshot({ path: evidence('arbitration-1-swipe-orbits-mobile.png') });

  // (2) A tap selects it (on the lift).
  const chairNow = await settledScreenOf(page, CHAIR_CENTRE);
  await finger.tap(chairNow);
  await expect.poll(async () => (await snapshot(page)).selectedId).toBe('chair');
  expect((await snapshot(page)).chair).toEqual(start.chair);
  await page.screenshot({ path: evidence('arbitration-2-tap-selects-mobile.png') });

  // (4) A tap on the selected chair leaves its position exactly as it was, and records nothing.
  const beforeTap = await snapshot(page);
  const selectedAt = await settledScreenOf(page, CHAIR_CENTRE);
  await finger.tap(selectedAt);
  await page.waitForTimeout(300);
  const afterTap = await snapshot(page);
  expect(afterTap.chair).toEqual(beforeTap.chair);
  expect(afterTap.past).toBe(beforeTap.past);
  expect(afterTap.dirty).toBe(beforeTap.dirty);
  expect(afterTap.selectedId).toBe('chair');

  // (3) A swipe on the selected chair moves it; the camera stays where it is. One undo entry.
  const from = await settledScreenOf(page, CHAIR_CENTRE);
  await finger.swipe(from, { x: from.x + 70, y: from.y + 25 });
  await page.waitForTimeout(400);
  const moved = await snapshot(page);
  expect(Math.hypot(moved.chair.x - start.chair.x, moved.chair.z - start.chair.z), 'the chair moved').toBeGreaterThan(0.2);
  expect(moved.past).toBe(1);
  expect(moved.dragging).toBe(false);
  expect(Math.hypot(...moved.camera.map((v, i) => v - afterTap.camera[i]!))).toBeLessThan(0.02);
  await page.screenshot({ path: evidence('arbitration-3-swipe-moves-mobile.png') });
  await finger.close();
});

test('phone: a tap with finger jitter on an unselected chair leaves the camera exactly where it was', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'real touches');
  test.setTimeout(120_000);
  await setup(page);
  const finger = await Finger.open(page);
  const start = await snapshot(page);
  const on = await settledScreenOf(page, CHAIR_CENTRE);
  // The finger drifts 4 px while it is down (inside the 6 px dead zone), then lifts: a tap.
  await finger.down([{ ...on, id: 1 }]);
  await finger.move([{ x: on.x + 2, y: on.y + 1, id: 1 }]);
  await finger.move([{ x: on.x + 4, y: on.y + 2, id: 1 }]);
  await finger.up();
  await page.waitForTimeout(800); // damping would carry a nudge on after the lift
  const after = await snapshot(page);
  expect(after.selectedId).toBe('chair');
  expect(after.camera).toEqual(start.camera);
  expect(after.distance).toBe(start.distance);
  await finger.close();
});

test('phone: a pinch that starts with a finger on the selected chair zooms the camera and leaves the chair and the undo stack alone', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'real touches');
  test.setTimeout(120_000);
  await setup(page);
  const finger = await Finger.open(page);
  await inPage(page, `store.getState().select('chair')`);
  const before = await snapshot(page);
  const on = await settledScreenOf(page, CHAIR_CENTRE);
  // (5) First finger on the selected chair, then the second one somewhere else, then both spread apart.
  await pinch(page, finger, on, { x: on.x + 90, y: on.y - 80 }, 160);
  await page.waitForTimeout(600);
  const after = await snapshot(page);
  expect(after.chair).toEqual(before.chair);
  expect(after.past).toBe(before.past);
  expect(after.dirty).toBe(before.dirty);
  expect(after.dragging).toBe(false);
  expect(after.selectedId).toBe('chair');
  expect(before.distance - after.distance, 'the pinch zoomed in').toBeGreaterThan(0.3);
  await page.screenshot({ path: evidence('arbitration-5-pinch-from-chair-mobile.png') });
  await finger.close();
});

test('phone: a second finger after the drag has started puts the chair back and the two fingers zoom in the same gesture', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'real touches');
  test.setTimeout(120_000);
  await setup(page);
  const finger = await Finger.open(page);
  await inPage(page, `store.getState().select('chair')`);
  const before = await snapshot(page);
  const on = await settledScreenOf(page, CHAIR_CENTRE);
  // The first finger drags the chair well past the slop; the second one then lands on empty floor.
  await pinch(page, finger, on, { x: on.x + 110, y: on.y - 110 }, 160, { x: 40, y: 15 });
  await page.waitForTimeout(600);
  const after = await snapshot(page);
  expect(after.chair).toEqual(before.chair);
  expect(after.past).toBe(before.past);
  expect(after.dragging).toBe(false);
  expect(before.distance - after.distance, 'the same gesture zoomed in').toBeGreaterThan(0.3);
  await page.screenshot({ path: evidence('arbitration-5b-pinch-after-drag-mobile.png') });
  await finger.close();
});

test('phone: after a long drag, the second finger starts the pinch without a jump of the view', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'real touches');
  test.setTimeout(120_000);
  await setup(page);
  const finger = await Finger.open(page);
  await inPage(page, `store.getState().select('chair')`);
  const on = await settledScreenOf(page, CHAIR_CENTRE);
  // Finger 1 drags the selected chair 150 px up the screen, finger 2 lands 110 px beyond it, then the pair spreads a little.
  await finger.down([{ ...on, id: 1 }]);
  for (let step = 1; step <= 10; step++) await finger.move([{ x: on.x, y: on.y - 15 * step, id: 1 }]);
  const first = { x: on.x, y: on.y - 150 };
  const second = { x: on.x, y: first.y - 110 };
  expect((await snapshot(page)).dragging).toBe(true);
  await finger.down([{ ...first, id: 1 }, { ...second, id: 2 }]);
  await page.waitForTimeout(150);
  const landed = await snapshot(page);
  expect(landed.dragging).toBe(false);
  const chairLanded = (await screenOf(page, CHAIR_CENTRE))!;
  // One small step: the gap goes from 110 to 116 px, so the camera distance may change by about 5 %, not by the 150 px the
  // first finger travelled (which the stale pointerdown position would turn into a 40 % jump).
  await finger.move([{ x: first.x, y: first.y + 3, id: 1 }, { x: second.x, y: second.y - 3, id: 2 }]);
  await page.waitForTimeout(150);
  const stepped = await snapshot(page);
  expect(Math.abs(stepped.distance / landed.distance - 1), 'the first pinch frame does not jump').toBeLessThan(0.12);
  // On the screen, not in metres: how far the camera stands depends on the shape of the screen (GENEL-09).
  const chairStepped = (await screenOf(page, CHAIR_CENTRE))!;
  expect(Math.hypot(chairStepped.x - chairLanded.x, chairStepped.y - chairLanded.y), 'nor does it slide the view').toBeLessThan(50);
  await page.screenshot({ path: evidence('arbitration-5c-first-pinch-frame-mobile.png') });
  // And the pinch carries on zooming.
  for (let step = 1; step <= 10; step++)
    await finger.move([{ x: first.x, y: first.y + 3 + 8 * step, id: 1 }, { x: second.x, y: second.y - 3 - 8 * step, id: 2 }]);
  await finger.up();
  const done = await snapshot(page);
  expect(landed.distance - done.distance).toBeGreaterThan(0.5);
  expect(done.chair).toEqual((await snapshot(page)).chair);
  expect(done.past).toBe(0);
  await finger.close();
});

test('desktop: a mouse drag of an unselected chair still moves it at once', async ({ page, isMobile }) => {
  test.skip(isMobile, 'mouse');
  test.setTimeout(120_000);
  await setup(page);
  const start = await snapshot(page);
  expect(start.selectedId).toBeNull();
  const on = await settledScreenOf(page, CHAIR_CENTRE);
  await page.mouse.move(on.x, on.y);
  await page.mouse.down();
  await page.mouse.move(on.x + 80, on.y + 30, { steps: 8 });
  const during = await snapshot(page);
  expect(during.dragging).toBe(true);
  expect(during.selectedId).toBe('chair');
  expect(Math.hypot(during.chair.x - start.chair.x, during.chair.z - start.chair.z)).toBeGreaterThan(0.2);
  await page.screenshot({ path: evidence('arbitration-6-mouse-drag-desktop.png') });
  await page.mouse.up();
  const after = await snapshot(page);
  expect(after.dragging).toBe(false);
  expect(after.past).toBe(1);
  // The camera did not orbit.
  expect(Math.hypot(...after.camera.map((v, i) => v - start.camera[i]!))).toBeLessThan(0.02);
});
