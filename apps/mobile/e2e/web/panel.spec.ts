import { expect, test, type Page } from '@playwright/test';
import { createCustomer } from './customer';
import { seedAdminPassword, seedVendorPassword } from './seedAccounts';

const mobile = 'http://localhost:8081';
async function login(page: Page, email: string, password: string) {
  await page.goto(`${mobile}/auth/login`);
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('approved vendor opens products in the authenticated panel without duplicated chrome; back closes', async ({ page }, testInfo) => {
  await login(page, 'mera-form@vendor.keyif.local', seedVendorPassword());
  await page.getByRole('button', { name: 'Products', exact: true }).click();
  await expect(page).toHaveURL(/\/vendor-panel\?/);
  await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible();
  const frame = page.frameLocator('[data-testid="panel-frame"]');
  await expect(frame.getByRole('heading', { name: /^(Products|Ürünler)$/ })).toBeVisible();
  await expect(frame.locator('main')).not.toHaveClass(/pb-32/);
  await expect(frame.locator('header.sticky')).toHaveCount(0);
  await expect(frame.locator('nav.fixed')).toHaveCount(0);
  await expect(frame.getByTestId('vendor-product-row').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('vendor-products-panel.png') });
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page).toHaveURL(`${mobile}/vendor`);
});

test('admin opens policies through filtered Web tools', async ({ page }, testInfo) => {
  await login(page, 'admin@keyif.local', seedAdminPassword());
  await page.getByRole('button', { name: 'Policies', exact: true }).click();
  const frame = page.frameLocator('[data-testid="panel-frame"]');
  await expect(frame.getByRole('heading', { name: /^(Policies & Rules|Politikalar & Kurallar)$/ })).toBeVisible();
  await expect(frame.locator('main')).not.toHaveClass(/pb-32/);
  await expect(frame.locator('header.sticky')).toHaveCount(0);
  await expect(frame.locator('nav.fixed')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('admin-policies-panel.png') });
});

test('customer cannot mount either panel', async ({ page, request }) => {
  const customer = await createCustomer(request);
  await login(page, customer.email, customer.password);
  await expect(page.getByRole('tab', { name: 'Discover', exact: true })).toBeVisible();
  for (const route of ['vendor-panel?path=%2Fvendor', 'admin-panel?path=%2Fadmin']) {
    await page.goto(`${mobile}/${route}`);
    await expect(page.getByRole('tab', { name: 'Discover', exact: true })).toBeVisible();
    await expect(page.getByTestId('panel-frame')).toHaveCount(0);
  }
});

test('vendor cannot mount an out-of-prefix or unsafe panel path', async ({ page }) => {
  await login(page, 'mera-form@vendor.keyif.local', seedVendorPassword());
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  for (const path of ['/admin/settings', '/vendor/../admin', '//evil.example', '/vendoritems']) {
    await page.goto(`${mobile}/vendor-panel?path=${encodeURIComponent(path)}`);
    await expect(page.getByRole('alert')).toHaveText('This panel path is not allowed.');
    await expect(page.getByTestId('panel-frame')).toHaveCount(0);
  }
});

test('expired injected token is replaced by the native token on ready, including a full iframe reload', async ({ page }) => {
  const expired = `h.${Buffer.from(JSON.stringify({ sub: 'v', email: 'v@test.local', role: 'VENDOR_USER', exp: 1 })).toString('base64url')}.s`;
  const webRefresh: string[] = [];
  page.on('request', (req) => { if (req.url().includes('/auth/refresh') && req.frame().parentFrame()) webRefresh.push(req.url()); });
  // Runs before bootstrapEmbed in every document without intercepting the LAN-origin HTML (Chromium
  // treats fulfilled responses as public IP space, which would block this dev server's scripts).
  await page.addInitScript((accessToken) => {
    if (!location.pathname.startsWith('/vendor/products')) return;
    (window as unknown as { __KEYIF_HOST__: { accessToken: string; locale: string } }).__KEYIF_HOST__ = { accessToken, locale: 'en' };
  }, expired);
  await login(page, 'mera-form@vendor.keyif.local', seedVendorPassword());
  await page.getByRole('button', { name: 'Products', exact: true }).click();
  const frame = page.frameLocator('[data-testid="panel-frame"]');
  await expect(frame.getByTestId('vendor-product-row').first()).toBeVisible();
  const document = page.frames().find((entry) => entry.url().includes('/vendor/products'))!;
  const injectedToken = () => document.evaluate(() => (window as unknown as { __KEYIF_HOST__: { accessToken: string } }).__KEYIF_HOST__.accessToken);
  expect(await injectedToken()).toBe(expired);
  await Promise.all([
    page.waitForEvent('framenavigated', { predicate: (entry) => entry === document }),
    document.evaluate(() => location.reload()),
  ]);
  await expect(frame.getByTestId('vendor-product-row').first()).toBeVisible();
  expect(await injectedToken()).toBe(expired);
  const delivered = await document.evaluate(() => JSON.parse(localStorage.getItem('keyif.auth')!).state.accessToken as unknown);
  expect(typeof delivered).toBe('string');
  expect(delivered).toBeTruthy();
  expect(delivered).not.toBe(expired);
  const claims = JSON.parse(Buffer.from((delivered as string).split('.')[1]!, 'base64url').toString());
  expect(claims.role).toBe('VENDOR_USER');
  expect(claims.exp * 1000).toBeGreaterThan(Date.now());
  expect(claims.email).toBe('mera-form@vendor.keyif.local');
  expect(webRefresh).toEqual([]);
});
