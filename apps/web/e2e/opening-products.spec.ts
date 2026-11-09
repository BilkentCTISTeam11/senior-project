import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A seeded door product (46a), and a room/design whose only door has that product's size. */
async function setup(page: Page, room: { openings?: unknown[]; structures?: unknown[]; structureOpenings?: unknown[] }) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Opening Products Test', email: `opening-products-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Opening products room', ceilingHeight: 2.7, width: 4.2, depth: 3.6 },
  });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const patched = await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: room });
  expect(patched.ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Opening products design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers };
}

async function openOpenings(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  return page.getByRole('dialog', { name: 'Kapı & pencere' });
}


/** On a phone a pointer pick lowers the sheet (60-B, intended): assert that, then raise it again with the handle's End key. */
async function restoreSheet(page: Page) {
  const handle = page.getByTestId('sheet-handle');
  if ((await handle.count()) === 0) return; // desktop: no handle, nothing collapses
  await expect(handle).toHaveAttribute('aria-valuenow', '0');
  await handle.focus();
  await page.keyboard.press('End');
  await expect(handle).not.toHaveAttribute('aria-valuenow', '0');
}

async function seededDoor(page: Page) {
  const res = await page.request.get('/api/v1/products?category=kapi&has3d=true&pageSize=1');
  const { items } = (await res.json()) as { items: { id: string; name: string; width: number; height: number; price: number }[] };
  expect(items.length).toBeGreaterThan(0);
  return items[0]!;
}

test('a door is replaced with a catalog door, priced, saved and reloaded (task 50-A)', async ({ page }) => {
  test.setTimeout(120_000);
  const door = await seededDoor(page);
  const { designId, headers } = await setup(page, {
    openings: [{ wallIndex: 0, type: 'DOOR', width: door.width, height: door.height, sillHeight: 0, offset: 1, swing: 'NONE' }],
  });
  let panel = await openOpenings(page);
  await panel.getByRole('button', { name: 'Ürünle değiştir' }).click();
  await panel.getByRole('button', { name: new RegExp(door.name) }).click();
  await restoreSheet(page);
  await expect(panel.getByText(door.name)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Ürünü kaldır' })).toBeVisible();
  // The fitted product brings its own look: no procedural shape choice any more.
  await expect(panel.getByText('Şekil', { exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  // CV2-16d0c: the pick is one atomic server call, so the design is already saved (nothing left for "Kaydet").
  await expect
    .poll(async () => {
      const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
      const body = (await saved.json()) as {
        scene: { openings?: { productId?: string }[] };
        cost: { lines: { itemId: string; productId: string }[] };
      };
      return { products: body.scene.openings?.map((o) => o.productId), lines: body.cost.lines.map((l) => l.productId) };
    })
    .toEqual({ products: [door.id], lines: [door.id] });

  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  panel = await openOpenings(page);
  await expect(panel.getByRole('button', { name: 'Ürünü kaldır' })).toBeVisible();
  await panel.getByRole('button', { name: 'Ürünü kaldır' }).click();
  await expect(panel.getByText('Şekil', { exact: true })).toBeVisible();
});

test('a door in an interior wall is listed, resized and removed (task 50-E)', async ({ page }) => {
  test.setTimeout(120_000);
  const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.1, z: 1.8, width: 3, depth: 0.1, rotationY: 0 };
  const { roomId, headers } = await setup(page, {
    structures: [wall],
    structureOpenings: [{ structureId: 'iw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5 }],
  });
  const panel = await openOpenings(page);
  await expect(panel.getByText('İç duvar 1')).toBeVisible();
  const widthField = panel.getByLabel('Genişlik (cm)');
  await widthField.fill('100');
  await panel.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(panel.getByText('Ölçüler kaydedildi.')).toBeVisible();
  const read = async () =>
    ((await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
      document: { structureOpenings?: { width: number }[] };
    }).document.structureOpenings;
  expect((await read())?.[0]?.width).toBeCloseTo(1);
  await panel.getByRole('button', { name: 'Kaldır' }).first().click();
  await expect(panel.getByText('Bu odada kapı veya pencere tanımlı değil.')).toBeVisible();
  expect(await read()).toBeUndefined();
});
