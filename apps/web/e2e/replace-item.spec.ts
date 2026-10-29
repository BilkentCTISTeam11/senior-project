import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Registers a user, creates a room + empty design through the API and signs the browser in. */
async function setup(page: Page) {
  const email = `e2e-replace-${stamp()}@test.local`;
  const reg = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Replace Test', email, password: 'password123', privacyConsent: true },
  });
  expect(reg.ok()).toBeTruthy();
  const { accessToken } = (await reg.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: { name: 'Replace Salon', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', {
    headers: auth,
    data: { roomId, name: 'Replace Tasarım' },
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

type SavedItem = { id: string; productId: string; variantId: string | null };

async function fetchItems(page: Page, designId: string, auth: Record<string, string>) {
  const res = await page.request.get(`/api/v1/designs/${designId}`, { headers: auth });
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { scene: { items: SavedItem[] } };
  return body.scene.items;
}

test.describe('replacing a placed product (§10)', () => {
  test('swaps the product in place, keeps the id and item count, and undo brings the old one back', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { designId, auth } = await setup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();

    // "Koltuk" (armchair) matches two seeded FLOOR products with 3D models — enough for both a
    // first pick and a distinct replacement, and it keeps both panels scoped to the same anchorType.
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await page.getByRole('dialog').getByRole('searchbox').fill('Koltuk');
    const cards = page.getByRole('dialog').locator('button').filter({ hasText: /cm/ });
    await expect(cards.first()).toBeVisible();
    await cards.first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const saveButton = page.getByRole('button', { name: 'Kaydet' });
    await saveButton.click();
    await expect(saveButton).toBeDisabled();

    const before = await fetchItems(page, designId, auth);
    expect(before).toHaveLength(1);
    const itemId = before[0]!.id;
    const oldProductId = before[0]!.productId;

    // Değiştir opens the catalog in replace mode: same item stays selected once it closes.
    await page.getByRole('button', { name: 'Değiştir' }).click();
    const replaceDialog = page.getByRole('dialog', { name: 'Ürünü değiştir' });
    await expect(replaceDialog).toBeVisible();
    await replaceDialog.getByRole('searchbox').fill('Koltuk');
    const replaceCards = replaceDialog.locator('button').filter({ hasText: /cm/ });
    await expect(replaceCards.first()).toBeVisible();
    await replaceCards.first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(saveButton).toBeDisabled();

    const afterReplace = await fetchItems(page, designId, auth);
    expect(afterReplace).toHaveLength(1); // replacing never changes the item count
    expect(afterReplace[0]!.id).toBe(itemId); // same placed item, not a new one
    expect(afterReplace[0]!.productId).not.toBe(oldProductId);
    expect(afterReplace[0]!.variantId).toBeNull();

    // Undo restores the previous product as a single step, then that undo is itself saved.
    await page.getByRole('button', { name: 'Geri al' }).click();
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(saveButton).toBeDisabled();

    const afterUndo = await fetchItems(page, designId, auth);
    expect(afterUndo).toHaveLength(1);
    expect(afterUndo[0]!.id).toBe(itemId);
    expect(afterUndo[0]!.productId).toBe(oldProductId);
  });
});
