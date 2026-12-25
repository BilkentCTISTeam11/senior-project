import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type APIRequestContext, type Browser, expect, type Page, test } from '@playwright/test';
import { assignPlan } from './assignPlan';
import { jamb, lean, spread } from './verticals';

/**
 * PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md section 6): real renders on the machine's GPU, with the real API, database and storage. By hand
 * only, never CI: see playwright.batch-render.config.ts (BATCH_RENDER_GPU=1). BATCH_RENDER_SHOTS=<dir> keeps the pictures.
 */
const API = '/api/v1';
const shots = process.env.BATCH_RENDER_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const keep = (name: string, data: Buffer) => { if (shots) writeFileSync(join(shots, name), data); };

type Triple = [number, number, number];
/** The door on the back wall: its left jamb is the measured edge. */
const DOOR = { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' };
const WINDOW = { id: 'window', wallIndex: 1, type: 'WINDOW', width: 2, height: 1.5, sillHeight: 0.8, offset: 1.2, swing: 'NONE' };
const base = { mode: 'ORBIT' as const, aspect: 1.6 };
const CAMERAS = [
  { ...base, id: randomUUID(), name: 'Kapıya doğru', position: [2.6, 1.4, 3.6] as Triple, target: [1.5, 1.4, 0] as Triple, fov: 50, verticalShift: 0.2 },
  { ...base, id: randomUUID(), name: 'Kapıya doğru, eğik', position: [2.6, 1.4, 3.6] as Triple, target: [1.5, 0.7, 0] as Triple, fov: 50 },
  { ...base, id: randomUUID(), name: 'Pencereden', position: [4.7, 1.5, 0.5] as Triple, target: [1, 1.5, 3.4] as Triple, fov: 60, verticalShift: -0.12 },
  { ...base, id: randomUUID(), name: 'Köşeden', position: [0.5, 1.6, 3.6] as Triple, target: [4, 0.8, 0.5] as Triple, fov: 55 },
];

const FURNITURE: [slug: string, x: number, z: number, rotationY: number][] = [
  ['ege-moduler-kanepe', 3.4, 3.4, Math.PI], ['yuvarlak-mese-sehpa', 3.3, 2.1, 0], ['keten-dokulu-salon-halisi', 3.3, 2.2, Math.PI / 2], ['rota-acik-kitaplik', 3.4, 0.25, 0], ['yel-kavisli-lambader', 4.7, 3.6, 0],
];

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
const renderUi = (page: Page, fn: string) => inStore(page, fn, undefined, '/src/editor/render/renderUi.store.ts', 'useRenderUi');

async function open(browser: Browser, token?: string, viewport = { width: 1440, height: 900 }): Promise<{ page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'tr-TR' });
  await context.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  if (token) await context.addInitScript((t) => localStorage.getItem('keyif.auth') ?? localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })), token);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, errors };
}
const hasAdapter = (page: Page) =>
  page.evaluate(async () => (await (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter().catch(() => null)) != null);

/** Mean difference of two pictures of one size, per channel, 0 to 255, after a small blur (the noise of the render is not what counts). */
const difference = (page: Page, a: Buffer, b: Buffer) =>
  page.evaluate(async ([one, two]) => {
    const pixels = async (data: string) => {
      const image = await createImageBitmap(await (await fetch(`data:application/octet-stream;base64,${data}`)).blob());
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.width / 4), height: Math.round(image.height / 4) });
      const g = canvas.getContext('2d', { willReadFrequently: true })!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { size: `${image.width}x${image.height}`, data: g.getImageData(0, 0, canvas.width, canvas.height).data };
    };
    const [p, q] = [await pixels(one!), await pixels(two!)];
    let sum = 0;
    p.data.forEach((v, i) => (sum += Math.abs(v - q.data[i]!)));
    return { sizes: [p.size, q.size], mean: sum / p.data.length };
  }, [a.toString('base64'), b.toString('base64')]);

