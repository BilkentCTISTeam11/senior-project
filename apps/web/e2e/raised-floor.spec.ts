import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Raised Floor Test',
      email: `raised-floor-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Platform test room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Platform test design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  const productsResponse = await page.request.get('/api/v1/products?pageSize=40&has3d=true');
  expect(productsResponse.ok()).toBeTruthy();
  const catalog = (await productsResponse.json()) as {
    items: { name: string; anchorType: string; width: number; depth: number; height: number }[];
  };
  const product = catalog.items.find(
    (p) => p.anchorType === 'FLOOR' && p.width <= 2 && p.depth <= 2 && p.height <= 2.5,
  );
  expect(product).toBeDefined();
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { roomId, designId, headers, product: product! };
}

test('raised area and placed item level survive save and reload', async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const { roomId, designId, headers, product } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
  const sheet = page.getByRole('dialog', { name: 'Odayı özelleştir' });
  // Scoped to this section: the dropped-ceiling area below (§15) reuses the same "Alan ekle" label.
  const raised = sheet.getByRole('region', { name: 'Yükseltilmiş alan' });
  await raised.getByRole('button', { name: 'Alan ekle' }).click();
  await raised.getByRole('spinbutton', { name: 'X konumu (soldan, cm)' }).fill('50');
  await raised.getByRole('spinbutton', { name: 'Z konumu (üstten, cm)' }).fill('50');
  await raised.getByRole('spinbutton', { name: 'Genişlik (cm)' }).fill('320');
  await raised.getByRole('spinbutton', { name: 'Derinlik (cm)' }).fill('250');
  await raised.getByRole('spinbutton', { name: 'Yükseklik (cm)' }).fill('15');
  if (test.info().project.name === 'mobile') {
    for (const input of await raised.getByRole('spinbutton').all()) {
      const box = await input.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
  }
  await sheet.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(sheet.getByText('Oda ölçüleri güncellendi.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();

  const pickView = async (name: string) => {
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await pickView('Plan');
  await expect(page.getByTestId('raised-area-plan')).toContainText('+15 cm');
  await pickView('3D');

  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalogSheet = page.getByRole('dialog', { name: 'Katalog' });
  await catalogSheet.getByRole('searchbox', { name: 'Ara' }).fill(product.name);
  await catalogSheet.locator('button').filter({ hasText: product.name }).first().click();
  // 60-G: on a phone the add leaves the catalogue at small instead of closing it; close it here.
  if (isMobile) await catalogSheet.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(catalogSheet).toHaveCount(0);
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await pickView('Plan');
  await expect(page.getByTestId('raised-area-plan')).toContainText('+15 cm');

  const roomResponse = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
  expect(roomResponse.ok()).toBeTruthy();
  const savedRoom = (await roomResponse.json()) as {
    document: {
      raisedAreas: { x: number; z: number; width: number; depth: number; elevation: number }[];
    };
  };
  expect(savedRoom.document.raisedAreas).toEqual([
    expect.objectContaining({ x: 0.5, z: 0.5, width: 3.2, depth: 2.5, elevation: 0.15 }),
  ]);
  const designResponse = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(designResponse.ok()).toBeTruthy();
  const savedDesign = (await designResponse.json()) as {
    scene: { items: { position: { y: number } }[] };
  };
  expect(savedDesign.scene.items).toHaveLength(1);
  expect(savedDesign.scene.items[0]!.position.y).toBeCloseTo(0.15);
});
