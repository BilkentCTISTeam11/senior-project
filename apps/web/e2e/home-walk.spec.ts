import { expect, test, type Page } from '@playwright/test';
import { collectErrors, premiumCustomer, seedNestedPair, seedTwoLevelHome, signIn } from './homeSeed';

/**
 * P3-7 S11d: walking in villas (docs/tasks/mobile/P3-7-S11-villa-walk.md, Rev 2). WRITTEN, NOT RUN (no browser was available when it was written).
 * The seeded home is `seedTwoLevelHome`: an 8 x 4 m stair hall and a 6 x 4 m salon on the ground level (0.2 m apart, so the hall and the salon have
 * NO shared wall and no door portal between them: the room list is the way across), a bedroom above the hall, a straight stair from the hall.
 * Assumes: the engine finds a valid spawn in one of the ground rooms (the point 0.6 m inside a door on wall 0), a held W moves the walker (the
 * frame loop writes `data-pose="x,z"` on `walk-overlay` without a React render, so the poll reads it), the test ids `overview-walk-enter`,
 * `walk-overlay`, `walk-rooms-toggle`, `walk-room-<spaceId>`, `walk-status`, `walk-level`, `walk-exit`, and the Turkish texts "Gez" / "Çık" / "1. kat".
 * Not covered here (listed in the report): a flat inside a building (needs the buildings API), the touch joystick, a screenshot gate.
 */
// Evidence screenshots (WALK_SHOTS=1 only; not run in CI) and console errors of the walk.
const SHOTS = '/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/20edcab4-09fa-464e-a7fc-011b4a810820/scratchpad/walk-shots';
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.WALK_SHOTS === '1') await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
/** The room list is a sheet behind "Odalar": open it, pick the room (the sheet closes after the pick). */
const pickRoom = async (page: Page, spaceId: string): Promise<void> => {
  await page.getByTestId('walk-rooms-toggle').click();
  await page.getByTestId(`walk-room-${spaceId}`).click();
};
const poseOf = async (page: Page): Promise<string> => (await page.getByTestId('walk-overlay').getAttribute('data-pose')) ?? '';