/** A Pro designer with a project, its home and one furnished room with an empty list of cameras. */
async function furnishedRoom(request: APIRequestContext) {
  const made = await request.post(`${API}/auth/register`, { data: { name: 'E2E Tasarımcı', email: `e2e-batch-${randomUUID()}@test.local`, password: 'password123', privacyConsent: true } });
  expect(made.ok(), await made.text()).toBeTruthy();
  const { accessToken } = (await made.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  await assignPlan(request, headers, 'user_pro_monthly');
  const call = async <T>(method: 'post' | 'put' | 'get', path: string, data?: unknown): Promise<T> => {
    const res = await request[method](`${API}${path}`, { headers, data });
    expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBeTruthy();
    return (await res.json()) as T;
  };
  const home = await call<{ homeId: string; room: { id: string } }>('post', '/homes/capture/rooms', {
    captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5.2, 0], [5.2, 4.1], [0, 4.1]], openings: [DOOR, WINDOW], capturedObjects: [],
    consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
  });
  const project = await call<{ id: string; features: { projectRenders?: boolean } }>('post', '/projects', { name: 'Çankaya daire' });
  test.skip(project.features.projectRenders !== true, 'the API runs with PROJECT_RENDERS_ENABLED=false');
  await call('put', `/projects/${project.id}/homes/${home.homeId}`);
  const set = await call<{ id: string }>('post', `/homes/${home.homeId}/designs`, { name: 'Konsept 1' });
  const { designId } = await call<{ designId: string }>('put', `/home-designs/${set.id}/members/${home.room.id}`);
  const share = await call<{ token: string }>('post', `/projects/${project.id}/shares`, {});
  // Furnished with the seeded catalogue's models.
  const items = await Promise.all(FURNITURE.map(async ([slug, x, z, rotationY]) => ({
    id: randomUUID(), productId: (await call<{ id: string }>('get', `/products/${slug}`)).id, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL',
  })));
  const { version, scene } = await call<{ version: number; scene: object }>('get', `/designs/${designId}`);
  await call('put', `/designs/${designId}`, { scene: { ...scene, items }, baseVersion: version });
  return { accessToken, call, project, share, designId };
}
async function openEditor(browser: Browser, token: string, designId: string) {
  const opened = await open(browser, token);
  await opened.page.goto(`/editor/${designId}`);
  await opened.page.locator('canvas').first().waitFor({ timeout: 60_000 });
  test.skip(!(await hasAdapter(opened.page)), 'no WebGPU adapter on this machine');
  await opened.page.waitForTimeout(3000);
  // The storage must allow this page's origin (ASSET_CORS_ORIGINS of the API), else the furniture is drawn as boxes.
  expect(opened.errors).toEqual([]);
  return opened;
}
/** The Render view, opened, with the finished single render of a saved camera. */
async function singleRender(page: Page, camera: string): Promise<Buffer> {
  const view = page.getByTestId('render-view');
  await renderUi(page, 'store.getState().openRender()');
  await expect(view).not.toHaveAttribute('data-phase', 'checking', { timeout: 60_000 });
  await page.getByTestId('render-camera').selectOption({ label: camera });
  await expect(view).toHaveAttribute('data-outcome', '');
  await expect(view).toHaveAttribute('data-outcome', 'done', { timeout: 240_000 });
  return Buffer.from(await page.getByTestId('render-image').evaluate((c) => (c as HTMLCanvasElement).toDataURL('image/png').split(',')[1]!), 'base64');
}

