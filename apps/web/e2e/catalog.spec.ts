import { expect, test, type Page } from '@playwright/test';

/** Runs against the seeded dev database (`pnpm seed`). */
test.describe('discovery: catalog, search, product, vendor, map', () => {
  test('Discover lists products from at least two vendors with category chips (FR-CAT-01/02)', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('combobox', { name: 'Ara' }).first()).toBeVisible();
    const cards = page.locator('a[href^="/p/"]');
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThanOrEqual(8);
    const vendors = new Set(await cards.locator('p.text-xs').allTextContents());
    expect(vendors.size).toBeGreaterThanOrEqual(2);
    // exact: the left filter column also lists "Aydınlatma".
    await page.getByRole('button', { name: 'Aydınlatma', exact: true }).first().click();
    await expect(cards.first()).toBeVisible();
    // The previous, unfiltered list stays on screen until the filtered query returns: poll, don't sample.
    await expect.poll(() => cards.count()).toBeLessThan(10);
  });

  test('the new yapı elemanları category (task 18) lists its products (FR-CAT-01)', async ({ page }) => {
    await page.goto('/');
    const cards = page.locator('a[href^="/p/"]');
    await expect(cards.first()).toBeVisible();
    const before = await cards.count();
    await page.getByRole('button', { name: 'Yapı Elemanları', exact: true }).first().click();
    await expect(cards.first()).toBeVisible();
    // The previous, unfiltered list stays on screen until the filtered query returns: poll, don't sample.
    await expect.poll(() => cards.count()).toBeLessThan(before);
    const names = await cards.locator('p.line-clamp-2').allTextContents();
    expect(names.some((n) => /perde|kapı|pencere|duvar kağıdı/i.test(n))).toBe(true);
  });

  test('search tolerates dotless i and filters narrow the result (FR-CAT-04/05)', async ({ page }) => {
    await page.goto('/search?q=uclu%20avize');
    await expect(page.getByTestId('listing-total')).toBeVisible();
    await expect(page.locator('a[href^="/p/"]').first()).toContainText(/Avize/i);

    await page.goto('/search');
    await page.keyboard.press('Escape'); // close the autofocused search box's suggestions panel
    // The filter column applies a checkbox at once.
    await (await openFilters(page)).getByText('3D modeli olanlar').click();
    await expect(page).toHaveURL(/has3d=true/);
    // Wait until the result count reflects the filtered query (previous results stay on screen while loading).
    const expected = (await (await page.request.get('/api/v1/products?has3d=true&pageSize=24')).json()) as { total: number; items: unknown[] };
    await expect(page.getByText(new RegExp(`^${expected.total} sonuç`))).toBeVisible();
    // CV2-05v-3a: a family card also carries swatch links to its members; they are not cards.
    const cards = page.locator('a[href^="/p/"]:not([data-testid^="card-swatch-"])');
    await expect(cards).toHaveCount(expected.items.length);
    // Every card in a has3d result set carries the 3D badge.
    await expect(cards.filter({ hasText: '3D' })).toHaveCount(expected.items.length);
  });

  test('product detail shows price, dimensions, vendor block (FR-CAT-03)', async ({ page }) => {
    await page.goto('/p/kubbe-uclu-avize');
    await expect(page.getByRole('heading', { level: 1, name: 'Kubbe Üçlü Avize' })).toBeVisible();
    await expect(page.getByText(/₺|TL/).first()).toBeVisible();
    await expect(page.getByText(/G \d+ · D \d+ · Y \d+ cm/)).toBeVisible();
    await expect(page.getByText(/Yerleşim: tavan/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Odama yerleştir' })).toBeVisible();
    const vendorLink = page.locator('a[href^="/v/"]').first();
    const vendorName = await vendorLink.textContent();
    await vendorLink.click();
    await expect(page.getByRole('heading', { name: vendorName!.trim() })).toBeVisible();
    await expect(page.locator('a[href^="/p/"]').first()).toBeVisible();
  });

  test('vendor map renders markers and the store list (FR-MAP-01/03)', async ({ page }) => {
    await page.goto('/map');
    await expect(page.getByRole('heading', { name: 'Mağazalar' })).toBeVisible();
    // MapLibre adds its marker class to the custom element itself.
    const markers = page.locator('button.maplibregl-marker');
    await expect(markers.first()).toBeVisible({ timeout: 15_000 });
    expect(await markers.count()).toBeGreaterThanOrEqual(2);
    const results = page.getByRole('list', { name: 'Mağaza sonuçları' });
    await expect(results.getByRole('button').first()).toBeVisible();
    // Markers move while the map animates to the fitted bounds; dispatch the click directly.
    await markers.first().dispatchEvent('click');
    await expect(results.locator('button[aria-current="location"]')).toBeVisible();
    await expect(results.getByRole('link', { name: 'Yol tarifi al' }).first()).toBeVisible();
  });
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
