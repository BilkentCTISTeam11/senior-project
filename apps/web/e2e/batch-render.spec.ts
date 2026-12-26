import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cameraFromSaved } from '../src/editor/three/lensMath';

/**
 * PRO-V1-7b part 2 (docs/tasks/pro/PRO-V1-7b-batch-render.md section 5): the batch in the real editor, with its real cameras, rigs and hand-over.
 * The API is answered here, and the session is a stand-in that behaves like one: it pauses the live loop, reports, returns pixels, releases and ends.
 */
const shots = process.env.BATCH_RENDER_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** Access tokens of the same person; the number tells them apart. */
const tokenNo = (n: number) => `${b64({ alg: 'none' })}.${b64({ sub: 'batch-user', email: 'batch@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600, n })}.x`;
const token = tokenNo(1);
const line = { used: 0, limit: null };
const me = {
  id: 'batch-user', email: 'batch@test.local', name: 'Batch Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr', createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'pro', name: 'Pro', period: 'MONTHLY' }, rooms: line, designs: line, placementsPerDesign: line,
    captureEnabled: false, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false, proTools: true,
  },
  consents: [],
};
type Triple = [number, number, number];
interface Saved { id: string; name: string; mode: 'ORBIT' | 'DOLLHOUSE'; position: Triple; target: Triple; fov: number; aspect: number; verticalShift?: number }
/** Four cameras in the room, the first two corrected, and one Render cannot use. */
const CAMERAS: Saved[] = [
  { id: 'c1', name: 'Kapıdan', mode: 'ORBIT', position: [2.6, 1.4, 3.6], target: [1.5, 1.4, 0.2], fov: 50, aspect: 1.6, verticalShift: 0.2 },
  { id: 'c2', name: 'Pencereden yemek masasına ve mutfak kapısına doğru', mode: 'ORBIT', position: [4.6, 1.5, 0.6], target: [1, 1.5, 3.4], fov: 60, aspect: 1.5, verticalShift: -0.1 },
  { id: 'c3', name: 'Köşe', mode: 'ORBIT', position: [0.6, 1.7, 3.5], target: [4, 0.8, 0.5], fov: 45, aspect: 1 },
  { id: 'c4', name: 'Dikey', mode: 'ORBIT', position: [2.5, 1.2, 0.6], target: [2.6, 1, 3.8], fov: 55, aspect: 0.8 },
  { id: 'c5', name: 'Bebek evi', mode: 'DOLLHOUSE', position: [8, 8, 8], target: [2.6, 0, 2], fov: 50, aspect: 1.6 },
];
const roomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: 2.7, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' },
    { id: 'window', wallIndex: 1, type: 'WINDOW', width: 2, height: 1.5, sillHeight: 0.8, offset: 1.2, swing: 'NONE' },
  ],
  floorPolygon: [[0, 0], [5.2, 0], [5.2, 4.1], [0, 4.1]],
};
const sceneOf = (floor: string) => ({
  schemaVersion: 1, roomId: 'r1', items: [], floor: { key: floor }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null }, cameras: CAMERAS,
});
const room = { id: 'r1', homeId: 'h1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 21.3, ceilingHeight: 2.7, designCount: 1, document: roomDocument, updatedAt: '2026-01-01T00:00:00.000Z' };
const home = { id: 'h1', name: 'Ev', customName: null, levels: [], spaces: [], connections: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

interface Options { query?: string; enabled?: boolean; project?: { id: string; name: string } | null }
async function mockApi(page: Page, { enabled = true, project = { id: 'p1', name: 'Çankaya daire' } }: Options) {
  const state = { version: 1, floor: 'floor/oak-light', uploads: [] as { batchId: string; position: string; name: string; bytes: number }[], refuse: [] as number[], designReads: 0,
    /** The token the API takes at present (null: any), the answers to the refreshes to come (then 200), and what was asked. */
    accepts: null as string | null, refreshAnswers: [] as number[], refreshes: 0, posts: [] as { status: number; key: string }[] };
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const method = route.request().method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/auth/refresh') {
      state.refreshes++;
      const status = state.accepts ? (state.refreshAnswers.shift() ?? 200) : 401;
      return status === 200 ? json({ accessToken: state.accepts, refreshToken: 'x', expiresIn: 900 }) : json({ statusCode: status, code: 'TEST', message: 'x' }, status);
    }
    const refused = state.accepts !== null && route.request().headers().authorization !== `Bearer ${state.accepts}`;
    const expired = () => json({ statusCode: 401, code: 'TOKEN_INVALID', message: 'x' }, 401);
    if (path === '/users/me') return refused ? expired() : json(me);
    if (path === '/projects/p1/renders') {
      if (method === 'GET') return json(state.uploads.map((u, i) => ({ ...u, id: `s${i}` })));
      const body = route.request().postDataBuffer()!;
      const field = (name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body.toString('utf8'))![1]!;
      const status = refused ? 401 : (state.refuse.shift() ?? 201);
      state.posts.push({ status, key: `${field('batchId')} ${field('position')}` });
      if (refused) return expired();
      if (status !== 201) return json({ statusCode: status, code: 'TEST', message: 'x' }, status);
      expect(body.includes('Content-Type: image/jpeg')).toBe(true);
      state.uploads.push({ batchId: field('batchId'), position: field('position'), name: field('name'), bytes: body.length });
      return json({ id: `s${state.uploads.length}` }, 201);
    }
    if (method !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1' || path === '/designs') {
      state.designReads++;
      const head = { id: 'd1', roomId: 'r1', name: 'Salon', version: state.version, itemCount: 0, thumbnailUrl: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
      if (path === '/designs') return json([head]);
      return json({
        ...head, scene: sceneOf(state.floor), validation: { ok: true, issues: [], clearances: [] },
        cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
        features: { customFurniture: false, modular: false, savedCameras: true, ...(enabled ? { projectRenders: true } : {}) },
      });
    }
    if (path === '/rooms/r1') return json(room);
    if (path === '/homes/h1') return json({ ...home, project });
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return state;
}

interface Stub { cameras: { projection: number[]; world: number[] }[]; alive: number; most: number; hold: boolean }
/** A session that lasts until the page lets it go (`hold`), or a moment. */
async function stubSessions(page: Page) {
  await page.addInitScript(() => {
    const stub = { cameras: [] as unknown[], alive: 0, most: 0, hold: false };
    interface Prepared { width: number; height: number; release(): void; frameLoop: { pause(): void; resume(): void }; camera: { projectionMatrix: { elements: number[] }; matrixWorld: { elements: number[] } } }
    Object.assign(window, {
      __batchStub: stub,
      __keyifRenderStub: {
        capability: async () => ({ ok: true }),
        start: (prepared: Prepared, onProgress: (progress: unknown) => void) => {
          stub.cameras.push({ projection: [...prepared.camera.projectionMatrix.elements], world: [...prepared.camera.matrixWorld.elements] });
          stub.most = Math.max(stub.most, ++stub.alive);
          prepared.frameLoop.pause();
          const hue = stub.cameras.length * 60;
          let samples = 0;
          let finish: (outcome: unknown) => void = () => {};
          const done = new Promise((resolve) => (finish = resolve));
          const progress = () => ({
            phase: 'accumulating', samples, targetSamples: 10, seconds: samples / 10, timeCapSeconds: 60, remainingSeconds: 10 - samples, fraction: Math.min(1, samples / 10), waiting: false,
            previewVersion: Math.min(samples, 1), denoise: 'pending',
          });
          let ended = false;
          const end = (outcome: unknown) => {
            if (ended) return;
            ended = true;
            clearInterval(timer);
            prepared.release();
            prepared.frameLoop.resume();
            stub.alive--;
            finish(outcome);
          };
          const timer = setInterval(() => {
            if (stub.hold && samples >= 4) return onProgress(progress());
            samples++;
            onProgress(progress());
            if (samples >= 10) end({ status: 'done', samples: 10, seconds: 1, denoised: true });
          }, 40);
          return {
            done, progress, stop() {}, png: async () => new Blob(), exposureInfo: () => null,
            async cancel() { end({ status: 'cancelled' }); },
            rgba: () => {
              const width = Math.round(prepared.width / 4);
              const height = Math.round(prepared.height / 4);
              const canvas = Object.assign(window.document.createElement('canvas'), { width, height });
              const g = canvas.getContext('2d')!;
              g.fillStyle = `hsl(${hue} 40% 55%)`;
              g.fillRect(0, 0, width, height);
              return { data: g.getImageData(0, 0, width, height).data, width, height };
            },
          };
        },
      },
    });
  });
}
const stub = (page: Page) => page.evaluate(() => (window as unknown as { __batchStub: Stub }).__batchStub);
const hold = (page: Page, on: boolean) => page.evaluate((v) => void ((window as unknown as { __batchStub: Stub }).__batchStub.hold = v), on);

async function inStore<T, A = undefined>(page: Page, fn: string, arg?: A, file = '/src/editor/editor.store.ts', name = 'useEditorStore'): Promise<T> {
  return page.evaluate(
    async ({ fn, arg, file, name }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const module = (await import(/* @vite-ignore */ resources.find((n) => n.includes(file))!)) as Record<string, unknown>;
      return new Function('store', 'arg', fn)(module[name], arg);
    },
    { fn, arg, file, name },
  ) as Promise<T>;
}
const renderUi = <T,>(page: Page, fn: string) => inStore<T>(page, fn, undefined, '/src/editor/render/renderUi.store.ts', 'useRenderUi');

/** The canvas pixels only. */
async function frame(page: Page): Promise<Buffer> {
  const style = await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  const png = await page.locator('main canvas, canvas').first().screenshot({ animations: 'disabled' });
  await style.evaluate((el) => el.remove());
  return png;
}
/** The picture of the live view once it has stopped changing. */
async function still(page: Page): Promise<Buffer> {
  await page.waitForTimeout(600);
  let last = await frame(page);
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    const now = await frame(page);
    if (now.equals(last)) return now;
    last = now;
  }
  throw new Error('the view never stood still');
}
async function open(page: Page, options: Options = {}) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const api = await mockApi(page, options);
  for (let attempt = 0; ; attempt++) {
    await page.goto(`/editor/d1${options.query ?? ''}`);
    if (await page.locator('canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false)) break;
    if (attempt === 2) throw new Error('the editor canvas did not appear after three loads');
  }
  await page.waitForTimeout(1500);
  return api;
}
const view = (page: Page) => page.getByTestId('render-view');
const row = (page: Page, position: number) => page.getByTestId(`render-batch-${position}`);
async function openPanel(page: Page) {
  await renderUi(page, 'store.getState().openRender()');
  await expect(view(page)).toBeVisible();
  await page.getByTestId('render-batch-open').click();
  await expect(page.getByTestId('render-batch-start')).toBeEnabled();
}
async function shot(page: Page, name: string) {
  const sideways = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('[data-testid="render-batch-panel"]')].map((e) => e.scrollWidth - e.clientWidth));
  expect(Math.max(...sideways), `${name}: nothing scrolls sideways`).toBeLessThanOrEqual(0);
  if (shots) await page.screenshot({ path: join(shots, `${test.info().project.name}-${name}.png`), animations: 'disabled' });
}
/** Dark on light, wherever the question is mounted: the Render view is dark, and its text colour is inherited. */
const headingColour = (page: Page) => page.getByRole('alertdialog').getByRole('heading').evaluate((e) => [getComputedStyle(e).color, getComputedStyle(document.body).color]);

