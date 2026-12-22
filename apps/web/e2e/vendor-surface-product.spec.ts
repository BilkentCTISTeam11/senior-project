import { expect, test } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

test('vendor creates and publishes a surface material with a texture', async ({ page }) => {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const email = `surface-${stamp}@test.local`;
  const name = `E2E Parke ${stamp}`;
  const registered = await page.request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'Surface Vendor',
      email,
      password: 'password123',
      companyName: name,
      taxId: '1234567890',
      privacyConsent: true,
      location: { name: 'Merkez', address: 'Test Cad. 10', city: 'İstanbul' },
    },
  });
  expect(registered.ok()).toBeTruthy();
  const login = await page.request.post('/api/v1/auth/login', {
    data: { email: 'admin@keyif.local', password: seedAdminPassword() },
  });
  expect(login.ok()).toBeTruthy();
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const pending = await page.request.get(`/api/v1/admin/vendors?status=PENDING&q=${encodeURIComponent(email)}`, { headers });
  const vendor = (await pending.json()).items.find(
    (v: { user: { email: string } }) => v.user.email === email,
  );
  expect(vendor).toBeTruthy();
  expect(
    (
      await page.request.post(`/api/v1/admin/vendors/${vendor.id}/approve`, { headers, data: {} })
    ).ok(),
  ).toBeTruthy();
  const categories = await (await page.request.get('/api/v1/categories')).json();
  const root = categories.find((c: { slug: string }) => c.slug === 'yuzey-malzemeleri');
  const parquet = root.children.find((c: { slug: string }) => c.slug === 'parke');
  await page.goto('/login');
  await page.getByLabel('E-posta').fill(email);
  await page.getByLabel('Şifre').fill('password123');
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(page).toHaveURL('/vendor');
  await page.goto('/vendor/products/new');
  await page.getByRole('radio', { name: 'Yüzey malzemesi', exact: true }).check();
  await expect(page.getByText('3D model', { exact: true })).not.toBeVisible();
  await page.getByLabel('Ürün adı').fill(name);
  await page.getByLabel('Fiyat (₺ / m²)', { exact: true }).fill('240');
  await page.getByLabel('Ana kategori').selectOption(root.id);
  await page.getByLabel('Alt kategori').selectOption(parquet.id);
  await page.getByLabel('Genişlik (cm)').fill('100');
  await page.getByLabel('Derinlik (cm)').fill('100');
  await page.getByLabel('Yükseklik (cm)').fill('1');
  await page.getByRole('button', { name: 'Taslak kaydet', exact: true }).click();
  await expect(page).toHaveURL(/\/vendor\/products\/[0-9a-f-]+$/);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const file = { name: 'surface.png', mimeType: 'image/png', buffer: png };
  await page.getByLabel('Renk haritası', { exact: true }).setInputFiles(file);
  await expect(page.getByAltText('Renk haritası', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Medya & 3D', exact: true }).click();
  await page.locator('#product-photo-upload').setInputFiles(file);
  await expect(page.getByAltText('Ürün fotoğrafı 1')).toBeVisible();
  await page.getByRole('button', { name: 'Yayınla', exact: true }).click();
  await expect(page).toHaveURL('/vendor/products');
  await expect(page.getByTestId('vendor-product-row').filter({ hasText: name })).toContainText(
    'Aktif',
  );
});
