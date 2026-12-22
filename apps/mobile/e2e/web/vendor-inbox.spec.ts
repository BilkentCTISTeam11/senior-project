import { expect, test, type Page } from '@playwright/test';
import { seedVendorPassword } from './seedAccounts';

const api = 'http://localhost:3000/api/v1';
async function signIn(page: Page, email: string, password: string, vendor = false) {
  await page.goto('http://localhost:8081/auth/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(vendor ? 'http://localhost:8081/vendor' : 'http://localhost:8081/');
}

test('saved design inquiry reaches the store inbox, vendor replies, and the customer polls it', async ({ page, request, browser }, testInfo) => {
  const email = `design-inbox-${Date.now()}@test.local`;
  const registration = await request.post(`${api}/auth/register`, { data: { name: 'Design Inbox QA', email, password: 'password123', privacyConsent: true, marketingConsent: false } });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = await registration.json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await request.post(`${api}/rooms/from-template`, { headers, data: { templateKey: 'bedroom-small', originClass: 'C' } });
  expect(roomResponse.ok()).toBeTruthy();
  const room = await roomResponse.json();
  const created = await request.post(`${api}/designs`, { headers, data: { roomId: room.id, name: 'Vendor inbox design' } });
  expect(created.ok()).toBeTruthy();
  const design = await created.json();
  const product = await (await request.get(`${api}/products/ince-ahsap-sandalye`)).json();
  const otherProduct = await (await request.get(`${api}/products/doruk-dosemeli-sandalye`)).json();
  expect(otherProduct.vendor.id).not.toBe(product.vendor.id);
  const save = await request.put(`${api}/designs/${design.id}`, { headers, data: { baseVersion: design.version, scene: { ...design.scene, items: [product, otherProduct].map((item, index) => ({ id: `inbox-chair-${index}`, productId: item.id, variantId: null, assetVersion: 1, position: { x: index + 1, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' })) } } });
  expect(save.ok(), await save.text()).toBeTruthy();
  await request.patch(`${api}/users/me/onboarding`, { headers, data: { seen: true, client: 'mobile' } });

  await signIn(page, email, 'password123');
  await page.goto('http://localhost:8081/rooms');
  await page.getByRole('button', { name: 'Actions for Vendor inbox design', exact: true }).click();
  await page.getByRole('button', { name: 'Ask vendors about this design', exact: true }).click();
  await expect(page).toHaveURL(`http://localhost:8081/messages/new?design=${design.id}`);
  await expect(page.getByTestId(`select-vendor-${product.vendor.id}`)).toBeChecked();
  await expect(page.getByTestId(`select-vendor-${otherProduct.vendor.id}`)).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('design-inquiry.png') });
  // The embedded editor cost sheet must exit into the same native inquiry route.
  await page.goto(`http://localhost:8081/editor/${design.id}`);
  const editor = page.frameLocator('iframe[title="3D room editor"]');
  await editor.getByTestId('running-total').click();
  await editor.getByRole('button', { name: /^(Ask vendors|Satıcılara sor)$/ }).click();
  await expect(page).toHaveURL(`http://localhost:8081/messages/new?design=${design.id}`);
  await page.getByTestId(`select-vendor-${otherProduct.vendor.id}`).click();
  await expect(page.getByTestId(`select-vendor-${otherProduct.vendor.id}`)).not.toBeChecked();
  await page.getByTestId('message-body').fill('Please quote this design');
  await page.getByTestId('message-send').click();
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
  const id = page.url().split('/').pop()!;
  await expect(page.getByText('Design · Vendor inbox design')).toBeVisible();
  await expect(page.getByText(`Sent to ${product.vendor.companyName}`, { exact: true })).toBeVisible();
  await expect(page.getByTestId('message-send')).toBeDisabled();
  await expect(page.getByTestId('attach-design')).toHaveAccessibleName('Attach design');
  await page.screenshot({ path: testInfo.outputPath('customer-thread.png') });
  await page.getByRole('button', { name: 'Show products', exact: true }).click();
  await expect(page.getByRole('button', { name: new RegExp(product.name) })).toBeVisible();

  const vendorContext = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  try {
    const vendor = await vendorContext.newPage();
    await signIn(vendor, 'mera-form@vendor.keyif.local', seedVendorPassword(), true);
    await vendor.getByRole('tab', { name: /^Inbox/ }).click();
    const row = vendor.getByTestId(`inquiry-${id}`);
    await expect(row).toContainText('Design Inbox QA');
    await expect(row).toContainText('Design');
    await expect(row).toHaveAccessibleName(/1 unread message/);
    await row.click();
    await expect(vendor.getByText('Your store', { exact: true })).toBeVisible();
    await expect(vendor.getByText('+1 other vendor in this design', { exact: true })).toBeVisible();
    await expect(vendor.getByTestId(`snapshot-vendor-${otherProduct.vendor.id}`)).toHaveCount(0);
    await vendor.getByRole('button', { name: 'Show products', exact: true }).click();
    await expect(vendor.getByRole('button', { name: new RegExp(product.name) })).toBeVisible();
    await expect(vendor.getByRole('button', { name: new RegExp(otherProduct.name) })).toHaveCount(0);
    await expect(vendor.getByText(otherProduct.vendor.companyName, { exact: false })).toHaveCount(0);
    await expect(vendor.getByTestId('attach-design')).toHaveCount(0);
    await vendor.screenshot({ path: testInfo.outputPath('vendor-thread.png') });
    await vendor.getByTestId('thread-context-toggle').click();
    await expect(vendor.getByTestId('thread-context')).toContainText('Design Inbox QA');
    await expect(vendor.getByTestId('thread-context')).toContainText('TLP-');
    await vendor.getByTestId('thread-actions').click();
    await vendor.getByTestId('thread-close-reopen').click();
    await expect(vendor.getByTestId('message-body')).toHaveCount(0);
    await vendor.getByTestId('thread-reopen').click();
    await expect(vendor.getByTestId('message-body')).toBeVisible();
    await vendor.getByTestId('thread-route').click();
    await expect(vendor.getByTestId('thread-route')).toBeChecked();
    await vendor.getByTestId('thread-note-edit').click();
    await vendor.getByTestId('thread-note-input').fill('Call at the store');
    await vendor.getByTestId('thread-note-save').click();
    await expect(vendor.getByTestId('thread-private-note')).toHaveText('Call at the store');
    await vendor.getByTestId('thread-actions').click();
    await vendor.getByTestId('thread-context-toggle').click();
    await vendor.getByTestId('quick-reply-stock').click();
    await expect(vendor.getByTestId('message-body')).not.toHaveValue('');
    await vendor.getByTestId('message-body').fill('The store can supply this design');
    await vendor.getByTestId('message-send').click();
    await expect(vendor.getByText('The store can supply this design', { exact: true })).toBeVisible();
    await expect(page.getByText('The store can supply this design', { exact: true })).toBeVisible({ timeout: 12000 });
    await vendor.goto('http://localhost:8081/inbox');
    await expect(vendor.getByTestId(`inquiry-${id}`)).not.toHaveAccessibleName(/unread message/);
    await vendor.getByTestId('inbox-filter-routed').click();
    await expect(vendor.getByTestId(`inquiry-${id}`)).toBeVisible();
    await vendor.getByTestId('inbox-search').fill('Design Inbox QA');
    await expect(vendor.getByTestId(`inquiry-${id}`)).toBeVisible();
    await vendor.getByTestId('inbox-search').fill('no-such-customer-xyz');
    await expect(vendor.getByTestId(`inquiry-${id}`)).toHaveCount(0);
    await vendor.getByTestId('inbox-search').fill('');
    await vendor.getByTestId('inbox-filter-all').click();
  } finally { await vendorContext.close(); }
  await page.getByRole('button', { name: new RegExp(product.name) }).click();
  await expect(page).toHaveURL('http://localhost:8081/product/ince-ahsap-sandalye');
});

test('pending vendor can read its empty store inbox', async ({ page, request }, testInfo) => {
  const email = `pending-inbox-${Date.now()}@test.local`;
  const response = await request.post(`${api}/auth/register-vendor`, { data: { name: 'Pending Vendor', email, password: 'password123', companyName: 'Pending Inbox Store', taxId: `${Date.now()}`.slice(-10), privacyConsent: true, location: { name: 'Store', address: 'Test street 1', city: 'İstanbul' } } });
  expect(response.ok(), await response.text()).toBeTruthy();
  const inboxCalls: string[] = [];
  page.on('request', (req) => { if (req.url().includes('/vendor/inquiries/overview')) inboxCalls.push(req.url()); });
  await signIn(page, email, 'password123', true);
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect(page.getByText('Customers can write to you once your store is approved', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('vendor-pending.png') });
  expect(inboxCalls.length).toBeGreaterThan(0);
});

test('invalid design deep links show not-found without a design request', async ({ page }) => {
  const designRequests: string[] = [];
  page.on('request', (req) => { if (req.url().includes('/api/v1/designs/')) designRequests.push(req.url()); });
  for (const id of ['not-a-uuid', '']) {
    await page.goto(`http://localhost:8081/messages/new?design=${id}`);
    await expect(page.getByRole('alert')).toHaveText('Design not found.');
    await expect(page.getByTestId('message-body')).toHaveCount(0);
  }
  expect(designRequests).toEqual([]);
});