test('@narrow four cameras in one batch, with stop, retry, the question on leaving and the view given back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await stubSessions(page);
  const api = await open(page);
  const before = await still(page);
  await openPanel(page);
  const panel = page.getByTestId('render-batch-panel');
  await expect(panel.getByRole('checkbox')).toHaveCount(5);
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(4);
  await expect(panel).toContainText('Çankaya daire');
  await shot(page, '1-choose');
  const small = await panel.getByRole('button').evaluateAll((all) => all.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent));
  expect(small).toEqual([]);

  // The first picture is refused; the third camera is stopped in the middle.
  api.refuse = [400];
  await hold(page, true);
  const single = (await stub(page)).cameras.length;
  await page.getByTestId('render-batch-start').click();
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  await expect(page.getByRole('heading', { name: 'Toplu render' })).toBeFocused();
  await expect(row(page, 0)).toContainText('%40');
  await shot(page, '2-running');
  await hold(page, false);
  await expect(row(page, 0)).toHaveAttribute('data-state', 'unsaved');
  await expect(row(page, 0)).toContainText('Sunucu resmi okuyamadı.');
  await expect(row(page, 1)).toHaveAttribute('data-state', 'saved');
  await hold(page, true);
  await expect.poll(async () => (await stub(page)).cameras.length).toBeGreaterThanOrEqual(single + 3);
  await page.getByRole('button', { name: 'Durdur' }).click();
  await expect(page.getByTestId('render-batch-status')).toContainText('Durduruldu');
  await expect(page.getByRole('button', { name: 'Devam et' })).toBeFocused();
  await shot(page, '3-stopped');
  await expect.poll(() => inStore<number>(page, 'return store.getState().autosaveHold')).toBe(0);

  // Leaving asks: Escape means stay, and the back button too.
  await page.getByRole('button', { name: 'Kapat' }).click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Toplu render bitmedi');
  const [inView, body] = await headingColour(page);
  expect(inView).toBe(body);
  await shot(page, '4-question');
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(view(page)).toBeVisible();

  await hold(page, false);
  await page.getByRole('button', { name: 'Devam et' }).click();
  await expect(row(page, 3)).toHaveAttribute('data-state', 'saved', { timeout: 30_000 });
  const retry = page.getByRole('button', { name: `Yeniden dene: ${CAMERAS[0]!.name}` });
  if (await retry.isVisible()) await retry.click();
  await expect(page.getByTestId('render-batch-status')).toContainText('4 / 4', { timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'İndir: Kapıdan' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^salon-kapidan-\d{4}-\d{2}-\d{2}\.jpg$/);
  await expect(page.getByRole('link', { name: 'Projeye git' })).toHaveAttribute('href', '/projects/p1');
  await shot(page, '5-finished');

  expect(api.uploads.map((u) => [u.position, u.name]).sort()).toEqual(CAMERAS.slice(0, 4).map((c, i) => [String(i), c.name]));
  expect(new Set(api.uploads.map((u) => u.batchId)).size).toBe(1);
  // Four different poses, each the saved one with its lens and correction, never two sessions at once.
  const { cameras, most } = await stub(page);
  expect(most).toBe(1);
  const taken = [...new Map(cameras.slice(single).map((c) => [JSON.stringify(c.world), c])).values()];
  expect(taken).toHaveLength(4);
  taken.forEach((got, i) => {
    // The picture is 1280 px on its long side and an even number of pixels on the other, and the camera has the aspect of the picture.
    const { aspect } = CAMERAS[i]!;
    const short = 2 * Math.round((1280 * Math.min(aspect, 1 / aspect)) / 2);
    const want = cameraFromSaved({ ...CAMERAS[i]!, aspect: aspect > 1 ? 1280 / short : short / 1280 });
    for (const at of [0, 1, 4, 5, 8, 9]) expect(got.projection[at]).toBeCloseTo(want.projectionMatrix.elements[at]!, 6);
    got.world.forEach((v, at) => expect(v).toBeCloseTo(want.matrixWorld.elements[at]!, 6));
  });

  await page.getByRole('button', { name: 'Kapat' }).click();
  await expect(view(page)).toBeHidden();
  expect((await still(page)).equals(before)).toBe(true);
  expect(errors).toEqual([]);
});

