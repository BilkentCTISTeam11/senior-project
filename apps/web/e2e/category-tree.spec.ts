import { expect, test, type Page } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

test('discover, search suggestions, search filters and map hide empty roots', async ({ page }) => {
  const tree = (await (await page.request.get('/api/v1/categories')).json()) as {
    name: string;
    productCount: number;
  }[];
  const empty = tree.filter((node) => node.productCount === 0);
  expect(empty.length).toBeGreaterThan(0);
  await page.goto('/');
  await expect(page.locator('a[href^="/p/"]').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aydınlatma', exact: true }).first()).toBeVisible();
  for (const node of empty)
    await expect(page.getByRole('button', { name: node.name, exact: true })).toHaveCount(0);
  const searchbox = page.getByRole('combobox', { name: 'Ara' }).first();
  await searchbox.focus();
  await expect(searchbox).toHaveAttribute('aria-expanded', 'true');
  const suggestions = page.getByRole('search').filter({ has: searchbox });
  const popular = tree.find((node) => node.productCount > 0)!;
  await expect(suggestions.getByRole('button', { name: popular.name, exact: true })).toBeVisible();
  for (const node of empty)
    await expect(suggestions.getByRole('button', { name: node.name, exact: true })).toHaveCount(0);
  await page.goto('/search');
  await page.keyboard.press('Escape');
  const filters = await openFilters(page);
  await expect(filters.getByRole('button', { name: 'Aydınlatma', exact: true })).toBeVisible();
  for (const node of empty)
    await expect(filters.getByRole('button', { name: node.name, exact: true })).toHaveCount(0);
  await page.goto('/map');
  await expect(page.getByRole('heading', { name: 'Mağazalar' })).toBeAttached();
  await page.getByRole('combobox', { name: 'Ürün kategorisi', exact: true }).click();
  const mapCategories = page.getByRole('listbox', { name: 'Ürün kategorisi', exact: true });
  await expect(mapCategories.getByRole('option', { name: 'Aydınlatma', exact: true })).toHaveCount(
    1,
  );
  for (const node of empty)
    await expect(mapCategories.getByRole('option', { name: node.name, exact: true })).toHaveCount(
      0,
    );
});

test('admin edits room-type chips and sees their compact count', async ({ page }) => {
  const auth = await page.request.post('/api/v1/auth/login', {
    data: {
      email: process.env.ADMIN_EMAIL ?? 'admin@keyif.local',
      password: seedAdminPassword(),
    },
  });
  expect(auth.ok()).toBeTruthy();
  const { accessToken } = (await auth.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const name = `Category ${Date.now()} ${Math.random().toString(36).slice(2, 6)}`;
  const created = await page.request.post('/api/v1/admin/categories', {
    headers,
    data: { name, roomTypes: ['LIVING'] },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  try {
    await page.goto('/');
    await page.evaluate(
      (token) =>
        localStorage.setItem(
          'keyif.auth',
          JSON.stringify({ state: { accessToken: token }, version: 0 }),
        ),
      accessToken,
    );
    await page.goto('/admin/categories');
    const row = page.getByRole('button', { name: new RegExp(name) });
    await row.click();
    await expect(row).toContainText('1 oda türü');
    const office = page.getByRole('button', { name: 'Ofis', exact: true });
    await expect(office).toHaveAttribute('aria-pressed', 'false');
    await office.click();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        response.url().endsWith(`/admin/categories/${id}`),
    );
    await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
    expect((await saved).ok()).toBeTruthy();
    await expect(row).toContainText('2 oda türü');
    await page.reload();
    await row.click();
    await expect(office).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await page.request.delete(`/api/v1/admin/categories/${id}`, { headers });
  }
});

/** The listing filters: the left column from md up (closed until opened), the "Filtrele" sheet on phones. */
async function openFilters(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page.getByRole('button', { name: /^Filtrele/ }).click();
    return page.getByRole('dialog', { name: 'Filtreler' });
  }
  const toggle = page.getByRole('button', { name: /^Filtrele($| ·)/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return page.getByRole('complementary', { name: 'Filtreler' });
}
