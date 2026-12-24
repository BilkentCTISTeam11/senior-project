import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * INS-00 INS-3: the real editor canvas in inspect mode. No database or real API: every /api/v1 call is answered here (the chairs
 * render as bounding-box proxies). Entry is the TEMPORARY dev hook `window.__keyifInspect` (the İncele button is INS-5).
 * Run with `pnpm exec playwright test -c playwright.inspect.config.ts`; INSPECT_SHOTS=<dir> writes screenshots.
 */
const shots = process.env.INSPECT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'ins-user', email: 'ins@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'ins-user', email: 'ins@test.local', name: 'Inspect Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line,
    captureEnabled: false, aiEnabled: false, credits: { plan: { limit: 0, used: 0, remaining: 0, periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-02-01T00:00:00.000Z' }, promo: 0, addon: 0, total: 0 }, modes: ['fast', 'auto'], variantsEnabled: false,
  },
  consents: [],
};
const document = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: 2.7, openings: [], capturedObjects: [],
  raisedAreas: [], ceilingAreas: [], floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
};
const chairProduct = {
  kind: 'OBJECT', id: 'p-chair', slug: 'chair', name: 'Sandalye', price: 100, currency: 'TRY', width: 0.5, depth: 0.5, height: 0.9,
  anchorType: 'FLOOR', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [], asset: null, assetVersions: [],
};
const chair = (id: string, x: number, z: number) => ({
  id, productId: 'p-chair', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const scene = {
  schemaVersion: 1, roomId: 'r1', items: [chair('c0', 2.2, 2), chair('c1', 3.4, 2.6)], floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};
const design = {
  id: 'd1', roomId: 'r1', name: 'Inspect', version: 1, itemCount: 2, thumbnailUrl: null, scene, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', validation: { ok: true, issues: [], clearances: [] },
  cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
  features: { customFurniture: false, modular: false },
};
const room = { id: 'r1', name: 'Oda', source: 'CONFIGURATOR_RECT', area: 20, ceilingHeight: 2.7, designCount: 1, document, updatedAt: '2026-01-01T00:00:00.000Z' };

async function mockApi(page: Page) {
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (route.request().method() !== 'GET') return json({});
    if (path === '/designs/d1') return json(design);
    if (path === '/rooms/r1') return json(room);
    if (path === '/products/batch') return json([chairProduct]);
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
}

interface Probe {
  position: number[];
  target: number[];
  fov: number;
  distance: number;
  targetScreen: { x: number; y: number };
  canvas: { width: number; height: number };
  viewOffset: boolean;
}
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __keyifInspect: { probe: () => unknown } }).__keyifInspect.probe() as Probe | null);

/** The editor store through the dev server's module graph (the pattern of the other editor specs). */
async function inStore<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('store', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

async function open(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await mockApi(page);
  await page.goto('/editor/d1');
  const canvas = page.locator('canvas').first();
  await canvas.waitFor({ timeout: 45_000 });
  await expect.poll(() => probe(page), { timeout: 30_000 }).not.toBeNull();
  await expect.poll(() => inStore<number, void>(page, 'return store.getState().scene?.items.length ?? 0'), { timeout: 30_000 }).toBe(2);
  return canvas;
}

const chairPosition = (page: Page, id: string) =>
  inStore<{ x: number; y: number; z: number }, string>(page, 'return store.getState().scene.items.find((i) => i.id === arg).position', id);
const undoDepth = (page: Page) => inStore<number, void>(page, 'return store.getState().past.length');
const inspecting = (page: Page) => inStore<boolean, void>(page, 'return store.getState().inspect !== null');

async function enterInspect(page: Page, id = 'c0') {
  await inStore(page, 'store.getState().select(arg)', id);
  const ok = await page.evaluate((arg) => (window as unknown as { __keyifInspect: { request: (id: string) => boolean } }).__keyifInspect.request(arg), id);
  expect(ok).toBe(true);
  // Landed: the flight ends, the controls are on again, the target is the box centre.
  await expect.poll(async () => (await probe(page))!.target, { timeout: 5_000 }).toEqual([expect.closeTo(2.2, 2), expect.closeTo(0.45, 2), expect.closeTo(2, 2)]);
  await page.waitForTimeout(900);
}

const near = (a: number[], b: number[], eps: number) => a.every((v, i) => Math.abs(v - b[i]!) < eps);

/** One finger swipe through real touch input (Chromium CDP) or synthetic pointer events (WebKit has no touch swipe API). */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, touch: boolean) {
  const box = (await page.locator('canvas').first().boundingBox())!;
  const a = { x: box.x + from.x, y: box.y + from.y };
  const b = { x: box.x + to.x, y: box.y + to.y };
  if (!touch) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
    return;
  }
  const browser = page.context().browser()!.browserType().name();
  if (browser === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: string, points: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ ...p, id: i })) });
    await send('touchStart', [a]);
    for (let i = 1; i <= 12; i++) await send('touchMove', [{ x: a.x + ((b.x - a.x) * i) / 12, y: a.y + ((b.y - a.y) * i) / 12 }]);
    await send('touchEnd', []);
    await cdp.detach();
    return;
  }
  await page.evaluate(([ax, ay, bx, by]) => {
    const el = document.querySelector('canvas')!;
    el.setPointerCapture = () => undefined;
    el.releasePointerCapture = () => undefined;
    const fire = (type: string, x: number, y: number) =>
      el.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true }));
    fire('pointerdown', ax!, ay!);
    for (let i = 1; i <= 12; i++) fire('pointermove', ax! + ((bx! - ax!) * i) / 12, ay! + ((by! - ay!) * i) / 12);
    fire('pointerup', bx!, by!);
  }, [a.x, a.y, b.x, b.y]);
}