const MODES = ['ORBIT', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION', 'TOP_DOWN', 'WALKTHROUGH', 'FLOOR_PLAN'] as const;
for (const mode of MODES)
  test(`the view comes back pixel for pixel: ${mode}`, async ({ page }) => {
    await stubSessions(page);
    // The walkthrough's contact shadows carry a new random noise each time they start.
    await open(page, mode === 'WALKTHROUGH' ? { query: '?ao=0' } : {});
    await inStore(page, `const s = store.getState(); ${mode === 'WALKTHROUGH' ? 's.enterWalkthrough();' : `s.setCameraMode('${mode}');`}`);
    await page.waitForTimeout(1500);
    if (mode === 'ELEVATION') await inStore(page, 'store.getState().setElevationWall(2)');
    if (mode === 'FLOOR_PLAN') await inStore(page, "store.getState().requestCamera('zoomIn')");
    else {
      // Not the pose the view opens with.
      const box = (await page.locator('canvas').first().boundingBox())!;
      const [x, y] = [box.x + box.width * 0.5, box.y + box.height * 0.2];
      await page.mouse.move(x, y);
      if (mode !== 'WALKTHROUGH') await page.mouse.wheel(0, -240);
      await page.mouse.down({ button: mode === 'TOP_DOWN' ? 'right' : 'left' });
      await page.mouse.move(x + 90, y + 30, { steps: 8 });
      await page.mouse.up({ button: mode === 'TOP_DOWN' ? 'right' : 'left' });
      if (mode === 'WALKTHROUGH') {
        await page.keyboard.down('w');
        await page.waitForTimeout(400);
        await page.keyboard.up('w');
        // The mouse belongs to the walk until Escape; only then can anybody click Render.
        await page.evaluate(() => document.exitPointerLock());
        await expect.poll(() => page.evaluate(() => document.pointerLockElement === null)).toBe(true);
      }
    }
    const picture = async () => (mode === 'FLOOR_PLAN' ? JSON.stringify(await inStore(page, 'const s = store.getState(); return [s.cameraMode, s.planZoom]')) : (await still(page)).toString('base64'));
    const before = await picture();
    await openPanel(page);
    await hold(page, true);
    await page.getByTestId('render-batch-start').click();
    // The first camera is really there, whatever view it was started from.
    await expect(row(page, 0)).toContainText('%40', { timeout: 15_000 });
    expect(await inStore(page, 'return store.getState().cameraMode')).toBe('ORBIT');
    // Stopped in the middle, closed, back.
    await page.getByRole('button', { name: 'Durdur' }).click();
    await expect.poll(() => inStore(page, 'return store.getState().autosaveHold')).toBe(0);
    await page.getByRole('button', { name: 'Kapat' }).click();
    // Stopped, and every finished picture is stored: nothing to ask about.
    await expect(view(page)).toBeHidden();
    expect(await inStore(page, 'return store.getState().cameraMode')).toBe(mode);
    const after = await picture();
    if (shots && after !== before) await page.screenshot({ path: join(shots, `differs-${mode}.png`) });
    expect(after === before, 'the same picture as before the batch').toBe(true);
  });

test('while it runs nothing can be edited, and a version from another device waits until the end', async ({ page }) => {
  await stubSessions(page);
  const api = await open(page);
  await openPanel(page);
  await hold(page, true);
  await page.getByTestId('render-batch-start').click();
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  await inStore(page, 'window.__sceneOfBatch = store.getState().scene');

  // Everything beside the view is inert, a click in the middle reaches the view, and the editor's keys are dead.
  const reachable = await view(page).evaluate((e) => {
    const outside = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]')].filter((el) => !e.contains(el) && !el.closest('[inert]') && el.getClientRects().length > 0);
    return outside.filter((el) => !e.contains(document.elementFromPoint(el.getBoundingClientRect().x + 2, el.getBoundingClientRect().y + 2))).map((el) => el.outerHTML.slice(0, 120));
  });
  expect(reachable).toEqual([]);
  for (const key of ['Delete', 'Backspace', 'r', 'ArrowLeft', 'Control+z', 'Control+y', 'Control+v', 'Control+d']) await page.keyboard.press(key);
  expect(await inStore(page, 'return [store.getState().scene === window.__sceneOfBatch, store.getState().dirty]')).toEqual([true, false]);

  api.version = 2;
  api.floor = 'floor/concrete-grey';
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(700);
  }
  expect(await inStore(page, 'return [store.getState().version, store.getState().scene === window.__sceneOfBatch]')).toEqual([1, true]);
  await hold(page, false);
  await expect(page.getByTestId('render-batch-status')).toContainText('4 / 4', { timeout: 30_000 });
  await expect.poll(() => inStore(page, 'return [store.getState().version, store.getState().scene.floor.key]'), { timeout: 15_000 }).toEqual([2, 'floor/concrete-grey']);
});

