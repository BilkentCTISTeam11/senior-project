import { expect, test } from '@playwright/test';
import { seedVendorPassword } from './seedAccounts';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * SRS §10.1 — the First Increment vertical slice, end to end through the UI:
 * guest lands on Discover → registers → My Rooms + onboarding → configurator room → editor:
 * products from two vendors placed at real scale, moved, cost summary, floor plan → save →
 * reload → inquiry with the design attached → the vendor replies from a phone.
 * Uses the seeded catalog (`pnpm seed`): two approved vendors with 3D models.
 */
test('§10.1 vertical slice: discover → register → room → design with two vendors → inquiry → vendor reply', async ({ page, browser, isMobile }) => {
  test.setTimeout(120_000);
  const email = `e2e-slice-${stamp()}@test.local`;

  // 1. First launch lands on Discover as a guest — no login screen (FR-ACC-07).
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Ara' })).toBeVisible();
  await expect(page.locator('a[href^="/p/"]').first()).toBeVisible();

  // 2. Register through the UI (FR-ACC-01).
  await page.getByRole('link', { name: 'Giriş yap' }).first().click();
  await page.getByRole('link', { name: 'Hesap oluştur' }).click();
  await page.getByRole('link', { name: /Kullanıcı/ }).click();
  await page.getByLabel('Ad Soyad').fill('Dilim Test');
  await page.getByRole('textbox', { name: 'E-posta' }).fill(email);
  await page.getByLabel('Şifre', { exact: true }).fill('password123');
  await page.getByLabel(/KVKK/).check();
  await page.getByRole('button', { name: 'Hesap oluştur' }).click();
  await expect(page).toHaveURL('/');

  // 3. My Rooms → onboarding shown once, no capture control on the web (FR-ACC-10, FR-CAP-02).
  await page.goto('/rooms');
  await expect(page.getByRole('heading', { name: 'Odanı tasarlamaya başla' })).toBeVisible();
  await expect(page.getByText(/Oda taraması/)).toHaveCount(0);

  // 4. Quick configurator (FR-ROOM-01) → editor.
  await page.getByRole('button', { name: /Oda düzenleyici/ }).click();
  await page.getByLabel('Oda adı').fill('Yatak Odam');
  await page.getByLabel('Genişlik (cm)').fill('420');
  await page.getByLabel('Derinlik (cm)').fill('360');
  await page.getByRole('button', { name: 'Kaydet ve düzenleyiciyi aç' }).click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);
  const designId = page.url().split('/').pop()!;
  await expect(page.locator('canvas')).toBeVisible();

  // 5. Place products from two different vendors (the guide's demo criterion).
  const addFrom = async (excludeVendor?: string) => {
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    // A chair stands anywhere; the first product of the list may be a wall piece that lands on the door.
    await page.getByRole('dialog').getByRole('searchbox').fill('sandalye');
    await expect(page.getByRole('dialog').locator('button').filter({ hasText: /cm/ }).filter({ hasNotText: /sandalye/i })).toHaveCount(0);
    let cards = page.getByRole('dialog').locator('button').filter({ hasText: /cm/ });
    if (excludeVendor) cards = cards.filter({ hasNotText: excludeVendor });
    await expect(cards.first()).toBeVisible();
    const vendor = (await cards.first().locator('p.text-xs').first().textContent())!.trim();
    await cards.first().click();
    // On a phone the catalogue stays folded at the bottom edge.
    if (isMobile) await page.getByRole('dialog').getByRole('button', { name: 'Kapat', exact: true }).first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    return vendor;
  };
  const vendorA = await addFrom();
  const vendorB = await addFrom(vendorA);
  expect(vendorB).not.toBe(vendorA);

  // 6. Move the selected item with the keyboard-free path: rotate via toolbar, check plan + clearances (FR-DSN-03/18/19).
  await page.getByRole('button', { name: 'Sağa döndür' }).click();
  const pickView = async (name: string) => {
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await pickView('Plan');
  await expect(page.getByText(/Oda alanı/)).toContainText('15.12');
  await expect(page.getByText(/Seçili:/)).toBeVisible();
  await pickView('3D');

  // 7. Running cost summary lists both vendors (FR-DSN-16).
  await page.getByTestId('running-total').click();
  const sheet = page.getByRole('dialog', { name: 'Maliyet özeti' });
  await expect(sheet.getByText('Ara toplam')).toHaveCount(2);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();

  // 8. Save, reload, the design comes back intact (FR-DSN-11, FR-ROOM-07).
  const total = await page.getByTestId('running-total').textContent();
  const saveButton = page.getByRole('button', { name: 'Kaydet' });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();
  await page.reload();
  await expect(page.getByTestId('running-total')).toHaveText(total!, { timeout: 15_000 });

  // 9. Ask the vendors with the design attached (FR-MSG-01/04) — one thread per vendor.
  await page.getByTestId('running-total').click();
  await page.getByRole('dialog', { name: 'Maliyet özeti' }).getByRole('button', { name: /satıcılara sor/i }).click();
  await expect(page).toHaveURL(new RegExp(`/messages/new\\?design=${designId}`));
  await page.getByLabel(/mesajın/).fill('Bu tasarımdaki ürünler stokta mı? Teslimat süresi nedir?');
  await page.getByRole('button', { name: 'Gönder' }).click();
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
  await expect(page.getByText(/^Toplam/)).toBeVisible();

  // 10. The vendor answers from a phone (FR-VND-12). Seeded vendors: <slug>@vendor.keyif.local, password SEED_VENDOR_PASSWORD.
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('keyif.auth') ?? '{}').state?.accessToken as string);
  const threads = (await (await page.request.get('/api/v1/inquiries', { headers: { Authorization: `Bearer ${token}` } })).json()) as { id: string; vendor: { slug: string; companyName: string } }[];
  expect(threads.length).toBe(2);
  const first = threads.find((t) => t.vendor.companyName === vendorA) ?? threads[0]!;
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'tr-TR' });
  const vp = await phone.newPage();
  await vp.goto('/login');
  await vp.getByLabel('E-posta').fill(`${first.vendor.slug}@vendor.keyif.local`);
  await vp.getByLabel('Şifre').fill(seedVendorPassword());
  await vp.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(vp).toHaveURL('/vendor');
  await vp.goto('/vendor/inbox');
  await vp.getByText('Dilim Test').first().click();
  await expect(vp.getByText(/^Toplam/)).toBeVisible();
  await vp.getByLabel('Mesajını yaz…').fill('Merhaba, hepsi stokta; teslimat 2 hafta.');
  await vp.getByRole('button', { name: 'Gönder', exact: true }).click();
  // The shared seed vendor's inbox list keeps previews of earlier runs, so take the newest bubble.
  await expect(vp.getByText('teslimat 2 hafta').last()).toBeVisible();
  await phone.close();

  // 11. The user sees the reply.
  await page.goto(`/messages/${first.id}`);
  await expect(page.getByText('teslimat 2 hafta').last()).toBeVisible(); // list preview + bubble on desktop
});
