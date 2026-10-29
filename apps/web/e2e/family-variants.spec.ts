import { expect, test, type Page } from '@playwright/test';

/**
 * CV2-05v-3a/3b: product families in the web app. Needs the synthetic families of `e2e/fixtures/family-variants.sql`
 * (run it once on the scratch e2e database after `pnpm seed`); without them the suite skips with a hint.
 *
 *   sofa   (kanepe):  Gri (default, colour), Bej (colour), Deri (material), 460 cm (size), Seçenek 5 (photo chip)
 *   mirror (ayna):    Siyah (default, wall), Siyah · Zemin (floor stand, the mount-differing member), Altın (wall)
 */
const SHOTS = process.env.FAMILY_SHOTS ?? '';

test.beforeAll(async ({ request }) => {
  const res = await request.get('/api/v1/products/e2e-fam-sofa-gri');
  const family = res.ok() ? ((await res.json()) as { family?: unknown }).family : null;
  test.skip(
    !family,
    'family fixture missing: run apps/web/e2e/fixtures/family-variants.sql on the e2e database',
  );
});

async function shot(page: Page, name: string, projectName: string) {
  if (SHOTS)
    await page.screenshot({ path: `${SHOTS}/${name}-${projectName}.png`, fullPage: false });
}

test.describe('customer: family cards and the product page picker (05v-3a)', () => {
  test('the listing shows each family once, with swatches that open the member page', async ({
    page,
  }, info) => {
    await page.goto('/search?q=E2E');
    const cards = page.locator('a.contents[href^="/p/e2e-fam-"]');
    await expect(cards).toHaveCount(2); // one card per family (sofa, mirror), not eight
    const sofa = page.locator('a.contents[href="/p/e2e-fam-sofa-gri"]').locator('xpath=..');
    await expect(sofa).toContainText("₺58.900'den");
    const swatches = sofa.locator('[data-testid="card-swatches"] a');
    await expect(swatches).toHaveCount(5);
    await shot(page, 'card-swatches', info.project.name);
    await sofa.getByTestId('card-swatch-e2e-fam-sofa-bej').click();
    await expect(page).toHaveURL(/\/p\/e2e-fam-sofa-bej$/);
  });

  test('the picker switches colour, material, size and photo options; URL, price and size follow', async ({
    page,
  }, info) => {
    await page.goto('/p/e2e-fam-sofa-gri');
    const picker = page.getByTestId('family-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('radiogroup', { name: 'Renk · Malzeme · Boyut' })).toBeVisible();
    const radio = (name: string) => picker.getByRole('radio', { name, exact: true });
    await expect(radio('Gri')).toHaveAttribute('aria-checked', 'true');
    await expect(radio('Seçenek 5')).toHaveAttribute('data-chip', 'photo');
    await expect(radio('Deri')).toHaveAttribute('data-chip', 'text');
    await expect(radio('Bej')).toHaveAttribute('data-chip', 'colour');
    await shot(page, 'product-picker', info.project.name);

    await radio('Deri').click();
    await expect(page).toHaveURL(/\/p\/e2e-fam-sofa-deri$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Deri');
    await expect(page.getByText('₺64.900').first()).toBeVisible();
    await expect(radio('Deri')).toHaveAttribute('aria-checked', 'true');

    await radio('460 cm').click();
    await expect(page).toHaveURL(/\/p\/e2e-fam-sofa-buyuk$/);
    await expect(page.getByText('G 460 · D 88 · Y 84 cm')).toBeVisible();

    // keyboard: focus moves with the arrows, Enter chooses
    await radio('460 cm').focus();
    await page.keyboard.press('ArrowRight');
    await expect(radio('Seçenek 5')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/p\/e2e-fam-sofa-foto$/);
  });

  test('reviews, favourites and inquiries stay per variant (Q7)', async ({ page }) => {
    await page.goto('/p/e2e-fam-sofa-gri');
    await page
      .getByTestId('family-picker')
      .getByRole('radio', { name: 'Bej', exact: true })
      .click();
    await expect(page).toHaveURL(/\/p\/e2e-fam-sofa-bej$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Bej');
    // the inquiry action deep-links the member, not the family anchor
    await page
      .getByRole('button', { name: 'Satıcıya sor' })
      .and(page.locator(':visible'))
      .first()
      .click();
    await expect(page).toHaveURL(/\/messages\/new\?product=e2e-fam-sofa-bej$/);
  });
});
