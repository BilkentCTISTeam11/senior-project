import { expect, test } from '@playwright/test';

test('public product preview renders a fitted model without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('/embed/product/ince-ahsap-sandalye');
  await expect(page.getByTestId('product-preview')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByText('46 × 50 × 82 cm')).toBeVisible();
  await expect(page.getByTestId('product-preview-loading')).toHaveCount(0);
  await expect(page.locator('nav')).toHaveCount(0);
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 30, { steps: 8 });
  await page.mouse.up();
  await page.mouse.wheel(0, -150);
  expect(errors).toEqual([]);
});

test('unknown product shows an error page', async ({ page }) => {
  await page.goto('/embed/product/keyif-missing-preview-product');
  await expect(page.getByTestId('product-preview-error')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
});
