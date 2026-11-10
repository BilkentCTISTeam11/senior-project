import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * CV2-16d0c: the opening-product picker on the atomic endpoint. Needs door/window products with an opening spec in the catalogue
 * ("PW ..." products: nominal 90×210 on a 104×217 outer frame, a balcony door with sill 0, a door wider than the room, 44 fillers
 * so the listing has a second page).
 */
async function setup(page: Page, opening: Record<string, unknown>, extraDesigns = 0) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Picker Test', email: `picker-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  await page.request.post('/api/v1/users/me/plan', { headers, data: { planCode: 'user_premium_monthly' } });
  const created = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Picker room', ceilingHeight: 2.7, width: 3, depth: 3 } });
  const { id: roomId } = (await created.json()) as { id: string };
  expect((await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: { openings: [opening] } })).ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Picker design' } });
  const { id: designId } = (await design.json()) as { id: string };
  for (let i = 0; i < extraDesigns; i++)
    expect((await page.request.post('/api/v1/designs', { headers, data: { roomId, name: `Other ${i}` } })).ok()).toBeTruthy();
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth')) localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers };
}

async function openPicker(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const panel = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await panel.getByRole('button', { name: 'Ürünle değiştir' }).click();
  return panel;
}

/** Loads every page of the listing (the products of this spec may be on the second). */
async function showAll(panel: ReturnType<Page['getByRole']>) {
  const more = panel.getByRole('button', { name: /Daha fazla göster/ });
  for (let i = 0; i < 5 && (await more.isVisible().catch(() => false)); i++) {
    await more.click();
    await panel.page().waitForTimeout(300);
  }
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

const door = { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0.3, offset: 1, swing: 'NONE' };

test('a balcony door fits a raised-sill door opening: nominal size, sill 0, one atomic pick, saved on the server', async ({ page }) => {
  test.setTimeout(120_000);
  const { roomId, designId, headers } = await setup(page, door);
  const panel = await openPicker(page);
  await showAll(panel);

  // The card shows the nominal clear size; the fit is judged on the outer size.
  const nominal = panel.getByRole('button', { name: /PW Kapı 90x210/ });
  await expect(nominal).toContainText('90×210 cm');
  await expect(nominal).toContainText('Dış ölçü 104×217 cm');
  // A door wider than the wall is listed, disabled, with the reason.
  const wide = panel.getByRole('button', { name: /PW Çok Geniş Kapı/ });
  await expect(wide).toBeDisabled();
  await expect(wide).toContainText('Bu genişlik duvara sığmıyor.');

  const balcony = panel.getByRole('button', { name: /PW Balkon Kapısı/ });
  await expect(balcony).toContainText('Oda ölçüsü değişir');
  await expect(balcony).toContainText('Yerden yükseklik 0 cm olur');
  await balcony.click();
  await restoreSheet(page);
  await expect(panel.getByRole('button', { name: 'Ürünü kaldır' })).toBeVisible();

  // The server holds both changes: the opening (size, sill 0, still centred) and the product on the design.
  await expect
    .poll(async () => {
      const roomBody = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
        document: { openings: { width: number; height: number; sillHeight: number; offset: number }[] };
      };
      const designBody = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
        scene: { openings?: { productId?: string }[] };
        version: number;
        cost: { lines: { itemId: string }[] };
      };
      const o = roomBody.document.openings[0]!;
      return {
        size: [o.width, o.height, o.sillHeight, Math.round(o.offset * 100) / 100],
        products: designBody.scene.openings?.length,
        priced: designBody.cost.lines.length,
      };
    })
    .toEqual({ size: [1, 2.2, 0, 0.95], products: 1, priced: 1 });
  // Nothing is left to autosave: the editor took the server's design as saved.
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true }).first()).toBeDisabled();
});

test('the listing has a second page and the picker names the room\'s other designs', async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page, door, 1);
  const panel = await openPicker(page);
  await expect(panel.getByText('1 diğer tasarım bu odayı kullanıyor', { exact: false })).toBeVisible();
  const more = panel.getByRole('button', { name: /Daha fazla göster \(40 \/ \d+\)/ });
  await expect(more).toBeVisible();
  const before = await panel.getByRole('button', { name: /^PW / }).count();
  await more.click();
  await expect.poll(async () => panel.getByRole('button', { name: /^PW / }).count()).toBeGreaterThan(before);
});
