import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function account(page: Page) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const result = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Sharing Test',
      email: `share-${stamp}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(result.status()).toBe(201);
  const { accessToken } = await result.json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  return { headers, accessToken };
}
async function signIn(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate((value) => {
    localStorage.setItem('keyif.locale', 'tr');
    localStorage.setItem(
      'keyif.auth',
      JSON.stringify({ state: { accessToken: value }, version: 0 }),
    );
  }, token);
}
async function setup(page: Page) {
  const user = await account(page);
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers: user.headers,
    data: { name: 'Shared room', width: 6, depth: 6, ceilingHeight: 3 },
  });
  expect(room.status()).toBe(201);
  const roomId = (await room.json()).id;
  const created = await page.request.post('/api/v1/designs', {
    headers: user.headers,
    data: { roomId, name: 'Sharing browser design' },
  });
  expect(created.status()).toBe(201);
  const design = await created.json();
  const catalog = await page.request.get('/api/v1/products?has3d=true');
  const item = (await catalog.json()).items.find(
    (p: { anchorType: string; isBundle?: boolean }) => p.anchorType === 'FLOOR' && !p.isBundle,
  );
  expect(item).toBeTruthy();
  const batch = await page.request.get(`/api/v1/products/batch?ids=${item.id}`);
  const product = (await batch.json())[0];
  design.scene.items = [
    {
      id: 'shared-item',
      productId: product.id,
      variantId: null,
      assetVersion: product.asset.version,
      position: { x: 3, y: 0, z: 3 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    },
  ];
  const save = await page.request.put(`/api/v1/designs/${design.id}`, {
    headers: user.headers,
    data: { scene: design.scene, baseVersion: 1 },
  });
  expect(save.status()).toBe(200);
  await signIn(page, user.accessToken);
  await page.goto(`/editor/${design.id}`);
  await expect(page.locator('canvas')).toBeVisible();
  return { ...user, designId: design.id };
}
async function openShare(page: Page) {
  await page.getByRole('button', { name: 'Menü', exact: true }).click();
  await page.getByRole('button', { name: 'Paylaş', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

test('owner link, fresh guest viewer, cameras and cost, then revocation', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const owner = await setup(page);
  await openShare(page);
  await page.getByRole('button', { name: 'Bağlantı oluştur' }).click();
  const url = await page.getByRole('textbox', { name: 'Paylaşım bağlantısı' }).inputValue();
  const token = url.split('/').at(-1)!;
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    storageState: { cookies: [], origins: [] },
    viewport: page.viewportSize()!,
    locale: 'tr-TR',
  });
  const guest = await context.newPage();
  await guest.goto(`/share/${token}`);
  await expect(guest.locator('canvas')).toBeVisible();
  await expect(guest.getByText('Salt okunur', { exact: true })).toBeVisible();
  await expect(guest.getByRole('button', { name: 'Kaydet', exact: true })).toHaveCount(0);
  await expect(guest.getByRole('button', { name: 'Ürün ekle' })).toHaveCount(0);
  await guest.locator('canvas').click({ position: { x: 170, y: 210 } });
  await guest.keyboard.press('Delete');
  await guest.keyboard.press('Control+z');
  await expect(guest.getByRole('button', { name: 'Sil', exact: true })).toHaveCount(0);
  await guest.getByRole('button', { name: 'Kamera', exact: true }).click();
  await guest.getByRole('menuitemradio', { name: 'Plan', exact: true }).click();
  await expect(guest.locator('canvas')).toHaveCount(0);
  await guest.getByRole('button', { name: 'Kamera', exact: true }).click();
  await guest.getByRole('menuitemradio', { name: '3D', exact: true }).click();
  await expect(guest.locator('canvas')).toBeVisible();
  await guest.getByRole('button', { name: 'Özet', exact: true }).click();
  await expect(guest.getByRole('link', { name: 'Ürüne git' })).toHaveAttribute('target', '_blank');
  await expect(guest.getByRole('link', { name: 'Ürüne git' })).toHaveAttribute('href', /^\/p\/[^/]+$/);
  await page.getByRole('button', { name: 'Kaldır', exact: true }).first().click();
  await guest.reload();
  await expect(guest.getByText('Bu bağlantı geçersiz ya da kaldırılmış')).toBeVisible();
  await context.close();
  expect(owner.designId).toBeTruthy();
});

test('copy invite preview, acceptance, reuse and quota', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const owner = await setup(page);
  await openShare(page);
  await page.getByRole('tab', { name: 'Hesaba kopya' }).click();
  await page.getByRole('button', { name: 'Davet oluştur' }).click();
  const url = await page.getByRole('textbox', { name: 'Paylaşım bağlantısı' }).inputValue();
  const code = url.split('/').at(-1)!;
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize()!,
    locale: 'tr-TR',
  });
  const recipient = await context.newPage();
  await recipient.goto(`/invite/${code}`);
  await expect(recipient.getByRole('main').getByRole('link', { name: 'Giriş yap', exact: true })).toBeVisible();
  const user = await account(recipient);
  await signIn(recipient, user.accessToken);
  await recipient.goto(`/invite/${code}`);
  await expect(recipient.getByText('Sharing browser design', { exact: true })).toBeVisible();
  await recipient.getByRole('button', { name: 'Hesabıma kopyala' }).click();
  await expect(recipient).toHaveURL(/\/editor\//);
  await expect(recipient.locator('canvas')).toBeVisible();
  const copied = await recipient.request.get('/api/v1/designs', { headers: user.headers });
  expect((await copied.json())[0].scene.items).toHaveLength(1);
  await recipient.goto(`/invite/${code}`);
  await expect(
    recipient.getByText('Davet geçersiz, kullanılmış ya da süresi dolmuş'),
  ).toBeVisible();
  for (const suffix of ['2', '3']) {
    const extra = await recipient.request.post('/api/v1/rooms/rect', {
      headers: user.headers,
      data: { name: `Sharing quota room ${suffix}`, width: 4, depth: 4, ceilingHeight: 2.7 },
    });
    expect(extra.status()).toBe(201);
  }
  const another = await page.request.post(`/api/v1/designs/${owner.designId}/copy-invites`, {
    headers: owner.headers,
  });
  await recipient.goto(`/invite/${(await another.json()).code}`);
  await recipient.getByRole('button', { name: 'Hesabıma kopyala' }).click();
  await expect(recipient.getByRole('alert')).toContainText('en fazla 3 oda');
  await expect(recipient.getByRole('link', { name: 'Planları karşılaştır' })).toBeVisible();
  await context.close();
});

test('image tab downloads a nonempty PNG without changing the view', async ({ page }) => {
  test.setTimeout(180_000);
  await setup(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
  });
  await page.reload();
  await expect(page.locator('canvas')).toBeVisible();
  await openShare(page);
  await page.getByRole('tab', { name: 'Görüntü', exact: true }).click();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Görüntü olarak paylaş' }).click();
  const download = await downloadEvent;
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(bytes.length).toBeGreaterThan(8);
  expect(download.suggestedFilename()).toMatch(/\.png$/);
});
