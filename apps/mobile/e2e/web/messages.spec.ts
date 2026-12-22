import { expect, test } from '@playwright/test';
import { seedVendorPassword } from './seedAccounts';

const api = 'http://localhost:3000/api/v1';

test('asks about a product, polls a vendor reply, clears unread badges and offers the existing conversation', async ({ page, request }) => {
  const email = `mobile-msg-${Date.now()}@test.local`;
  const password = 'password123';
  const registration = await request.post(`${api}/auth/register`, { data: { name: 'Messaging QA', email, password, privacyConsent: true, marketingConsent: false } });
  expect(registration.ok()).toBeTruthy();
  const vendorLogin = await request.post(`${api}/auth/login`, { data: { email: 'mera-form@vendor.keyif.local', password: seedVendorPassword() } });
  expect(vendorLogin.ok()).toBeTruthy();
  const vendor = await vendorLogin.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${vendor.accessToken}` };
  const productResponse = await request.get(`${api}/products/ince-ahsap-sandalye`);
  const product = await productResponse.json() as { name: string };

  await page.goto('http://localhost:8081/auth/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await page.getByTestId('ask-vendor').click();
  await expect(page.getByTestId('message-body')).toHaveValue(`Hello, I would like to learn more about ${product.name}. Could you help me?`);
  await page.getByTestId('message-body').fill('Is this chair available?');
  await page.getByTestId('message-send').click();
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
  const id = page.url().split('/').pop()!;
  await expect(page.getByText('Is this chair available?', { exact: true })).toBeVisible();

  const reply = await request.post(`${api}/inquiries/${id}/messages`, { headers, data: { body: 'Yes, it is in stock.' } });
  expect(reply.ok()).toBeTruthy();
  await expect(page.getByText('Yes, it is in stock.', { exact: true })).toBeVisible({ timeout: 11000 });
  await page.getByTestId('message-body').fill('Thank you!');
  await page.getByTestId('message-send').click();
  await expect(page.getByText('Thank you!', { exact: true })).toBeVisible();
  await expect(page.getByText('Sending…', { exact: true })).not.toBeVisible();

  await page.goto('http://localhost:8081/profile');
  const secondReply = await request.post(`${api}/inquiries/${id}/messages`, { headers, data: { body: 'You are welcome.' } });
  expect(secondReply.ok()).toBeTruthy();
  const unreadTab = page.getByRole('tab', { name: 'Messages, 1 unread message', exact: true });
  await expect(unreadTab).toBeVisible({ timeout: 18000 });
  await expect(page.getByRole('button', { name: /Notifications · 2/ })).toBeVisible();
  await page.getByRole('button', { name: /Notifications · 2/ }).click();
  await page.getByRole('button', { name: '1 unread message', exact: true }).click();
  await expect(page.getByText('You are welcome.', { exact: false })).toBeVisible();
  await expect(page.getByTestId(`inquiry-unread-accent-${id}`)).toBeVisible();
  await page.getByTestId(`inquiry-${id}`).click();
  await expect(page.getByTestId('thread-messages').getByText('You are welcome.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('new-messages-divider')).toHaveText('New messages (1)');
  await page.goto('http://localhost:8081/messages');
  await expect(page.getByRole('tab', { name: 'Messages', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: /unread message/ })).toHaveCount(0);
  await page.getByTestId(`inquiry-${id}`).click();
  await expect(page.getByTestId('new-messages-divider')).toHaveCount(0);

  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await page.getByTestId('ask-vendor').click();
  await page.getByTestId('continue-conversation').click();
  await expect(page).toHaveURL(`http://localhost:8081/messages/${id}`);
});

test('guest inquiry preserves the product through the sign-in gate', async ({ page }) => {
  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await page.getByTestId('ask-vendor').click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const url = new URL(page.url());
  expect(url.pathname).toBe('/auth/login');
  expect(url.searchParams.get('returnTo')).toBe('/messages/new?product=ince-ahsap-sandalye');
});
