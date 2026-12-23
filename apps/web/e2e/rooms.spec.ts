import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function freshUser(page: Page, prefix: string) {
  const email = `${prefix}-${stamp()}@test.local`;
  const response = await page.request.post('/api/v1/auth/register', {
    data: { name: 'E2E Oda Kullanıcısı', email, password: 'password123', privacyConsent: true },
  });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = (await response.json()) as { accessToken: string };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem(
      'keyif.auth',
      JSON.stringify({ state: { accessToken: token }, version: 0 }),
    );
    sessionStorage.removeItem('keyif.rooms.onboardingDismissed');
  }, accessToken);
  return { email, accessToken };
}

async function completeOnboarding(page: Page) {
  await page.goto('/rooms');
  await expect(page.getByRole('heading', { name: 'Odanı tasarlamaya başla' })).toBeVisible();
  await expect(page.getByText(/LiDAR'lı iPhone/)).toBeVisible();
  await expect(page.getByText(/Oda taraması/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Başla' }).click();
  await expect(page).toHaveURL('/rooms/new');
  await expect(page.getByRole('heading', { name: 'Yeni oda oluştur' })).toBeVisible();
}

test.describe('room creation and My Rooms', () => {
  test('onboarding appears once and quick mode creates a 320 × 360 cm room with a design', async ({
    page,
  }) => {
    await freshUser(page, 'e2e-room-quick');
    await completeOnboarding(page);
    await page.getByRole('link', { name: /Oda düzenleyici/ }).click();
    await expect(page).toHaveURL('/rooms/new/configurator');
    await page.getByLabel('Oda adı').fill('E2E Hızlı Oda');
    await page.getByLabel('Genişlik (cm)').fill('320');
    await page.getByLabel('Derinlik (cm)').fill('360');
    await page.getByRole('button', { name: 'Kaydet ve düzenleyiciyi aç' }).click();
    await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);

    await page.goto('/rooms');
    await expect(page.getByRole('heading', { name: 'Odanı tasarlamaya başla' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'E2E Hızlı Oda' })).toBeVisible();
    await expect(page.getByText('E2E Hızlı Oda', { exact: true })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Aç' })).toBeVisible();
  });

  test('a second fresh user creates a room from a template', async ({ page }) => {
    await freshUser(page, 'e2e-room-template');
    await completeOnboarding(page);
    await page.getByRole('link', { name: /Hazır şablon/ }).click();
    await expect(page).toHaveURL('/rooms/new/templates');
    const template = page
      .locator('main button')
      .filter({ has: page.locator('h2') })
      .first();
    await expect(template).toBeVisible();
    await template.click();
    await page.getByLabel('Oda adı').fill('E2E Şablon Oda');
    await page.getByRole('button', { name: 'Şablonu kullan' }).click();
    await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);
  });

  test('freeform closes a four-corner room and the fourth room stays on the page with the quota message', async ({
    page, isMobile,
  }) => {
    const { accessToken } = await freshUser(page, 'e2e-room-freeform');
    await completeOnboarding(page);
    await page.getByRole('link', { name: /Oda düzenleyici/ }).click();
    await page.getByRole('tab', { name: 'Serbest çizim' }).click();
    await page.getByLabel('Oda adı').fill('E2E Serbest Oda');
    const grid = page.getByTestId('freeform-grid');
    await grid.click({ position: { x: 60, y: 60 } });
    await grid.click({ position: { x: 260, y: 60 } });
    await grid.click({ position: { x: 260, y: 220 } });
    await grid.click({ position: { x: 60, y: 220 } });
    await grid.click({ position: { x: 60, y: 60 } });
    // Closing the polygon replaces the area readout with opening controls on phones.
    if (isMobile) await expect(page.getByRole('heading', { name: 'Kapı ve pencereler' })).toBeVisible();
    else await expect(page.getByText(/Alan: .* m²/)).toBeVisible();
    await page.getByRole('button', { name: 'Kaydet ve düzenleyiciyi aç' }).click();
    await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);

    for (const suffix of ['2', '3']) {
      const extra = await page.request.post('/api/v1/rooms/rect', {
        headers: { Authorization: `Bearer ${accessToken}` },
        data: { name: `E2E Kota Odası ${suffix}`, width: 4, depth: 4, ceilingHeight: 2.7 },
      });
      expect(extra.status()).toBe(201);
    }
    await page.goto('/rooms/new/configurator');
    await page.getByLabel('Oda adı').fill('Kota Aşan Oda');
    await page.getByRole('button', { name: 'Kaydet ve düzenleyiciyi aç' }).click();
    await expect(page.getByRole('alert')).toContainText('Oda hakkın dolu (3 / 3).');
    await expect(page).toHaveURL('/rooms/new/configurator');
    await expect(page.getByLabel('Oda adı')).toHaveValue('Kota Aşan Oda');
  });
});

test('withdrawing scan consent retains the dated history and saved room', async ({ page }) => {
  const { accessToken } = await freshUser(page, 'e2e-scan-consent');
  const headers = { Authorization: `Bearer ${accessToken}` };
  await completeOnboarding(page);
  const capture = await page.request.post('/api/v1/rooms/capture', {
    headers,
    data: {
      name: 'Onay test odası', consent: true, consentVersion: 4, ceilingHeight: 2.7,
      floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], openings: [], capturedObjects: [],
    },
  });
  expect(capture.status()).toBe(201);
  await page.goto('/settings');
  const withdraw = page.getByRole('button', { name: 'Geri çek', exact: true });
  await expect(withdraw).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await withdraw.click();
  await expect(page.getByText(/Geri çekildi \(/)).toBeVisible();
  const me = await page.request.get('/api/v1/users/me', { headers });
  const { consents } = await me.json() as { consents: { type: string; withdrawnAt: string | null }[] };
  const date = consents.find(c => c.type === 'CAPTURE')?.withdrawnAt;
  expect(date).toBeTruthy();
  await page.reload();
  await expect(page.getByText(`Geri çekildi (${new Date(date!).toLocaleDateString('tr')})`)).toBeVisible();
  await page.goto('/rooms');
  await expect(page.getByText('Onay test odası', { exact: true }).first()).toBeVisible();
});
