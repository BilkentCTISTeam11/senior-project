import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Task 65 part A: the browser page is locked while the editor is open (page pinch / double-tap zoom, text selection,
 * callout, overscroll, inputs under 16 px) and everything is restored on leaving. Chromium phone emulation shows the
 * CSS, the meta and the restore; iOS Safari's gesture events, input-focus zoom and the WKWebView props need a real
 * iPhone (see the task doc). Setup pattern as in mobile-editor-ux.spec.ts / room-height.spec.ts.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/65-evidence/${name}`;

async function inPage<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      return new Function('store', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

interface Listed {
  id: string;
  height: number;
  anchorType: string;
  has3d: boolean;
}

/** A 4.6 x 4.0 m room holding a ceiling lamp (its toolbar has the rotation and the "Sarkma" number fields). */
async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const listed = await page.request.get('/api/v1/products?category=avize-sarkit');
  const lamp = listed.ok()
    ? ((await listed.json()) as { items: Listed[] }).items.find((p) => p.anchorType === 'CEILING' && p.height < 1 && p.has3d)
    : undefined;
  test.skip(!lamp, 'seed chandelier not present');
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Lock', email: `lock-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Lock room', ceilingHeight: 2.85, width: 4.6, depth: 4.0, openings: [] },
  });
  expect(room.ok(), await room.text()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const created = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Lock design' } });
  expect(created.ok()).toBeTruthy();
  const { id: designId, version } = (await created.json()) as { id: string; version: number };
  const saved = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: [
          {
            id: 'c',
            productId: lamp!.id,
            variantId: null,
            assetVersion: 1,
            position: { x: 2.3, y: 2.85 - lamp!.height - 0.3, z: 2.0 },
            rotationY: 0,
            anchor: 'CEILING',
            origin: 'MANUAL',
          },
        ],
        floor: { key: 'floor/oak-light' },
        defaultWall: { key: 'wall/paint-white' },
        walls: [],
        openings: [],
        lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(store.getState().scene)'), { timeout: 20_000 }).toBe(true);
}

const css = (locator: Locator, property: string) =>
  locator.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
const px = async (locator: Locator, property: string) => parseFloat(await css(locator, property));
const viewportContent = (page: Page) =>
  page.evaluate(() => document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null);
const lockAttribute = (page: Page) => page.evaluate(() => document.documentElement.hasAttribute('data-editor-lock'));
const panel = (page: Page) => page.getByTestId('editor-sheet-panel');

/** One finger from `from` to `to` (CDP touch: Chrome turns it into touch events and a native scroll). */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 10) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let step = 1; step <= steps; step++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps, id: 1 }],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

async function openFullSheet(page: Page, sheet: 'room' | 'structures') {
  await inPage(page, 'store.getState().openSheet(arg); store.getState().setSheetSnap("full");', sheet);
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(400); // the 220 ms snap transition
}

test('phone: the lock rules apply to the root, HUD and sheets; fields stay selectable and at least 16 px', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'phone page lock');
  test.setTimeout(120_000);
  await setup(page);

  expect(await lockAttribute(page)).toBe(true);
  expect(await viewportContent(page)).toMatch(/minimum-scale=1, maximum-scale=1, user-scalable=no$/);
  expect(await css(page.locator('html'), 'overscroll-behavior-y')).toBe('none');
  expect(await css(page.locator('body'), 'overscroll-behavior-y')).toBe('none');
  expect(await css(page.locator('body'), 'overflow')).toBe('hidden');

  // Root, a HUD button and the canvas wrapper (which keeps its own touch-none).
  const root = page.getByTestId('editor');
  const hud = page.getByRole('button', { name: 'Özelleştir' });
  for (const element of [root, hud]) {
    expect(await css(element, 'touch-action')).toBe('pan-x pan-y');
    expect(await css(element, 'user-select')).toBe('none');
    // `-webkit-touch-callout` / `-webkit-tap-highlight-color` are iOS-only: Chromium does not compute them.
  }
  expect(await css(page.locator('.touch-none:has(> div > canvas)').first(), 'touch-action')).toBe('none');

  // Dimensions sheet: every field is selectable text and at least 16 px.
  await openFullSheet(page, 'room');
  const sheet = panel(page);
  expect(await css(sheet, 'touch-action')).toBe('pan-x pan-y');
  expect(await css(sheet, 'user-select')).toBe('none');
  const fields = sheet.locator('input:not([type=checkbox]):not([type=radio]):not([type=range]), select, textarea');
  expect(await fields.count()).toBeGreaterThan(2);
  for (const field of await fields.all()) {
    expect(await css(field, 'user-select')).toBe('text');
    expect(await px(field, 'font-size')).toBeGreaterThanOrEqual(16);
  }
  await page.screenshot({ path: evidence('dimensions-sheet-mobile.png') });

  // Structures sheet with one column added (its length, thickness and offset fields).
  await openFullSheet(page, 'structures');
  await page.getByRole('button', { name: 'Kolon ekle' }).click();
  await expect.poll(() => fields.count()).toBeGreaterThan(2);
  for (const field of await fields.all()) {
    expect(await css(field, 'user-select')).toBe('text');
    expect(await px(field, 'font-size')).toBeGreaterThanOrEqual(16);
  }
  await page.waitForTimeout(300);
  await page.screenshot({ path: evidence('structures-sheet-mobile.png') });

  // The selection toolbar's number fields (rotation, drop): 16 px, selectable, wide enough for 4 to 5 digits.
  await inPage(page, 'store.getState().openSheet(null); store.getState().select("c");');
  const rotation = page.getByLabel('Dönüş açısı (derece)');
  const drop = page.getByTestId('drop-input');
  await expect(rotation).toBeVisible();
  await expect(drop).toBeVisible();
  for (const field of [rotation, drop]) {
    expect(await css(field, 'user-select')).toBe('text');
    expect(await px(field, 'font-size')).toBeGreaterThanOrEqual(16);
    expect(await px(field, 'width')).toBeGreaterThanOrEqual(60);
  }
  await rotation.fill('359.99');
  await drop.fill('1234');
  // The longest typed text is not clipped (the input scrolls only when its text is wider than the box).
  for (const field of [rotation, drop]) expect(await field.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: evidence('selection-toolbar-fields-mobile.png') });
  await rotation.blur();
});

