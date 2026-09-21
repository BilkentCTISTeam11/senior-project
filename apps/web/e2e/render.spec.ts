import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Render Test', email: `e2e-render-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Render room', width: 4, depth: 3.5, ceilingHeight: 2.7, openings: [] },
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
