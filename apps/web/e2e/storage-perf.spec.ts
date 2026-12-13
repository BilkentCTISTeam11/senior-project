import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { openEditor, openItemIds, setup, viewStore } from './storageEditor';
import { buildStoragePerfScene, STORAGE_PERF_ROOM, type PerfFixture } from './storagePerfFixture';

test.beforeEach(keepModuleEntries);

/**
 * CV3-09k §10 performance gate on the `storage-perf` fixture (4.0 x 3.5 m bedroom: 3.4 m sliding wardrobe, 2.4 m hinged wardrobe,
 * 2.4 m filled bookcase, TV unit), read through `window.__storagePerf` (`?perf=1`) in three states:
 *   S0 all closed · S1 one hinged module open · S2 the phone cap: the sliding wardrobe and one hinged module open.
 * Storage draw calls and triangles = the renderer's last frame minus the same frame with every storage item hidden (the room,
 * lights and shadows are the baseline). The budgets are asserted; frame times are measured and printed (`PERF|...` lines for
 * CV3-09-validation.md) but only informational here: headless Chromium renders in software, so the fps gate (§10) is the owner's
 * real-iPhone round.
 */
const BUDGET = {
  S0: { calls: 60, triangles: 14_000 },
  S1: { calls: 85, triangles: 18_000 },
  S2: { calls: 100, triangles: 22_000 },
} as const;
type State = keyof typeof BUDGET;
/** CV3-09r §5: texture memory target for storage (bytes): phone (touch projects) and desktop. */
const TEXTURE_BUDGET = { phone: 8 * 1024 * 1024, desktop: 30 * 1024 * 1024 } as const;

interface Reading { calls: number; triangles: number; textureBytes: number }
interface FrameStats { frames: number; p50ms: number; p95ms: number; fpsP50: number; fpsP10: number }

/** Runs `fn` in the page with the R3F root state `{ gl, scene, camera, invalidate }`. */
const root = <T>(page: Page, fn: string, arg?: unknown): Promise<T> =>
  page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const state = _roots.get(document.querySelector('canvas')).store.getState();
      return new Function('r', 'arg', `return (async () => { ${fn} })()`)(state, arg);
    },
    { fn, arg },
  ) as Promise<T>;

/**
 * A settled reading of the renderer's last frame: invalidate, let two frames pass, read. A shadow-map refresh can land in any one frame and
 * add a whole extra pass to it, so the cheapest of three readings is the frame itself.
 */
async function read(page: Page): Promise<Reading> {
  let best: Reading | undefined;
  for (let k = 0; k < 3; k++) {
    await root(page, 'r.invalidate(); await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d))); r.invalidate(); await new Promise((d) => setTimeout(d, 250));');
    const { calls, triangles, textureBytes } = await page.evaluate(() => (window as unknown as { __storagePerf: Reading }).__storagePerf);
    if (!best || calls < best.calls) best = { calls, triangles, textureBytes: textureBytes ?? 0 };
  }
  return best!;
}

/** Azimuths of the orbit camera (rad): the editor's default view, then the four sides, so every wall's storage is in front once. */
const VIEWS = [null, 0, Math.PI / 2, Math.PI, -Math.PI / 2] as const;
const aim = (page: Page, azimuth: number | null) =>
  azimuth === null ? Promise.resolve() : root(page, 'r.controls.setAzimuthalAngle(arg); r.controls.update(); r.invalidate();', azimuth);

async function baseline(page: Page): Promise<Reading> {
  await root(page, "r.scene.traverse((o) => { if (o.name === 'storage-item') o.visible = false; });");
  const room = await read(page);
  await root(page, "r.scene.traverse((o) => { if (o.name === 'storage-item') o.visible = true; });");
  return room;
}

/** Frame times of real renders (the renderer's frame counter) while the camera orbits for `ms`. */
async function orbit(page: Page, touch: boolean, ms: number): Promise<FrameStats> {
  const box = (await page.getByTestId('editor').boundingBox())!;
  const x = box.x + box.width * 0.2;
  const y = box.y + box.height * 0.8; // empty floor, no item under it
  await page.evaluate(() => {
    const w = window as unknown as { __frameTimes: number[]; __stopSampling: () => void };
    w.__frameTimes = [];
    let stopped = false;
    w.__stopSampling = () => { stopped = true; };
    let last = -1;
    let at = performance.now();
    const tick = () => {
      if (stopped) return;
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      void resources;
      requestAnimationFrame(tick);
      const canvas = document.querySelector('canvas') as HTMLCanvasElement & { __frames?: () => number };
      const frame = canvas.__frames?.() ?? -1;
      const now = performance.now();
      if (last >= 0 && frame > last) w.__frameTimes.push((now - at) / (frame - last));
      if (frame !== last) { last = frame; at = now; }
    };
    requestAnimationFrame(tick);
  });
  await root(page, "const canvas = document.querySelector('canvas'); canvas.__frames = () => r.gl.info.render.frame;");
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  const t0 = Date.now();
  let k = 0;
  if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  else {
    await page.mouse.move(x, y);
    await page.mouse.down();
  }
  while (Date.now() - t0 < ms) {
    k++;
    const dx = Math.sin(k / 8) * 120;
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 120 + dx, y, id: 1 }] });
    else await page.mouse.move(x + 120 + dx, y);
    await page.waitForTimeout(16);
  }
  if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  const times = await page.evaluate(() => {
    const w = window as unknown as { __frameTimes: number[]; __stopSampling: () => void };
    w.__stopSampling();
    return w.__frameTimes;
  });
  const sorted = [...times].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0;
  const r = (n: number) => Math.round(n * 10) / 10;
  // fps percentiles: the p10 of fps is the p90 of frame time.
  return { frames: times.length, p50ms: r(pick(50)), p95ms: r(pick(95)), fpsP50: r(1000 / (pick(50) || 1)), fpsP10: r(1000 / (pick(90) || 1)) };
}