test.describe('home walk (villa)', () => {
  test('Gez is shown, W walks, the room list teleports to the upper level, Escape leaves onto that room', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-walk');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    const errors = collectErrors(page);

    await page.goto(`/homes/${home.homeId}`);
    const overview = page.getByTestId('home-overview');
    await expect(overview.locator('canvas')).toBeVisible();
    const gez = page.getByTestId('overview-walk-enter');
    await expect(gez).toBeVisible();
    await expect(gez).toHaveText('Gez');
    await shot(page, `1-overview-gez-${test.info().project.name}`);

    await gez.click();
    await expect(page).toHaveURL(/walk=1/);
    const overlay = page.getByTestId('walk-overlay');
    await expect(overlay).toBeVisible();
    await expect(overview).toHaveAttribute('data-walking', 'true');
    await expect(overview.locator('canvas')).toHaveCount(1); // one WebGL context: the walk is inside the overview's canvas
    await expect(page.getByTestId('walk-status')).not.toHaveText('');
    await expect(page.getByTestId('walk-level')).toContainText('Zemin kat');
    await expect.poll(() => poseOf(page)).not.toBe(''); // the spawn wrote its pose
    // The walk fills the viewport (no page scroll needed to see the joystick) and the overlay stays slim.
    const viewport = page.viewportSize()!;
    const box = (await overview.boundingBox())!;
    expect(Math.round(box.y)).toBe(0);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(viewport.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight || getComputedStyle(document.body).overflow === 'hidden')).toBe(true);
    await expect(page.getByTestId('walkthrough-controls')).toBeInViewport();
    expect((await page.getByTestId('walk-bar').boundingBox())!.height).toBeLessThan(80);
    await expect(page.getByTestId('walk-rooms')).toHaveCount(0); // collapsed behind "Odalar"
    await page.waitForTimeout(800);
    await shot(page, `2-entered-${test.info().project.name}`);

    // Hold W: the pose changes (the walker leaves the spawn).
    const before = await poseOf(page);
    await page.keyboard.down('KeyW');
    await expect.poll(() => poseOf(page), { timeout: 5_000 }).not.toBe(before);
    await page.waitForTimeout(2000);
    await shot(page, `3-walked-2s-${test.info().project.name}`);
    await page.keyboard.up('KeyW');
    await page.screenshot({ path: 'test-results/home-walk-ground.png' });

    // The stair hall: the teleport puts the walker in front of the stair foot looking up the flight, so a held W climbs it end to end.
    await pickRoom(page, home.hallId);
    await expect(page.getByTestId('walk-status')).toContainText('Merdiven holü');
    await expect(page.getByTestId('walk-level')).toContainText(home.lowerLevelName);
    await page.waitForTimeout(500);
    await shot(page, `4-stair-hall-before-${test.info().project.name}`);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(2000);
    await shot(page, `4a-on-the-stair-${test.info().project.name}`);
    await expect(page.getByTestId('walk-level')).toContainText(home.upperLevelName, { timeout: 15_000 }); // the level indicator changes: the climb works
    await page.keyboard.up('KeyW');
    await shot(page, `4b-top-of-the-stair-${test.info().project.name}`);

    // The salon has no portal from the hall: the room list is the way. The upper bedroom is on another level.
    await pickRoom(page, home.upperId);
    await expect(page).toHaveURL(new RegExp(`at=${home.upperId}`));
    await expect(page.getByTestId('walk-status')).toContainText('Yatak odası');
    await expect(page.getByTestId('walk-level')).toContainText(home.upperLevelName);
    await page.screenshot({ path: 'test-results/home-walk-upper.png' });
    await shot(page, `4c-upper-${test.info().project.name}`);

    // Escape leaves: the walk and `at` are gone from the address and the overview shows the room the walker stood in.
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await expect(page).not.toHaveURL(/walk=/);
    await expect(page).not.toHaveURL(/[?&]at=/);
    await expect(page).toHaveURL(new RegExp(`room=${home.upperId}`));
    await expect(overview).toHaveAttribute('data-stage', 'room');
    await expect(overview).not.toHaveAttribute('data-walking', 'true');
    await expect(page.getByTestId('overview-room-card')).toContainText('Yatak odası');
    expect(errors).toEqual([]);
  });

  test('a link with walk=1&at= opens the walk in that room; the Çık button leaves', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-walk-link');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    const errors = collectErrors(page);

    await page.goto(`/homes/${home.homeId}?walk=1&at=${home.salonId}`);
    await expect(page.getByTestId('walk-overlay')).toBeVisible();
    await expect(page.getByTestId('walk-status')).toContainText('Salon');
    await page.waitForTimeout(800);
    await shot(page, `5-link-walk-${test.info().project.name}`);
    await page.getByTestId('walk-exit').click();
    await expect(page.getByTestId('walk-overlay')).toHaveCount(0);
    await expect(page).not.toHaveURL(/walk=/);
    await expect(page).toHaveURL(new RegExp(`room=${home.salonId}`));
    expect(errors).toEqual([]);
  });

  test('Gez is hidden on a single-level home', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-walk-flat');
    const home = await seedNestedPair(request, customer);
    await signIn(page, customer);

    await page.goto(`/homes/${home.homeId}`);
    await expect(page.getByTestId('home-overview').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('overview-walk-enter')).toHaveCount(0);
    // walk=1 on a home that cannot be walked changes nothing (no overlay)
    await page.goto(`/homes/${home.homeId}?walk=1`);
    await expect(page.getByTestId('home-overview').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('walk-overlay')).toHaveCount(0);
  });

  /**
   * P3-7 S11e: the phone. The app loads `/embed/home/:id` in a WebView; here the same page is loaded with the two things the app injects before
   * any script runs (`ReactNativeWebView`, `__KEYIF_HOST__`). WRITTEN, NOT RUN. Mobile project only (a touch device).
   */
  test('phone embed: Gez on a villa, the touch joystick walks, the host Back leaves the walk first', async ({ page, request }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'the phone embed case runs on the touch (mobile) project');
    const customer = await premiumCustomer(request, 'e2e-home-walk-embed');
    const home = await seedTwoLevelHome(request, customer);
    const errors = collectErrors(page);
    await page.addInitScript((accessToken) => {
      const posted: unknown[] = [];
      (window as unknown as { __posted: unknown[] }).__posted = posted;
      window.ReactNativeWebView = { postMessage: (raw: string) => { posted.push(JSON.parse(raw)); } };
      window.__KEYIF_HOST__ = { accessToken, locale: 'tr' };
    }, customer.accessToken);
    const posted = () => page.evaluate(() => (window as unknown as { __posted: { type: string; path?: string }[] }).__posted);
    const hostBack = () => page.evaluate(() => window.__keyifHostReceive?.({ type: 'host/back' }));

    await page.goto(`/embed/home/${home.homeId}`);
    const overview = page.getByTestId('home-overview');
    await expect(overview.locator('canvas')).toBeVisible();
    const gez = page.getByTestId('overview-walk-enter');
    await expect(gez).toBeVisible();
    await expect(gez).toHaveText('Gez');
    await shot(page, 'embed-1-overview');

    await gez.tap();
    await expect(page.getByTestId('walk-overlay')).toBeVisible();
    await expect(overview).toHaveAttribute('data-walking', 'true');
    await expect(overview.locator('canvas')).toHaveCount(1);
    await expect.poll(() => poseOf(page)).not.toBe('');
    // The WebView's own gestures never take the joystick or the look drag: the walk layer is `touch-action: none` and fills the viewport.
    expect(await overview.evaluate((el) => getComputedStyle(el).touchAction)).toBe('none');
    const viewport = page.viewportSize()!;
    expect(Math.round((await overview.boundingBox())!.height)).toBeGreaterThanOrEqual(viewport.height - 1);
    await expect(page.getByTestId('walkthrough-controls')).toBeInViewport();
    expect((await posted()).map((m) => m.type)).toEqual(['ready']); // entering the walk tells the app nothing

    // The touch joystick (a held push to the top) moves the walker.
    const stick = page.getByRole('group', { name: 'Hareket joystick\'i' });
    const box = (await stick.boundingBox())!;
    const before = await poseOf(page);
    await stick.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
    await stick.dispatchEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: box.x + box.width / 2, clientY: box.y + 8 });
    await expect(stick).toHaveAttribute('data-dir', 'forward');
    await expect.poll(() => poseOf(page), { timeout: 5_000 }).not.toBe(before);
    await shot(page, 'embed-2-walking');
    await stick.dispatchEvent('pointerup', { pointerId: 7, pointerType: 'touch' });
    await expect(stick).toHaveAttribute('data-dir', 'idle');

    // Drag on the canvas turns the view (a finger, no pointer lock).
    const yawBefore = await page.getByTestId('walk-overlay').getAttribute('data-yaw');
    const canvas = (await overview.locator('canvas').boundingBox())!;
    await page.touchscreen.tap(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await overview.locator('canvas').dispatchEvent('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: canvas.x + 200, clientY: canvas.y + 300 });
    await overview.locator('canvas').dispatchEvent('pointermove', { pointerId: 9, pointerType: 'touch', clientX: canvas.x + 120, clientY: canvas.y + 300 });
    await overview.locator('canvas').dispatchEvent('pointerup', { pointerId: 9, pointerType: 'touch' });
    await expect.poll(() => page.getByTestId('walk-overlay').getAttribute('data-yaw')).not.toBe(yawBefore);

    // The app's Back (Android back / the app bar) leaves the walk first and answers `nav` with the page's own path (the screen stays).
    await hostBack();
    await expect(page.getByTestId('walk-overlay')).toHaveCount(0);
    await expect(overview).not.toHaveAttribute('data-walking', 'true');
    await expect(overview.locator('canvas')).toBeVisible();
    const navs = (await posted()).filter((m) => m.type === 'nav');
    expect(navs.at(-1)?.path).toContain(`/embed/home/${home.homeId}`);

    // Çık does the same and lands the overview on the room the walker stood in.
    await page.getByTestId('overview-walk-enter').tap();
    await expect(page.getByTestId('walk-overlay')).toBeVisible();
    await page.getByTestId('walk-exit').tap();
    await expect(page.getByTestId('walk-overlay')).toHaveCount(0);
    await expect(overview).toHaveAttribute('data-stage', 'room');
    expect(errors).toEqual([]);
  });

  test('phone embed: no Gez for a single-level home', async ({ page, request }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'the phone embed case runs on the touch (mobile) project');
    const customer = await premiumCustomer(request, 'e2e-home-walk-embed-flat');
    const home = await seedNestedPair(request, customer);
    await page.addInitScript((accessToken) => {
      window.ReactNativeWebView = { postMessage: () => {} };
      window.__KEYIF_HOST__ = { accessToken, locale: 'tr' };
    }, customer.accessToken);
    await page.goto(`/embed/home/${home.homeId}`);
    await expect(page.getByTestId('home-overview').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('overview-walk-enter')).toHaveCount(0);
  });

  /** P3-7 S7: portal culling is measured with `?perf=1` (dev server): the PerfMeter shows draw calls / triangles of the walk; `?cull=0` is "before". */
  test('culling A/B: the walk with ?perf=1 draws no more than without culling (numbers go to the console)', async ({ page, request }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'the numbers are a desktop reading');
    const customer = await premiumCustomer(request, 'e2e-home-walk-cull');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    const read = async (query: string): Promise<{ calls: number; triangles: number }> => {
      await page.goto(`/homes/${home.homeId}?walk=1&at=${home.hallId}&perf=1${query}`);
      await expect(page.getByTestId('walk-overlay')).toBeVisible();
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(1500);
      await page.keyboard.up('KeyW');
      await expect(page.getByTestId('perf-renderer')).toContainText('tris', { timeout: 10_000 }); // refreshed once a second
      const m = /(\d+)\s*draws\s*·\s*(\d+)\s*tris/.exec((await page.getByTestId('perf-renderer').textContent()) ?? '');
      return { calls: Number(m?.[1] ?? 0), triangles: Number(m?.[2] ?? 0) };
    };
    const after = await read('');
    const before = await read('&cull=0');
    console.info(`[S7 e2e] seeded villa, hall spawn: with culling ${JSON.stringify(after)}, without (?cull=0) ${JSON.stringify(before)}`);
    if (before.triangles > 0 && after.triangles > 0) expect(after.triangles).toBeLessThanOrEqual(before.triangles);
  });
});
