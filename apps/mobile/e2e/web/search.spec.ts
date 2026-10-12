import { expect, test } from '@playwright/test';

test('search history, filters, sorting, product return and route state', async ({ page, request }) => {
  await page.goto('http://localhost:8081');
  await page.getByTestId('discover-search').click();
  await page.getByTestId('search-input').fill('ahsap');
  await page.getByTestId('search-input').press('Enter');
  await expect(page).toHaveURL(/\/search\/results\?q=ahsap/);
  await expect(page.getByTestId('search-results').getByTestId('product-card-ince-ahsap-sandalye')).toBeVisible();

  await page.getByTestId('results-query').click();
  await expect(page.getByRole('heading', { name: 'Recent searches' }).last()).toBeVisible();
  await page.getByTestId('remove-history-ahsap').last().click();
  await expect(page.locator('[data-testid="remove-history-ahsap"]:visible')).toHaveCount(0);
  await page.getByTestId('search-input').last().fill('ahsap');
  await page.getByTestId('search-input').last().press('Enter');

  await page.getByTestId('open-filters').last().click();
  await page.getByTestId('has3d-filter').click();
  await expect(page.getByTestId('apply-filters')).toContainText(/Apply \(\d+ results\)/);
  await page.getByTestId('apply-filters').click();
  await expect(page).toHaveURL(/has3d=true/);
  await expect(page.getByTestId('open-filters').last()).toContainText('(1)');

  await page.getByTestId('open-sort').last().click();
  await page.getByTestId('sort-price_asc').click();
  await expect(page).toHaveURL(/sort=price_asc/);
  const cards = page.locator('[data-testid="search-results"]:visible [data-testid^="product-card-"]');
  await expect(cards.first()).toBeVisible();
  const sorted = await (await request.get('http://127.0.0.1:3000/api/v1/products?q=ahsap&has3d=true&sort=price_asc&pageSize=24')).json() as { items: { slug: string }[] };
  await expect(cards.first()).toHaveAttribute('data-testid', `product-card-${sorted.items[0]!.slug}`);
  await cards.first().getByRole('button').last().click();
  await expect(page).toHaveURL(/\/product\//);
  await page.goBack();
  await expect(page).toHaveURL(/has3d=true/);
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(page.locator('[data-testid="search-results"]:visible').last()).toBeVisible();
});

test('returning from a product preserves the results scroll offset', async ({ page }) => {
  await page.goto('http://localhost:8081/search/results?sort=newest');
  const list = page.locator('[data-testid="search-results"]:visible');
  await expect(list.locator('[data-testid^="product-card-"]').first()).toBeVisible();
  await list.hover();
  await page.mouse.wheel(0, 650);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const before = await list.evaluate((element) => element.scrollTop);
  await list.locator('[data-testid^="product-card-"]:visible').first().getByRole('button').last().click();
  await expect(page).toHaveURL(/\/product\//);
  await page.goBack();
  await expect(page).toHaveURL(/\/search\/results/);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(before - 20);
});