const toggle = (page: Page, id: string) => viewStore(page, 'v.getState().toggleItem(arg)', id);

async function settleOpen(page: Page, want: string[]) {
  await expect.poll(() => openItemIds(page)).toEqual(want);
  await page.waitForTimeout(1200); // the longest swing is 600 ms with the stagger
}

test('storage-perf: draw calls and triangles per state against the §10 budgets, frame times recorded', async ({ page }, info) => {
  test.setTimeout(300_000);
  const touch = info.project.use.hasTouch === true;
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  });
  console.log(`PERF|${info.project.name}|renderer|${renderer}`);
  const { designId } = await setup(page, STORAGE_PERF_ROOM);
  await openEditor(page, designId, '?perf=1');
  const fixture: PerfFixture = await buildStoragePerfScene(page);
  await page.waitForTimeout(1500);
  const rows: { state: State; view: string; storage: Reading; total: Reading; room: Reading; frames?: FrameStats }[] = [];
  /** Storage = the frame minus the same view with every storage item hidden; the worst view is the one gated. */
  const measure = async (state: State, withFrames = false) => {
    let worst: (typeof rows)[number] | undefined;
    for (const azimuth of VIEWS) {
      await aim(page, azimuth);
      const room = await baseline(page);
      const total = await read(page);
      const storage = { calls: total.calls - room.calls, triangles: total.triangles - room.triangles, textureBytes: total.textureBytes - room.textureBytes };
      const row = { state, view: azimuth === null ? 'default' : `${Math.round((azimuth * 180) / Math.PI)}deg`, storage, total, room };
      rows.push(row);
      console.log(`PERF|${info.project.name}|${state}|${row.view}|calls ${storage.calls} (total ${total.calls}, room ${room.calls})|tris ${storage.triangles} (total ${total.triangles}, room ${room.triangles})|tex ${(storage.textureBytes / 2 ** 20).toFixed(2)} MB (total ${(total.textureBytes / 2 ** 20).toFixed(2)} MB)`);
      if (!worst || storage.calls + storage.triangles / 100 > worst.storage.calls + worst.storage.triangles / 100) worst = row;
    }
    await aim(page, null);
    if (withFrames) {
      const frames = await orbit(page, touch, 3_000);
      rows.push({ ...worst!, view: 'orbit', frames });
      console.log(`PERF|${info.project.name}|${state}|orbit|${frames.frames} frames p50 ${frames.p50ms} ms p95 ${frames.p95ms} ms fps p50 ${frames.fpsP50} p10 ${frames.fpsP10}`);
    }
  };

  expect(await openItemIds(page)).toEqual([]);
  await measure('S0', true);
  // S1: one hinged module open (its fill and drawers inside show).
  await toggle(page, fixture.hinged[1]!);
  await settleOpen(page, [fixture.hinged[1]!]);
  await measure('S1');
  // S2: the phone cap, the sliding wardrobe and one hinged module open.
  await toggle(page, fixture.sliding[0]!);
  await settleOpen(page, [fixture.hinged[1]!, fixture.sliding[0]!]);
  await measure('S2', true);
  // Five open/close transitions in a row (the frame times of the animation itself).
  await viewStore(page, 'v.getState().closeAll()');
  await page.waitForTimeout(1200);
  for (let k = 0; k < 5; k++) {
    await toggle(page, fixture.hinged[0]!);
    await page.waitForTimeout(900);
    await toggle(page, fixture.hinged[0]!);
    await page.waitForTimeout(900);
  }
  const transitions = await page.evaluate(() => (window as unknown as { __storagePerf: { transitions: Record<string, number> } }).__storagePerf.transitions);
  console.log(`PERF|${info.project.name}|transitions|${JSON.stringify(transitions)}`);
  await info.attach('storage-perf.json', { body: JSON.stringify({ project: info.project.name, rows, transitions }, null, 2), contentType: 'application/json' });

  for (const row of rows.filter((r) => r.view !== 'orbit')) {
    expect(row.storage.calls, `${row.state} ${row.view} draw calls`).toBeLessThanOrEqual(BUDGET[row.state].calls);
    expect(row.storage.triangles, `${row.state} ${row.view} triangles`).toBeLessThanOrEqual(BUDGET[row.state].triangles);
    expect(row.storage.textureBytes, `${row.state} ${row.view} texture bytes`).toBeLessThanOrEqual(TEXTURE_BUDGET[touch ? 'phone' : 'desktop']);
  }
});
