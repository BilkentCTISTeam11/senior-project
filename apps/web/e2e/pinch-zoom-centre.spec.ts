import { expect, test, type CDPSession, type Page } from '@playwright/test';

/**
 * Task 65 part B (B-zoom): a two-finger pinch zooms about the point between the fingers (touch only), in the perspective views
 * and in the orthographic 2D top view; the mouse wheel is unchanged. Real CDP touches on the mobile project. The check: the
 * world point that is under the pinch centre when the fingers land is still (within a few pixels) under it after the zoom,
 * while the zoom itself clearly happened. Setup as in touch-arbitration.spec.ts.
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
  zoom: number;
  target: Vec3;
}
const snapshot = (page: Page) =>
  inPage<Snapshot>(
    page,
    `const s = store.getState(); const it = s.scene.items.find((i) => i.id === 'chair'); const c = root.camera;
     return { chair: { ...it.position }, selectedId: s.selectedId, past: s.past.length, dirty: s.dirty, dragging: s.dragging,
       camera: [c.position.x, c.position.y, c.position.z], distance: c.position.distanceTo(root.controls.target),
       zoom: c.zoom, target: [root.controls.target.x, root.controls.target.y, root.controls.target.z] };`,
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

/** Two fingers centred on `at`, `gap` px apart horizontally, spreading to `gap + spread`. */
async function pinchAt(finger: Finger, at: Point, gap: number, spread: number) {
  await finger.down([{ x: at.x - gap / 2, y: at.y, id: 1 }]);
  await finger.down([{ x: at.x - gap / 2, y: at.y, id: 1 }, { x: at.x + gap / 2, y: at.y, id: 2 }]);
  for (let step = 1; step <= 14; step++) {
    const half = (gap + (spread * step) / 14) / 2;
    await finger.move([{ x: at.x - half, y: at.y, id: 1 }, { x: at.x + half, y: at.y, id: 2 }]);
  }
  await finger.up();
}

const MODES: { name: string; mode: string; wall?: number; point: Vec3; zoomsBy: 'distance' | 'zoom' }[] = [
  { name: 'orbit', mode: 'ORBIT', point: [3.4, 0, 3.0], zoomsBy: 'distance' },
  { name: 'wall-view', mode: 'ELEVATION', wall: 0, point: [3.6, 1.7, 0.02], zoomsBy: 'distance' },
  { name: 'top-view-3d', mode: 'TOP_3D', point: [3.4, 0, 3.0], zoomsBy: 'distance' },
  { name: 'top-down-2d', mode: 'TOP_DOWN', point: [3.4, 0, 3.0], zoomsBy: 'zoom' },
];

for (const { name, mode, wall, point, zoomsBy } of MODES) {
  test(`phone: a pinch zooms about its centre (${name})`, async ({ page, isMobile }) => {
    test.skip(!isMobile, 'real touches');
    test.setTimeout(120_000);
    await setup(page);
    await inPage(page, `const s = store.getState(); s.setCameraMode(arg.mode); if (arg.wall !== undefined) s.setElevationWall(arg.wall);`, { mode, wall });
    await expect.poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene)'), { timeout: 30_000 }).toBe(true);
    const at = await settledScreenOf(page, point);
    await page.waitForTimeout(800);
    const finger = await Finger.open(page);
    const before = await snapshot(page);
    // Ask for a pinch centred on the point, never closer than 90 px to the edge of the canvas.
    const centre = await settledScreenOf(page, point);
    expect(Math.abs(centre.x - at.x) + Math.abs(centre.y - at.y)).toBeLessThan(2);
    await pinchAt(finger, centre, 70, 150);
    await page.waitForTimeout(800);
    const after = await snapshot(page);
    const zoomed = zoomsBy === 'distance' ? before.distance / after.distance : after.zoom / before.zoom;
    expect(zoomed, `the pinch zoomed in (${name})`).toBeGreaterThan(1.25);
    const now = await settledScreenOf(page, point);
    const drift = Math.hypot(now.x - centre.x, now.y - centre.y);
    const unaided = Math.hypot(centre.x - (page.viewportSize()!.width / 2), centre.y - (page.viewportSize()!.height / 2)) * (zoomed - 1);
    console.log(`${name}: zoom x${zoomed.toFixed(2)}, point drift ${drift.toFixed(1)} px (about ${unaided.toFixed(0)} px about the view centre)`);
    expect(drift, `the point under the pinch centre stays under it (${name})`).toBeLessThan(Math.max(20, unaided * 0.15));
    await page.screenshot({ path: evidence(`zoom-centre-${name}-mobile.png`) });

    // And pinching back in (zooming out) about the point under the new centre.
    const again = await settledScreenOf(page, point);
    await pinchAt(finger, again, 120, -80);
    await page.waitForTimeout(800);
    const out = await snapshot(page);
    const zoomedOut = zoomsBy === 'distance' ? out.distance / after.distance : after.zoom / out.zoom;
    expect(zoomedOut, `the pinch zoomed out (${name})`).toBeGreaterThan(1.15);
    const last = await settledScreenOf(page, point);
    expect(Math.hypot(last.x - again.x, last.y - again.y), `zooming out keeps the point under the centre (${name})`).toBeLessThan(20);
    await finger.close();
  });
}

test('desktop: the mouse wheel still zooms about the orbit target (zoomed out; the default view sits at the near limit)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'mouse wheel');
  test.setTimeout(120_000);
  await setup(page);
  const before = await snapshot(page);
  const at = await settledScreenOf(page, [3.4, 0, 3.0]);
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(800);
  const after = await snapshot(page);
  // One wheel event is one notch of 3%, whatever its delta (wheelInput.ts).
  expect(after.distance / before.distance).toBeCloseTo(1.03, 3);
  expect(Math.hypot(...after.target.map((v, i) => v - before.target[i]!))).toBeLessThan(1e-6);
});
