import { expect, test, type Page } from '@playwright/test';

/** GENEL-05: filters, full height and host categories of the editor catalogue, on the seed catalogue. */
async function openEditor(page: Page) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Catalogue', email: `editor-catalogue-${stamp}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers, data: { name: 'Catalogue room', ceilingHeight: 2.7, width: 5, depth: 5, openings: [] },
  });
  const design = await page.request.post('/api/v1/designs', {
    headers, data: { roomId: ((await room.json()) as { id: string }).id, name: 'Catalogue design' },
  });
  expect(design.ok()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${((await design.json()) as { id: string }).id}`);
  await expect(page.locator('canvas').first()).toBeVisible();
}

const catalog = (page: Page) => page.getByRole('dialog', { name: 'Katalog', exact: true });
const cards = (page: Page) => catalog(page).locator('[data-product-id]');

test('filters go to the server, show as chips, survive a reopen and name what to loosen', async ({ page }) => {
  test.setTimeout(90_000);
  await openEditor(page);
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const sheet = catalog(page);
  await sheet.getByRole('button', { name: 'Oturma', exact: true }).click();
  await expect(sheet.getByRole('group', { name: 'Alt kategori' }).getByRole('button', { name: 'Kanepe', exact: true })).toBeVisible();

  await page.getByTestId('catalog-filter-toggle').click();
  await sheet.getByLabel('Genişlik', { exact: true }).fill('100');
  const filtered = page.waitForRequest((request) => {
    const params = new URL(request.url()).searchParams;
    return request.url().includes('/api/v1/products?') && params.get('maxWidthCm') === '100' && params.get('category') === 'oturma-grubu';
  });
  await sheet.getByRole('button', { name: 'Sonuçları gör' }).click();
  await filtered;
  await expect(page.getByTestId('catalog-count')).toHaveText(/^\d+ sonuç$/);
  expect(await page.getByTestId('catalog-count').textContent()).toBe(`${await cards(page).count()} sonuç`);
  await expect(sheet.getByRole('button', { name: 'Genişlik en fazla 100 cm filtresini kaldır' })).toBeVisible();

  await sheet.getByRole('button', { name: 'Kapat', exact: true }).click();
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  await expect(sheet.getByRole('button', { name: 'Genişlik en fazla 100 cm filtresini kaldır' })).toBeVisible();

  // Nothing is 5 cm wide here: the empty result offers the list without that filter.
  await page.getByTestId('catalog-filter-toggle').click();
  await sheet.getByLabel('Genişlik', { exact: true }).fill('5');
  await sheet.getByLabel('Genişlik', { exact: true }).press('Enter');
  const empty = page.getByTestId('catalog-filter-empty');
  await expect(empty).toContainText('Bu filtrelerle eşleşen ürün yok.');
  await empty.getByRole('button', { name: /“Genişlik en fazla 5 cm” olmadan \d+ ürün/ }).click();
  await expect(cards(page).first()).toBeVisible();
  await expect(sheet.locator('[data-active-filters]')).toHaveCount(0);
});

test('at full the phone catalogue covers the top buttons and closes with the X', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  await openEditor(page);
  const save = (await page.getByTestId('save-button').boundingBox())!;
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const panel = page.getByTestId('editor-sheet-panel');
  await expect.poll(async () => (await panel.boundingBox())!.y).toBe(0);
  const covered = await page.evaluate(
    ([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('[data-testid="editor-sheet-panel"]')),
    [save.x + save.width / 2, save.y + save.height / 2],
  );
  expect(covered).toBe(true);
  await page.getByTestId('sheet-handle').press('ArrowDown');
  await expect(panel).toHaveAttribute('data-snap', 'half');
  await page.getByTestId('sheet-handle').press('ArrowUp');
  await catalog(page).getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('save-button')).toBeVisible();
});

test('on top of a table only categories with something for it are offered', async ({ page }) => {
  // The seed has no public product that stands on a table: the answer for lighting is another seed product's card.
  await page.route(/\/api\/v1\/products\?.*allowsAnchor=SURFACE/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('category') !== 'aydinlatma') return route.continue();
    const card = await (await page.request.get('/api/v1/products?kind=OBJECT&has3d=true&category=aydinlatma&pageSize=1')).json();
    return route.fulfill({ json: { ...card, total: 1 } });
  });
  await openEditor(page);
  await page.evaluate(async () => {
    const names = performance.getEntriesByType('resource').map((entry) => entry.name);
    const load = (path: string) => import(/* @vite-ignore */ names.find((name) => name.includes(path))!);
    const { useEditorStore } = await load('/src/editor/editor.store.ts');
    const { fetchProductsBatch } = await load('/src/editor/editor.api.ts');
    const { id } = await (await fetch('/api/v1/products/liman-alti-kisilik-yemek-masasi')).json();
    const [table] = await fetchProductsBatch([id]);
    useEditorStore.getState().requestPlacement(table);
    const items = useEditorStore.getState().scene.items;
    useEditorStore.getState().startAddOnTop(items[items.length - 1].id);
  });
  const group = catalog(page).getByRole('group', { name: 'Kategori' });
  await expect(group.getByRole('button', { name: 'Aydınlatma', exact: true })).toBeVisible();
  await expect(group.getByRole('button', { name: 'Oturma', exact: true })).toHaveCount(0);
  await group.getByRole('button', { name: 'Aydınlatma', exact: true }).click();
  await expect(cards(page).first()).toBeVisible();
});
