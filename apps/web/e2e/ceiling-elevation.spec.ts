import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Ceiling Elevation Test',
      email: `ceiling-elevation-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Soffit test room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Soffit test design' },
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
  return { roomId, designId, headers };
}

test('a dropped ceiling area is off by default, and adding one persists through save and reload (§15)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { roomId, designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
  const sheet = page.getByRole('dialog', { name: 'Odayı özelleştir' });
  const ceilingArea = sheet.getByRole('region', { name: 'Alçak tavan alanı' });
  // Off by default: no add-area fields until "Alan ekle" is pressed.
  await expect(ceilingArea.getByRole('spinbutton')).toHaveCount(0);

  await ceilingArea.getByRole('button', { name: 'Alan ekle' }).click();
  await ceilingArea.getByRole('spinbutton', { name: 'X konumu (soldan, cm)' }).fill('50');
  await ceilingArea.getByRole('spinbutton', { name: 'Z konumu (üstten, cm)' }).fill('50');
  await ceilingArea.getByRole('spinbutton', { name: 'Genişlik (cm)' }).fill('150');
  await ceilingArea.getByRole('spinbutton', { name: 'Derinlik (cm)' }).fill('120');
  await ceilingArea.getByRole('spinbutton', { name: 'İniş miktarı (cm)' }).fill('30');
  await sheet.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(sheet.getByText('Oda ölçüleri güncellendi.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();

  const pickView = async (name: string) => {
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await pickView('Plan');
  await expect(page.getByTestId('ceiling-area-plan')).toContainText('-30 cm');
  await pickView('3D');

  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await pickView('Plan');
  await expect(page.getByTestId('ceiling-area-plan')).toContainText('-30 cm');

  const roomResponse = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
  expect(roomResponse.ok()).toBeTruthy();
  const savedRoom = (await roomResponse.json()) as {
    document: {
      ceilingAreas: { x: number; z: number; width: number; depth: number; elevation: number }[];
    };
  };
  expect(savedRoom.document.ceilingAreas).toEqual([
    expect.objectContaining({ x: 0.5, z: 0.5, width: 1.5, depth: 1.2, elevation: 0.3 }),
  ]);
});

test('switching the dropped-ceiling area to "Tüm oda (çerçeve)" mode saves a whole-room frame instead, and back clears it (§15 follow-up, merged UI)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { roomId, designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
  const sheet = page.getByRole('dialog', { name: 'Odayı özelleştir' });
  const ceilingArea = sheet.getByRole('region', { name: 'Alçak tavan alanı' });

  // The two dropped-ceiling styles share one section and are mutually exclusive: adding one
  // starts in "Özel alan" (positioned rectangle) mode; there is no position/size field at all in
  // "Tüm oda (çerçeve)" mode — it automatically spans the whole room.
  await expect(ceilingArea.getByRole('spinbutton')).toHaveCount(0);
  await ceilingArea.getByRole('button', { name: 'Alan ekle' }).click();
  await expect(ceilingArea.getByRole('spinbutton', { name: 'Genişlik (cm)' })).toBeVisible();
  await ceilingArea.getByRole('button', { name: 'Tüm oda (çerçeve)', exact: true }).click();
  await expect(ceilingArea.getByRole('spinbutton', { name: 'Genişlik (cm)' })).toHaveCount(0);
  await ceilingArea.getByRole('spinbutton', { name: 'Kenar genişliği (cm)' }).fill('30');
  await ceilingArea.getByRole('spinbutton', { name: 'İniş miktarı (cm)' }).fill('25');
  await sheet.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(sheet.getByText('Oda ölçüleri güncellendi.')).toBeVisible();

  const roomResponse = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
  expect(roomResponse.ok()).toBeTruthy();
  const savedRoom = (await roomResponse.json()) as {
    document: {
      ceilingFrame?: { width: number; elevation: number };
      ceilingAreas: unknown[];
    };
  };
  expect(savedRoom.document.ceilingFrame).toEqual({ width: 0.3, elevation: 0.25 });
  // Never both at once (task 15 follow-up feedback): the positioned area stays empty.
  expect(savedRoom.document.ceilingAreas).toEqual([]);

  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  const pickView = async (name: string) => {
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await pickView('Plan');
  await expect(page.getByTestId('ceiling-frame-plan')).toContainText('-25 cm');
  await pickView('3D');

  // Removing it clears the field entirely, not just hides the fields.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
  await ceilingArea.getByRole('button', { name: 'Alanı kaldır' }).click();
  await expect(ceilingArea.getByRole('spinbutton')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(sheet.getByText('Oda ölçüleri güncellendi.')).toBeVisible();
  const cleared = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
  const clearedDoc = (await cleared.json()) as { document: { ceilingFrame?: unknown } };
  expect(clearedDoc.document.ceilingFrame).toBeUndefined();
});
