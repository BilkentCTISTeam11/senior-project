import { expect, test } from '@playwright/test';
import { createCustomer } from './customer';

test('template room → product → picker opens the embed and places one product', async ({ page }) => {
  await page.goto('http://localhost:8081/auth/register/user');
  await page.getByRole('textbox', { name: 'Full name' }).fill('Placement QA');
  await page.getByRole('textbox', { name: 'E-mail' }).fill(`mobile-place-${Date.now()}@test.local`);
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('checkbox').first().click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
  await page.goto('http://localhost:8081/rooms/templates');
  await page.getByTestId('room-template-bedroom-small').click();
  await page.getByTestId('rooms-template-use').click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+/);
  await expect(page.frameLocator('iframe').getByTestId('editor')).toBeVisible();
  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await page.getByTestId('place-in-saved-room').click();
  await expect(page.getByTestId('place-room-picker')).toBeVisible();
  await page.getByRole('button', { name: 'Place here', exact: true }).click();
  const iframe = page.getByTestId('editor-frame');
  await expect(iframe).toHaveAttribute('src', /[&?]place=[0-9a-f-]{36}/);
  const editor = page.frameLocator('iframe');
  await expect(editor.getByTestId('running-total')).toContainText('9.800');
  await expect.poll(() => page.frames()[1]?.url()).not.toMatch(/[?&]place=/);
});

test('a product without 3D has no placement button', async ({ page }) => {
  await page.goto('http://localhost:8081/product/ada-uc-kisilik-kanepe');
  await expect(page.getByTestId('product-detail')).toBeVisible();
  await expect(page.getByTestId('place-in-saved-room')).toHaveCount(0);
});

test('a guest returns to the product after signing in for placement', async ({ page, request }) => {
  const customer = await createCustomer(request);
  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await page.getByTestId('place-in-saved-room').click();
  await expect(page).toHaveURL(/auth\/gate.*returnTo=/);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByTestId('login-email').fill(customer.email);
  await page.getByTestId('login-password').fill(customer.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/product/ince-ahsap-sandalye');
  await expect(page.getByTestId('place-in-saved-room').filter({ visible: true })).toBeVisible();
});
