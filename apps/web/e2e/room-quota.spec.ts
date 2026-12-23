import { expect, test, type Page } from '@playwright/test';

/**
 * GENEL-02 (ClickUp z8tj1ha3rw, z8tj1hwxr1): a free-plan user whose room or design quota (3 and 3) is full stays on the
 * page with their work. E2E_SHOTS=<dir> also saves a screenshot of each step.
 */
const SAVE = 'Kaydet ve düzenleyiciyi aç';

async function freeUser(page: Page, rooms: number, designs = 0) {
  const response = await page.request.post('/api/v1/auth/register', {
    data: { name: 'E2E Kota', email: `e2e-quota-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(response.status()).toBe(201);
  const { accessToken } = (await response.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomIds: string[] = [];
  for (let i = 1; i <= rooms; i++) {
    const room = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: `Dolu oda ${i}`, width: 4, depth: 4, ceilingHeight: 2.7 } });
    expect(room.status()).toBe(201);
    roomIds.push(((await room.json()) as { id: string }).id);
  }
  const designIds: string[] = [];
  for (let i = 1; i <= designs; i++) {
    const design = await page.request.post('/api/v1/designs', { headers, data: { roomId: roomIds[0], name: `Dolu tasarım ${i}` } });
    expect(design.status()).toBe(201);
    designIds.push(((await design.json()) as { id: string }).id);
  }
  const roomNames = async () => ((await (await page.request.get('/api/v1/rooms', { headers })).json()) as { name: string }[]).map((room) => room.name);
  return { accessToken, headers, roomIds, designIds, roomNames };
}

async function signIn(page: Page, accessToken: string) {
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.locale', 'tr');
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
}

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.beforeEach(async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 });
});

async function shot(page: Page, name: string) {
  await noSidewaysScroll(page);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${page.viewportSize()!.width}.png` });
}

test('a drawn room survives the full room quota, the plans page and deleting a room, then is saved', async ({ page, isMobile }) => {
  const user = await freeUser(page, 3);
  await signIn(page, user.accessToken);
  await page.goto('/rooms/new/configurator');
  await page.getByRole('tab', { name: 'Serbest çizim' }).click();
  await page.getByLabel('Oda adı').fill('Emek verilen oda');
  const grid = page.getByTestId('freeform-grid');
  for (const [x, y] of [[60, 60], [260, 60], [260, 220], [60, 220], [60, 60]] as const) await grid.click({ position: { x, y } });
  await expect(page.getByTestId('opening-tools')).toBeVisible();
  // React's generated marker id changes on every mount; the rest of the plan must not.
  const plan = async () => (await page.getByTestId('plan-panel').locator('svg').first().innerHTML()).replace(/_r_\w+_/g, '');
  const drawn = await plan();
  const intact = async () => {
    await expect(page).toHaveURL('/rooms/new/configurator');
    await expect(page.getByLabel('Oda adı')).toHaveValue('Emek verilen oda');
    expect(await plan()).toBe(drawn);
  };

  await page.getByRole('button', { name: SAVE }).click();
  await expect(page.getByRole('alert')).toContainText('Oda hakkın dolu (3 / 3).');
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
  if (isMobile) {
    const save = (await page.getByRole('button', { name: SAVE }).boundingBox())!;
    const nav = (await page.locator('nav.fixed').boundingBox())!;
    expect(save.y + save.height).toBeLessThanOrEqual(nav.y);
  }
  await intact();
  await shot(page, '01-duzenleyici-kota-dolu');

  await page.getByRole('link', { name: 'Planlara bak' }).click();
  await expect(page.getByRole('heading', { name: 'Plan limitine ulaştın' })).toBeVisible();
  await expect(page.getByText('Kullanım: 3 / 3')).toBeVisible();
  await shot(page, '02-planlar-geri-dugmesi');
  await page.getByRole('button', { name: 'Geri', exact: true }).click();
  await expect(page.getByText('Kaydedilemeyen çizimin geri yüklendi.')).toBeVisible();
  await intact();
  await shot(page, '03-duzenleyici-geri-yuklendi');

  // The browser's own back button, and a reload.
  await page.getByRole('button', { name: SAVE }).click();
  await page.getByRole('link', { name: 'Planlara bak' }).click();
  await expect(page).toHaveURL('/plans');
  await page.goBack();
  await intact();
  await page.reload();
  await intact();

  // What the message suggests: delete a room, then come back through "New room".
  await page.getByRole('button', { name: SAVE }).click();
  await page.getByRole('alert').getByRole('link', { name: 'Odalarım' }).click();
  await page.getByRole('heading', { name: 'Dolu oda 1' }).click();
  await page.getByRole('button', { name: 'Odayı sil' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sil', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dolu oda 1' })).toHaveCount(0);
  await page.goto('/rooms/new/configurator');
  await intact();
  await page.getByRole('button', { name: SAVE }).click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+/);
  expect((await user.roomNames()).sort()).toEqual(['Dolu oda 2', 'Dolu oda 3', 'Emek verilen oda']);

  await page.goto('/rooms/new/configurator');
  await expect(page.getByLabel('Oda adı')).toHaveValue('Yeni odam');
});