/** A two-finger pinch about `centre` (canvas px): the fingers go from `gapFrom` to `gapTo` apart, horizontally. */
async function pinch(page: Page, centre: { x: number; y: number }, gapFrom: number, gapTo: number) {
  const box = (await page.locator('canvas').first().boundingBox())!;
  const at = (gap: number) => [
    { x: box.x + centre.x - gap / 2, y: box.y + centre.y },
    { x: box.x + centre.x + gap / 2, y: box.y + centre.y },
  ];
  const steps = 14;
  const gap = (i: number) => gapFrom + ((gapTo - gapFrom) * i) / steps;
  if (page.context().browser()!.browserType().name() === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: string, points: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ ...p, id: i })) });
    await send('touchStart', at(gapFrom));
    for (let i = 1; i <= steps; i++) await send('touchMove', at(gap(i)));
    await send('touchEnd', []);
    await cdp.detach();
    return;
  }
  await page.evaluate(
    ([points, from, to, n]) => {
      const el = document.querySelector('canvas')!;
      el.setPointerCapture = () => undefined;
      el.releasePointerCapture = () => undefined;
      const fire = (type: string, id: number, x: number, y: number) =>
        el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 7, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true }));
      const [cx, cy] = points as [number, number];
      const place = (g: number) => [[cx - g / 2, cy], [cx + g / 2, cy]] as const;
      const [a0, b0] = place(from as number);
      fire('pointerdown', 7, a0![0]!, a0![1]!);
      fire('pointerdown', 8, b0![0]!, b0![1]!);
      for (let i = 1; i <= (n as number); i++) {
        const [a, b] = place((from as number) + (((to as number) - (from as number)) * i) / (n as number));
        fire('pointermove', 7, a![0]!, a![1]!);
        fire('pointermove', 8, b![0]!, b![1]!);
      }
      const [a1, b1] = place(to as number);
      fire('pointerup', 7, a1![0]!, a1![1]!);
      fire('pointerup', 8, b1![0]!, b1![1]!);
    },
    [[box.x + centre.x, box.y + centre.y], gapFrom, gapTo, steps] as [number[], number, number, number],
  );
}

