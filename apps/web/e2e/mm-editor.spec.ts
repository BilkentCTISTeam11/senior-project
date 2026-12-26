import { expect, test, type Page } from '@playwright/test';
import { editorWith, shot } from './mmInput';

/** docs/tasks/pro/PRO-V2-14-mm-input.md, PR 3a: doors and windows, columns and interior walls, and the labels in the editor. Run with playwright.mm-input.config.ts. */
const furnished = {
  openings: [
    { wallIndex: 0, type: 'WINDOW', width: 1.203, height: 1.205, sillHeight: 0.915, offset: 1.007 },
    { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.4 },
  ],
  structures: [
    { id: 'c1', kind: 'COLUMN', shape: 'RECT', x: 3.4, z: 2.807, width: 0.303, depth: 0.4, rotationY: 0 },
    { id: 'w1', kind: 'WALL', shape: 'RECT', x: 1.5, z: 1.8, width: 1.2, depth: 0.1, rotationY: 0 },
  ],
};
const words = {
  tr: { menu: 'Özelleştir', openings: 'Kapı & pencere', structures: 'Kolon & duvar', measure: 'Ölçüleri göster', room: 'Oda ölçüleri', camera: 'Kamera', plan: 'Plan', width: 'Genişlik', thick: 'Kalınlık', save: 'Ölçüleri kaydet', saveCard: 'Kaydet', unit: 'Uzunluk birimi' },
  en: { menu: 'Customize', openings: 'Doors & windows', structures: 'Columns & walls', measure: 'Show measurements', room: 'Room measurements', camera: 'Camera', plan: 'Plan', width: 'Width', thick: 'Thickness', save: 'Save dimensions', saveCard: 'Save', unit: 'Length unit' },
} as const;
type Words = (typeof words)[keyof typeof words];
async function section(page: Page, w: Words, which: 'openings' | 'structures') {
  await page.getByRole('button', { name: w.menu, exact: true }).click();
  await page.getByRole('menuitem', { name: w[which] }).click();
  return page.getByRole('dialog', { name: w[which] });
}
async function plan(page: Page, w: Words, measuring: boolean) {
  await page.getByRole('button', { name: w.camera, exact: true }).click();
  await page.getByRole('menuitemradio', { name: w.plan, exact: true }).click();
  if (measuring) {
    await page.getByRole('button', { name: w.menu, exact: true }).click();
    await page.getByRole('menuitem', { name: w.measure }).click();
    await page.getByRole('menuitemcheckbox', { name: w.room }).click();
    await page.keyboard.press('Escape');
  }
  return page.getByTestId('floor-plan').locator('..');
}

