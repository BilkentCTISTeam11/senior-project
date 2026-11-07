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

test('baseboard is off by default, and turning it on with colour, height and thickness persists', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  // 60-F: the baseboard is its own section of "Odayı özelleştir", below "Ölçüleri kaydet".
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Odayı özelleştir' }).getByTestId('baseboard-section');
  const toggle = panel.getByRole('switch', { name: 'Süpürgeliği aç/kapat' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  // Off by default: no height slider or colour swatches for it yet.
  await expect(panel.getByRole('slider', { name: 'Süpürgelik yüksekliği' })).toHaveCount(0);
  await expect(panel.getByRole('slider', { name: 'Süpürgelik kalınlığı' })).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const heightSlider = panel.getByRole('slider', { name: 'Süpürgelik yüksekliği' });
  await expect(heightSlider).toBeVisible();
  await expect(heightSlider).toHaveValue('10'); // default 10 cm
  const thicknessSlider = panel.getByRole('slider', { name: 'Süpürgelik kalınlığı' });
  await expect(thicknessSlider).toHaveValue('15'); // default 15 mm

  // Drag the height up.
  await heightSlider.focus();
  await heightSlider.press('End');
  await expect(heightSlider).toHaveValue('20'); // BASEBOARD_HEIGHT_MAX
  await thicknessSlider.focus();
  await thicknessSlider.press('End');
  await expect(thicknessSlider).toHaveValue('30'); // BASEBOARD_THICKNESS_MAX

  // Pick a different paint colour than the default first swatch (the section's own swatches).
  const sageSwatch = panel.getByRole('button', { name: 'Adaçayı', exact: true });
  await expect(sageSwatch).toBeVisible();
  await sageSwatch.click();
  await expandAfterPick(page, isMobile);
  await expect(sageSwatch).toHaveAttribute('aria-pressed', 'true');

  // Phones: the panel is a bottom sheet over a dimmed viewport — close it before reaching Kaydet.
  const sheet = page.getByRole('dialog', { name: 'Odayı özelleştir' });
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: { baseboard?: { key: string; height: number; thickness?: number } };
  };
  expect(design.scene.baseboard).toEqual({
    key: 'wall/paint-sage',
    height: 0.2,
    thickness: 0.03,
  });

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir', exact: true }).click();
  await expect(panel.getByRole('switch', { name: 'Süpürgeliği aç/kapat' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(panel.getByRole('slider', { name: 'Süpürgelik yüksekliği' })).toHaveValue('20');
  await expect(panel.getByRole('slider', { name: 'Süpürgelik kalınlığı' })).toHaveValue('30');
  await expect(panel.getByRole('button', { name: 'Adaçayı', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Turning it back off clears the field entirely, not just a flag.
  await panel.getByRole('switch', { name: 'Süpürgeliği aç/kapat' }).click();
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const savedOff = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  const designOff = (await savedOff.json()) as { scene: { baseboard?: unknown } };
  expect(designOff.scene.baseboard).toBeUndefined();
});

test('older baseboards show 15 mm and API PUT/GET preserves thickness', async ({ page }) => {
  const { designId, headers } = await setup(page);
  const initialResponse = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(initialResponse.ok()).toBeTruthy();
  const initial = (await initialResponse.json()) as {
    version: number;
    scene: Record<string, unknown>;
  };
  const legacyBaseboard = { key: 'wall/paint-white', height: 0.1 };
  const savedLegacy = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: initial.version,
      scene: { ...initial.scene, baseboard: legacyBaseboard },
    },
  });
  expect(savedLegacy.ok()).toBeTruthy();

  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Odayı özelleştir' }).getByTestId('baseboard-section');
  await expect(panel.getByRole('slider', { name: 'Süpürgelik kalınlığı' })).toHaveValue('15');

  const legacyResponse = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(legacyResponse.ok()).toBeTruthy();
  const legacy = (await legacyResponse.json()) as {
    version: number;
    scene: Record<string, unknown>;
  };
  expect(legacy.scene.baseboard).toEqual(legacyBaseboard);
  const withThickness = { ...legacyBaseboard, thickness: 0.008 };
  const savedThickness = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: legacy.version,
      scene: { ...legacy.scene, baseboard: withThickness },
    },
  });
  expect(savedThickness.ok()).toBeTruthy();
  const reloaded = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(reloaded.ok()).toBeTruthy();
  const design = (await reloaded.json()) as { scene: { baseboard?: unknown } };
  expect(design.scene.baseboard).toEqual(withThickness);
});
