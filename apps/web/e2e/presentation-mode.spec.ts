import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * S1-02 presentation mode (clean shot) in the real editor: entry from the Kamera menu, nothing but the canvas under any point of
 * the screen once the exit button has faded (`elementsFromPoint` over a grid), the H4 shot (a chair selected and dragged with its
 * outline and W/D/H label, no toolbar), Escape restores the chrome; on a phone the first tap on the faded button reveals it and the
 * second leaves. No database or real API: every /api/v1 call is answered here (the chairs render as bounding-box proxies).
 * Run with `pnpm exec playwright test -c playwright.presentation.config.ts`.
 */
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ sub: 'pres-user', email: 'pres@test.local', role: 'USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
const line = { used: 0, limit: null };
const me = {
  id: 'pres-user', email: 'pres@test.local', name: 'Presentation Test', role: 'USER', emailVerified: true, onboardingSeen: true, locale: 'tr',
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
  id: 'd1', roomId: 'r1', name: 'Salon', version: 1, itemCount: 2, thumbnailUrl: null, scene, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', validation: { ok: true, issues: [], clearances: [] },
  cost: { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], total: 0, totalIndicative: false, missing: [] },
  features: { customFurniture: false, modular: false, savedCameras: true },
};
const room = { id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 21.3, ceilingHeight: 2.7, designCount: 1, document, updatedAt: '2026-01-01T00:00:00.000Z' };

async function mockApi(page: Page) {
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })]);
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    // Saves never land (the editor stays dirty, so the "unsaved" chrome is there to be hidden).
    if (route.request().method() !== 'GET') return json({ statusCode: 503, code: 'TEST_NO_SAVE' }, 503);
    if (path === '/designs/d1') return json(design);
    if (path === '/rooms/r1') return json(room);
    if (path === '/products/batch') return json([chairProduct]);
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
}

const probe = (page: Page) => page.evaluate(() => (window as unknown as { __keyifInspect: { probe: () => unknown } }).__keyifInspect.probe());

/** A module of the dev server's graph (the pattern of the other editor specs). */
async function inModule<T, A>(page: Page, path: string, exportName: string, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ path, exportName, fn, arg }) => {
      // Resolved once per page (a resource-list scan and a dynamic import per call are slow on the shared box).
      const cache = ((window as unknown as { __s1Modules?: Record<string, Record<string, unknown>> }).__s1Modules ??= {});
      if (!cache[path]) {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const url = resources.find((n) => n.includes(path));
        if (!url) throw new Error(`module ${path} not loaded`);
        cache[path] = await import(/* @vite-ignore */ url);
      }
      return new Function('store', 'arg', fn)(cache[path]![exportName], arg);
    },
    { path, exportName, fn, arg },
  ) as Promise<T>;
}
const inStore = <T, A = void>(page: Page, fn: string, arg?: A) => inModule<T, A>(page, '/src/editor/editor.store.ts', 'useEditorStore', fn, arg);

