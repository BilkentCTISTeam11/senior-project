import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Wall Flip Test',
      email: `wall-flip-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Wall flip room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Wall flip design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  return { designId, headers };
}

test('wall mirror flips and persists as a half turn', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('ayna');
  await catalog.locator('button').filter({ hasText: 'Kemer Boy Aynası' }).first().click();

  const flip = page.getByRole('button', { name: 'Çevir' });
  await expect(flip).toHaveAttribute('aria-pressed', 'false');
  await flip.click();
  await expect(flip).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Kaydet' }).click();

  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as { scene: { items: { rotationY: number }[] } };
  expect(design.scene.items[0]?.rotationY).toBeCloseTo(Math.PI);

  await flip.click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const flippedBack = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  const restored = (await flippedBack.json()) as { scene: { items: { rotationY: number }[] } };
  expect(restored.scene.items[0]?.rotationY).toBe(0);
});
