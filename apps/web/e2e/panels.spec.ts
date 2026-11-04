import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Panels Test',
      email: `panels-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Panels room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Panels design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { designId, headers };
}

test('only one panel is open at a time: a tool from the menu replaces the catalog and back', async ({
  page,
  isMobile,
}) => {
  // On a phone the panel is a full-screen sheet that covers the tool rail, so there is nothing to click.
  test.skip(isMobile, 'the tool menu is behind the full-screen sheet on phones');
  test.setTimeout(90_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const catalogButton = page.getByRole('button', { name: /Ürün ekle/ });

  await catalogButton.click();
  await expect(page.getByRole('dialog', { name: 'Katalog' })).toBeVisible();

  // 60-F: the ceiling is a chip of "Duvar ve tavan", not a menu item.
  for (const tool of ['Zemin', 'Duvar ve tavan']) {
    // The menu opens over the open catalog and its items stay clickable.
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: tool, exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: tool })).toBeVisible();

    await catalogButton.click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: 'Katalog' })).toBeVisible();
  }
});