async function open(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await mockApi(page);
  // The shared dev box drops module loads now and then (net::ERR_NETWORK_CHANGED when other stacks change interfaces): reload.
  for (let attempt = 0; ; attempt++) {
    await page.goto('/editor/d1');
    const shown = await page.locator('canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (shown) break;
    if (attempt === 2) throw new Error('the editor canvas did not appear after three loads');
  }
  await expect.poll(() => probe(page), { timeout: 30_000 }).not.toBeNull();
  await expect.poll(() => inStore<number>(page, 'return store.getState().scene?.items.length ?? 0'), { timeout: 30_000 }).toBe(2);
  await settle(page);
}

/** Waits until the camera has not moved for a while (flight landed, damping done), then lets the wall fade finish. */
async function settle(page: Page) {
  let last = JSON.stringify(await probe(page));
  let still = 0;
  for (let i = 0; i < 80 && still < 4; i++) {
    await page.waitForTimeout(150);
    const now = JSON.stringify(await probe(page));
    still = now === last ? still + 1 : 0;
    last = now;
  }
  expect(still).toBeGreaterThanOrEqual(4);
  await page.waitForTimeout(800);
}

const cameraMenu = (page: Page) => page.getByRole('button', { name: 'Kamera', exact: true });
const exitButton = (page: Page) => page.getByRole('button', { name: 'Sunumdan çık' });
const presenting = (page: Page) => inStore<boolean>(page, 'return store.getState().presenting');
const exitOpacity = (page: Page) => exitButton(page).evaluate((el) => getComputedStyle(el).opacity);

async function enterFromMenu(page: Page) {
  await cameraMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sunum modu' }).click();
  await expect.poll(() => presenting(page)).toBe(true);
}

/** The chrome the editor shows in this design, none of which may be in the DOM in the mode (pointer-events-none ones included). */
async function expectNoChrome(page: Page) {
  for (const testId of ['save-button', 'running-total', 'summary-button', 'editor-bottom-row', 'placement-notice', 'issue-pills', 'kitchen-notice-toast'])
    await expect(page.getByTestId(testId)).toHaveCount(0);
  await expect(cameraMenu(page)).toHaveCount(0);
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Araçlar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Geri al' })).toHaveCount(0);
  // Every remaining button is the exit button.
  await expect(page.getByRole('button')).toHaveCount(1);
}

/** `elementsFromPoint` over a grid of the viewport: only the canvas (and its own wrappers), or the exit button in its corner. */
async function gridHitsOnlyCanvas(page: Page) {
  const offenders = await page.evaluate(() => {
    const canvas = window.document.querySelector('canvas')!;
    const exit = window.document.querySelector('[data-testid="presentation-exit"]');
    const out: string[] = [];
    const cols = 16;
    const rows = 12;
    for (let i = 0; i < cols; i++)
      for (let j = 0; j < rows; j++) {
        const x = ((i + 0.5) / cols) * window.innerWidth;
        const y = ((j + 0.5) / rows) * window.innerHeight;
        for (const el of window.document.elementsFromPoint(x, y)) {
          if (el === canvas || el.contains(canvas) || (exit && exit.contains(el))) continue;
          out.push(`${Math.round(x)},${Math.round(y)}: <${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`);
        }
      }
    return out;
  });
  expect(offenders).toEqual([]);
}

/**
 * The grid above misses chrome that ignores the pointer (`pointer-events: none` wins over `elementsFromPoint`): every element under the
 * editor root that a viewer could see — a box larger than zero, computed `visibility: visible`, opacity above zero along its
 * ancestors — must be the canvas, its own wrappers, what renders beside it in its R3F container (in-scene labels), the exit button
 * or a `.sr-only` live region. A planted `pointer-events: none` badge proves the check sees what the grid cannot.
 */
async function noVisibleChrome(page: Page) {
  const scan = () =>
    page.evaluate(() => {
      const root = window.document.querySelector('[data-testid="editor"]')!;
      const canvas = root.querySelector('canvas')!;
      const scene = canvas.parentElement!;
      const exit = root.querySelector('[data-testid="presentation-exit"]');
      const opacity = (el: Element) => {
        let value = 1;
        for (let at: Element | null = el; at && at !== root.parentElement; at = at.parentElement) value *= Number(getComputedStyle(at).opacity);
        return value;
      };
      const out: string[] = [];
      for (const el of root.querySelectorAll('*')) {
        if (el === canvas || el.contains(canvas) || scene.contains(el) || (exit && exit.contains(el)) || el.closest('.sr-only')) continue;
        const box = el.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) continue;
        if (getComputedStyle(el).visibility !== 'visible' || opacity(el) <= 0) continue;
        out.push(`<${el.tagName.toLowerCase()} id="${el.id}" class="${el.getAttribute('class') ?? ''}" testid="${el.getAttribute('data-testid') ?? ''}">`);
      }
      return out;
    });
  expect(await scan()).toEqual([]);
  await page.evaluate(() => {
    const badge = window.document.createElement('div');
    badge.id = 's1-planted-badge';
    badge.setAttribute('style', 'position:absolute;left:40px;top:40px;width:80px;height:20px;pointer-events:none;background:#fff');
    window.document.querySelector('[data-testid="editor"]')!.append(badge);
  });
  expect((await scan()).join('\n')).toContain('id="s1-planted-badge"');
  await page.evaluate(() => window.document.getElementById('s1-planted-badge')?.remove());
}