test('the back button asks while the batch runs, and leaves when told to', async ({ page }) => {
  await stubSessions(page);
  await open(page);
  // A page of the app before the editor, as after a click on a link: the router numbers its entries.
  await page.evaluate(() => {
    const here = location.href;
    history.replaceState({ usr: null, key: 'projects', idx: 0 }, '', '/projects/p1');
    history.pushState({ usr: null, key: 'editor', idx: 1 }, '', here);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  });
  await openPanel(page);
  await hold(page, true);
  await page.getByTestId('render-batch-start').click();
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  const question = page.getByRole('alertdialog');
  await page.evaluate(() => history.back());
  await expect(question).toContainText('Toplu render bitmedi');
  await expect(question).toContainText('4 resim henüz projeye kaydedilmedi');
  const [onPage, body] = await headingColour(page);
  expect(onPage).toBe(body);
  await shot(page, '9-question-of-the-page');
  await page.getByRole('button', { name: "Render'da kal" }).click();
  await expect(question).toBeHidden();
  await expect(page).toHaveURL(/\/editor\/d1$/);
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  await page.evaluate(() => history.back());
  await question.getByRole('button', { name: 'Yine de çık' }).click();
  await expect(page).toHaveURL(/\/projects\/p1$/);
  await expect.poll(async () => (await stub(page)).alive).toBe(0);
});

