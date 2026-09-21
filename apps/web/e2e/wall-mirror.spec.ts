import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Wall Mirror Test',
      email: `wall-mirror-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Wall mirror room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Wall mirror design' },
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

test('a wall mirror has no way to be turned: its front always faces the room', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('ayna');
  await catalog.locator('button').filter({ hasText: 'Kemer Boy Aynası' }).first().click();

  // The mirror is selected right after it is added: its toolbar is up, without any turn control.
  await expect(page.getByRole('button', { name: 'Kaldır' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Çevir' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sola döndür' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sağa döndür' })).toHaveCount(0);
  // Nor does the keyboard turn it.
  await page.keyboard.press('r');
  await page.keyboard.press('Shift+r');

  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as { scene: { items: { anchor: string; rotationY: number }[] } };
  expect(design.scene.items).toHaveLength(1);
  expect(design.scene.items[0]?.anchor).toBe('WALL');
  expect(design.scene.items[0]?.rotationY).toBe(0);
});
