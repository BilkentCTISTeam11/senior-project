import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Registers a user, creates a room + empty design through the API and signs the browser in. */
async function setup(page: Page) {
  const email = `e2e-bundle-${stamp()}@test.local`;
  const reg = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Bundle Test', email, password: 'password123', privacyConsent: true },
  });
  expect(reg.ok()).toBeTruthy();
  const { accessToken } = (await reg.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: { name: 'Bundle Salon', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', {
    headers: auth,
    data: { roomId, name: 'Bundle Tasarım' },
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

type SavedItem = { id: string; productId: string; position: { x: number; y: number; z: number } };

async function fetchItems(page: Page, designId: string, auth: Record<string, string>) {
  const res = await page.request.get(`/api/v1/designs/${designId}`, { headers: auth });
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { scene: { items: SavedItem[] } };
  return body.scene.items;
}

test.describe('adding a bundle product (task 19)', () => {
  test('adds every member as its own item in one click, and undo removes the whole group at once', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { designId, auth } = await setup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();

    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await page.getByRole('dialog').getByRole('searchbox').fill('Sade Oturma Grubu Seti');
    const card = page
      .getByRole('dialog')
      .locator('button')
      .filter({ hasText: 'Sade Oturma Grubu Seti' });
    await expect(card).toBeVisible();
    // The bundle badge names the piece count, distinguishing it from an ordinary single-item card.
    await expect(card).toContainText('4 parça');
    await card.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const saveButton = page.getByRole('button', { name: 'Kaydet' });
    await saveButton.click();
    await expect(saveButton).toBeDisabled();

    const items = await fetchItems(page, designId, auth);
    expect(items).toHaveLength(4);
    // Four distinct placed items, four distinct products — never a single "bundle" item.
    expect(new Set(items.map((i) => i.id)).size).toBe(4);
    expect(new Set(items.map((i) => i.productId)).size).toBe(4);

    // Undo removes the whole group as one step (it was a single commit), then that undo saves too.
    await page.getByRole('button', { name: 'Geri al' }).click();
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(saveButton).toBeDisabled();
    expect(await fetchItems(page, designId, auth)).toHaveLength(0);
  });

  test('each member is independently removable without touching the rest of the group', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { designId, auth } = await setup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();

    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await page.getByRole('dialog').getByRole('searchbox').fill('Sade Oturma Grubu Seti');
    await page
      .getByRole('dialog')
      .locator('button')
      .filter({ hasText: 'Sade Oturma Grubu Seti' })
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const saveButton = page.getByRole('button', { name: 'Kaydet' });
    await saveButton.click();
    await expect(saveButton).toBeDisabled();
    const saved = await fetchItems(page, designId, auth);
    expect(saved).toHaveLength(4);

    // addBundle selects the first member right away — its toolbar (with "Kaldır") is already up.
    await page.getByRole('button', { name: 'Kaldır' }).click();
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(saveButton).toBeDisabled();

    const after = await fetchItems(page, designId, auth);
    expect(after).toHaveLength(3);
    const remainingIds = new Set(after.map((i) => i.id));
    const removed = saved.filter((i) => !remainingIds.has(i.id));
    expect(removed).toHaveLength(1);
    // The three untouched members keep their exact original position — the removal was scoped to
    // the one item, not a re-layout of the group.
    for (const item of after) {
      const original = saved.find((i) => i.id === item.id)!;
      expect(item.position).toEqual(original.position);
    }
  });
});