for (const locale of ['tr', 'en'] as const) {
  test(`the size of a window in millimetres (${locale})`, async ({ page }) => {
    const w = words[locale];
    const saved = await editorWith(page, furnished, { pro: true, locale });
    const panel = await section(page, w, 'openings');
    const card = panel.getByTestId('opening-card').filter({ has: page.getByLabel(/^(Yerden yükseklik|Sill height)/) });
    const width = card.getByLabel(`${w.width} (mm)`, { exact: true });
    await expect(width).toHaveValue('1203');
    await expect(panel.getByRole('group', { name: w.unit })).toBeVisible();
    await shot(page, `openings-${locale}`, false);

    // Refused: said at the field, and nothing is saved.
    await width.fill('1.150');
    await width.press('Enter');
    await expect(width).toHaveAttribute('aria-invalid', 'true');
    await expect(width).toBeFocused();
    await shot(page, `opening-refused-${locale}`, false);
    expect((await saved()).openings.find((o) => o.type === 'WINDOW')!.width).toBe(1.203);

    // A press on the button right after typing is not lost.
    await width.fill('1151');
    await card.getByRole('button', { name: w.save }).click();
    await expect(card.getByRole('alert').or(card.getByRole('status')).first()).toBeVisible();
    await expect.poll(async () => (await saved()).openings.find((o) => o.type === 'WINDOW')).toMatchObject({ width: 1.151, height: 1.205, sillHeight: 0.915, offset: 1.007 });

    await panel.getByRole('group', { name: w.unit }).getByRole('button', { name: 'cm' }).click();
    await expect(card.getByLabel(`${w.width} (cm)`, { exact: true })).toHaveValue(locale === 'tr' ? '115,1' : '115.1');
    await shot(page, `openings-cm-${locale}`, false);
  });

  test(`a column and an interior wall in millimetres (${locale})`, async ({ page }) => {
    const w = words[locale];
    const saved = await editorWith(page, furnished, { pro: true, locale });
    const panel = await section(page, w, 'structures');
    const [column, wall] = [panel.getByTestId('structure-card').nth(0), panel.getByTestId('structure-card').nth(1)];
    await expect(column.getByLabel(`${w.width} (mm)`, { exact: true })).toHaveValue('303');
    await shot(page, `structures-${locale}`, false);
    const thick = wall.getByLabel(`${w.thick} (mm)`, { exact: true });
    await thick.fill('900');
    await thick.press('Enter');
    await expect(wall.getByText(locale === 'tr' ? '50 ile 500 mm arasında bir değer yaz.' : 'Type a value between 50 and 500 mm.')).toBeVisible();
    await shot(page, `structure-refused-${locale}`, false);
    await thick.fill('125');
    await thick.press('Enter');
    await expect.poll(async () => (await saved()).structures!.map((s) => s.depth)).toEqual([0.4, 0.125]);
    expect((await saved()).structures![0]).toMatchObject({ x: 3.4, z: 2.807, width: 0.303 });
  });

  test(`the labels of the plan and of the room in 3D (${locale})`, async ({ page }) => {
    const w = words[locale];
    await editorWith(page, furnished, { pro: true, locale });
    const view = await plan(page, w, false);
    await expect(view).toContainText('4203 mm');
    await expect(view).toContainText('2655 mm');
    await shot(page, `plan-${locale}`, false);
    await page.getByRole('button', { name: w.camera, exact: true }).click();
    await page.getByRole('menuitemradio', { name: locale === 'tr' ? '2D üstten' : '2D top-down' }).click();
    await page.getByRole('button', { name: w.menu, exact: true }).click();
    await page.getByRole('menuitem', { name: w.measure }).click();
    await page.getByRole('menuitemcheckbox', { name: w.room }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByText('4203 mm').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('3600 mm').first()).toBeVisible();
    await shot(page, `labels-${locale}`, false);
  });
}

test('without Pro there is no switch and everything is in cm', async ({ page }) => {
  await editorWith(page, furnished, { pro: false });
  const panel = await section(page, words.tr, 'openings');
  await expect(panel.getByLabel('Genişlik (cm)', { exact: true }).first()).toBeVisible();
  await expect(panel.getByRole('group', { name: 'Uzunluk birimi' })).toHaveCount(0);
  await expect(panel).not.toContainText('mm');
  await shot(page, 'openings-free-tr', false);
  await page.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  const view = await plan(page, words.tr, false);
  await expect(view).toContainText('4.20 m');
  await expect(view).not.toContainText('mm');
});

for (const locale of ['tr', 'en'] as const)
  test(`without the flag the cards and the plan are the old ones, for Pro too (${locale})`, async ({ page }) => {
    const w = words[locale];
    const saved = await editorWith(page, furnished, { pro: true, locale });
    let panel = await section(page, w, 'openings');
    await expect(panel.locator('input[type="number"]').first()).toBeVisible();
    await expect(panel.getByRole('group', { name: w.unit })).toHaveCount(0);
    await expect(panel).not.toContainText('mm');
    const width = panel.getByTestId('opening-card').filter({ has: page.getByLabel(/^(Yerden yükseklik|Sill height)/) }).getByLabel(`${w.width} (cm)`, { exact: true });
    await expect(width).toHaveValue('120');
    await shot(page, `off-openings-${locale}`, false);
    await width.fill('115');
    await width.press('Enter');
    await expect.poll(async () => (await saved()).openings.find((o) => o.type === 'WINDOW')).toMatchObject({ width: 1.15, height: 1.205, sillHeight: 0.915, offset: 1.007 });
    await page.getByRole('button', { name: locale === 'tr' ? 'Kapat' : 'Close', exact: true }).last().click();
    panel = await section(page, w, 'structures');
    await expect(panel.getByLabel(`${w.width} (cm)`, { exact: true })).toHaveValue('30');
    await expect(panel.getByRole('group', { name: w.unit })).toHaveCount(0);
    await shot(page, `off-structures-${locale}`, false);
    await page.getByRole('button', { name: locale === 'tr' ? 'Kapat' : 'Close', exact: true }).last().click();
    const view = await plan(page, w, true);
    await expect(view).toContainText('420 cm');
    await expect(view).not.toContainText('mm');
    await shot(page, `off-plan-${locale}`, false);
  });