/** Pixels of the selection outline's green (#47664a) in a viewport screenshot, counted in the page (no PNG library here). */
async function outlinePixels(page: Page): Promise<number> {
  const png = (await page.screenshot({ animations: 'disabled' })).toString('base64');
  return page.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: px } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i]! - 71) < 16 && Math.abs(px[i + 1]! - 102) < 16 && Math.abs(px[i + 2]! - 74) < 16) count++;
    return count;
  }, png);
}

interface Probe {
  position: number[];
  target: number[];
  fov: number;
}

/**
 * The screen point of a floor item's middle, projected through the live camera (the dev probe's pose; the orbit camera has no
 * roll), then confirmed by the store's hover; a small sweep around it covers a near miss.
 */
async function findItem(page: Page, id: string, centre: [number, number, number]): Promise<{ x: number; y: number }> {
  const box = (await page.locator('canvas').first().boundingBox())!;
  const pose = (await probe(page)) as Probe;
  const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]!);
  const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);
  const norm = (a: number[]) => a.map((v) => v / Math.hypot(...a));
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const forward = norm(sub(pose.target, pose.position));
  const right = norm(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const d = sub(centre, pose.position);
  const depth = dot(d, forward);
  const half = Math.tan((pose.fov * Math.PI) / 180 / 2);
  const ndcX = dot(d, right) / (depth * half * (box.width / box.height));
  const ndcY = dot(d, up) / (depth * half);
  const guess = { x: box.x + ((ndcX + 1) / 2) * box.width, y: box.y + ((1 - ndcY) / 2) * box.height };
  const hovered = () => inStore<string | null>(page, 'return store.getState().hoveredItemId');
  for (const [dx, dy] of [[0, 0], [0, 12], [0, -12], [12, 0], [-12, 0], [0, 24], [0, -24], [24, 0], [-24, 0]] as const) {
    const at = { x: guess.x + dx, y: guess.y + dy };
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(100);
    if ((await hovered()) === id) return at;
  }
  throw new Error(`item ${id} not under the projected point ${Math.round(guess.x)},${Math.round(guess.y)}`);
}