test('a session renewed in the middle of a batch: the same picture is sent again and stored once', async ({ page }) => {
  await stubSessions(page);
  const api = await open(page);
  await openPanel(page);
  await hold(page, true);
  await page.getByTestId('render-batch-start').click();
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  // The access token runs out while the first camera renders.
  api.accepts = tokenNo(2);
  await hold(page, false);
  await expect(page.getByTestId('render-batch-status')).toContainText('4 / 4', { timeout: 30_000 });
  expect(api.refreshes).toBe(1);
  expect(api.posts.map((p) => p.status)).toEqual([401, 201, 201, 201, 201]);
  expect(api.posts[1]!.key).toBe(api.posts[0]!.key);
  expect(api.uploads.map((u) => u.position)).toEqual(['0', '1', '2', '3']);
  expect((await stub(page)).most).toBe(1);
});

test('a session that cannot be renewed for a while is no sign-out: tried again, then kept for "Yeniden dene"', async ({ page }) => {
  await stubSessions(page);
  const api = await open(page);
  await openPanel(page);
  await hold(page, true);
  const opened = (await stub(page)).cameras.length;
  await page.getByTestId('render-batch-start').click();
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  // The API answers the refresh with a server error: once for the first picture, and as often as the second one is tried.
  api.accepts = tokenNo(2);
  api.refreshAnswers = [503];
  await hold(page, false);
  await expect(row(page, 0)).toHaveAttribute('data-state', 'saved', { timeout: 20_000 });
  expect(api.posts.slice(0, 3).map((p) => p.status)).toEqual([401, 401, 201]);
  expect(new Set(api.posts.slice(0, 3).map((p) => p.key)).size).toBe(1);

  api.accepts = tokenNo(3);
  api.refreshAnswers = [503, 503, 503];
  const unsaved = page.locator('[data-testid^="render-batch-"][data-state="unsaved"]');
  await expect(unsaved).toHaveCount(1, { timeout: 40_000 });
  await expect(unsaved).toContainText('Kaydedilemedi.');
  await expect(page.getByTestId('render-batch-status')).toContainText('3 / 4', { timeout: 30_000 });
  await expect(page).toHaveURL(/\/editor\/d1$/);
  await unsaved.getByRole('button', { name: /^Yeniden dene/ }).click();
  await expect(page.getByTestId('render-batch-status')).toContainText('4 / 4', { timeout: 20_000 });
  expect(api.uploads.map((u) => u.position).sort()).toEqual(['0', '1', '2', '3']);
  expect(new Set(api.uploads.map((u) => u.batchId)).size).toBe(1);
  // The picture that was sent again was not rendered again.
  expect((await stub(page)).cameras).toHaveLength(opened + 4);
});

