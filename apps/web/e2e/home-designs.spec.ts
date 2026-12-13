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

const SHOT_DIR = '/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/20edcab4-09fa-464e-a7fc-011b4a810820/scratchpad/bulk-shots';
async function shot(page: Page, name: string): Promise<void> {
  if (process.env.SHOTS !== '1') return;
  const kind = page.viewportSize() && page.viewportSize()!.width < 700 ? 'mobile' : 'desktop';
  await page.screenshot({ path: `${SHOT_DIR}/${kind}-${name}.png`, fullPage: false });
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
  /**
   * P3-7 S6 (bulk finish): WRITTEN, NOT RUN. Like the spec above it adds the `home-design-apply@1` key to `GET /health` in the browser until the
   * deployed API publishes it (the API flag is flipped in this slice; keep the intercept for a stale build, delete it later). Unverified: the e2e
   * catalogue has at least one published FLOOR surface product (the picker's first card is used), and the test ids against the real DOM.
   */
  test('bulk finish: apply a floor to a level, the dialog lists the rooms, Geri al restores', async ({ page, request }) => {
    test.setTimeout(90_000);
    const customer = await premiumCustomer(request, 'e2e-home-designs-bulk');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    await publishHomeDesign(page);
    const errors = collectErrors(page);

    await page.goto(`/homes/${home.homeId}`);
    await page.getByTestId('home-design-new').click();
    await page.getByLabel('Tasarım adı').fill('Toplu');
    await page.getByTestId('home-design-create').click();
    await expect(page.getByTestId('home-design-name')).toHaveText('Toplu');
    await page.getByTestId('home-designs-card').getByRole('link', { name: 'Toplu tasarımını aç' }).click();
    await expect(page.getByTestId('home-design-title')).toHaveText('Toplu');

    // Scope: the first level; open "Toplu kaplama", floor, the first catalogue product.
    await page.getByRole('button', { name: /Bu kat: / }).first().click();
    await page.getByTestId('bulk-start').click();
    await page.getByTestId('bulk-op-SET_FLOOR').click();
    await page.locator('[data-testid^="bulk-material-"]').first().click();
    await page.getByTestId('bulk-review').click();

    // The dialog lists the rooms of the level (Salon has no design yet: a design will be created) and says zone floors keep theirs.
    const dialog = page.getByTestId('bulk-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Salon');
    await expect(dialog).toContainText('henüz tasarımı yok');
    await expect(page.getByTestId('bulk-dialog-zones-note')).toBeVisible();

    await shot(page, '1-dialog-preview');
    const applied = page.waitForResponse((r) => r.url().includes('/home-designs/') && r.url().endsWith('/apply') && r.request().method() === 'POST');
    await page.getByTestId('bulk-confirm').click();
    const first = await applied;
    expect(first.status()).toBe(200);
    expect(first.request().postDataJSON()).toMatchObject({ op: 'SET_FLOOR', target: { levelId: expect.any(String) } });
    await expect(page.getByTestId('bulk-toast')).toContainText('Toplu kaplama uygulandı');
    await shot(page, '2-toast-after-apply');
    await expect(page.getByTestId('home-design-scope')).toContainText('Tasarım var'); // the set refetched: the room now has a design

    // Geri al: the restore op with the new versions; the toast goes and the rooms keep their (now restored) designs.
    await expect(page.getByTestId('bulk-undo')).toBeEnabled();
    const undone = page.waitForResponse((r) => r.url().endsWith('/apply') && r.request().method() === 'POST');
    await page.getByTestId('bulk-undo').click();
    const second = await undone;
    expect(second.status()).toBe(200);
    expect(second.request().postDataJSON()).toMatchObject({ op: 'SET_FLOOR', restore: expect.any(Object) });
    await expect(page.getByTestId('bulk-toast')).toHaveCount(0);
    await shot(page, '3-after-undo');

    expect(errors).toEqual([]);
  });
});
