import { expect, test } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

test('admin support capability persists true and false on its own category', async ({
  page,
}, testInfo) => {
  const auth = await page.request.post('/api/v1/auth/login', {
    data: {
      email: process.env.ADMIN_EMAIL ?? 'admin@keyif.local',
      password: seedAdminPassword(),
    },
  });
  expect(auth.ok()).toBeTruthy();
  const { accessToken } = (await auth.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const slug = `e2e-support-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const oldFields = {
    defaultAnchor: 'WALL',
    defaultFixture: 'SCONCE',
    allowedAnchors: ['WALL', 'FLOOR'],
  };
  let categoryId: string | undefined;
  let ruleCreated = false;
  try {
    const created = await page.request.post('/api/v1/admin/categories', {
      headers,
      data: { name: slug, slug },
    });
    expect(created.ok()).toBeTruthy();
    const category = (await created.json()) as { id: string; slug: string };
    categoryId = category.id;
    expect(category.slug).toBe(slug);
    // Owned rule only: omission on create must use the database's false default.
    const initial = await page.request.put(`/api/v1/admin/placement/rules/${categoryId}`, {
      headers,
      data: oldFields,
    });
    ruleCreated = initial.ok();
    expect(initial.ok()).toBeTruthy();
    expect(await initial.json()).toMatchObject({ ...oldFields, carriesItems: false });
    await page.goto('/');
    await page.evaluate(
      (token) =>
        localStorage.setItem(
          'keyif.auth',
          JSON.stringify({ state: { accessToken: token }, version: 0 }),
        ),
      accessToken,
    );
    await page.goto('/admin/products/placement');
    await page.getByRole('button', { name: 'Kategori eşleşmeleri', exact: true }).click();
    await page.locator('#pl-cat').selectOption(categoryId);
    const support = page.getByRole('checkbox', {
      name: 'Bu kategorideki ürünler üst yüzeylerinde eşya taşıyabilir.',
    });
    await expect(support).toBeVisible();
    await expect(support).not.toBeChecked();
    for (const carriesItems of [true, false]) {
      await support.setChecked(carriesItems);
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          response.url().endsWith(`/admin/placement/rules/${categoryId}`),
      );
      await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
      const response = await saved;
      expect(response.request().postDataJSON()).toEqual({ ...oldFields, carriesItems });
      expect(response.ok()).toBeTruthy();
      expect(await response.json()).toMatchObject({ categoryId, ...oldFields, carriesItems });
      await page.reload();
      await page.getByRole('button', { name: 'Kategori eşleşmeleri', exact: true }).click();
      await page.locator('#pl-cat').selectOption(categoryId);
      await expect(support).toBeVisible();
      await expect(support).toBeChecked({ checked: carriesItems });
      await expect(page.locator('#pl-def')).toHaveValue('WALL');
      await expect(page.locator('#pl-fix')).toHaveValue('SCONCE');
      await support.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath(`support-${carriesItems}.png`),
        fullPage: false,
      });
    }
  } finally {
    if (categoryId) {
      // A failed initial upsert can leave no rule; 404 is the supported absent-rule result.
      try {
        const removedRule = await page.request.delete(
          `/api/v1/admin/placement/rules/${categoryId}`,
          { headers },
        );
        if (ruleCreated) expect(removedRule.status()).toBe(204);
        else expect([204, 404]).toContain(removedRule.status());
      } finally {
        const removedCategory = await page.request.delete(
          `/api/v1/admin/categories/${categoryId}`,
          { headers },
        );
        expect(removedCategory.status()).toBe(204);
      }
    }
  }
});