test('a lost GPU ends the batch and asks for a reload; changing the view alone does not', async ({ page }) => {
  await stubSessions(page);
  await open(page);
  for (const mode of ['TOP_DOWN', 'FLOOR_PLAN', 'ORBIT']) {
    await inStore(page, `store.getState().setCameraMode('${mode}')`);
    await page.waitForTimeout(1200); // React Three Fiber ends the old canvas's context 500 ms later
  }
  expect(await renderUi(page, 'return store.getState().gpuLost')).toBe(false);
  await openPanel(page);
  await hold(page, true);
  await page.getByTestId('render-batch-start').click();
  await expect(row(page, 0)).toHaveAttribute('data-state', 'rendering');
  await page.locator('canvas[data-engine]').first().evaluate((c) => (c as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await hold(page, false);
  await expect(row(page, 0)).toHaveAttribute('data-state', 'failed');
  await expect(page.getByRole('button', { name: 'Sayfayı yenile' })).toBeVisible();
  await shot(page, '6-gpu-lost');
});

test('@narrow without a project the panel says how to get one', async ({ page }) => {
  await stubSessions(page);
  await open(page, { project: null });
  await renderUi(page, 'store.getState().openRender()');
  await page.getByTestId('render-batch-open').click();
  await expect(page.getByTestId('render-batch-no-project')).toContainText('Bu odanın evi henüz bir projede değil.');
  await expect(page.getByRole('link', { name: 'Projelerime git' })).toHaveAttribute('href', '/projects');
  await shot(page, '7-no-project');
});

test('with the server flag off the Render view has no batch', async ({ page }) => {
  await stubSessions(page);
  await open(page, { enabled: false });
  await renderUi(page, 'store.getState().openRender()');
  await expect(page.getByTestId('render-camera')).toBeVisible();
  await expect(page.getByTestId('render-batch-open')).toHaveCount(0);
});

test('@phone a phone is told that Render needs a computer', async ({ page }) => {
  await open(page);
  await renderUi(page, 'store.getState().openRender()');
  await expect(view(page)).toContainText('bir bilgisayarda deneyin');
  await expect(page.getByTestId('render-batch-open')).toHaveCount(0);
  await shot(page, '8-phone');
});
