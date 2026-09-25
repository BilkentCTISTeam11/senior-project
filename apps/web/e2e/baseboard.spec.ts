import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Baseboard Test',
      email: `baseboard-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Baseboard room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5 },
      ],
    },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Baseboard design' },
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

test('baseboard is off by default, and turning it on with a colour and height persists (§13)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duvar', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Duvar' });
  const toggle = panel.getByRole('switch', { name: 'Süpürgeliği aç/kapat' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  // Off by default: no height slider or colour swatches for it yet.
  await expect(panel.getByRole('slider', { name: 'Süpürgelik yüksekliği' })).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const heightSlider = panel.getByRole('slider', { name: 'Süpürgelik yüksekliği' });
  await expect(heightSlider).toBeVisible();
  await expect(heightSlider).toHaveValue('10'); // default 10 cm

  // Drag the height up.
  await heightSlider.focus();
  await heightSlider.press('End');
  await expect(heightSlider).toHaveValue('20'); // BASEBOARD_HEIGHT_MAX

  // Pick a different paint colour than the default first swatch — scoped to the baseboard
  // section's own swatches, since the wall-colour swatches above it list the same paint names.
  const baseboardSection = panel.locator('section', { hasText: 'Süpürgelik' });
  const sageSwatch = baseboardSection.getByRole('button', { name: 'Adaçayı', exact: true });
  await expect(sageSwatch).toBeVisible();
  await sageSwatch.click();
  await expect(sageSwatch).toHaveAttribute('aria-pressed', 'true');

  // Phones: the panel is a bottom sheet over a dimmed viewport — close it before reaching Kaydet.
  await panel.getByRole('button', { name: 'Vazgeç' }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: { baseboard?: { key: string; height: number } };
  };
  expect(design.scene.baseboard).toMatchObject({ key: 'wall/paint-sage', height: 0.2 });

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duvar', exact: true }).click();
  await expect(panel.getByRole('switch', { name: 'Süpürgeliği aç/kapat' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(panel.getByRole('slider', { name: 'Süpürgelik yüksekliği' })).toHaveValue('20');

  // Turning it back off clears the field entirely, not just a flag.
  await panel.getByRole('switch', { name: 'Süpürgeliği aç/kapat' }).click();
  await panel.getByRole('button', { name: 'Vazgeç' }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const savedOff = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  const designOff = (await savedOff.json()) as { scene: { baseboard?: unknown } };
  expect(designOff.scene.baseboard).toBeUndefined();
});
