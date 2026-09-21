import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Layout Test', email: `e2e-layout-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Layout room', width: 4, depth: 3.5, ceilingHeight: 2.7, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Layout design' } });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  return designId;
}

test('the bottom row is a single row inside the screen and the Kamera menu stays on screen at every phone width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'sets its own viewports');
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  const row = page.getByTestId('editor-bottom-row');
  await expect(row).toBeVisible({ timeout: 30_000 });

  for (const width of [320, 360, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 800 });
    const boxes = await row.locator('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const { left, right, top, bottom } = button.getBoundingClientRect();
        return { name: button.getAttribute('aria-label'), left, right, top, bottom };
      }),
    );
    // Kamera · Görünümü sıfırla · Odada gez · Geri al · Yinele
    expect(boxes.length, `buttons at ${width} px`).toBe(5);
    expect(new Set(boxes.map((box) => Math.round(box.top))).size, `rows at ${width} px`).toBe(1);
    for (const box of boxes) {
      // Everything keeps the 12 px screen margin: nothing is pushed off the edge (was: undo, 6 px out at 390).
      expect(box.left, `${box.name} at ${width} px`).toBeGreaterThanOrEqual(11.5);
      expect(box.right, `${box.name} at ${width} px`).toBeLessThanOrEqual(width - 11.5);
    }
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5,
          `${a.name} overlaps ${b.name} at ${width} px`,
        ).toBe(false);

    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    const menu = await page.getByRole('menu').boundingBox();
    expect(menu!.x, `camera menu at ${width} px`).toBeGreaterThanOrEqual(0);
    expect(menu!.x + menu!.width, `camera menu at ${width} px`).toBeLessThanOrEqual(width);
    expect(menu!.y, `camera menu at ${width} px`).toBeGreaterThanOrEqual(0);
    await page.keyboard.press('Escape');
  }
});
