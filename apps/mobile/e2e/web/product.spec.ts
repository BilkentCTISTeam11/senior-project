import { expect, test } from '@playwright/test';
import { createCustomer } from './customer';

test('product gallery, vendor location, map and guest heart', async ({ page }) => {
  await page.goto('http://localhost:8081');
  const card = page.getByTestId('product-card-ince-ahsap-sandalye');
  await expect(card).toBeVisible();
  await card.getByRole('button').last().click();
  await expect(page.getByTestId('product-detail')).toBeVisible();
  await expect(page.getByTestId('product-photo-0')).toBeVisible();
  await page.getByTestId('product-photo-0').click();
  await expect(page.getByTestId('media-viewer')).toBeVisible();
  await page.getByTestId('close-media').click();
  await expect(page.getByTestId('product-detail')).toBeVisible();
  await page.getByTestId('product-favorite').click();
  await expect(page.getByText('Favorites need an account')).toBeVisible();
  await page.goBack();
  await page.getByTestId('product-vendor').click();
  await expect(page.getByTestId('vendor-profile')).toBeVisible();
  await page.getByRole('button', { name: /Bornova Atölye/ }).click();
  await expect(page).toHaveURL(/\/map\?/);
  await expect(page.getByTestId('vendor-map')).toBeVisible();
  await expect(page.getByTestId('map-location-card')).toContainText('Bornova Atölye');
});

test('signed-in favorite appears in Favorites and can be removed', async ({ page, request }) => {
  const customer = await createCustomer(request);
  await page.goto('http://localhost:8081');
  await page.getByRole('tab', { name: /Profile/ }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByTestId('login-email').fill(customer.email);
  await page.getByTestId('login-password').fill(customer.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(customer.name).filter({ visible: true })).toBeVisible();
  const idsLoaded = page.waitForResponse((response) => response.url().endsWith('/api/v1/favorites/ids') && response.status() === 200);
  await page.goto('http://localhost:8081/product/ince-ahsap-sandalye');
  await idsLoaded;
  const heart = page.getByTestId('product-favorite');
  if (await heart.getAttribute('aria-label') === 'Remove from favorites') {
    await heart.click();
    await expect(heart).toHaveAttribute('aria-label', 'Save to favorites');
  }
  await heart.click();
  await expect(heart).toHaveAttribute('aria-label', 'Remove from favorites');
  await page.goto('http://localhost:8081/favorites');
  await expect(page.getByTestId('favorites-list').getByTestId('product-card-ince-ahsap-sandalye')).toBeVisible();
  await page.getByTestId('favorites-list').getByTestId('favorite-ince-ahsap-sandalye').click();
  await expect(page.getByTestId('favorites-list').getByTestId('product-card-ince-ahsap-sandalye')).toHaveCount(0);
});
