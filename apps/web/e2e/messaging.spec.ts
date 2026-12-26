import { expect, test, type Page } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function signIn(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate(
    (t) =>
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })),
    token,
  );
}

/** The closing steps of the §10.1 scenario: user asks about a product with the design attached, vendor replies from a phone. */
test.describe('inquiry messaging', () => {
  test('user asks a vendor with a design attached; vendor answers from the inbox; user sees the reply and badge', async ({
    page,
    browser,
  }) => {
    // Vendor with an active product (via API, approved by admin).
    const adminLogin = await page.request.post('/api/v1/auth/login', {
      data: { email: 'admin@keyif.local', password: seedAdminPassword() },
    });
    const admin = ((await adminLogin.json()) as { accessToken: string }).accessToken;
    const vEmail = `e2e-msg-vendor-${stamp()}@test.local`;
    const registered = await page.request.post('/api/v1/auth/register-vendor', {
      data: {
        name: 'Mesaj Satıcı',
        email: vEmail,
        password: 'password123',
        companyName: `Mesaj Mobilya ${stamp()}`,
        taxId: '1234567890',
        privacyConsent: true,
        location: { name: 'Merkez', address: 'Cad. 1', city: 'İstanbul' },
      },
    });
    // The pending vendor can read its own profile, which gives the id the admin approves.
    const pendingToken = ((await registered.json()) as { accessToken: string }).accessToken;
    const vendorRow = (await (
      await page.request.get('/api/v1/vendor/me', {
        headers: { Authorization: `Bearer ${pendingToken}` },
      })
    ).json()) as { id: string };
    await page.request.post(`/api/v1/admin/vendors/${vendorRow.id}/approve`, {
      headers: { Authorization: `Bearer ${admin}` },
      data: {},
    });
    // S6: a new store has no plan that may publish a listing, and only an admin assigns a paid one.
    const planned = await page.request.post(`/api/v1/admin/vendors/${vendorRow.id}/plan`, {
      headers: { Authorization: `Bearer ${admin}` },
      data: { planCode: 'vendor_pro_monthly' },
    });
    expect(planned.ok(), await planned.text()).toBeTruthy();
    const vendorToken = (
      (await (
        await page.request.post('/api/v1/auth/login', {
          data: { email: vEmail, password: 'password123' },
        })
      ).json()) as { accessToken: string }
    ).accessToken;
    type Category = { id: string; children?: Category[] };
    let category = ((await (await page.request.get('/api/v1/categories')).json()) as Category[])[0]!;
    while (category.children?.length) category = category.children[0]!; // the first category may have no children
    const leaf = category.id;
    const productRes = await page.request.post('/api/v1/vendor/products', {
      headers: { Authorization: `Bearer ${vendorToken}` },
      data: {
        name: `Soru Sehpası ${stamp()}`,
        categoryId: leaf,
        price: 3200,
        width: 1,
        depth: 0.6,
        height: 0.45,
        anchorType: 'FLOOR',
      },
    });
    expect(productRes.ok(), await productRes.text()).toBeTruthy();
    const product = (await productRes.json()) as { id: string; slug: string };
    // A photo is required to publish: upload a tiny generated PNG.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4mWKFFTEMLQkANZVZwekzLL4AAAAASUVORK5CYII=',
      'base64',
    ); // valid 8×8 RGB PNG
    const img = await page.request.post(`/api/v1/vendor/products/${product.id}/images`, {
      headers: { Authorization: `Bearer ${vendorToken}` },
      multipart: { file: { name: 'p.png', mimeType: 'image/png', buffer: png } },
    });
    expect(img.ok(), await img.text()).toBeTruthy();
    const activated = await page.request.post(`/api/v1/vendor/products/${product.id}/activate`, {
      headers: { Authorization: `Bearer ${vendorToken}` },
      data: {},
    });
    expect(activated.ok(), await activated.text()).toBeTruthy();

    // End user with a saved design containing that product.
    const uEmail = `e2e-msg-user-${stamp()}@test.local`;
    const userToken = (
      (await (
        await page.request.post('/api/v1/auth/register', {
          data: {
            name: 'Mesaj Kullanıcı',
            email: uEmail,
            password: 'password123',
            privacyConsent: true,
          },
        })
      ).json()) as { accessToken: string }
    ).accessToken;
    const auth = { Authorization: `Bearer ${userToken}` };
    const room = (await (
      await page.request.post('/api/v1/rooms/rect', {
        headers: auth,
        data: { name: 'Oda', ceilingHeight: 2.6, width: 4, depth: 4 },
      })
    ).json()) as { id: string };
    const design = (await (
      await page.request.post('/api/v1/designs', {
        headers: auth,
        data: { roomId: room.id, name: 'Sorulacak tasarım' },
      })
    ).json()) as { id: string; scene: object };
    await page.request.put(`/api/v1/designs/${design.id}`, {
      headers: auth,
      data: {
        baseVersion: 1,
        scene: {
          ...design.scene,
          items: [
            {
              id: 'a',
              productId: product.id,
              variantId: null,
              assetVersion: 1,
              position: { x: 2, y: 0, z: 2 },
              rotationY: 0,
              anchor: 'FLOOR',
              origin: 'MANUAL',
            },
          ],
        },
      },
    });

    // User: product page → "Satıcıya sor" → compose → thread, attach the design from the thread.
    await signIn(page, userToken);
    await page.goto(`/p/${product.slug}`);
    await page.getByRole('button', { name: 'Satıcıya sor' }).click();
    await expect(page).toHaveURL(/\/messages\/new\?product=/);
    await page.getByLabel(/mesajın/).fill('Bu sehpa stokta mı? Tasarımımı da ekliyorum.');
    await page.getByRole('button', { name: 'Gönder' }).click();
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    await page.getByRole('button', { name: 'Tasarım ekle' }).click();
    await page.getByRole('button', { name: /Sorulacak tasarım/ }).click();
    await page.getByLabel('Mesajını yaz…').fill('İşte tasarım.');
    await page.getByRole('button', { name: 'Gönder', exact: true }).click();
    await expect(page.getByText(/^Toplam/)).toBeVisible();
    await expect(page.getByText('₺3.200').first()).toBeVisible();

    // Vendor answers from a phone-sized browser.
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: 'tr-TR',
    });
    const vp = await phone.newPage();
    await signIn(vp, vendorToken);
    await vp.goto('/vendor/inbox');
    await expect(vp.getByText('Mesaj Kullanıcı')).toBeVisible();
    await expect(vp.locator('span.bg-copper-600').first()).toHaveAttribute('aria-label', '2'); // unread dot carries the count as its label
    await vp.getByText('Mesaj Kullanıcı').click();
    await expect(vp.getByText(/^Toplam/)).toBeVisible(); // vendor sees the snapshot too
    await vp.getByLabel('Mesajını yaz…').fill('Evet, stokta. Kadıköy mağazamızda görebilirsiniz.');
    await vp.getByRole('button', { name: 'Gönder', exact: true }).click();
    await expect(vp.getByText('Kadıköy mağazamızda').last()).toBeVisible(); // list preview + bubble
    await phone.close();

    // User sees the reply (polling) and the unread badge on the tab.
    await page.goto('/');
    // The unread dot on the messages tab names the count for screen readers.
    await expect(page.getByRole('status', { name: '1 okunmamış mesajın var' }).first()).toBeVisible(
      {
        timeout: 20_000,
      },
    );
    await page.goto('/messages');
    await page
      .getByText(/Mesaj Mobilya/)
      .first()
      .click();
    await expect(page.getByText('Kadıköy mağazamızda').last()).toBeVisible();
  });
});
