import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * S1-04 render view (VITE_RENDER=true dev server, playwright.render.config.ts): the shot size, the time budget and a saved camera reach
 * the render with the right size. No database or real API (the mocked-API pattern of saved-cameras.spec.ts). Headless Chromium has no
 * WebGPU, so the device check and the session start are injected (`window.__keyifRenderStub`, a dev-only seam); the hand-over
 * (`prepareRender` on the live canvas) and the instant camera restore are real. The tracer is not run.
 */
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'render-user', email: 'render@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'render-user', email: 'render@test.local', name: 'Render Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr',
  createdAt: '2026-01-01T00:00:00.000Z', vendor: null,
  entitlements: {
    plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line,
    captureEnabled: false, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false,
  },
  consents: [],
};
const document = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ceilingHeight: 2.7, openings: [], capturedObjects: [],
  raisedAreas: [], ceilingAreas: [], floorPolygon: [[0, 0], [5.2, 0], [5.2, 4.1], [0, 4.1]],
};
const scene = {
  schemaVersion: 1, roomId: 'r1', items: [], floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};
const design = {
  id: 'd1', roomId: 'r1', name: 'Salon', version: 1, itemCount: 0, thumbnailUrl: null, scene, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', validation: { ok: true, issues: [], clearances: [] },
  cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
  features: { customFurniture: false, modular: false, savedCameras: true },
};
const room = { id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 21.3, ceilingHeight: 2.7, designCount: 1, document, updatedAt: '2026-01-01T00:00:00.000Z' };

/** A camera inside the room, saved at a 5:4 canvas (the live canvas is wider): the shot is 2400 × 1920. */
const SHOT = { id: 'cam-shot', name: 'Çekim H1', mode: 'ORBIT', position: [2.6, 1.45, 3.7], target: [2.4, 1.1, 0.8], fov: 50, aspect: 1.25 };
/** Outside the room: never offered. */
const BIRD = { id: 'cam-bird', name: 'Kuş bakışı', mode: 'ORBIT', position: [9, 6, 9], target: [2.6, 0, 2], fov: 50, aspect: 1.6 };

async function mockApi(page: Page) {
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (route.request().method() !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1') return json(design);
    if (path === '/rooms/r1') return json(room);
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
}

/** The injected services: a supported device and a session that never runs the tracer (it records the size and budget it got). */
async function stubRender(page: Page) {
  await page.addInitScript(() => {
    const starts: unknown[] = [];
    (window as unknown as { __renderStarts: unknown[] }).__renderStarts = starts;
    (window as unknown as { __keyifRenderStub: unknown }).__keyifRenderStub = {
      capability: async () => ({ ok: true }),
      start: (
        prepared: { width: number; height: number; release(): void },
        _onProgress: unknown,
        budget: { timeCapSeconds: number; denoiseTimeoutMs: number },
      ) => {
        starts.push({ width: prepared.width, height: prepared.height, ...budget });
        let finish: (outcome: unknown) => void = () => {};
        const done = new Promise((resolve) => (finish = resolve));
        const progress = {
          phase: 'accumulating', samples: 0, targetSamples: 400, seconds: 0, timeCapSeconds: budget.timeCapSeconds, remainingSeconds: null,
          fraction: 0, waiting: false, previewVersion: 0, denoise: 'pending',
        };
        return {
          done,
          progress: () => progress,
          stop() {},
          async cancel() {
            prepared.release();
            finish({ status: 'cancelled' });
          },
          rgba: () => null,
          png: () => Promise.reject(new Error('NO_PICTURE')),
          exposureInfo: () => null,
        };
      },
    };
  });
}

interface Probe {
  position: number[];
  target: number[];
  fov: number;
}
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __keyifInspect: { probe: () => unknown } }).__keyifInspect.probe() as Probe | null);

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
  await stubRender(page);
  // The shared dev box drops module loads now and then (net::ERR_NETWORK_CHANGED): reload.
  for (let attempt = 0; ; attempt++) {
    await page.goto('/editor/d1');
    const shown = await page.locator('canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (shown) break;
    if (attempt === 2) throw new Error('the editor canvas did not appear after three loads');
  }
  await expect.poll(() => probe(page), { timeout: 30_000 }).not.toBeNull();
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

test('render view: the shot size and a saved camera give 2400 × the saved aspect; the time budget reaches the session', async ({ page }) => {
  await open(page);
  // The saved cameras of this design (outside undo, as `saveCamera` writes them).
  await inStore(page, 'const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: arg } });', [SHOT, BIRD]);

  const canvas = (await page.locator('canvas').first().boundingBox())!;
  // The live canvas is not 5:4: the saved aspect is what gives the heights asserted below.
  expect(even(1280 / (canvas.width / canvas.height))).not.toBe(1024);

  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Render', exact: true }).click();
  const view = page.getByTestId('render-view');
  await expect(view).toBeVisible();
  // The current view may be refused (the default orbit is outside the room); the choices are offered either way.
  await expect(view).not.toHaveAttribute('data-phase', 'checking');

  // Only the camera inside the room is offered.
  const camera = page.getByTestId('render-camera');
  await expect(camera.locator('option')).toHaveText(['Şu anki görünüm', 'Çekim H1']);
  await camera.selectOption({ label: 'Çekim H1' });
  // Standard: 1280 on the long side of the SAVED aspect.
  await expect(view).toHaveAttribute('data-width', '1280');
  await expect(view).toHaveAttribute('data-height', '1024');

  await page.getByRole('radio', { name: 'Çekim · 2400 px' }).click();
  await expect(view).toHaveAttribute('data-width', '2400');
  await expect(view).toHaveAttribute('data-height', String(even(2400 / SHOT.aspect)));
  await expect(view).toHaveAttribute('data-height', '1920');
  // The live camera stands on the saved pose (instant restore).
  const pose = (await probe(page))!;
  pose.position.forEach((v, i) => expect(Math.abs(v - SHOT.position[i]!)).toBeLessThan(1e-6));
  pose.target.forEach((v, i) => expect(Math.abs(v - SHOT.target[i]!)).toBeLessThan(1e-6));

  const starts = () => page.evaluate(() => (window as unknown as { __renderStarts: { width: number; height: number; timeCapSeconds: number; denoiseTimeoutMs: number }[] }).__renderStarts);
  expect((await starts()).at(-1)).toEqual({ width: 2400, height: 1920, timeCapSeconds: 60, denoiseTimeoutMs: 60_000 });

  // Yüksek kalite: the pixel-scaled cap (4.6 MP -> capped at 240 s) and 120 s for the denoiser; remembered in the browser.
  await page.getByRole('radio', { name: 'Yüksek kalite · 240 sn' }).click();
  await expect.poll(async () => (await starts()).at(-1)).toEqual({ width: 2400, height: 1920, timeCapSeconds: 240, denoiseTimeoutMs: 120_000 });
  expect(await page.evaluate(() => localStorage.getItem('keyif.render.budget'))).toBe('quality');
});
