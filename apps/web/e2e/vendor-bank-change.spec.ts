import { expect, test } from '@playwright/test';

test('IBAN change retries through fresh verification and clears the bank data', async ({ page }) => {
  const vendorId = '12345678-1234-4123-8123-123456789015';
  const token = `fixture.${Buffer.from(JSON.stringify({
    sub: 'bank-owner', role: 'VENDOR_USER', email: 'fixture@example.test', exp: 4102444800,
    vendorId, vendorRole: 'OWNER', vendorStatus: 'APPROVED',
  })).toString('base64url')}.fixture`;
  await page.addInitScript((accessToken) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken }, version: 0 })), token);
  const iban = 'TR180006200119000006672315';
  const submits: { key?: string; body: unknown }[] = [];
  let fresh = false;
  let state = 'NOT_STARTED';
  const status = () => ({ state, verifiedAt: null, canSubmit: state !== 'DISPATCHING', canRecheck: state === 'DISPATCHING' });
  await page.route(/^https?:\/\/[^/]+\/api\/v1\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/vendor/me')) return route.fulfill({ json: {
      id: vendorId, companyName: 'Fixture shop', status: 'APPROVED', memberRole: 'OWNER', commerceAvailable: true,
      locations: [], _count: { products: 0, inquiries: 0 }, entitlements: { plan: { name: 'Fixture', code: 'FIXTURE' } },
    } });
    if (path.endsWith('/vendor/commerce/submerchant')) return route.fulfill({ json: { state: 'ACTIVE', legalType: 'PERSONAL' } });
    if (path.endsWith('/bank-change') && request.method() === 'POST') {
      expect(request.headers()['x-commerce-vendor-id']).toBe(vendorId);
      submits.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      if (!fresh) return route.fulfill({ status: 403, json: { code: 'STEP_UP_REQUIRED', details: { method: 'password' } } });
      state = 'DISPATCHING';
      return route.abort();
    }
    if (path.endsWith('/bank-change')) return route.fulfill({ json: status() });
    if (path.endsWith('/bank-change/recheck')) {
      expect(request.postData()).toBeNull();
      state = 'VERIFIED';
      return route.fulfill({ json: status() });
    }
    if (path.endsWith('/auth/step-up')) {
      expect(request.postDataJSON()).toEqual({ password: 'fixture-password' });
      fresh = true;
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/vendor/orders/payment-enrollment');
  const input = page.getByRole('textbox', { name: 'Yeni test IBAN’ı (boşluksuz)' });
  await input.fill(iban);
  await page.getByRole('button', { name: 'IBAN değişikliğini iste' }).click();
  const verification = page.getByRole('dialog');
  await expect(verification).toBeVisible();
  await verification.locator('input[type=password]').fill('fixture-password');
  await verification.locator('button[type=submit]').click();
  await expect(input).toHaveCount(0);
  await expect(page.getByText('IBAN değişikliği iyzico tarafından doğrulanmayı bekliyor.')).toBeVisible();
  expect(submits).toEqual([
    { key: expect.any(String), body: { iban } },
    { key: submits[0]?.key, body: { iban } },
  ]);
  await page.getByRole('button', { name: 'Değişikliği yeniden sorgula' }).click();
  await expect(page.getByText('Test IBAN’ı iyzico kaydında doğrulandı.')).toBeVisible();
  await expect(input).toHaveValue('');
});
