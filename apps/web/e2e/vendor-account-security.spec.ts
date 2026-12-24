import { createHmac } from 'node:crypto';
import { expect, type Locator, test, type Page } from '@playwright/test';

/**
 * GENEL-12 (ClickUp z8tj1j2xb0, z8tj1j5qz6): the vendor settings' security part against the real API. Which part runs depends on the API's
 * flags, so say what it was started with: E2E_ACCOUNT_SECURITY=on for AUTH_EVENTS=on and MFA_VENDOR=optional; unset for the defaults (off).
 * E2E_SHOTS=<dir> also saves a screenshot of each step.
 */
const ON = process.env.E2E_ACCOUNT_SECURITY === 'on';
const PASSWORD = 'password123';

/** RFC 6238 with the defaults of the authenticator apps (SHA-1, 30 s, six digits). */
function totp(base32: string, stepOffset = 0): string {
  let bits = '';
  for (const c of base32.replace(/\s/g, '')) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepOffset));
  const mac = createHmac('sha1', key).update(counter).digest();
  const at = mac[19]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function newVendor(page: Page): Promise<string> {
  const email = `e2e-security-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}@test.local`;
  const res = await page.request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'E2E Güvenlik', email, password: PASSWORD, companyName: 'E2E Güvenlik Mağazası', taxId: '1234567890', privacyConsent: true,
      location: { name: 'Merkez', address: 'Moda Cad. 1', city: 'İstanbul', district: 'Kadıköy', latitude: 40.98, longitude: 29.03 },
    },
  });
  expect(res.status()).toBe(201);
  return email;
}

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.evaluate(() => localStorage.setItem('keyif.locale', 'tr'));
  await page.reload();
  await page.getByLabel('E-posta').fill(email);
  await page.getByLabel('Şifre', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
}

/** `at`: the part to show in the middle of the window; the whole page otherwise (the fixed bar at the bottom then covers a part). */
async function shot(page: Page, name: string, at?: Locator) {
  await at?.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${page.viewportSize()!.width}.png`, fullPage: !at });
}

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 900 });
});

test('features off: no row for them and nothing that says "coming soon"', async ({ page }) => {
  test.skip(ON, 'the API runs with the features on');
  await signIn(page, await newVendor(page));
  await page.waitForURL(/\/vendor/);
  const answered = Promise.all(['/auth/mfa', '/auth/sessions'].map((path) => page.waitForResponse((r) => r.url().endsWith(path))));
  await page.goto('/vendor/settings');
  await answered;
  await expect(page.getByRole('link', { name: 'Şifre değiştir' })).toBeVisible();
  await expect(page.getByText('İki adımlı doğrulama')).toHaveCount(0);
  await expect(page.getByText('Oturum açık cihazlar')).toHaveCount(0);
  await expect(page.getByText('Yakında')).toHaveCount(0);
  await shot(page, 'kapali-ayarlar', page.getByRole('link', { name: 'Şifre değiştir' }));
  await page.goto('/vendor/settings/two-step');
  await page.waitForURL(/\/vendor\/settings$/);
});

test('features on: ten sessions stay, this device is marked, the others are closed in one step', async ({ page, playwright, baseURL }) => {
  test.skip(!ON, 'the API runs with the features off');
  const email = await newVendor(page);
  const elsewhere = async (surface: string, userAgent: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const other = await playwright.request.newContext({ baseURL, userAgent, extraHTTPHeaders: { 'x-renoda-surface': surface } });
      expect((await other.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200);
      await other.dispose();
    }
  };
  await elsewhere('partner', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0', 11);
  await signIn(page, email);
  await page.waitForURL(/\/vendor/);
  await page.goto('/vendor/settings');
  const list = page.getByTestId('my-sessions');
  await expect(list.getByRole('listitem')).toHaveCount(10);
  const mine = list.locator('[aria-current="true"]');
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText('Bu cihaz');
  await expect(list.getByRole('listitem').first()).toContainText('Bu cihaz'); // the newest sign-in
  await shot(page, 'acik-ayarlar', page.getByTestId('two-step-row'));
  await shot(page, 'acik-oturumlar');
  await list.scrollIntoViewIfNeeded();
  await list.getByRole('button', { name: 'Diğer tüm oturumları kapat' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('9 oturum kapatıldı.');
  await page.reload();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await shot(page, 'acik-oturumlar-kapatildi');
});

test('features on: the code is set up, asked for at the next sign-in, and a recovery code works', async ({ page }) => {
  test.skip(!ON, 'the API runs with the features off');
  const email = await newVendor(page);
  await signIn(page, email);
  await page.waitForURL(/\/vendor/);
  await page.goto('/vendor/settings');
  const row = page.getByTestId('two-step-row');
  await expect(row).toContainText('Kapalı');
  await row.getByRole('link', { name: 'Kur' }).click();
  await expect(page.getByRole('heading', { name: 'İki adımlı doğrulama' })).toBeVisible();
  await shot(page, 'kurulum-1-sifre');
  await page.getByLabel('Mevcut şifre').fill(PASSWORD);
  await page.getByRole('button', { name: 'Kuruluma başla' }).click();
  const secret = (await page.getByTestId('mfa-setup-key').textContent())!;
  await shot(page, 'kurulum-2-kare-kod');
  await page.getByLabel('Altı haneli kod').fill(totp(secret));
  await page.getByRole('button', { name: 'Kodu doğrula ve kurulumu bitir' }).click();
  const codes = page.getByTestId('mfa-recovery-codes');
  await expect(codes.getByRole('listitem')).toHaveCount(10);
  const recoveryCode = (await codes.getByRole('listitem').first().textContent())!;
  const download = page.waitForEvent('download');
  await codes.getByRole('button', { name: 'Dosya olarak indir' }).click();
  expect((await download).suggestedFilename()).toBe('renoda-kurtarma-kodlari.txt');
  await shot(page, 'kurulum-3-kurtarma-kodlari');
  await codes.getByRole('button', { name: 'Kodları kaydettim' }).click();
  await expect(row).toContainText('Açık');
  await expect(row).toContainText('10 kurtarma kodunuz kaldı');
  await shot(page, 'kurulum-4-acik', row);
  // The page goes on with the session the set-up opened, past a reload.
  await page.reload();
  await expect(page.getByTestId('my-sessions').getByRole('listitem')).toHaveCount(1);

  await page.evaluate(() => localStorage.removeItem('keyif.auth'));
  await signIn(page, email);
  await page.getByRole('button', { name: 'Telefonum yanımda değil: kurtarma kodu kullan' }).click();
  await page.getByLabel('Kurtarma kodu').fill(recoveryCode);
  await page.getByRole('button', { name: 'Doğrula', exact: true }).click();
  await page.waitForURL(/\/vendor/);
  await page.goto('/vendor/settings');
  await expect(row).toContainText('9 kurtarma kodunuz kaldı');
});
