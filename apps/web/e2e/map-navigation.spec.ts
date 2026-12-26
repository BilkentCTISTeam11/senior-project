import { expect, test } from '@playwright/test';

// PR #27 A8: the map entry on the catalogue must open the vendor map and the user must be able to
// return to the catalogue (browser back and the in-app navigation) without the page breaking.
test('the catalogue map entry opens the vendor map and returns to the catalogue', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const allChip = page.getByRole('button', { name: 'Tümü', exact: true });
  await expect(allChip).toBeVisible();
  // The header's "Mağazalar" link, named with its store count once the list has loaded.
  await page.getByRole('link', { name: /^Mağazalar, \d+ mağaza$/ }).click();
  await expect(page).toHaveURL(/\/map$/);
  await expect(page.getByRole('heading', { name: 'Mağazalar', level: 1 })).toBeAttached();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.maplibregl-marker').first()).toBeAttached();

  // The labelled category control filters the markers without adding a history step.
  const category = page.getByRole('combobox', { name: 'Ürün kategorisi', exact: true });
  await category.click();
  await page
    .getByRole('listbox', { name: 'Ürün kategorisi', exact: true })
    .getByRole('option', { name: 'Oturma', exact: true })
    .click();
  await expect(page).toHaveURL(/\/map\?category=oturma-grubu$/);
  await expect(page.getByRole('heading', { name: 'Mağazalar', level: 1 })).toBeAttached();
  await page.getByRole('button', { name: 'Filtreleri temizle', exact: true }).click();
  await expect(page).toHaveURL(/\/map$/);

  await page.getByRole('button', { name: 'Geri', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(allChip).toBeVisible();
  expect(errors).toEqual([]);
});
