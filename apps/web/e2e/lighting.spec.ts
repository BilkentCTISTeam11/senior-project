import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Lighting Test',
      email: `lighting-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Lighting room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Lighting design' },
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
  return { designId, headers };
}

test('fixture controls persist a chandelier setting', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('avize');
  await catalog.locator('button').filter({ hasText: 'Kubbe Üçlü Avize' }).first().click();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  const toggle = panel.getByRole('switch', { name: /Kubbe Üçlü Avize/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();

  const slider = panel.getByRole('slider', { name: /Kubbe Üçlü Avize/ });
  await slider.focus();
  await slider.press('Home');
  await slider.press('ArrowRight');
  await panel.getByRole('button', { name: 'Sıcak 2700 K' }).click();
  // Phones: the panel is a bottom sheet over a dimmed viewport — close it before reaching Kaydet.
  await panel.getByRole('button', { name: 'Vazgeç' }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();

  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: {
      lighting: {
        fixtures?: { itemId: string; on: boolean; intensity: number; colorTemp?: number }[];
      };
    };
  };
  expect(design.scene.lighting.fixtures).toEqual([
    expect.objectContaining({ on: true, intensity: 0.05, colorTemp: 2700 }),
  ]);

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('switch', { name: /Kubbe Üçlü Avize/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(panel.getByRole('button', { name: 'Sıcak 2700 K' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('a SPOT fixture exposes a cone-angle control and its on/off toggle persists (§11)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('Gömme LED Spot');
  await catalog.locator('button').filter({ hasText: 'Gömme LED Spot' }).first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Placing a SPOT auto-selects it: its toolbar carries a cone-angle field no other fixture has.
  const angle = page.getByRole('spinbutton', { name: 'Spot koni açısı (derece)' });
  await expect(angle).toHaveValue('40'); // SPOT_DEFAULT_ANGLE_DEG
  await angle.fill('25');
  await angle.blur();
  await expect(angle).toHaveValue('25');

  // Toggling it off/on goes through the same "Aydınlatma" panel switch every fixture type uses.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  const toggle = panel.getByRole('switch', { name: /Gömme LED Spot/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await panel.getByRole('button', { name: 'Vazgeç' }).last().click();

  await page.getByRole('button', { name: 'Kaydet' }).click();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: {
      lighting: { fixtures?: { itemId: string; on: boolean; angle?: number }[] };
    };
  };
  expect(design.scene.lighting.fixtures).toEqual([
    expect.objectContaining({ on: false, angle: 25 }),
  ]);

  await page.reload();
  const reselect = page.getByRole('spinbutton', { name: 'Spot koni açısı (derece)' });
  await expect(reselect).toHaveCount(0); // reload clears selection, like every other item
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('switch', { name: /Gömme LED Spot/ })).toHaveAttribute(
    'aria-checked',
    'false',
  );
});

test('exterior-light controls replace presets and persist their settings', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  await expect(panel.getByText('Dış ışık', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Gün ışığı' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Sıcak akşam' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Soğuk beyaz' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Loş' })).toHaveCount(0);

  const dial = panel.getByRole('slider', { name: 'Yön (azimut)' });
  await dial.focus();
  await dial.press('Home');
  await expect(dial).toHaveAttribute('aria-valuenow', '0');
  await dial.press('ArrowRight');
  const azimuth = Number(await dial.getAttribute('aria-valuenow'));
  expect(azimuth).toBe(5);
  const elevation = panel.getByRole('slider', { name: 'Yükseklik' });
  await elevation.focus();
  await elevation.press('Home');
  await expect(elevation).toHaveValue('5');

  await panel.getByRole('button', { name: 'Vazgeç' }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: { lighting: { exterior?: { azimuth: number; elevation: number; intensity: number } } };
  };
  expect(design.scene.lighting.exterior).toMatchObject({ azimuth, elevation: 5, intensity: 1 });

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('slider', { name: 'Yön (azimut)' })).toHaveAttribute(
    'aria-valuenow',
    String(azimuth),
  );
});
