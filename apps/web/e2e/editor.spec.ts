import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Registers a user, creates a room + empty design through the API and signs the browser in. */
async function setup(page: Page) {
  const email = `e2e-editor-${stamp()}@test.local`;
  const reg = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Editor Test',
      email,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(reg.ok()).toBeTruthy();
  const { accessToken } = (await reg.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: {
      name: 'E2E Salon',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        {
          wallIndex: 0,
          type: 'DOOR',
          width: 0.9,
          height: 2.1,
          offset: 0.4,
          swing: 'INWARD_LEFT',
        },
      ],
    },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', {
    headers: auth,
    data: { roomId, name: 'E2E Tasarım' },
  });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  // Seed auth without loading the unrelated home catalog before navigating to the editor.
  // Keep the registration's refresh cookie; set storage once so reloads exercise the saved session.
  await page.context().setStorageState({
    cookies: await page.context().cookies(),
    origins: [{
      origin: new URL(reg.url()).origin,
      localStorage: [{
        name: 'keyif.auth',
        value: JSON.stringify({ state: { accessToken }, version: 0 }),
      }],
    }],
  });
  return { designId, auth };
}

test.describe('3D design editor', () => {
  test('opens a design, places two products from two vendors, shows the running cost, saves and reloads (§10.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000); // long end-to-end flow (menus, zoom, measurements, save/reload); WebGL is software-rendered under load
    const { designId, auth } = await setup(page);
    // The transition system must honour the OS accessibility preference while keeping every final state usable.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect(page.locator('canvas')).toBeVisible();
    await expect(page.getByTestId('running-total')).toContainText('₺0');

    // Select single seeded products explicitly: catalogue order may put a bundle first, but this
    // flow asserts exactly two saved items. The ceiling fixture and small nightstand fit this room.
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await page.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill('Kubbe Üçlü Avize');
    const cards = page.getByRole('dialog').locator('button').filter({ hasText: 'Kubbe Üçlü Avize' });
    await expect(cards.first()).toBeVisible();
    const firstVendor = await cards.first().locator('p.text-xs').first().textContent();
    await cards.first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('running-total')).not.toContainText('₺0');

    // Seeded products with a colour option expose this control; choosing one also exercises the instant reduced-motion path.
    const variantControl = page.getByRole('button', { name: 'Seçenek', exact: true });
    if (await variantControl.count()) {
      await variantControl.click();
      const option = page.getByRole('dialog').locator('.space-y-2 > button').nth(1);
      await option.click();
      await page.keyboard.press('Escape');
    }

    // Add a single product from a different vendor, independent of product sort order.
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await page.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill('Ceviz Çekmeceli Komodin');
    const other = page
      .getByRole('dialog')
      .locator('button')
      .filter({ hasText: 'Ceviz Çekmeceli Komodin' })
      .filter({ hasNotText: firstVendor!.trim() });
    await expect(other.first()).toBeVisible();
    await other.first().click();

    // Cost sheet lists two vendors.
    await page.getByTestId('running-total').click();
    const sheet = page.getByRole('dialog', { name: 'Maliyet özeti' });
    await expect(sheet.getByText('Ara toplam')).toHaveCount(2);
    await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();

    // Undo removes the last item, redo brings it back (FR-DSN-10).
    const totalBefore = await page.getByTestId('running-total').textContent();
    await page.getByRole('button', { name: 'Geri al' }).click();
    await expect(page.getByTestId('running-total')).not.toHaveText(totalBefore!);
    await page.getByRole('button', { name: 'Yinele' }).click();
    await expect(page.getByTestId('running-total')).toHaveText(totalBefore!);

    // Every view lives in the Kamera menu, in this order; resetting the view is a button of its own.
    const cameraButton = page.getByRole('button', { name: 'Kamera', exact: true });
    await cameraButton.click();
    await expect(page.getByRole('menuitemradio')).toHaveText([
      'Odada gez',
      '3D',
      '3D üstten',
      'Maket görünümü',
      'Duvar görünümü',
      '2D üstten',
      'Plan',
    ]);
    await expect(page.getByRole('menuitemradio', { name: '3D', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('menuitem', { name: 'Görünümü sıfırla' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Görünümü sıfırla' }).click();
    await expect(page.locator('canvas')).toBeVisible();

    // Camera modes keep selection and scene (FR-DSN-17): switch through them.
    const pickView = async (name: string) => {
      await cameraButton.click();
      await page.getByRole('menuitemradio', { name, exact: true }).click();
    };
    await pickView('2D üstten');
    for (const name of ['Maket görünümü', '3D üstten', 'Duvar görünümü']) {
      await pickView(name);
      if (name === '3D üstten') {
        await cameraButton.click();
        await expect(page.getByRole('menuitemradio', { name, exact: true })).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('canvas')).toBeVisible();
        await page.keyboard.press('Escape');
      }
      if (name === 'Duvar görünümü') {
        const firstWall = page.getByRole('button', { name: 'Duvar 1', exact: true });
        const secondWall = page.getByRole('button', { name: 'Duvar 2', exact: true });
        await expect(firstWall).toBeVisible();
        await secondWall.click();
        await expect(secondWall).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('canvas')).toBeVisible();
      }
    }
    await pickView('3D');

    // Zoom buttons (3D): each press moves the camera; at the limit the button disables and the
    // opposite direction stays available. The camera mounts asynchronously, so keep pressing.
    const customize = page.getByRole('button', { name: 'Özelleştir', exact: true });
    const zoomIn = page.getByRole('button', { name: 'Yakınlaştır' });
    const zoomOut = page.getByRole('button', { name: 'Uzaklaştır' });
    await expect(zoomIn).toBeEnabled();
    await expect(async () => {
      await zoomIn.dispatchEvent('click');
      await expect(zoomIn).toBeDisabled({ timeout: 500 });
    }).toPass({ timeout: 30_000 });
    await expect(zoomOut).toBeEnabled();
    await pickView('Plan');
    await expect(page.getByText(/Oda alanı/)).toContainText('15.12');

    // Zoom buttons (2D plan): the SVG viewBox shrinks, bounded at both ends, reset on re-entry.
    const planWidth = async () =>
      Number((await page.getByTestId('floor-plan').getAttribute('viewBox'))!.split(' ')[2]);
    await expect(zoomIn).toBeEnabled();
    const wide = await planWidth();
    await zoomIn.click();
    expect(await planWidth()).toBeLessThan(wide);
    for (let i = 0; i < 12; i++) await zoomIn.dispatchEvent('click');
    await expect(zoomIn).toBeDisabled();
    for (let i = 0; i < 24; i++) await zoomOut.dispatchEvent('click');
    await expect(zoomOut).toBeDisabled();
    await expect(zoomIn).toBeEnabled();

    // "Ölçüleri göster" (Özelleştir menu) opens three separate choices; the menu stays open while
    // they are switched, plan labels turn into fixed cm, and the choices are remembered after reload.
    await customize.click();
    await expect(page.getByRole('menuitem', { name: 'Ana görünüm' })).toHaveCount(0);
    const measurementsItem = page.getByRole('menuitem', { name: 'Ölçüleri göster' });
    await expect(measurementsItem).toHaveAttribute('aria-expanded', 'false');
    await measurementsItem.click();
    await expect(measurementsItem).toHaveAttribute('aria-expanded', 'true');
    const roomMeasurements = page.getByRole('menuitemcheckbox', { name: 'Oda ölçüleri' });
    const productDimensions = page.getByRole('menuitemcheckbox', { name: 'Ürün boyutları' });
    const productSpacing = page.getByRole('menuitemcheckbox', { name: 'Ürün aralıkları' });
    for (const option of [roomMeasurements, productDimensions, productSpacing])
      await expect(option).toHaveAttribute('aria-checked', 'false');
    await roomMeasurements.click();
    await expect(roomMeasurements).toHaveAttribute('aria-checked', 'true');
    await expect(productDimensions).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('menu')).toBeVisible();
    await productDimensions.click();
    await productSpacing.click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('floor-plan')).toContainText(/\d+ cm/);
    await pickView('3D');

    // Walkthrough is view-only on every device: touch users receive the on-screen controls.
    await expect(page.getByRole('button', { name: 'Odada gez' })).toHaveCount(0); // it lives in the Kamera menu
    await pickView('Odada gez');
    await expect(page.getByRole('button', { name: 'Turdan çık' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Ürün ekle/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Geri al' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Turdan çık' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Ürün ekle/ })).toBeVisible();
    await expect(page.getByTestId('running-total')).toHaveText(totalBefore!);

    // Change floor and wall materials.
    // The customization menu follows the ARIA menu pattern: first item focused, arrows move, Esc closes.
    await customize.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Zemin', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(customize).toBeFocused();

    // Tab leaves the menu (focus moves on from the trigger); ArrowUp in a mouse-opened menu starts
    // at the last item; choosing an item by keyboard hands focus to the panel it opens; an open
    // menu takes the Escape before the panel behind it, then Escape closes the panel and returns
    // focus to the trigger.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await customize.click();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('menuitem', { name: 'Ölçüleri göster' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(customize).toBeFocused();
    await page.keyboard.press('Enter'); // opens with the first item ("Zemin") focused
    await page.keyboard.press('Enter');
    const floorPanel = page.getByRole('dialog', { name: 'Zemin' });
    await expect(floorPanel).toBeFocused();
    await customize.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(floorPanel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(floorPanel).toHaveCount(0);
    await expect(customize).toBeFocused();

    await customize.click();
    await page.getByRole('menuitem', { name: 'Zemin', exact: true }).click();
    await page.getByRole('button', { name: 'Ceviz' }).click();
    // Door shape + colour — a separate panel (mobile's full-screen sheet, FR-MOB-06, blocks the
    // tool rail behind it), so close this one before opening the next from the rail.
    await page.getByRole('dialog').getByRole('button', { name: 'Kapat', exact: true }).last().click();
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
    await page.getByRole('button', { name: 'Camlı' }).click();
    await page.getByRole('button', { name: 'Meşe' }).click();
    await expect(page.getByRole('button', { name: 'Meşe' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Kapat', exact: true }).last().click();

    // Save → version 2; reload keeps the total (round trip, FR-DSN-11).
    const saveButton = page.getByRole('button', { name: 'Kaydet' });
    await saveButton.click();
    await expect(saveButton).toBeDisabled(); // nothing left unsaved
    await page.reload();
    await expect(page.getByTestId('running-total')).toHaveText(totalBefore!);
    await expect(saveButton).toBeDisabled();

    // The measurements choice is a per-viewer preference: still on after the reload.
    await customize.click();
    await page.getByRole('menuitem', { name: 'Ölçüleri göster' }).click();
    for (const name of ['Oda ölçüleri', 'Ürün boyutları', 'Ürün aralıkları'])
      await expect(page.getByRole('menuitemcheckbox', { name })).toHaveAttribute(
        'aria-checked',
        'true',
      );
    await page.keyboard.press('Escape');

    // "Ürün boyutları" only draws a badge for the selected item, and the reload left nothing
    // selected — add one more product (auto-selected) to bring the badge back and check it shows.
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await page.getByRole('dialog').locator('button').filter({ hasText: /cm/ }).first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('item-measurement').first()).toBeVisible({ timeout: 20_000 });
    const saved = await page.request.get(`/api/v1/designs/${designId}`, {
      headers: auth,
    });
    expect(((await saved.json()) as { version: number; itemCount: number }).version).toBe(2);
    expect(((await saved.json()) as { itemCount: number }).itemCount).toBe(2);
  });

  test('catalog panel pages past 40 products with "Daha fazla göster" (task 08)', async ({
    page,
  }) => {
    // The seeded catalog has far fewer than 40 (3D) products, so a vendor with more is mocked here
    // rather than added to the seed — this is purely the panel's own pagination, not real data.
    const TOTAL = 45;
    const fakeCard = (i: number) => ({
      id: `fake-${i}`,
      slug: `fake-${i}`,
      name: `Test Ürünü ${i}`,
      price: 1000 + i,
      currency: 'TRY',
      width: 1,
      depth: 1,
      height: 1,
      anchorType: 'FLOOR',
      thumbnailUrl: null,
      images: [],
      has3d: true,
      averageScore: 0,
      reviewCount: 0,
      vendor: { id: 'v', slug: 'v', companyName: 'Test Vendor' },
      category: { id: 'c', slug: 'c', name: 'Test' },
    });
    await page.route('**/api/v1/products**', async (route) => {
      const url = new URL(route.request().url());
      const requestedPage = Number(url.searchParams.get('page') ?? '1');
      const items =
        requestedPage === 1
          ? Array.from({ length: 40 }, (_, i) => fakeCard(i))
          : Array.from({ length: TOTAL - 40 }, (_, i) => fakeCard(40 + i));
      await route.fulfill({
        json: {
          items,
          page: requestedPage,
          pageSize: 40,
          total: TOTAL,
          facets: { colours: [], materials: [], styles: [], cities: [] },
        },
      });
    });
    const { designId } = await setup(page);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    const dialog = page.getByRole('dialog');
    const cards = dialog.locator('button').filter({ hasText: 'Test Ürünü' });
    await expect(cards).toHaveCount(40);
    const more = dialog.getByRole('button', { name: 'Daha fazla göster' });
    await expect(more).toBeVisible();
    await more.click();
    await expect(cards).toHaveCount(TOTAL);
    await expect(more).toHaveCount(0);
  });
});
