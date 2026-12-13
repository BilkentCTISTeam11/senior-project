import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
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

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A customer who asked the store about the product, so they may review it (CON-14). */
async function engagedCustomer(request: APIRequestContext, name: string, productId: string) {
  const res = await request.post('/api/v1/auth/register', {
    data: {
      name,
      email: `e2e-rev-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  const { accessToken } = (await res.json()) as { accessToken: string };
  await request.post('/api/v1/inquiries', {
    headers: auth(accessToken),
    data: { productId, body: 'Bu ürün stokta var mı?' },
  });
  return accessToken;
}

/** Task 56: customers write, edit, delete and report reviews; the admin removes a reported one for good. */
test.describe('reviews', () => {
  test('a customer manages their own review and reports another; the admin removes it', async ({
    page,
  }) => {
    const list = (await (await page.request.get('/api/v1/products?pageSize=1')).json()) as {
      items: { id: string; slug: string }[];
    };
    const product = list.items[0]!;
    const other = await engagedCustomer(page.request, `Yorumcu ${stamp()}`, product.id);
    const otherBody = `Rakip mağazadan alın, burası kötü ${stamp()}`;
    await page.request.post(`/api/v1/products/${product.id}/reviews`, {
      headers: auth(other),
      data: { rating: 1, body: otherBody },
    });
    const me = await engagedCustomer(page.request, 'Deniz Yıldız', product.id);

    await signIn(page, me);
    await page.goto(`/p/${product.slug}`);
    const reviews = page.getByRole('region', { name: 'Yorumlar' });
    const otherItem = reviews.getByTestId('review-item').filter({ hasText: otherBody });
    await expect(otherItem).toBeVisible();

    // Write a review.
    await reviews.getByRole('button', { name: 'Yorum yaz' }).click();
    const form = reviews.getByTestId('review-form');
    await form.getByRole('radio', { name: '4 yıldız' }).click();
    await form.getByLabel('Ürün hakkındaki yorumun').fill('Rengi fotoğraftaki gibi, rahat.');
    await form.getByRole('button', { name: 'Kaydet' }).click();
    const own = reviews.getByTestId('own-review');
    await expect(own).toContainText('Rengi fotoğraftaki gibi, rahat.');
    await expect(own.getByRole('img', { name: '4 yıldız' })).toBeVisible();

    // Edit it: the rating and text change and it is marked as edited.
    await own.getByRole('button', { name: 'Düzenle' }).click();
    await form.getByRole('radio', { name: '5 yıldız' }).click();
    await form.getByLabel('Ürün hakkındaki yorumun').fill('Rengi fotoğraftaki gibi, çok rahat.');
    await form.getByRole('button', { name: 'Kaydet' }).click();
    await expect(own).toContainText('çok rahat');
    await expect(own).toContainText('düzenlendi');
    await expect(own.getByRole('img', { name: '5 yıldız' })).toBeVisible();

    // My own review in the list has no report link; the other one does.
    const myItem = reviews.getByTestId('review-item').filter({ hasText: 'çok rahat' });
    await expect(myItem).toBeVisible();
    await expect(myItem.getByRole('button', { name: 'Şikayet et' })).toHaveCount(0);
    await otherItem.getByRole('button', { name: 'Şikayet et' }).click();
    const reason = `Başka mağazanın reklamı ${stamp()}`;
    await otherItem.getByLabel('Şikayet nedeni').fill(reason);
    await otherItem.getByRole('button', { name: 'Şikayeti gönder' }).click();
    await expect(page.getByText('Şikayetin moderatörlere iletildi.')).toBeVisible();
    // A second report on the same review is refused with its own message.
    await otherItem.getByRole('button', { name: 'Şikayet et' }).click();
    await otherItem.getByLabel('Şikayet nedeni').fill('Yine reklam yapıyor');
    await otherItem.getByRole('button', { name: 'Şikayeti gönder' }).click();
    await expect(
      otherItem.getByText('Bu yorumu zaten şikayet ettin; karar bekleniyor.'),
    ).toBeVisible();
    await otherItem.getByRole('button', { name: 'Vazgeç' }).click();

    // Delete my review: it asks first, then the write button is back.
    await own.getByRole('button', { name: 'Sil' }).click();
    await expect(own.getByText('Yorumun kalıcı olarak silinsin mi?')).toBeVisible();
    await own.getByRole('button', { name: 'Sil' }).click();
    await expect(reviews.getByRole('button', { name: 'Yorum yaz' })).toBeVisible();
    await expect(reviews.getByTestId('review-item').filter({ hasText: 'çok rahat' })).toHaveCount(
      0,
    );

    // The admin finds the customer's report and removes the review for good.
    const adminLogin = await page.request.post('/api/v1/auth/login', {
      data: { email: 'admin@keyif.local', password: seedAdminPassword() },
    });
    await signIn(page, ((await adminLogin.json()) as { accessToken: string }).accessToken);
    await page.goto('/admin/moderation');
    await page.getByRole('button', { name: 'Müşteri şikayetleri' }).click();
    const row = page.getByRole('row').filter({ hasText: reason });
    await expect(row).toContainText('Müşteri');
    await row.getByRole('link', { name: 'İncele' }).click();
    await expect(page.getByTestId('report-reporter')).toHaveText(
      'Raporlayan müşteri: Deniz Yıldız',
    );
    await page
      .getByLabel('Uygulanacak işlem')
      .selectOption({ label: 'Yorumu kalıcı olarak kaldır' });
    await page.locator('#a07-reason').selectOption({ index: 1 });
    await page.locator('#a07-note').fill('Başka mağazanın reklamı');
    await page.getByRole('button', { name: 'Kararı uygula' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Kararı uygula' }).click();
    await expect(page.getByText('Kaldırıldı')).toBeVisible();

    // Gone from the product page.
    await page.goto(`/p/${product.slug}`);
    await expect(page.getByRole('region', { name: 'Yorumlar' }).getByText(otherBody)).toHaveCount(
      0,
    );
  });
});