test('phone: the plan SVG takes no page gestures', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone page lock');
  test.setTimeout(120_000);
  await setup(page);
  await inPage(page, 'store.getState().setCameraMode("FLOOR_PLAN");');
  const plan = page.getByTestId('floor-plan');
  await expect(plan).toBeVisible();
  expect(await css(plan, 'touch-action')).toBe('none');
});

test('phone: a sheet still scrolls with a touch drag', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone page lock');
  test.setTimeout(120_000);
  await setup(page);
  await inPage(page, 'store.getState().openSheet("room"); store.getState().setSheetSnap("half");');
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(400);
  const box = panel(page).locator('.overflow-y-auto').first();
  const scrolls = await box.evaluate((el) => el.scrollHeight > el.clientHeight + 20);
  expect(scrolls, 'the Dimensions content is taller than the half sheet').toBe(true);
  const area = (await box.boundingBox())!;
  const x = area.x + area.width / 2;
  await swipe(page, { x, y: area.y + area.height - 24 }, { x, y: area.y + 24 });
  await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBeGreaterThan(20);
  // The page itself did not move.
  expect(await page.evaluate(() => [window.scrollX, window.scrollY, visualViewport?.scale ?? 1])).toEqual([0, 0, 1]);
});

test('the lock is restored after leaving the editor for another app page', async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page);
  const original = await page.evaluate(() => {
    // The locked content is "<original>, minimum-scale=1, ..."; the original is what is left of it.
    const content = document.querySelector('meta[name="viewport"]')!.getAttribute('content')!;
    return content.replace(/, minimum-scale=1, maximum-scale=1, user-scalable=no$/, '');
  });
  expect(await lockAttribute(page)).toBe(true);
  expect(await viewportContent(page)).toContain('user-scalable=no');

  // Client-side navigation (no reload): the router unmounts the editor page.
  await page.evaluate(() => {
    history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByTestId('editor')).toHaveCount(0);
  expect(await lockAttribute(page)).toBe(false);
  expect(await viewportContent(page)).toBe(original);
  expect(original).not.toContain('maximum-scale');
  expect(await css(page.locator('html'), 'overflow')).not.toBe('hidden');
  expect(await css(page.locator('body'), 'overflow')).not.toBe('hidden');
  expect(await css(page.locator('body'), 'user-select')).not.toBe('none');
  expect(await css(page.locator('body'), 'touch-action')).toBe('auto');
});

test('desktop: input sizes and layout are unchanged by the lock', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop density');
  test.setTimeout(120_000);
  await setup(page);
  expect(await lockAttribute(page)).toBe(true);
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false);

  // The toolbar fields keep their compact desktop size (text-xs = 12 px; w-11 / w-10 = 44 / 40 px).
  await inPage(page, 'store.getState().select("c");');
  const rotation = page.getByLabel('Dönüş açısı (derece)');
  const drop = page.getByTestId('drop-input');
  await expect(rotation).toBeVisible();
  expect(await px(rotation, 'font-size')).toBe(12);
  expect(await px(rotation, 'width')).toBe(44);
  expect(await px(drop, 'font-size')).toBe(12);
  expect(await px(drop, 'width')).toBe(40);

  // A sheet field keeps the 15 px of the design system; fields stay selectable text.
  await inPage(page, 'store.getState().openSheet("room");');
  await expect(panel(page)).toBeVisible();
  const field = panel(page).locator('input[type=number], input[type=text]').first();
  expect(await px(field, 'font-size')).toBe(15);
  expect(await css(field, 'user-select')).toBe('text');
  expect(await px(page.getByTestId('editor'), 'width')).toBe(page.viewportSize()!.width);
});
