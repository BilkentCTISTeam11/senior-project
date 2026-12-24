import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A room (with the given structures) and an empty design on it, opened in the editor. */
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
  // CV3-01a-1: the API gives a new structure its own id.
  const { document } = (await patched.json()) as { document: { structures?: { id: string }[] } };
  const structureId = document.structures?.[0]?.id ?? '';
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Opening products design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers, structureId };
}

/** The seeded paint both the button and the saved scene must name. */
async function seededPaint(page: Page): Promise<string> {
  const { items } = (await (await page.request.get('/api/v1/products?kind=SURFACE&pageSize=60')).json()) as { items: { id: string; name: string }[] };
  const paint = items.filter((p) => p.name === 'Beyaz iç cephe boya');
  expect(paint).toHaveLength(1);
  return paint[0]!.id;
}

test('an interior wall is painted with a vendor paint where it is made, priced and reloaded (51-B)', async ({ page }) => {
  test.setTimeout(120_000);
  const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.1, z: 1.8, width: 3, depth: 0.1, rotationY: 0 };
  const { designId, headers, structureId } = await setup(page, { structures: [wall] });
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kolon & duvar' }).click();
  let panel = page.getByRole('dialog', { name: 'Kolon & duvar' });
  await panel.getByRole('button', { name: 'Renk / malzeme' }).click();
  await panel.getByRole('tab', { name: 'Katalog', exact: true }).click();
  const paint = await seededPaint(page);
  await panel.getByRole('button', { name: /Beyaz iç cephe boya/ }).click();
  // On a phone a pointer pick lowers the sheet (60-B): raise it again.
  const handle = page.getByTestId('sheet-handle');
  if ((await handle.count()) > 0) {
    await expect(handle).toHaveAttribute('aria-valuenow', '0');
    await handle.focus();
    await page.keyboard.press('End');
  }
  await expect(panel.getByRole('button', { name: 'Varsayılana dön' })).toBeVisible();
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect
    .poll(async () => {
      const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
      const body = (await saved.json()) as {
        scene: { structureFinishes?: { structureId: string; material: { productId?: string } }[] };
        cost: { surfaceLines: { structureIds?: string[]; area: number }[] };
      };
      return {
        painted: body.scene.structureFinishes?.map((f) => [f.structureId, f.material.productId]),
        area: body.cost.surfaceLines.find((l) => l.structureIds?.includes(structureId))?.area,
      };
    })
    .toEqual({ painted: [[structureId, paint]], area: expect.closeTo(2 * 3 * 2.7, 5) });

  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kolon & duvar' }).click();
  panel = page.getByRole('dialog', { name: 'Kolon & duvar' });
  await panel.getByRole('button', { name: 'Varsayılana dön' }).click();
  await expect(panel.getByRole('button', { name: 'Varsayılana dön' })).toHaveCount(0);
});
