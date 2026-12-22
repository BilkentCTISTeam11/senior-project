import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import { seedAdminPassword, seedVendorPassword } from './seedAccounts';

const origin = 'http://localhost:8081';
async function login(page: Page, email: string, password: string, returnTo = '/rooms') {
  await page.goto(`${origin}/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}
const customerEndpoints = /\/api\/v1\/(rooms|designs|favorites|products|categories|vendors|plans)(\/|\?|$)|\/api\/v1\/users\/me\/(plan|onboarding)|\/api\/v1\/inquiries(\?|$)/;
const customerRoutes = ['/rooms', '/favorites', '/plans', '/rooms/onboarding', '/rooms/new', '/rooms/templates', '/rooms/configurator', '/editor/00000000-0000-4000-8000-000000000000', '/messages', '/messages/new', '/notifications', '/profile', '/search', '/search/results', '/search/filters', '/search/sort', '/product/ince-ahsap-sandalye', '/product/ince-ahsap-sandalye/place', '/product/ince-ahsap-sandalye/media', '/vendor/mera-form', '/map'];

test('approved vendor lands on Overview, uses Inbox and More, and cannot mount customer screens', async ({ page }) => {
  const forbidden: string[] = [];
  page.on('request', (request) => { if (customerEndpoints.test(request.url())) forbidden.push(request.url()); });
  const vendorResponse = page.waitForResponse((res) => res.url().endsWith('/api/v1/vendor/me') && res.status() === 200);
  const unreadResponse = page.waitForResponse((res) => res.url().endsWith('/api/v1/inquiries/unread-count') && res.status() === 200);
  await login(page, 'mera-form@vendor.keyif.local', seedVendorPassword());
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open the full web panel', exact: true })).toBeVisible();
  await expect(page.getByTestId('vendor-status-banner')).toHaveText('Your account is approved — you can publish your products.');
  await expect(page.getByTestId('scan-product-entry')).toHaveCount(0);
  const v = await (await vendorResponse).json();
  const unread = await (await unreadResponse).json();
  await expect(page.getByTestId('vendor-active-listings')).toHaveText(`${v.entitlements.activeListings.used} / ${v.entitlements.activeListings.limit ?? '∞'}`);
  await expect(page.getByTestId('vendor-new-inquiries')).toHaveText(`New inquiries: ${unread.unread}`);
  await expect(page.getByTestId('vendor-plan')).not.toHaveText('');
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'More', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/vendor-more`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByText('mera-form@vendor.keyif.local', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change password', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Plan & quota', exact: true })).toHaveCount(0);
  for (const route of customerRoutes) {
    await page.goto(`${origin}${route}`);
    await expect(page.getByRole('heading', { name: 'Overview', exact: true }), route).toBeVisible();
  }
  expect(forbidden).toEqual([]);
});

test('admin lands on its shell and cannot mount storefront or customer screens', async ({ page }) => {
  const forbidden: string[] = [];
  page.on('request', (request) => { if (customerEndpoints.test(request.url()) || request.url().includes('/api/v1/inquiries/')) forbidden.push(request.url()); });
  await login(page, 'admin@keyif.local', seedAdminPassword(), '/favorites');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByText('Admin tools are coming to the app', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open the full web panel', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Inbox/ })).toHaveCount(0);
  await page.getByRole('tab', { name: 'More', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/admin-more`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByText('admin@keyif.local', { exact: true })).toBeVisible();
  for (const route of [...customerRoutes, '/messages/00000000-0000-4000-8000-000000000000']) {
    await page.goto(`${origin}${route}`);
    await expect(page.getByRole('heading', { name: 'Overview', exact: true }), route).toBeVisible();
  }
  expect(forbidden).toEqual([]);
});

test('customer still sees Discover, My Rooms, Messages and Profile', async ({ page, request }) => {
  const email = `mobile-roles-${Date.now()}@test.local`;
  const registered = await request.post('http://localhost:3000/api/v1/auth/register', { data: { name: 'Role Customer', email, password: 'password123', privacyConsent: true, marketingConsent: false } });
  expect(registered.ok()).toBeTruthy();
  await login(page, email, 'password123', '/');
  for (const label of ['Discover', 'My Rooms', 'Messages', 'Profile']) {
    await expect(page.getByRole('tab', { name: label, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('tab', { name: 'Overview', exact: true })).toHaveCount(0);
  const scanRequests: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/api/v1/vendor/products')) scanRequests.push(request.url()); });
  for (const route of ['/vendor-scan', '/vendor-scan/status?productId=00000000-0000-4000-8000-000000000002&assetId=00000000-0000-4000-8000-000000000003']) {
    await page.goto(`${origin}${route}`);
    await expect(page.getByRole('tab', { name: 'Discover', exact: true })).toBeVisible();
    await expect(page.getByTestId('object-capture-flow')).toHaveCount(0);
    await expect(page.getByTestId('object-capture-status')).toHaveCount(0);
  }
  expect(scanRequests).toEqual([]);
});

async function createVendorThread(request: APIRequestContext) {
  const api = 'http://localhost:3000/api/v1';
  const registered = await request.post(`${api}/auth/register`, { data: { name: 'Role Thread QA', email: `role-thread-${Date.now()}@test.local`, password: 'password123', privacyConsent: true, marketingConsent: false } });
  expect(registered.ok()).toBeTruthy();
  const customer = await registered.json();
  const product = await (await request.get(`${api}/products/ince-ahsap-sandalye`)).json();
  const opened = await request.post(`${api}/inquiries`, { headers: { Authorization: `Bearer ${customer.accessToken}` }, data: { vendorId: product.vendor.id, body: 'Role thread deep link QA' } });
  expect(opened.ok()).toBeTruthy();
  return (await opened.json()).thread.id as string;
}

for (const signedIn of [true, false]) {
  test(`${signedIn ? 'signed-in' : 'signed-out'} vendor opens a thread deep link and Back returns to the vendor shell`, async ({ page, request }) => {
    const id = await createVendorThread(request);
    if (signedIn) {
      await login(page, 'mera-form@vendor.keyif.local', seedVendorPassword());
      await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    }
    await page.goto(`${origin}/messages/${id}`);
    if (!signedIn) {
      await expect(page.getByText('Messages need an account', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByTestId('login-email').fill('mera-form@vendor.keyif.local');
      await page.getByTestId('login-password').fill(seedVendorPassword());
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    await expect(page).toHaveURL(`${origin}/messages/${id}`);
    await expect(page.getByRole('heading', { name: 'Role Thread QA', exact: true })).toBeVisible();
    await expect(page.getByTestId('message-body')).toBeVisible();
    await expect(page.getByTestId('attach-design')).toHaveCount(0);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page).toHaveURL(`${origin}/vendor`);
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await expect(page.getByTestId('message-body')).toHaveCount(0);
    await expect(page.getByText('Messages need an account', { exact: true })).toHaveCount(0);
  });
}
