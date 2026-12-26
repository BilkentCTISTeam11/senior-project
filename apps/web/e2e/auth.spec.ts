import { expect, test } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test.describe('guest first launch and account flows', () => {
  test('forgot password requests a link and resend requests another', async ({ page }) => {
    let requests = 0;
    await page.route('**/api/v1/auth/forgot-password', async (route) => {
      requests++;
      expect(route.request().postDataJSON()).toEqual({ email: 'reset@test.local' });
      await route.fulfill({ status: 204 });
    });
    await page.goto('/forgot-password');
    await page.getByRole('textbox', { name: 'E-posta' }).fill('reset@test.local');
    await page.getByRole('button', { name: 'Bağlantı gönder' }).click();
    await expect(page).toHaveURL('/forgot-password/sent');
    await page.getByRole('button', { name: 'Gelmedi mi? Tekrar gönder' }).click();
    await expect(page.getByText('Yeni bir bağlantı gönderdik.')).toBeVisible();
    expect(requests).toBe(2);
  });

  test('reset page requires a token and handles used links', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(page.getByRole('alert')).toContainText('eksik ya da hatalı');
    await page.route('**/api/v1/auth/reset-password', async (route) => {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 400,
          code: 'TOKEN_INVALID',
          message: 'This link is invalid or has expired.',
        }),
      });
    });
    await page.goto('/reset-password?token=used-token');
    await page.getByLabel('Yeni şifre', { exact: true }).fill('new-password123');
    await page.getByLabel('Yeni şifre (tekrar)').fill('new-password123');
    await page.getByRole('button', { name: 'Şifreyi kaydet' }).click();
    await expect(page.getByRole('alert')).toContainText('zaten kullanılmış');
    await expect(page.getByRole('link', { name: 'Yeni bağlantı iste' })).toBeVisible();
  });

  test('first launch lands on Discover as a guest with no login screen (FR-ACC-07)', async ({
    page,
    isMobile,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Renoda' })).toBeVisible();
    await expect(page).not.toHaveURL(/login/);
    // Discover has no sign-in card; a phone's header has no sign-in link, so a guest signs in from the Profile tab.
    if (isMobile) await page.getByRole('link', { name: 'Profil' }).click();
    await expect(page.getByRole('link', { name: 'Giriş yap' }).first()).toBeVisible();
  });

  test('guest opening My Rooms sees the sign-in gate, not onboarding (FR-ACC-08)', async ({
    page,
  }) => {
    await page.goto('/rooms');
    await expect(page.getByRole('heading', { name: 'Devam etmek için giriş yap' })).toBeVisible();
    await expect(page.getByText('Odalarım için hesap gerekiyor')).toBeVisible();
    await page.getByRole('link', { name: 'Göz atmaya devam et' }).click();
    await expect(page).toHaveURL('/');
  });

  test('end user registers, sees plan on profile, signs out (FR-ACC-01/11)', async ({ page, isMobile }) => {
    const email = `e2e-${stamp()}@test.local`;
    await page.goto('/register');
    await page.getByRole('link', { name: /Kullanıcı/ }).click();
    await page.getByLabel('Ad Soyad').fill('E2E Kullanıcı');
    await page.getByRole('textbox', { name: 'E-posta' }).fill(email);
    await page.getByLabel('Şifre', { exact: true }).fill('password123');
    await page.getByLabel(/KVKK/).check();
    await page.getByRole('button', { name: 'Hesap oluştur' }).click();
    await expect(page).toHaveURL('/');
    // Inline sign-in affordance disappears for an authenticated user.
    await expect(page.getByRole('link', { name: 'Giriş yap' })).toHaveCount(0);

    await page.goto('/profile');
    // The account menu holds the address as well.
    await expect(page.getByRole('main').getByText(email)).toBeVisible();
    await expect(page.getByText(/Ücretsiz/).first()).toBeVisible();
    await expect(page.getByText(/doğrulanmadı/)).toBeVisible();

    await page.getByRole('button', { name: 'Çıkış yap' }).click();
    await expect(page).toHaveURL('/');
    if (isMobile) await page.getByRole('link', { name: 'Profil' }).click();
    await expect(page.getByRole('link', { name: 'Giriş yap' }).first()).toBeVisible();
  });

  test('login with wrong password shows a generic error (FR-ACC-03)', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-posta').fill('nobody@test.local');
    await page.getByLabel('Şifre').fill('wrong-password');
    await page.getByRole('button', { name: 'Giriş yap' }).click();
    await expect(page.getByRole('alert')).toContainText('E-posta veya şifre yanlış.');
  });

  test('vendor applies, lands on pending confirmation, portal shows PENDING (FR-ACC-02)', async ({
    page,
  }) => {
    const email = `e2e-vendor-${stamp()}@test.local`;
    await page.goto('/register/vendor');
    await page.getByLabel('Firma adı').fill('E2E Mobilya');
    await page.getByLabel(/Vergi/).fill('1234567890');
    await page.getByLabel('Yetkili kişi').fill('E2E Yetkili');
    await page.getByLabel('E-posta').fill(email);
    await page.getByLabel('Şifre').fill('password123');
    await page.getByLabel('Mağaza adı').fill('Merkez');
    await page.getByLabel('Adres').fill('Moda Cad. No:1');
    await page.getByLabel('Şehir').fill('İstanbul');
    await page.getByLabel(/KVKK/).check();
    await page.getByRole('button', { name: 'Başvuruyu gönder' }).click();
    await expect(page.getByRole('heading', { name: 'Başvurun alındı' })).toBeVisible();
    await page.getByRole('link', { name: 'Satıcı Paneli' }).click();
    await expect(page.getByText(/Başvurunuz inceleniyor/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'E2E Mobilya' })).toBeVisible();
  });

  test('admin approves a pending vendor from the console (FR-ADM-01)', async ({ page }) => {
    // Create a vendor via the API to keep the test focused on the console.
    const email = `e2e-approve-${stamp()}@test.local`;
    const res = await page.request.post('/api/v1/auth/register-vendor', {
      data: {
        name: 'Onay Test',
        email,
        password: 'password123',
        companyName: `Onay Mobilya ${stamp()}`,
        taxId: '1234567890',
        privacyConsent: true,
        location: { name: 'Merkez', address: 'Test Cad. 5', city: 'Ankara' },
      },
    });
    expect(res.ok()).toBeTruthy();

    await page.goto('/login');
    await page.getByLabel('E-posta').fill('admin@keyif.local');
    await page.getByLabel('Şifre').fill(seedAdminPassword());
    await page.getByRole('button', { name: 'Giriş yap' }).click();
    await expect(page).toHaveURL('/admin');
    await page.goto('/admin/vendors');
    const row = page.getByRole('row').filter({ hasText: email });
    await row.getByRole('button', { name: 'Onayla' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Onayla' }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('button', { name: 'Onaylı' }).click();
    await page.getByRole('searchbox', { name: 'Ara' }).fill(email);
    await expect(row).toBeVisible();
  });
});