test.describe('inspect mode in the editor canvas', () => {
  test('a pinch (two fingers, off the item centre) zooms within the inspect limits, leaves the target and the chair alone', async ({ page }, info) => {
    test.skip(info.project.name === 'desktop', 'touch only');
    await open(page);
    await enterInspect(page);
    const start = (await probe(page))!;
    const beforeItem = await chairPosition(page, 'c0');
    // About a point away from the item: #104 would re-centre the view about it; inspect keeps the target.
    const away = { x: Math.min(start.canvas.width - 20, start.targetScreen.x + 90), y: start.targetScreen.y + 60 };
    await pinch(page, away, 60, 260);
    await page.waitForTimeout(700);
    const zoomedIn = (await probe(page))!;
    expect(zoomedIn.distance).toBeLessThan(start.distance - 0.02);
    expect(zoomedIn.distance).toBeGreaterThanOrEqual(0.25 - 1e-6);
    expect(near(zoomedIn.target, start.target, 1e-3)).toBe(true);
    // Both fingers must start on the canvas: 260 apart, the right one was beside a phone screen and nothing zoomed out (GENEL-09).
    for (let i = 0; i < 3; i++) await pinch(page, away, 200, 40);
    await page.waitForTimeout(700);
    const zoomedOut = (await probe(page))!;
    expect(zoomedOut.distance).toBeGreaterThan(zoomedIn.distance + 0.02);
    expect(zoomedOut.distance).toBeLessThanOrEqual(3 * start.distance + 1e-3);
    expect(near(zoomedOut.target, start.target, 1e-3)).toBe(true);
    expect(await chairPosition(page, 'c0')).toEqual(beforeItem);
    expect(await inspecting(page)).toBe(true);
  });

  test('enters on the item, a swipe starting on it orbits and never moves it, empty space keeps inspect, exit restores the pose', async ({ page }, info) => {
    const touch = info.project.name !== 'desktop';
    await open(page);
    // Settle the room view first: the pose to come back to.
    await page.waitForTimeout(900);
    const before = (await probe(page))!;
    const beforeItem = await chairPosition(page, 'c0');
    await enterInspect(page);
    const entered = (await probe(page))!;
    expect(entered.viewOffset).toBe(true);
    expect(entered.fov).toBeGreaterThanOrEqual(50);
    if (shots) await page.screenshot({ path: join(shots, `${info.project.name}-inspect.png`) });

    // A swipe that starts ON the item (its projected centre) orbits the camera, the chair stays where it is, nothing is undoable.
    const undoBefore = await undoDepth(page);
    await swipe(page, entered.targetScreen, { x: entered.targetScreen.x + 120, y: entered.targetScreen.y + 10 }, touch);
    await page.waitForTimeout(600); // damping settles
    const orbited = (await probe(page))!;
    expect(near(orbited.position, entered.position, 0.05)).toBe(false);
    expect(near(orbited.target, entered.target, 1e-3)).toBe(true);
    expect(Math.abs(orbited.distance - entered.distance)).toBeLessThan(0.02);
    expect(await chairPosition(page, 'c0')).toEqual(beforeItem);
    expect(await undoDepth(page)).toBe(undoBefore);
    expect(await inspecting(page)).toBe(true);

    // A tap on empty space changes nothing (D3).
    const box = (await page.locator('canvas').first().boundingBox())!;
    if (touch) await page.touchscreen.tap(box.x + 12, box.y + box.height - 12);
    else await page.mouse.click(box.x + 12, box.y + box.height - 12);
    await page.waitForTimeout(300);
    expect(await inspecting(page)).toBe(true);
    expect(await inStore<string | null, void>(page, 'return store.getState().selectedId')).toBe('c0');

    // Exit: the pose comes back (1e-3 on position and target) and the view offset is cleared.
    await inStore(page, 'store.getState().exitInspect()');
    await expect.poll(async () => near((await probe(page))!.position, before.position, 1e-3), { timeout: 5_000 }).toBe(true);
    const after = (await probe(page))!;
    expect(near(after.target, before.target, 1e-3)).toBe(true);
    expect(after.fov).toBeCloseTo(before.fov, 3);
    expect(after.viewOffset).toBe(false);
    expect(await inspecting(page)).toBe(false);
  });

  test('zoom stays within the inspect limits and the target stays on the item', async ({ page }, info) => {
    const touch = info.project.name !== 'desktop';
    await open(page);
    await enterInspect(page);
    const start = (await probe(page))!;
    if (!touch) {
      const box = (await page.locator('canvas').first().boundingBox())!;
      await page.mouse.move(box.x + start.targetScreen.x, box.y + start.targetScreen.y);
      for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 400);
      await page.waitForTimeout(700);
      const out = (await probe(page))!;
      expect(out.distance).toBeLessThanOrEqual(3 * start.distance + 1e-3);
      expect(out.distance).toBeGreaterThan(start.distance);
      for (let i = 0; i < 60; i++) await page.mouse.wheel(0, -400);
      await page.waitForTimeout(700);
      const inn = (await probe(page))!;
      expect(inn.distance).toBeGreaterThanOrEqual(0.25 + 1e-6);
      expect(inn.distance).toBeLessThan(start.distance);
      expect(near(inn.target, start.target, 1e-3)).toBe(true);
    } else {
      // The zoom buttons (cameraRequest) work on every project; they share the limits with the pinch.
      for (let i = 1; i <= 40; i++) await inStore(page, 'store.getState().requestCamera(arg)', 'zoomOut');
      await page.waitForTimeout(400);
      const out = (await probe(page))!;
      expect(out.distance).toBeLessThanOrEqual(3 * start.distance + 1e-3);
      expect(await inStore<boolean, void>(page, 'return store.getState().zoomAtLimit.out')).toBe(true);
      for (let i = 1; i <= 80; i++) await inStore(page, 'store.getState().requestCamera(arg)', 'zoomIn');
      await page.waitForTimeout(400);
      const inn = (await probe(page))!;
      expect(inn.distance).toBeGreaterThanOrEqual(0.25 - 1e-6);
      expect(near(inn.target, start.target, 1e-3)).toBe(true);
    }
  });
});
