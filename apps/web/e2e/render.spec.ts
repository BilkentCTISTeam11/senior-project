import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(
  page: Page,
  openings: {
    wallIndex: number;
    type: string;
    width: number;
    height: number;
    sillHeight: number;
    offset: number;
  }[] = [],
) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Render Test', email: `e2e-render-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Render room', width: 4, depth: 3.5, ceilingHeight: 2.7, openings },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Render design' } });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  return designId;
}

/**
 * The other specs only check that a canvas exists. A scene that fails to draw (an unbound sampler in
 * a light, a NaN camera) leaves a flat or half-drawn canvas, which compresses far smaller than a
 * drawn, textured room: measured ~0.27 bytes per device pixel drawn vs ~0.04 broken.
 */
const MIN_BYTES_PER_PIXEL = 0.12;

test('a room with no lamps actually draws', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  const pixels = await canvas.evaluate((el) => (el as HTMLCanvasElement).width * (el as HTMLCanvasElement).height);
  expect(pixels).toBeGreaterThan(0);
  let density = 0;
  await expect
    .poll(async () => (density = (await canvas.screenshot()).length / pixels), { timeout: 40_000 })
    .toBeGreaterThan(MIN_BYTES_PER_PIXEL);
  console.log(`[render] ${test.info().project.name}: ${density.toFixed(3)} bytes per pixel`);
});

/**
 * Task 14: the floor/ceiling slab now has real thickness (its own underside/topside/edge), only
 * visible from outside the slab — dollhouse view is the one everyday way to see it. This doesn't
 * check the slab's shape (covered by `extrudeRoom` unit tests), only that switching to dollhouse
 * still draws a real scene rather than a blank or broken one (same signal as the test above).
 */
test('dollhouse view still draws a real scene with the floor/ceiling slab visible', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Maket görünümü', exact: true }).click();
  const pixels = await canvas.evaluate((el) => (el as HTMLCanvasElement).width * (el as HTMLCanvasElement).height);
  let density = 0;
  await expect
    .poll(async () => (density = (await canvas.screenshot()).length / pixels), { timeout: 40_000 })
    .toBeGreaterThan(MIN_BYTES_PER_PIXEL);
  console.log(`[render] ${test.info().project.name} dollhouse: ${density.toFixed(3)} bytes per pixel`);
});

/**
 * Task 17: the shell now casts real shadows onto itself for the exterior sun, via always-visible
 * shadow-only occluders on a dedicated three.js layer (see `RoomShell`'s `ShadowCaster` and
 * `Lights.tsx`). A light whose shadow map was never actually rendered leaves an unbound depth
 * sampler and blanks the whole canvas (same failure mode the other tests here guard against) — a
 * room with a window is the scenario most likely to trip that, since it is the one that puts the
 * shadow-only wall/reveal casters and the sun's shadow camera to real use.
 */
test('a room with a window still draws with the shell casting real shadows', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page, [
    { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4 },
  ]);
  await page.goto(`/editor/${designId}`);
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  const pixels = await canvas.evaluate(
    (el) => (el as HTMLCanvasElement).width * (el as HTMLCanvasElement).height,
  );
  expect(pixels).toBeGreaterThan(0);
  let density = 0;
  await expect
    .poll(async () => (density = (await canvas.screenshot()).length / pixels), { timeout: 40_000 })
    .toBeGreaterThan(MIN_BYTES_PER_PIXEL);
  console.log(
    `[render] ${test.info().project.name} window shadows: ${density.toFixed(3)} bytes per pixel`,
  );
});
