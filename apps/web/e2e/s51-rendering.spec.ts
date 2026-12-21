import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const out = process.env.S51_RENDER_OUT;
const fixturePath = process.env.S51_RENDER_FIXTURE;
const mode = process.env.S51_RENDER_MODE;
type Pose = { id: string; position: { x: number; y: number; z: number }; rotationY: number };
type Fixture = { owner: { email: string; password: string }; designs: { living: { designId: string; scene: { items: Pose[] } } } };

test.use({ channel: 'chrome', launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }, viewport: { width: 1440, height: 960 }, locale: 'en-US' });

test('S5.1 catalogue network and real editor canvas', async ({ page, context, request }, info) => {
  test.skip(!out || !fixturePath || (mode !== 'before' && mode !== 'after') || info.project.name !== 'desktop');
  test.setTimeout(110_000);
  expect(new URL(info.project.use.baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  mkdirSync(out!, { recursive: true });
  const fixture = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  const login = await request.post('/api/v1/auth/login', { data: fixture.owner && { email: fixture.owner.email, password: fixture.owner.password } });
  expect(login.status()).toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };
  const captured = await request.get(`/api/v1/designs/${fixture.designs.living.designId}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  expect(captured.status()).toBe(200);
  const design = await captured.json() as { version: number; scene: { items: Pose[] } };
  await page.addInitScript((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    localStorage.setItem('keyif.locale', 'en');
  }, accessToken);

  const cdp = await context.newCDPSession(page);
  const urls = new Map<string, string>();
  const isGlb = (url: string) => /\.glb$/i.test(new URL(url).pathname);
  const clampUrl = (url: string) => { const u = new URL(url); return u.origin + u.pathname; };
  const rows: { id: string; url?: string; status?: number; originHeader?: string; type?: string; error?: string; cors?: string }[] = [];
  const logs: string[] = [];
  const parsed: Record<string, unknown> = {};
  let rendered: unknown = null;
  const requested = new Set<string>();
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', ({ requestId, request: row }) => {
    if (isGlb(row.url)) { urls.set(requestId, clampUrl(row.url)); requested.add(clampUrl(row.url)); }
  });
  cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode, headers }) => {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    rows.push({ id: requestId, status: statusCode, originHeader: h['access-control-allow-origin'], type: h['content-type'] });
  });
  cdp.on('Network.loadingFailed', ({ requestId, errorText, corsErrorStatus }) => {
    rows.push({ id: requestId, error: errorText, cors: corsErrorStatus?.corsError });
  });
  page.on('console', (event) => {
    if (event.type() === 'error' || event.type() === 'warning') {
      const msg = event.text();
      if (/CORS|asset failed|\.glb/.test(msg)) logs.push(msg.split('\n')[0]!.replace(/\?[^\s'"]*/g, ''));
    }
  });
  const glbReads: Promise<void>[] = [];
  page.on('response', (response) => {
    if (!isGlb(response.url()) || !response.ok()) return;
    glbReads.push((async () => {
      const buffer = await response.body();
      if (buffer.subarray(0, 4).toString('ascii') !== 'glTF') return;
      const length = buffer.readUInt32LE(12);
      const json = JSON.parse(buffer.subarray(20, 20 + length).toString('utf8')) as { meshes?: unknown[]; textures?: unknown[]; materials?: unknown[] };
      parsed[clampUrl(response.url())] = {
        sha256: createHash('sha256').update(buffer).digest('hex'), length: buffer.length,
        meshes: json.meshes?.length ?? 0, textures: json.textures?.length ?? 0, materials: json.materials?.length ?? 0,
      };
    })().catch(() => {}));
  });
  try {
    await page.goto(`/editor/${fixture.designs.living.designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(() => requested.size).toBeGreaterThan(0);
    if (mode === 'before') await expect.poll(() => rows.filter((row) => row.cors && urls.has(row.id)).length, { timeout: 25_000 }).toBeGreaterThan(0);
    else {
      await expect.poll(() => Object.keys(parsed).length, { timeout: 55_000 }).toBeGreaterThan(0);
      const summary = page.getByTestId('catalogue-model-summary').locator('summary');
      await expect(summary).toHaveAttribute('data-loading', 'false', { timeout: 55_000 });
      rendered = await page.getByTestId('catalogue-model-row').evaluateAll((rows, poses) =>
        rows.map((row) => {
          const item = poses.find((candidate) => candidate.id === row.getAttribute('data-item-id'));
          const geometry = row.getAttribute('data-geometry');
          return { id: item?.id, name: row.getAttribute('data-model-name'), state: row.getAttribute('data-state'),
            geometry: geometry ? JSON.parse(geometry) : undefined, pose: item?.position, expectedYaw: item?.rotationY };
        }), design.scene.items);
      const items = rendered as Array<{ state: string; geometry?: { meshes: number; worldPosition: number[]; worldYaw: number }; pose: { x: number; y: number; z: number }; expectedYaw: number }>;
      expect(items.length).toBeGreaterThanOrEqual(5);
      expect(items.every((item) => item.state === 'loaded' && (item.geometry?.meshes ?? 0) > 0)).toBe(true);
      for (const item of items) {
        expect(item.geometry!.worldPosition.map((n, i) => Math.abs(n - [item.pose.x, item.pose.y, item.pose.z][i]!)).every((n) => n < 0.001)).toBe(true);
        expect(Math.cos(item.geometry!.worldYaw - item.expectedYaw)).toBeCloseTo(1, 5);
      }
    }
    await Promise.all(glbReads);
  } finally {
    await page.locator('canvas').first().screenshot({ path: `${out}/canvas.png`, timeout: 6_000 }).catch(() => {});
    await page.screenshot({ path: `${out}/editor.png`, timeout: 6_000 }).catch(() => {});
    const diagnostic = mode === 'after' ? await page.getByTestId('catalogue-model-summary').allInnerTexts() : [];
    writeFileSync(`${out}/network.json`, JSON.stringify({ mode, sceneVersion: design.version, requested: [...requested], parsed, rendered, diagnostic,
      responses: rows.filter((row) => urls.has(row.id)).map((row) => ({ ...row, url: urls.get(row.id) })), logs }, null, 2));
  }
});

test('S5.1 a failed GLB is identified as a placeholder', async ({ page, request }, info) => {
  test.skip(!out || !fixturePath || mode !== 'after' || info.project.name !== 'desktop');
  test.setTimeout(80_000);
  expect(new URL(info.project.use.baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const fixture = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  const { email, password } = fixture.owner;
  const login = await request.post('/api/v1/auth/login', { data: { email, password } });
  expect(login.status()).toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };
  await page.addInitScript((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    localStorage.setItem('i18nextLng', 'en');
  }, accessToken);
  let missing: string | undefined;
  await page.route(/\/__renoda_catalogue\/products\/[^/]+\/assets\/[^/?]+\.glb$/, async (route) => {
    missing ??= route.request().url();
    if (route.request().url() === missing) await route.fulfill({ status: 404, body: 'Fixture: catalogue object unavailable' });
    else await route.continue();
  });
  await page.goto(`/editor/${fixture.designs.living.designId}`);
  const summary = page.getByTestId('catalogue-model-summary');
  await expect(summary.locator('summary')).toHaveAttribute('data-loading', 'false', { timeout: 55_000 });
  await summary.locator('summary').click();
  const errors = summary.locator('[data-state="error"]');
  await expect(errors.first()).toContainText(/showing placeholder|yer tutucu/i);
  expect(missing).toBeDefined();
  const rows = await errors.allTextContents();
  writeFileSync(`${out}/controlled-404.json`, JSON.stringify({ injectedStatus: 404, url: missing, placeholderRows: rows }, null, 2));
  await page.screenshot({ path: `${out}/controlled-404.png` });
});
