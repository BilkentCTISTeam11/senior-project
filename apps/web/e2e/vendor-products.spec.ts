import { expect, test, type APIRequestContext } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface CategoryNode {
  id: string;
  children: CategoryNode[];
}

async function approveVendor(request: APIRequestContext, email: string): Promise<void> {
  const login = await request.post('/api/v1/auth/login', {
    data: { email: 'admin@keyif.local', password: seedAdminPassword() },
  });
  expect(login.ok()).toBeTruthy();
  const { accessToken } = (await login.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };
  const vendorsResponse = await request.get(`/api/v1/admin/vendors?status=PENDING&q=${encodeURIComponent(email)}`, { headers });
  expect(vendorsResponse.ok()).toBeTruthy();
  const { items: vendors } = (await vendorsResponse.json()) as { items: Array<{ id: string; user: { email: string } }> };
  const vendor = vendors.find((candidate) => candidate.user.email === email);
  expect(vendor).toBeTruthy();
  const approval = await request.post(`/api/v1/admin/vendors/${vendor!.id}/approve`, {
    headers,
    data: {},
  });
  expect(approval.ok()).toBeTruthy();
}

function firstLeafPath(nodes: CategoryNode[], path: string[] = []): string[] {
  for (const node of nodes) {
    const next = [...path, node.id];
    if (node.children.length === 0) return next;
    const found = firstLeafPath(node.children, next);
    if (found.length) return found;
  }
  return [];
}

test.describe('vendor product management', () => {
  test('vendor creates, photographs, publishes, deactivates and deletes a product', async ({
    page,
  }) => {
    const suffix = stamp();
    const email = `e2e-products-${suffix}@test.local`;
    const productName = `E2E Ürün ${suffix}`;
    const registration = await page.request.post('/api/v1/auth/register-vendor', {
      data: {
        name: 'E2E Ürün Yetkilisi',
        email,
        password: 'password123',
        companyName: `E2E Ürün Mağazası ${suffix}`,
        taxId: '1234567890',
        privacyConsent: true,
        location: { name: 'Merkez', address: 'Test Cad. 10', city: 'İstanbul' },
      },
    });
    expect(registration.ok()).toBeTruthy();
    await approveVendor(page.request, email);

    const categoryResponse = await page.request.get('/api/v1/categories');
    expect(categoryResponse.ok()).toBeTruthy();
    const categoryPath = firstLeafPath((await categoryResponse.json()) as CategoryNode[]);
    expect(categoryPath.length).toBeGreaterThanOrEqual(1);

    await page.goto('/login');
    await page.getByLabel('E-posta').fill(email);
    await page.getByLabel('Şifre').fill('password123');
    await page.getByRole('button', { name: 'Giriş yap' }).click();
    await expect(page).toHaveURL('/vendor');
    await page.getByRole('link', { name: 'Ürünler' }).click();
    await page.getByRole('button', { name: 'Yeni ürün', exact: true }).click();

    await page.getByLabel('Ürün adı').fill(productName);
    await page.getByLabel('Açıklama').fill('Playwright ile oluşturulan ürün açıklaması.');
    await page.getByLabel('Fiyat (TRY)').fill('3499.90');
    const categoryLabels = ['Ana kategori', 'Alt kategori', 'Ürün türü'];
    for (const [level, categoryId] of categoryPath.entries()) {
      await page.getByLabel(categoryLabels[level]!, { exact: true }).selectOption(categoryId);
    }
    if (categoryPath.length < categoryLabels.length) {
      await expect(page.getByLabel(categoryLabels[categoryPath.length]!, { exact: true })).toHaveCount(0);
    }
    await page.getByLabel('Genişlik (cm)').fill('210');
    await page.getByLabel('Derinlik (cm)').fill('90');
    await page.getByLabel('Yükseklik (cm)').fill('85');
    await page.getByRole('button', { name: 'Taslak kaydet' }).click();
    await expect(page).toHaveURL(/\/vendor\/products\/[0-9a-f-]+$/);

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    await page.getByRole('tab', { name: 'Medya & 3D' }).click();
    await page
      .locator('#product-photo-upload')
      .setInputFiles({ name: 'product.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByText(/Yüklendi$/)).toBeVisible();
    await expect(page.getByAltText('Ürün fotoğrafı 1')).toBeVisible();
    await page.getByRole('button', { name: 'Yayınla', exact: true }).click();

    await expect(page).toHaveURL('/vendor/products');
    let row = page.getByTestId('vendor-product-row').filter({ hasText: productName });
    await expect(row).toContainText('Aktif');
    await row.getByRole('button', { name: 'Yayından kaldır' }).click();
    await expect(row).toContainText('Pasif');
    await row.getByRole('button', { name: 'Sil', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sil', exact: true }).click();
    row = page.getByTestId('vendor-product-row').filter({ hasText: productName });
    await expect(row).toHaveCount(0);
  });
});