test('a kept drawing is not shown to the next account in the same tab', async ({ page }) => {
  const first = await freeUser(page, 3);
  const second = await freeUser(page, 0);
  await signIn(page, first.accessToken);
  await page.goto('/rooms/new/configurator');
  await page.getByLabel('Oda adı').fill('Gizli oda');
  await page.getByRole('button', { name: SAVE }).click();
  await expect(page.getByRole('alert')).toContainText('saklanıyor');
  await signIn(page, second.accessToken);
  await page.goto('/rooms/new/configurator');
  await expect(page.getByLabel('Oda adı')).toHaveValue('Yeni odam');
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('Gizli oda');
});

test('a room saved with a full design quota is told and never made twice', async ({ page }) => {
  const user = await freeUser(page, 1, 3);
  await signIn(page, user.accessToken);
  await page.goto('/rooms/new/configurator');
  await page.getByLabel('Oda adı').fill('Tek oda');
  await page.getByRole('button', { name: SAVE }).click();
  await expect(page.getByRole('heading', { name: /“Tek oda” kaydedildi/ })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Tasarım hakkın dolu (3 / 3).');
  await expect(page.getByRole('heading', { name: /“Tek oda” kaydedildi/ })).toBeFocused();
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await shot(page, '04-oda-kaydedildi-tasarim-dolu');
  await page.getByRole('button', { name: 'Tasarımı oluştur' }).click();
  await expect(page.getByRole('alert')).toContainText('Tasarım hakkın dolu (3 / 3).');
  await page.getByRole('link', { name: 'Planlara bak' }).click();
  await page.getByRole('button', { name: 'Geri', exact: true }).click();
  await expect(page.getByRole('heading', { name: /“Tek oda” kaydedildi/ })).toBeVisible();
  expect((await page.request.delete(`/api/v1/designs/${user.designIds[0]}`, { headers: user.headers })).ok()).toBeTruthy();
  await page.getByRole('button', { name: 'Tasarımı oluştur' }).click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+/);
  expect((await user.roomNames()).sort()).toEqual(['Dolu oda 1', 'Tek oda']);
});

test('the template dialog stays open with its name', async ({ page }) => {
  const user = await freeUser(page, 3);
  await signIn(page, user.accessToken);
  await page.goto('/rooms/new/templates');
  await page.locator('main button').filter({ has: page.locator('h2') }).first().click();
  await page.getByLabel('Oda adı').fill('Şablon odam');
  await page.getByRole('button', { name: 'Şablonu kullan' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Oda hakkın dolu (3 / 3).');
  await expect(page.getByLabel('Oda adı')).toHaveValue('Şablon odam');
  await expect(page).toHaveURL('/rooms/new/templates');
  await shot(page, '05-sablon-kota-dolu');
});

test('the design dialog on My Rooms stays open with its name', async ({ page }) => {
  const user = await freeUser(page, 1, 3);
  await signIn(page, user.accessToken);
  await page.goto('/rooms');
  await page.getByRole('heading', { name: 'Dolu oda 1' }).click();
  await page.getByRole('button', { name: 'Yeni tasarım' }).click();
  await page.getByRole('dialog').getByLabel('Ad').fill('Dördüncü tasarım');
  await page.getByRole('dialog').getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Tasarım hakkın dolu (3 / 3).');
  await expect(page.getByRole('dialog').getByLabel('Ad')).toHaveValue('Dördüncü tasarım');
  await expect(page).toHaveURL('/rooms');
  await shot(page, '06-odalarim-tasarim-penceresi');
});

test('an invitation explains the full quota and still works after a room is deleted', async ({ page }) => {
  const owner = await freeUser(page, 1, 1);
  const invite = await page.request.post(`/api/v1/designs/${owner.designIds[0]}/copy-invites`, { headers: owner.headers });
  expect(invite.status()).toBe(201);
  const code = ((await invite.json()) as { url: string }).url.split('/').at(-1)!;
  const guest = await freeUser(page, 3);
  await signIn(page, guest.accessToken);
  await page.goto(`/invite/${code}`);
  await page.getByRole('button', { name: 'Hesabıma kopyala' }).click();
  await expect(page.getByRole('alert')).toContainText('Oda hakkın dolu (3 / 3).');
  await expect(page.getByRole('alert')).toContainText('Davet kullanılmadı.');
  await shot(page, '07-davet-kota-dolu');
  await page.getByRole('link', { name: 'Planlara bak' }).click();
  await page.getByRole('button', { name: 'Geri', exact: true }).click();
  expect((await page.request.delete(`/api/v1/rooms/${guest.roomIds[0]}`, { headers: guest.headers })).ok()).toBeTruthy();
  await page.getByRole('button', { name: 'Hesabıma kopyala' }).click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+/);
});
