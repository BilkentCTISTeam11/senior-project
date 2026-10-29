import { expect, test } from '@playwright/test';

test('decor lives in the catalogue tree; the lighting shortcut opens its branch and allows the whole tree', async ({ page }) => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Catalog shortcuts', email: `catalog-shortcuts-${stamp}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = await registration.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers, data: { name: 'Catalog shortcut room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', {
    headers, data: { roomId: (await room.json() as { id: string }).id, name: 'Catalog shortcut design' },
  });
  expect(design.ok()).toBeTruthy();
  const { id } = await design.json() as { id: string };
  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  await page.goto(`/editor/${id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  // A6: Dekorasyon is no longer an editor tool; decor is reached from the catalogue tree.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Aydınlatma', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Dekorasyon', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
  const whole = page.getByRole('dialog', { name: 'Katalog', exact: true });
  await whole.getByRole('button', { name: 'Tekstil ve Dekor', exact: true }).click();
  // The sheet title stays the generic one on the branch and after Geri / Tümü (it used to stay "Dekorasyon").
  await expect(page.getByRole('dialog', { name: 'Katalog', exact: true })).toBeVisible();
  await whole.getByRole('button', { name: 'Geri', exact: true }).click();
  await expect(whole.getByRole('button', { name: 'Oturma', exact: true })).toBeVisible();
  await whole.getByRole('button', { name: 'Tekstil ve Dekor', exact: true }).click();
  await whole.getByRole('button', { name: 'Tümü', exact: true }).click();
  await expect(whole.getByRole('button', { name: 'Oturma', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Katalog', exact: true })).toBeVisible();
  await whole.getByRole('button', { name: 'Vazgeç', exact: true }).last().click();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const lighting = page.getByRole('dialog', { name: 'Aydınlatma', exact: true });
  await expect(lighting).toBeVisible();
  const lightingRequest = page.waitForRequest((request) => request.url().includes('/api/v1/products?') && new URL(request.url()).searchParams.get('category') === 'aydinlatma');
  await lighting.getByRole('button', { name: 'Aydınlatma ürünü ekle', exact: true }).click();
  await lightingRequest;
  const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
  await expect(catalog.getByText('Aydınlatma', { exact: true })).toBeVisible();
  await catalog.getByRole('button', { name: 'Geri', exact: true }).click();
  await expect(catalog.getByRole('button', { name: 'Oturma', exact: true })).toBeVisible();
});
