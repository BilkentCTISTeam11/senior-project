import { expect, test } from '@playwright/test';
import { createCustomer } from './customer';

test('guest can sign in, restore session, and sign out', async ({ page, request }) => {
  const customer = await createCustomer(request);
  await page.goto('http://localhost:8081');
  await page.getByRole('tab', { name: /Profile/ }).click();
  await expect(page.getByText('Profile needs an account')).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByTestId('login-email').fill(customer.email);
  await page.getByTestId('login-password').fill(customer.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(customer.name).filter({ visible: true })).toBeVisible();
  await expect(page.getByText(/Plan:/).filter({ visible: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(customer.name).filter({ visible: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});
