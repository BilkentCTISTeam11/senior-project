import { expect, test } from '@playwright/test';

const threadId = '12345678-1234-4123-8123-123456789012';
const warning = /Renoda’nın ödeme ekranını kullanın/;

test('shows payment safety next to both buyer composers and keeps restricted threads read-only', async ({ page }) => {
  const token = `fixture.${Buffer.from(JSON.stringify({
    sub: 'message-buyer', role: 'END_USER', email: 'fixture@example.test', exp: 4102444800,
  })).toString('base64url')}.fixture`;
  await page.addInitScript((accessToken) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken }, version: 0 })), token);
  let ready = true;
  let restricted = false;
  let readinessReads = 0;
  const vendor = { id: 'seller', companyName: 'Fixture store', slug: 'fixture-store' };
  const thread = { id: threadId, vendor, user: { id: 'message-buyer', name: 'Fixture buyer' }, unreadCount: 0 };
  await page.route(/^https?:\/\/[^/]+\/api\/v1\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/commerce/checkout-readiness') {
      expect(route.request().headers().authorization).toBe(`Bearer ${token}`);
      readinessReads++;
      return ready ? route.fulfill({ json: { ready: true } }) : route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    }
    if (path === '/api/v1/products/fixture-chair') {
      return route.fulfill({ json: { id: 'chair', name: 'Fixture chair', slug: 'fixture-chair', images: [], vendor } });
    }
    if (path === `/api/v1/inquiries/${threadId}`) return route.fulfill({ json: { thread: { ...thread, restricted }, messages: [] } });
    if (path === '/api/v1/inquiries') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.goto('/messages/new?product=fixture-chair');
  await expect(page.getByText(warning)).toBeVisible();
  await page.locator('textarea').fill('Teslimat ne zaman?');
  await expect(page.getByRole('button', { name: 'Gönder' })).toBeEnabled();

  await page.goto(`/messages/${threadId}`);
  await expect(page.getByText(warning)).toBeVisible();
  await expect(page.locator('textarea')).toBeEnabled();

  restricted = true;
  const beforeRestricted = readinessReads;
  await page.reload();
  await expect(page.locator('textarea')).toBeDisabled();
  await expect(page.getByText(warning)).toHaveCount(0);
  expect(readinessReads).toBe(beforeRestricted);

  restricted = false;
  ready = false;
  const readiness = page.waitForResponse((res) => res.url().endsWith('/commerce/checkout-readiness') && res.status() === 404);
  await page.reload();
  await readiness;
  await expect(page.locator('textarea')).toBeEnabled();
  await expect(page.getByText(warning)).toHaveCount(0);
});
