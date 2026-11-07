import { expect, test, type Page } from '@playwright/test';
import { type MaterialRef } from '@keyif/scene-schema';
import { type SurfaceCostLine } from '@keyif/scene-engine';

async function setup(page: Page) {
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const registered = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Surface editor test',
      email: `surface-editor-${stamp}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registered.ok()).toBeTruthy();
  const { accessToken } = (await registered.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const createdRoom = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Surface room', width: 3.2, depth: 3.6, ceilingHeight: 2.5 },
  });
  expect(createdRoom.ok()).toBeTruthy();
  const { id: roomId } = (await createdRoom.json()) as { id: string };
  const createdDesign = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Surface design' },
  });
  expect(createdDesign.ok()).toBeTruthy();
  const { id: designId } = (await createdDesign.json()) as { id: string };
  const oakResponse = await page.request.get('/api/v1/products/surface-demo-oak-parquet');
  const paintResponse = await page.request.get('/api/v1/products/surface-demo-white-paint');
  expect(oakResponse.ok()).toBeTruthy();
  expect(paintResponse.ok()).toBeTruthy();
  const oak = (await oakResponse.json()) as { id: string; price: number };
  const paint = (await paintResponse.json()) as { id: string; price: number };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { designId, headers, oak, paint };
}
async function openPanel(page: Page, name: string) {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  const panel = page.getByRole('dialog', { name, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}
async function closePanel(page: Page) {
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Kapat', exact: true })
    .last()
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function save(page: Page) {
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
}
const price = (value: number) =>
  new Intl.NumberFormat('tr-TR', {
    style: 'currency',
    currency: 'TRY',
    maximumFractionDigits: 0,
  }).format(value);

/** 60-B: on a phone a pointer pick drops the sheet to small (content inert, out of the accessibility tree). Checks that
 * it did, then raises it to half with the handle (a keyboard slider) so the panel can be read again. */
async function expandAfterPick(page: Page, isMobile: boolean) {
  if (!isMobile) return;
  const handle = page.getByTestId('sheet-handle');
  await expect(handle).toHaveAttribute('aria-valuetext', /Küçük/);
  await handle.focus();
  await page.keyboard.press('ArrowUp');
  await expect(handle).not.toHaveAttribute('aria-valuetext', /Küçük/);
}

test('applies seeded surfaces, prices them, reloads and returns to the library', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(240_000); // several saves and reloads; software WebGL on the mobile project is slow
  const { designId, headers, oak, paint } = await setup(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('running-total')).toHaveText(price(0));
  const legacy = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(legacy.ok()).toBeTruthy();
  expect((await legacy.json()).cost).toMatchObject({ surfaceLines: [], total: 0, itemCount: 0 });

  let floor = await openPanel(page, 'Zemin');
  await floor.getByRole('tab', { name: 'Katalog', exact: true }).click();
  const parquet = floor.getByRole('button', { name: /Meşe parke/ });
  await expect(parquet).toContainText('₺180/m²');
  await parquet.click();
  await expandAfterPick(page, isMobile);
  await expect(parquet).toHaveAttribute('aria-pressed', 'true');
  await closePanel(page);
  await page.getByTestId('running-total').click();
  let cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  const group = cost.getByRole('region', { name: 'Zemin, duvar ve tavan' });
  await expect(group).toContainText('11,52 m²');
  await expect(group).toContainText(price(11.52 * oak.price));
  await closePanel(page);
  await save(page);

  const read = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(read.ok()).toBeTruthy();
  const saved = (await read.json()) as {
    scene: { floor: MaterialRef };
    cost: { surfaceLines: SurfaceCostLine[] };
  };
  expect(saved.scene.floor).toMatchObject({ key: 'floor/oak-light', productId: oak.id });
  expect(saved.cost.surfaceLines[0]).toMatchObject({
    target: 'FLOOR',
    productId: oak.id,
    quantity: 11.52,
    total: Math.round(11.52 * oak.price * 100) / 100,
  });
  expect(saved.cost.surfaceLines[0]!.area).toBeCloseTo(11.52);
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  floor = await openPanel(page, 'Zemin');
  await expect(floor.getByRole('tab', { name: 'Katalog' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(floor.getByRole('button', { name: /Meşe parke/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await closePanel(page);

  const wall = await openPanel(page, 'Duvar ve tavan');
  await wall.getByRole('button', { name: 'Duvar 1', exact: true }).click();
  await wall.getByRole('tab', { name: 'Katalog', exact: true }).click();
  await wall.getByRole('button', { name: /Beyaz iç cephe boya/ }).click();
  await closePanel(page);
  await page.getByTestId('running-total').click();
  cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  await expect(cost).toContainText('Duvar 1');
  await expect(cost).toContainText('1,6 L');
  await closePanel(page);
  await save(page);
  const withPaint = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(withPaint.ok()).toBeTruthy();
  const wallLine = (await withPaint.json()).cost.surfaceLines.find(
    (line: SurfaceCostLine) => line.target === 'WALL',
  );
  expect(wallLine).toMatchObject({
    productId: paint.id,
    wallIndexes: [0],
    unit: 'LITRE',
    quantity: 1.6,
    total: Math.round(1.6 * paint.price * 100) / 100,
  });

  floor = await openPanel(page, 'Zemin');
  // 60-F: no "Kütüphaneye dön"; the floor reopens on its remembered Katalog tab, the Kütüphane tab only switches the
  // list, and a library swatch replaces the product.
  await expect(floor.getByRole('button', { name: 'Kütüphaneye dön' })).toHaveCount(0);
  await expect(floor.getByRole('tab', { name: 'Katalog' })).toHaveAttribute('aria-selected', 'true');
  await floor.getByRole('tab', { name: 'Kütüphane' }).click();
  await expect(floor.getByRole('tab', { name: 'Kütüphane' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await floor.getByRole('button', { name: 'Açık meşe', exact: true }).click();
  await closePanel(page);
  await page.getByTestId('running-total').click();
  cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  await expect(cost).not.toContainText('Meşe parke');
  await expect(cost).toContainText('Beyaz iç cephe boya');
  await closePanel(page);
  await save(page);
  const restored = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(restored.ok()).toBeTruthy();
  const restoredDesign = await restored.json();
  expect(restoredDesign.scene.floor).toEqual({ key: 'floor/oak-light' });
  expect(restoredDesign.cost.surfaceLines).toHaveLength(1);
  expect(restoredDesign.cost.surfaceLines[0].target).toBe('WALL');
});
