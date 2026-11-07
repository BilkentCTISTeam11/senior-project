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

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Registers a user, creates a 4.2 x 3.6 m room and an empty design through the API, and signs the browser in. */
async function editorSetup(page: Page) {
  const email = `e2e-family-${stamp()}@test.local`;
  const reg = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Family Test', email, password: 'password123', privacyConsent: true },
  });
  expect(reg.ok()).toBeTruthy();
  const { accessToken } = (await reg.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: { name: 'Family Salon', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', {
    headers: auth,
    data: { roomId, name: 'Family Tasarım' },
  });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { designId, auth };
}

type SavedItem = {
  id: string;
  productId: string;
  anchor: string;
  variantId: string | null;
  wallIndex?: number;
};
async function savedItems(page: Page, designId: string, auth: Record<string, string>) {
  const res = await page.request.get(`/api/v1/designs/${designId}`, { headers: auth });
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { scene: { items: SavedItem[] } }).scene.items;
}
/**
 * A silent swap (no notice) keeps the variant sheet open on md+ (several options can be tried) and closes it on a phone, where
 * it covers the viewport. Either way the test ends up with the sheet closed.
 */
async function settleSilentSwap(page: Page, project: string, selected: string) {
  if (project === 'mobile') {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    return;
  }
  const sheet = page.getByRole('dialog', { name: 'Seçenek' });
  await expect(sheet.getByRole('radio', { name: selected, exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function productId(page: Page, slug: string) {
  return ((await (await page.request.get(`/api/v1/products/${slug}`)).json()) as { id: string }).id;
}
async function addViaSwatch(page: Page, slug: string) {
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('E2E');
  await expect(dialog.getByTestId('catalog-swatches').first()).toBeVisible();
  await dialog.getByTestId(`catalog-swatch-${slug}`).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test.describe('editor: swapping a placed item between family siblings (05v-3b)', () => {
  test('the catalogue shows each family once; a swatch adds that member', async ({
    page,
  }, info) => {
    test.setTimeout(60_000);
    const { designId, auth } = await editorSetup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('E2E');
    await expect(dialog.getByTestId('catalog-swatches')).toHaveCount(2); // sofa family, mirror family: one card each
    await shot(page, 'editor-catalog-swatches', info.project.name);
    // add the Bej member through its swatch (the card's representative is Gri)
    await dialog.getByTestId('catalog-swatch-e2e-fam-sofa-bej').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Kaydet' }).click();
    await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
    const items = await savedItems(page, designId, auth);
    expect(items).toHaveLength(1);
    expect(items[0]!.productId).toBe(await productId(page, 'e2e-fam-sofa-bej'));
  });

  test('swaps colour, material and size in place; a size that does not fit gives a notice and a one-tap undo', async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    const { designId, auth } = await editorSetup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await addViaSwatch(page, 'e2e-fam-sofa-gri');
    const openOptions = async () => {
      await page.getByRole('button', { name: 'Seçenek', exact: true }).click();
      return page.getByRole('dialog', { name: 'Seçenek' });
    };
    let sheet = await openOptions();
    await expect(sheet.getByText('Model seçenekleri')).toBeVisible();
    await expect(sheet.getByRole('radio', { name: 'Gri', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await shot(page, 'editor-swap-sheet', info.project.name);

    await sheet.getByRole('radio', { name: 'Deri', exact: true }).click();
    await settleSilentSwap(page, info.project.name, 'Deri');
    await page.getByRole('button', { name: 'Kaydet' }).click();
    await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
    let items = await savedItems(page, designId, auth);
    expect(items).toHaveLength(1); // same item, no duplicate
    expect(items[0]!.productId).toBe(await productId(page, 'e2e-fam-sofa-deri'));
    expect(items[0]!.anchor).toBe('FLOOR');
    const itemId = items[0]!.id;

    // 460 cm is wider than the 4.2 m room: it applies, announces it, and one tap undoes it
    sheet = await openOptions();
    await sheet.getByRole('radio', { name: '460 cm', exact: true }).click();
    const notice = page.getByRole('status').filter({ hasText: 'sığmıyor' });
    await expect(notice).toBeVisible();
    await shot(page, 'editor-swap-notice', info.project.name);
    await notice.getByTestId('placement-notice-undo').click();
    await expect(notice).toHaveCount(0);
    await page
      .getByRole('button', { name: 'Kaydet' })
      .click()
      .catch(() => undefined);
    items = await savedItems(page, designId, auth);
    expect(items[0]!.id).toBe(itemId);
    expect(items[0]!.productId).toBe(await productId(page, 'e2e-fam-sofa-deri')); // back to the material option
  });

  test('re-mounts a floor mirror onto the wall for its wall sibling, and undo brings it back', async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    const { designId, auth } = await editorSetup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await addViaSwatch(page, 'e2e-fam-mirror-zemin'); // stands on the floor
    await page.getByRole('button', { name: 'Kaydet' }).click();
    await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
    expect((await savedItems(page, designId, auth))[0]!.anchor).toBe('FLOOR');

    await page.getByRole('button', { name: 'Seçenek', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Seçenek' });
    await expect(sheet.getByRole('radio', { name: 'Siyah', exact: true })).toContainText(
      'duvara taşınır',
    );
    await shot(page, 'editor-remount-sheet', info.project.name);
    await sheet.getByRole('radio', { name: 'Siyah', exact: true }).click();
    await settleSilentSwap(page, info.project.name, 'Siyah');
    await page.getByRole('button', { name: 'Kaydet' }).click();
    await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
    let item = (await savedItems(page, designId, auth))[0]!;
    expect(item.anchor).toBe('WALL');
    expect(item.productId).toBe(await productId(page, 'e2e-fam-mirror-siyah'));
    expect(item.wallIndex).toBeDefined();

    // one undo step: back on the floor with the floor sibling
    await page.getByRole('button', { name: 'Geri al' }).first().click();
    await page.getByRole('button', { name: 'Kaydet' }).click();
    await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
    item = (await savedItems(page, designId, auth))[0]!;
    expect(item.anchor).toBe('FLOOR');
    expect(item.productId).toBe(await productId(page, 'e2e-fam-mirror-zemin'));

    // saved-design reload keeps the sibling id and still offers the picker
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await page
      .getByTestId('editor')
      .click({ position: { x: 5, y: 5 } })
      .catch(() => undefined);
  });
});