test.describe('presentation mode', () => {
  test('desktop: a clean frame, the H4 drag with outline and size label, Escape restores', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop layout');
    await open(page);
    // The size label does not depend on the persisted "Ürün boyutları" preference (P4).
    await inStore(page, 'store.setState({ measurements: { room: true, dimensions: false, spacing: true } })');
    const at = await findItem(page, 'c0', [2.2, 0.45, 2]);
    await page.mouse.move(5, 5);

    await enterFromMenu(page);
    // Visible on entry (checked at once: the fade starts 2 s after entering), then gone from sight.
    expect(await exitOpacity(page)).toBe('1');
    await expectNoChrome(page);
    await expect(exitButton(page)).toHaveCount(1);
    await expect.poll(() => exitOpacity(page), { timeout: 5_000 }).toBe('0');
    await gridHitsOnlyCanvas(page);
    await noVisibleChrome(page);
    // A toast raised meanwhile is dropped (never shown, not shown on exit either).
    // (Checked in the toast store at once: its own 1.8 s timer would clear it anyway.)
    expect(
      await inModule<number, void>(page, '/src/components/ui/Toast.tsx', 'useToastStore', 'store.getState().show("S1-02 test toast"); return store.getState().toasts.length'),
    ).toBe(0);
    await expect(page.getByText('S1-02 test toast')).toHaveCount(0);

    // H4: select a chair (a canvas click still selects), drag it: outline and W/D/H label visible, no toolbar.
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => inStore<string | null>(page, 'return store.getState().selectedId')).toBe('c0');
    expect(await presenting(page)).toBe(true);
    await expect(page.getByRole('toolbar')).toHaveCount(0);
    for (const testId of ['item-measurement', 'item-measurement-depth', 'item-measurement-height']) await expect(page.getByTestId(testId)).toBeVisible();
    const before = await inStore<{ x: number; z: number }>(page, "const i = store.getState().scene.items.find((i) => i.id === 'c0'); return { x: i.position.x, z: i.position.z }");
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 90, at.y + 30, { steps: 12 });
    await expect.poll(() => inStore<boolean>(page, 'return store.getState().dragging')).toBe(true);
    for (const testId of ['item-measurement', 'item-measurement-depth', 'item-measurement-height']) await expect(page.getByTestId(testId)).toBeVisible();
    await expect(page.getByRole('toolbar')).toHaveCount(0);
    await expectNoChrome(page);
    const outlined = await outlinePixels(page);
    await page.mouse.up();
    const after = await inStore<{ x: number; z: number }>(page, "const i = store.getState().scene.items.find((i) => i.id === 'c0'); return { x: i.position.x, z: i.position.z }");
    expect(after).not.toEqual(before);
    expect(await presenting(page)).toBe(true);
    await expect(page.getByRole('toolbar')).toHaveCount(0);

    // The two switches: the outline (its green pixels) and the label go away, live.
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    const withOutline = await outlinePixels(page);
    expect(outlined).toBeGreaterThan(50); // mid-drag (the H4 frame)
    expect(withOutline).toBeGreaterThan(50);
    await inStore(page, "store.getState().setPresentationOption('outline', false); store.getState().setPresentationOption('sizeLabel', false)");
    await page.waitForTimeout(300);
    expect(await outlinePixels(page)).toBeLessThan(withOutline / 4);
    await expect(page.getByTestId('item-measurement')).toHaveCount(0);
    await inStore(page, "store.getState().setPresentationOption('outline', true); store.getState().setPresentationOption('sizeLabel', true)");

    // Escape (the item stays selected) leaves; the chrome is back and the item toolbar with it.
    await page.keyboard.press('Escape');
    await expect.poll(() => presenting(page)).toBe(false);
    await expect(exitButton(page)).toHaveCount(0);
    await expect(page.getByTestId('save-button')).toBeVisible();
    await expect(cameraMenu(page)).toBeVisible();
    await expect(page.getByTestId('editor-bottom-row')).toBeVisible();
    expect(await inStore<string | null>(page, 'return store.getState().selectedId')).toBe('c0');
    await expect(page.getByRole('toolbar').first()).toBeVisible();

    // P enters and leaves on the desktop too.
    await page.keyboard.press('p');
    await expect.poll(() => presenting(page)).toBe(true);
    await page.keyboard.press('p');
    await expect.poll(() => presenting(page)).toBe(false);
  });

  test('phone: entry from the menu, a clean frame, the first tap on the faded button reveals it, the second leaves', async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile', 'phone layout');
    await open(page);
    await enterFromMenu(page);
    await expectNoChrome(page);
    await expect.poll(() => exitOpacity(page), { timeout: 5_000 }).toBe('0');
    await gridHitsOnlyCanvas(page);
    await noVisibleChrome(page);
    // The button sits in the bottom-left corner, 44 px.
    const box = (await exitButton(page).boundingBox())!;
    expect(box.width).toBe(44);
    expect(box.x).toBeLessThan(40);
    expect(box.y + box.height).toBeGreaterThan(page.viewportSize()!.height - 60);
    // Raw touchscreen taps at the button's centre (a locator tap's actionability waits take seconds on the shared box, longer than
    // the 2 s the revealed button waits before fading again).
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.touchscreen.tap(centre.x, centre.y);
    expect(await presenting(page)).toBe(true);
    await expect.poll(() => exitOpacity(page)).toBe('1');
    // It fades again; tap once to reveal, then tap the visible button to leave.
    await expect.poll(() => exitOpacity(page), { timeout: 5_000 }).toBe('0');
    await page.touchscreen.tap(centre.x, centre.y);
    await expect(exitButton(page)).toHaveAttribute('data-revealed', 'true');
    expect(await presenting(page)).toBe(true);
    await page.touchscreen.tap(centre.x, centre.y);
    await expect.poll(() => presenting(page)).toBe(false);
    await expect(cameraMenu(page)).toBeVisible();
    await expect(page.getByTestId('save-button')).toBeVisible();
  });
});
