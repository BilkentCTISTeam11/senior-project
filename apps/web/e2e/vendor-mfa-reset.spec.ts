import { expect, type Page, test } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';
import { totp } from './totp';

/**
 * GENEL-17 (ClickUp z8tj1j2xb0): an admin resets the sign-in code of a vendor account, against the real API. Say what the API was started
 * with: E2E_ACCOUNT_SECURITY=on for MFA_VENDOR=optional; unset for the default (off). E2E_SHOTS=<dir> also saves screenshots.
 */
const ON = process.env.E2E_ACCOUNT_SECURITY === 'on';
const PASSWORD = 'password123';

async function shot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${page.viewportSize()!.width}.png` });
}

async function newVendor(page: Page) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const email = `e2e-reset-${tag}@test.local`;
  const res = await page.request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'E2E Sıfırlama', email, password: PASSWORD, companyName: `E2E Sıfırlama ${tag}`, taxId: '1234567890', privacyConsent: true, contactPhone: '+90 212 000 00 00',
      location: { name: 'Merkez', address: 'Moda Cad. 1', city: 'İstanbul', district: 'Kadıköy', latitude: 40.98, longitude: 29.03 },
    },
  });
  expect(res.status()).toBe(201);
  return { email, token: ((await res.json()) as { accessToken: string }).accessToken };
}

/** Opens the store's page as the seeded super admin. */
async function openStore(page: Page, email: string) {
  const auth = await page.request.post('/api/v1/auth/login', { data: { email: process.env.ADMIN_EMAIL ?? 'admin@keyif.local', password: seedAdminPassword() } });
  expect(auth.ok()).toBeTruthy();
  const { accessToken } = (await auth.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const found = (await (await page.request.get(`/api/v1/admin/vendors?q=${encodeURIComponent(email)}`, { headers })).json()) as { items: { id: string }[] };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.locale', 'tr');
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/admin/vendors/${found.items[0]!.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 900 });
});

test('feature off: the store page does not mention it', async ({ page }) => {
  test.skip(ON, 'the API runs with the feature on');
  await openStore(page, (await newVendor(page)).email);
  await expect(page.getByText('İnceleme Kontrolü').first()).toBeVisible();
  await expect(page.getByText('İki adımlı doğrulama')).toHaveCount(0);
  await shot(page, 'kapali-magaza');
});

test('feature on: the admin resets it, the vendor signs in with the password alone and sees the way back on the set-up page', async ({ page }) => {
  test.skip(!ON, 'the API runs with the feature off');
  const vendor = await newVendor(page);
  const headers = { Authorization: `Bearer ${vendor.token}` };
  const start = await page.request.post('/api/v1/auth/mfa/enroll/start', { headers, data: { password: PASSWORD } });
  const { secret } = (await start.json()) as { secret: string };
  const done = await page.request.post('/api/v1/auth/mfa/enroll/confirm', { headers, data: { code: totp(secret) } });
  expect(done.status()).toBe(200);
  const session = (await done.json()) as { accessToken: string };

  // The vendor's set-up page, while it is on, names the way back.
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.locale', 'tr');
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, session.accessToken);
  await page.goto('/vendor/settings/two-step');
  await expect(page.getByText('info@renoda.app')).toBeVisible();
  await shot(page, 'satici-kurulum-acik');

  await openStore(page, vendor.email);
  const card = page.getByRole('region', { name: 'İki adımlı doğrulama' });
  await expect(card).toContainText(vendor.email);
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'magaza-karti');
  await card.getByRole('button', { name: 'Sıfırla' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('+90 212 000 00 00');
  await expect(dialog).toContainText('Kodu başkası kurduysa');
  await shot(page, 'onay-penceresi');
  await dialog.getByRole('button', { name: 'Sıfırla' }).click();
  await expect(dialog).toContainText('En az 3');
  await dialog.getByRole('textbox').fill('Telefonunu kaybetti, kayıtlı numaradan arandı');
  // On a short phone the dialog scrolls, so its first and last lines can both be reached.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 560 });
  for (const part of [dialog.getByRole('heading'), dialog.getByRole('button', { name: 'Sıfırla' })]) {
    await part.scrollIntoViewIfNeeded();
    await expect(part).toBeInViewport({ ratio: 1 });
  }
  await shot(page, 'onay-penceresi-kisa-ekran');
  await page.setViewportSize(size);
  await dialog.getByRole('button', { name: 'Sıfırla' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toContainText('Bu mağazada iki adımlı doğrulama kullanan hesap yok.');
  await expect(card.getByRole('status')).toContainText('için sıfırlandı');
  await shot(page, 'sifirlandi');

  await page.evaluate(() => localStorage.removeItem('keyif.auth'));
  await page.goto('/login');
  await page.getByLabel('E-posta').fill(vendor.email);
  await page.getByLabel('Şifre', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/vendor/);
});