test('four saved cameras in one batch: stored in the project, straight where corrected, the same as a single render, and in a presentation', async ({ browser, request }) => {
  const { accessToken, call, project, share, designId } = await furnishedRoom(request);
  const { page, errors } = await openEditor(browser, accessToken, designId);
  // Placed and named but not saved yet: the start of the batch saves them.
  await inStore(page, 'const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: arg }, dirty: true, lastChangeAt: null });', CAMERAS);
  // The single render of the first camera, to compare with.
  const single = await singleRender(page, CAMERAS[0]!.name);
  keep('single-1.png', single);

  await page.getByTestId('render-batch-open').click();
  await expect(page.getByTestId('render-batch-start')).toBeEnabled();
  if (shots) await page.screenshot({ path: join(shots, 'gpu-1-choose.png') });
  await page.getByTestId('render-batch-start').click();
  await expect(page.getByTestId('render-batch-0')).toHaveAttribute('data-state', 'rendering', { timeout: 30_000 });
  await expect(page.getByTestId('render-batch-1')).toHaveAttribute('data-state', 'rendering', { timeout: 240_000 });
  await page.waitForTimeout(15_000);
  if (shots) await page.screenshot({ path: join(shots, 'gpu-2-running.png') });
  const started = Date.now();
  await expect(page.getByTestId('render-batch-status')).toContainText('4 / 4', { timeout: 12 * 60_000 });
  console.log(`[batch-render] the last three pictures took ${Math.round((Date.now() - started) / 1000)} s`);
  if (shots) await page.screenshot({ path: join(shots, 'gpu-3-finished.png') });
  expect(((await call<{ scene: { cameras: unknown[] } }>('get', `/designs/${designId}`)).scene.cameras)).toHaveLength(4);

  const pictures: Buffer[] = [];
  for (const [i, camera] of CAMERAS.entries()) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: `İndir: ${camera.name}`, exact: true }).click()]);
    pictures.push(readFileSync((await download.path())!));
    keep(`batch-${i + 1}.jpg`, pictures[i]!);
  }
  const same = await difference(page, single, pictures[0]!);
  const other = await difference(page, single, pictures[1]!);
  console.log(`[batch-render] batch against single: ${JSON.stringify(same)}; against another camera (control): ${JSON.stringify(other)}`);
  expect(same.sizes[0]).toBe(same.sizes[1]);
  expect(same.mean).toBeLessThan(2);
  expect(other.mean).toBeGreaterThan(3 * same.mean);
  const [corrected, tilted] = [await jamb(page, pictures[0]!, CAMERAS[0]!, DOOR.offset), await jamb(page, pictures[1]!, CAMERAS[1]!, DOOR.offset)];
  console.log(`[batch-render] jamb: corrected ${spread(corrected).toFixed(2)} px, tilted ${spread(tilted).toFixed(2)} px`);
  expect(spread(corrected)).toBeLessThan(1);
  expect(lean(corrected)).toBeLessThan(0.5);
  expect(spread(tilted)).toBeGreaterThan(5);

  // The project page, wide and narrow, then a presentation, seen as the client.
  const stored = await call<{ name: string; position: number; width: number; height: number; url: string }[]>('get', `/projects/${project.id}/renders`);
  // The API lists the newest first.
  stored.sort((a, b) => a.position - b.position);
  expect(stored.map((r) => [r.position, r.name, r.width, r.height])).toEqual(CAMERAS.map((c, i) => [i, c.name, 1280, 800]));
  for (const r of stored) console.log(`[batch-render] stored ${r.name}: ${Math.round((await (await request.get(r.url)).body()).length / 1024)} KB WebP, sent as ${Math.round(pictures[r.position]!.length / 1024)} KB JPEG`);
  await page.getByRole('link', { name: 'Projeye git' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}`));
  const card = page.getByTestId('project-renders');
  await expect(card.locator('[data-testid^="project-render-"]')).toHaveCount(4);
  const seen = async (p: Page, images: string, name: string) => {
    for (const img of await p.locator(images).all()) await img.scrollIntoViewIfNeeded();
    await expect.poll(() => p.locator(images).evaluateAll((all) => all.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true);
    await p.locator(images).first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
    if (shots) await p.screenshot({ path: join(shots, `${name}.png`) });
  };
  await seen(page, '[data-testid="project-renders"] img', 'gpu-4-project');
  await page.setViewportSize({ width: 390, height: 844 });
  await seen(page, '[data-testid="project-renders"] img', 'gpu-4-project-390');
  await page.setViewportSize({ width: 1440, height: 900 });
  const form = page.getByTestId('project-presentation');
  await form.getByLabel('Sunum başlığı').fill('İlk sunum');
  for (const box of await page.getByTestId('presentation-project-renders').getByRole('checkbox').all()) await box.check();
  await form.getByRole('button', { name: 'Sunumu yayınla' }).click();
  await expect(form.getByTestId('presentation-versions')).toContainText('İlk sunum', { timeout: 60_000 });
  for (const [name, viewport] of [['gpu-5-client', { width: 1440, height: 900 }], ['gpu-5-client-390', { width: 390, height: 844 }]] as const) {
    const client = await open(browser, undefined, viewport);
    await client.page.goto(`/share/project/${share.token}`);
    await expect(client.page.locator('img[alt^="Render "]')).toHaveCount(4);
    await seen(client.page, 'img[alt^="Render "]', name);
    expect(client.errors).toEqual([]);
    await client.page.context().close();
  }
  expect(errors).toEqual([]);
  await page.context().close();
});

test('a GPU lost while the floor plan is open needs no mark: the 3D view and its render are as before', async ({ browser, request }) => {
  const { accessToken, designId } = await furnishedRoom(request);
  const { page, errors } = await openEditor(browser, accessToken, designId);
  await inStore(page, 'const s = store.getState(); store.setState({ scene: { ...s.scene, cameras: arg } });', CAMERAS);
  /** The render of the first camera, then the live view on that camera. */
  const pictures = async (name: string) => {
    const render = await singleRender(page, CAMERAS[0]!.name);
    await page.getByRole('button', { name: 'Kapat' }).click();
    await expect(page.getByTestId('render-view')).toBeHidden();
    await page.waitForTimeout(3000);
    const hidden = await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
    const live = await page.locator('canvas').first().screenshot({ animations: 'disabled' });
    await hidden.evaluate((e) => e.remove());
    keep(`loss-${name}-render.png`, render);
    keep(`loss-${name}-live.png`, live);
    return { render, live };
  };
  const before = await pictures('before');
  await inStore(page, "store.getState().setCameraMode('FLOOR_PLAN')");
  await page.waitForTimeout(2000); // React Three Fiber ends the old canvas's context 500 ms later
  const root = await browser.newBrowserCDPSession();
  const gpuProcess = async () => (await root.send('SystemInfo.getProcessInfo')).processInfo.find((p) => p.type === 'GPU')?.id;
  const old = await gpuProcess();
  await root.send('Browser.crashGpuProcess').catch(() => undefined);
  await expect.poll(async () => { const now = await gpuProcess(); return now !== undefined && now !== old; }, { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(2000);
  await inStore(page, "store.getState().setCameraMode('ORBIT')");
  await page.waitForTimeout(3000);
  const after = await pictures('after');
  expect(await inStore(page, 'return store.getState().gpuLost', undefined, '/src/editor/render/renderUi.store.ts', 'useRenderUi')).toBe(false);
  const [render, live] = [await difference(page, before.render, after.render), await difference(page, before.live, after.live)];
  console.log(`[batch-render] after a loss behind the floor plan: render ${JSON.stringify(render)}, live view ${JSON.stringify(live)}`);
  expect(render.mean).toBeLessThan(2);
  expect(live.mean).toBeLessThan(1);
  expect(errors).toEqual([]);
  await page.context().close();
});
