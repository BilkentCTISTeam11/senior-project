import { expect, test, type Page } from '@playwright/test';
import { collectErrors, premiumCustomer, seedTwoLevelHome, signIn } from './homeSeed';

/**
 * P3-7 S3/S4 (docs/tasks/mobile/P3-7-home-wide-design.md Rev 4): home design sets on the web — create a set on the home page, open it,
 * "Tasarla" ensures the member design and opens the editor with `?hd=<set>`, browser back returns to the set, and the cost sheet shows.
 *
 * WRITTEN, NOT RUN. The API does not publish `home-design@1` yet (`HOME_DESIGN_CAPABILITY_PUBLISHED` in apps/api/src/health/capabilities.ts), and the
 * web reads capabilities from `GET /health`, so the spec adds the key to that answer in the BROWSER (`page.route`): a test-side intercept, no
 * production switch. Delete `publishHomeDesign` once the API publishes the key. Unverified: the seeded customer's design quota allows a set on
 * the premium plan, the editor opens a fresh empty member design without an error, and the test ids/labels below against the real DOM.
 */
async function publishHomeDesign(page: Page): Promise<void> {
  await page.route('**/api/v1/health', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { capabilities?: string[] };
    await route.fulfill({ response, json: { ...body, capabilities: [...(body.capabilities ?? []), 'home-design@1'] } });
  });
}

test.describe('home design sets', () => {
  test('create a set, Tasarla opens the editor, back returns to the set, the cost sheet shows', async ({ page, request }) => {
    test.setTimeout(90_000); // the editor (3D canvas) loads slowly when the six parallel workers compete
    const customer = await premiumCustomer(request, 'e2e-home-designs');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    await publishHomeDesign(page);
    const errors = collectErrors(page);

    // The home page: the card, a new set named "Yaz" (an empty one: adopt is off by default).
    await page.goto(`/homes/${home.homeId}`);
    const card = page.getByTestId('home-designs-card');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('home-designs-empty')).toBeVisible();
    await page.getByTestId('home-design-new').click();
    await page.getByLabel('Tasarım adı').fill('Yaz');
    await page.getByTestId('home-design-create').click();
    await expect(page.getByTestId('home-design-name')).toHaveText('Yaz');

    // The set page: its rooms, the scope and the cost sheet (an empty set costs nothing).
    await card.getByRole('link', { name: 'Yaz tasarımını aç' }).click();
    await expect(page).toHaveURL(new RegExp(`/homes/${home.homeId}/designs/[0-9a-f-]{36}$`));
    const setUrl = page.url();
    await expect(page.getByTestId('home-design-title')).toHaveText('Yaz');
    await expect(page.getByTestId('home-design-scope')).toContainText('Salon');
    await expect(page.getByTestId('home-design-scope')).toContainText('Henüz tasarım yok');

    // Tasarla: ensure-member, then the editor of the member design with ?hd=<set>.
    await page.getByRole('button', { name: 'Salon odasını tasarla' }).click();
    await expect(page).toHaveURL(/\/editor\/[0-9a-f-]{36}\?hd=[0-9a-f-]{36}$/);
    // Let the editor finish mounting; leaving while the R3F canvas is still mounting throws "reading 'addEventListener'" (a mount/unmount race, mobile).
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20_000 });

    // Browser back returns to the set; the room now has a (still empty) design and the cost sheet is visible.
    await page.goBack();
    await expect(page).toHaveURL(setUrl);
    await expect(page.getByTestId('home-design-scope')).toContainText('Tasarım var · 0 ürün');
    await expect(page.getByTestId('home-design-cost')).toBeVisible();
    await expect(page.getByTestId('home-design-cost-total')).toBeVisible();

    // Scope: one level, then the whole home again; the sheet stays.
    await page.getByRole('button', { name: /Bu kat: / }).first().click();
    await expect(page.getByTestId('home-design-cost')).toBeVisible();
    await page.getByTestId('scope-home').click();
    await expect(page.getByTestId('scope-summary')).toContainText('oda seçili');

    expect(errors).toEqual([]);
  });
});
