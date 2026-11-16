import { expect, test } from '@playwright/test';
import { collectErrors, premiumCustomer, readHome, seedTwoLevelHome, signIn } from './homeSeed';

/**
 * P3-6 stair editor (docs/tasks/mobile/P3-gates.md): open the editor of a stair from the "Merdivenler" card, change the width, save.
 * WRITTEN, NOT RUN. Assumes the stair of `seedTwoLevelHome` saves without a solid conflict (x 1..4.25, z 1.5..2.5 in an 8 x 4 m hall), the
 * test ids `stair-edit-<id>`, `stair-editor`, `stair-save` and the stepper button "Genişlik artır" (a stepper with `aria-label`
 * "{label} artır", tr.json homes.stairs.editor.increase). The width step is read back from the API, not guessed.
 */
test.describe('stair editor', () => {
  test('opens from the stairs card, a changed width is saved and read back', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-stair');
    const home = await seedTwoLevelHome(request, customer);
    const before = (await readHome(request, customer, home.homeId)).connections.find((c) => c.id === home.stairId)!;
    expect(before.params?.width).toBe(1);
    await signIn(page, customer);
    const errors = collectErrors(page);

    await page.goto(`/homes/${home.homeId}`);
    await page.getByRole('tab', { name: 'Plan' }).click();
    await expect(page.getByTestId(`stair-row-${home.stairId}`)).toContainText('14 basamak');
    await page.getByTestId(`stair-edit-${home.stairId}`).click();

    const editor = page.getByTestId('stair-editor');
    await expect(editor).toBeVisible();
    const save = editor.getByTestId('stair-save');
    await expect(save).toBeDisabled(); // nothing changed yet
    await editor.getByRole('button', { name: 'Genişlik artır' }).click();
    await expect(save).toBeEnabled();
    await expect(editor.getByTestId('stair-error')).toHaveCount(0);

    const saved = page.waitForResponse((r) => r.url().includes(`/homes/${home.homeId}/connections/${home.stairId}`) && r.request().method() === 'PATCH');
    await save.click();
    expect((await saved).ok()).toBe(true);
    await expect(editor).toBeHidden();

    const after = (await readHome(request, customer, home.homeId)).connections.find((c) => c.id === home.stairId)!;
    expect(after.params?.width).toBeGreaterThan(1);
    expect(errors).toEqual([]);
  });
});
