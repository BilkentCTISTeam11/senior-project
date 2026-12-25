import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { inPage, ready, setup } from './openingWorld';

/** GENEL-19: the curtain faults, by hand in the editor. The room is 4.2 × 3.6 m; wall 0 is the plane z = 0 and wall 2 the plane z = 3.6. */
const windowOn = (wallIndex: number) => ({ wallIndex, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5 });
type State = { rails: { id: string; wallIndex: number }[]; items: { id: string; wall: number; x: number }[]; selectedId: string | null; shell: unknown; windows: number };
const state = (page: Page) =>
  inPage<State>(page, `const s = store.getState(); return { rails: (s.scene.curtainRails ?? []).map((r) => ({ id: r.id, wallIndex: r.wallIndex })),
    items: s.scene.items.map((i) => ({ id: i.id, wall: i.wallIndex, x: i.position.x })), selectedId: s.selectedId, shell: s.selectedShell, windows: s.room.openings.length };`);
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Kapı & pencere' });
const windowCard = (page: Page, n: number) => sheet(page).getByTestId('opening-card').filter({ hasText: `Pencere ${n}` });

async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  await expect(sheet(page)).toBeVisible();
}
/** Picks a curtain in the catalogue that the card's button opened. */
async function pickCurtain(page: Page, n: number) {
  await windowCard(page, n).getByRole('button', { name: 'Perde seç' }).click();
  const catalogue = page.getByRole('dialog', { name: 'Katalog', exact: true });
  await catalogue.locator('[data-product-id]').filter({ hasText: 'Blackout Perde' }).getByRole('button').first().click();
}
const look = (page: Page, position: number[], target: number[]) =>
  inPage(page, 'root.controls.target.set(...arg.target); root.camera.position.set(...arg.position); root.controls.update(); root.invalidate();', { position, target });
const railShown = (page: Page, id: string) => inPage<boolean>(page, 'return root.scene.getObjectByName("curtain-rail-" + arg).visible;', id);

