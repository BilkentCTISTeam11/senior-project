import { expect, test } from '@playwright/test';

// PR #27 A8: the map entry on the catalogue must open the vendor map and the user must be able to
// return to the catalogue (browser back and the in-app navigation) without the page breaking.
test('the catalogue map entry opens the vendor map and returns to the catalogue', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const allChip = page.getByRole('button', { name: 'Tümü', exact: true });
  await expect(allChip).toBeVisible();
  const mapLink = page.locator('a[href="/map"]').first();
  await mapLink.scrollIntoViewIfNeeded();
  await mapLink.click();
  await expect(page).toHaveURL(/\/map$/);
  await expect(page.getByRole('heading', { name: 'Satıcı konumları', level: 1 })).toBeAttached();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.maplibregl-marker').first()).toBeAttached();

  // Root category chips on the map page filter the markers and keep the page usable.
  const rootChip = page.getByRole('button', { name: 'Oturma', exact: true });
  await rootChip.scrollIntoViewIfNeeded();
  await rootChip.click();
  await expect(page).toHaveURL(/\/map\?category=oturma-grubu$/);
  await expect(page.getByRole('heading', { name: 'Satıcı konumları', level: 1 })).toBeAttached();
  await page.getByRole('button', { name: 'Tümü', exact: true }).click();
  await expect(page).toHaveURL(/\/map$/);

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(allChip).toBeVisible();
  expect(errors).toEqual([]);
});
