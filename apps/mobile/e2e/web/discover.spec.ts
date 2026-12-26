import { expect, test } from '@playwright/test';
import { createCustomer } from './customer';

test('guest browses categories, pagination, card, and auth gate', async ({ page, request }) => {
  const customer = await createCustomer(request);
  const first = await request.get('http://127.0.0.1:3000/api/v1/products?page=1&pageSize=24');
  const catalog = await first.json() as { items: { id: string; slug: string; images: { url: string }[] }[]; total: number };
  expect(catalog.total).toBeGreaterThan(24);
  const slug = catalog.items[0]!.slug;
  await page.goto('http://localhost:8081');
  await expect(page.getByText('Save rooms and message vendors')).toBeVisible();
  await expect(page.getByTestId(`product-card-${slug}`)).toBeVisible();
  await expect(page.getByTestId('discover-map')).toHaveAccessibleName('Store map');
  const categories = await request.get('http://127.0.0.1:3000/api/v1/categories');
  const category = (await categories.json() as { name: string; slug: string }[]).find((item) => item.name !== 'All')!;
  await page.getByRole('button', { name: category.name, exact: true }).click();
  await expect(page.getByTestId('discover-products')).toBeVisible();
  await page.getByRole('button', { name: 'All' }).click();
  const secondPage = page.waitForResponse((response) => response.url().includes('/api/v1/products') && response.url().includes('page=2'), { timeout: 10000 });
  await page.locator('[data-testid^="product-card-"]').last().scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 1500);
  await secondPage;
  await page.getByTestId(`product-card-${slug}`).getByRole('button').last().click();
  await expect(page).toHaveURL(new RegExp(`/product/${slug}$`));
  await expect(page.getByTestId('product-detail')).toBeVisible();
  await page.goBack();
  await page.getByTestId(`favorite-${slug}`).filter({ visible: true }).click();
  await expect(page.getByText('Favorites need an account')).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByTestId('login-email').fill(customer.email);
  await page.getByTestId('login-password').fill(customer.password);
  const favoritesLoaded = page.waitForResponse((response) => response.url().endsWith('/api/v1/favorites/ids') && response.status() === 200);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
  const savedIds = await (await favoritesLoaded).json() as string[];
  const heart = page.getByTestId(`favorite-${slug}`).filter({ visible: true });
  const initiallySaved = savedIds.includes(catalog.items[0]!.id);
  await expect(heart).toHaveAttribute('aria-label', initiallySaved ? 'Remove from favorites' : 'Save to favorites');
  const method = initiallySaved ? 'DELETE' : 'POST';
  const toggled = page.waitForResponse((response) => response.url().includes(`/api/v1/favorites/${catalog.items[0]!.id}`) && response.request().method() === method);
  await heart.click();
  await toggled;
  await expect(heart).toHaveAttribute('aria-label', initiallySaved ? 'Save to favorites' : 'Remove from favorites');
  await page.reload();
  await expect(page.getByTestId(`favorite-${slug}`).filter({ visible: true })).toHaveAttribute('aria-label', initiallySaved ? 'Save to favorites' : 'Remove from favorites');
  const restored = page.waitForResponse((response) => response.url().includes(`/api/v1/favorites/${catalog.items[0]!.id}`) && response.request().method() !== method);
  await page.getByTestId(`favorite-${slug}`).filter({ visible: true }).click();
  await restored;
  await expect(page.getByTestId(`favorite-${slug}`).filter({ visible: true })).toHaveAttribute('aria-label', initiallySaved ? 'Remove from favorites' : 'Save to favorites');
});

test('a horizontal photo swipe advances the card without navigating', async ({ page }) => {
  await page.route('**/api/v1/products?**', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.items?.[0]?.images?.[0]) data.items[0].images.push({ ...data.items[0].images[0] });
    await route.fulfill({ response, json: data });
  });
  await page.goto('http://localhost:8081');
  const card = page.locator('[data-testid^="product-card-"]').first();
  const slug = (await card.getAttribute('data-testid'))!.replace('product-card-', '');
  const photos = page.getByTestId(`product-photos-${slug}`);
  await expect(photos).toBeVisible();
  const box = await photos.boundingBox();
  expect(box).not.toBeNull();
  const y = box!.y + box!.height / 2;
  const x = box!.x + box!.width * 0.8;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let step = 1; step <= 6; step++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - box!.width * 0.12 * step, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByTestId(`photo-dot-${slug}-1`)).toHaveCSS('background-color', 'rgb(31, 27, 22)');
  await expect(page).toHaveURL('http://localhost:8081/');
});