test.describe('GENEL-19: curtains', () => {
  test.setTimeout(120_000);
  test.beforeEach(keepModuleEntries);
  test.beforeEach(({ page, isMobile }) => page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }));

  test('the curtain picked on a card hangs on that window, alone selected; the toolbar bin takes the curtain, never the window', async ({ page }) => {
    await setup(page, { openings: [windowOn(0), windowOn(2)] });
    await openSheet(page);
    for (const n of [1, 2]) {
      await windowCard(page, n).getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
      await expect(windowCard(page, n).getByText('Henüz perde yok.')).toBeVisible();
    }
    await pickCurtain(page, 2);
    await expect.poll(async () => (await state(page)).items.map((i) => i.wall)).toEqual([2]);
    const added = await state(page);
    expect([added.selectedId, added.shell]).toEqual([added.items[0]!.id, null]);
    await expect(page.getByTestId('shell-selection-label')).toHaveCount(0);

    await page.getByRole('toolbar').getByRole('button', { name: /^(Sil|Kaldır)$/ }).click();
    await expect.poll(async () => (await state(page)).items.length).toBe(0);
    expect((await state(page)).windows).toBe(2);
    await page.getByRole('button', { name: 'Geri al' }).click();
    await expect.poll(async () => (await state(page)).items.length).toBe(1);
  });

  test('from outside no korniş floats where its wall is gone; from inside it is there', async ({ page }) => {
    await setup(page, { openings: [windowOn(0)] });
    await openSheet(page);
    await windowCard(page, 1).getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
    const { id } = (await state(page)).rails[0]!;
    await look(page, [2.1, 1.6, 3.2], [2.1, 1.4, 0]);
    await expect.poll(() => railShown(page, id)).toBe(true);
    for (const height of [1.8, 4.2]) {
      await look(page, [2.1, height, -5], [2.1, 1.2, 2]);
      await expect.poll(() => railShown(page, id)).toBe(false);
      await look(page, [2.1, 1.6, 3.2], [2.1, 1.4, 0]);
      await expect.poll(() => railShown(page, id)).toBe(true);
    }
  });

  test('a rail whose window is deleted can be removed with its curtain, after save and reload too', async ({ page }) => {
    await setup(page, { openings: [windowOn(0)] });
    await openSheet(page);
    await windowCard(page, 1).getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
    await pickCurtain(page, 1);
    await expect.poll(async () => (await state(page)).items.length).toBe(1);
    await page.getByTestId('save-button').click();
    await expect(page.getByText(/Kaydedildi/).first()).toBeAttached();
    const { x } = (await state(page)).items[0]!;
    await page.reload();
    await ready(page);
    expect((await state(page)).items[0]!.x).toBeCloseTo(x, 3);

    await openSheet(page);
    await windowCard(page, 1).getByRole('button', { name: 'Kaldır', exact: true }).click();
    await expect.poll(async () => (await state(page)).windows).toBe(0);
    const orphan = sheet(page).getByTestId('orphan-rail-card');
    await expect(orphan).toContainText('Altında pencere ya da kapı yok.');
    await orphan.getByRole('button', { name: 'Kornişi kaldır' }).click();
    await orphan.getByRole('button', { name: 'Kaldır', exact: true }).click();
    await expect.poll(async () => { const s = await state(page); return [s.rails.length, s.items.length]; }).toEqual([0, 0]);
    await expect(orphan).toHaveCount(0);
  });

  test('a window moved beside a leftover korniş keeps its own korniş and curtain on its card; the empty leftover can go', async ({ page }) => {
    await setup(page, { openings: [{ ...windowOn(0), offset: 0.3, width: 1 }, { ...windowOn(0), offset: 1.9, width: 1.4 }] });
    await openSheet(page);
    for (const n of [1, 2]) await windowCard(page, n).getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
    await pickCurtain(page, 2);
    await expect.poll(async () => (await state(page)).items.length).toBe(1);
    if (!(await sheet(page).isVisible())) await openSheet(page);
    await windowCard(page, 1).getByRole('button', { name: 'Kaldır', exact: true }).click();
    await expect.poll(async () => (await state(page)).windows).toBe(1);
    const card = windowCard(page, 1);
    await card.getByLabel('Soldan uzaklık (cm)').fill('60');
    await card.getByRole('button', { name: 'Ölçüleri kaydet' }).click();

    const leftover = sheet(page).getByTestId('orphan-rail-card');
    await expect(leftover).toContainText('130 cm · soldan 15 cm');
    await expect(leftover).toContainText('ama kartında gösterilmiyor');
    await expect(leftover).not.toContainText('Blackout Perde');
    await expect(card.getByText('Henüz perde yok.')).toHaveCount(0);
    await leftover.getByRole('button', { name: 'Kornişi kaldır' }).click();
    await expect(leftover).toHaveCount(0);
    const left = await state(page);
    expect([left.rails.length, left.items.length]).toEqual([1, 1]);
  });

  test('a copy that has no place on the rail is refused, and the notice is seen', async ({ page }) => {
    await setup(page, { openings: [windowOn(0)] });
    await openSheet(page);
    await windowCard(page, 1).getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
    for (const name of ['Perde seç', 'Kornişi kaldır']) {
      const box = await windowCard(page, 1).getByRole('button', { name }).boundingBox();
      expect(box!.height, name).toBeGreaterThanOrEqual(44);
    }
    await pickCurtain(page, 1);
    await page.getByRole('toolbar').getByRole('button', { name: 'Çoğalt' }).click();
    const notice = page.getByTestId('placement-notice').getByRole('status').filter({ hasText: 'Kopya için yakında boş yer yok.' });
    await expect(notice).toBeInViewport();
    expect((await state(page)).items).toHaveLength(1);
    // Nothing lies over it: its close button takes the press (on the phone the tool rail used to cover it).
    await notice.getByRole('button', { name: 'Kapat' }).click({ timeout: 4_000 });
    await expect(notice).toHaveCount(0);
  });
});
