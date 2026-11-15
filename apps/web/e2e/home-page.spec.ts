import { expect, test } from '@playwright/test';
import { collectErrors, premiumCustomer, seedTwoLevelHome, signIn } from './homeSeed';

/**
 * P3 gate 2 side (docs/tasks/mobile/P3-gates.md): the home page opens, and its three views draw. WRITTEN, NOT RUN: the dev stack
 * (api, web, e2e database) was not started when this was written. It assumes the home route `/homes/:id`, the tab names of
 * `tr.json` ("Genel bakış", "Plan", "3B") and the test ids `home-overview`, `home-plan`, `home-dollhouse`.
 */
test.describe('home page', () => {
  test('opens on the overview, then the plan and the 3D tab, without a console error', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-page');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    const errors = collectErrors(page);

    await page.goto(`/homes/${home.homeId}`);
    await expect(page.getByRole('heading', { name: 'E2E Ev' })).toBeVisible();

    // A home with rooms opens on the overview (outside, level, room), drawn on a canvas.
    const overviewTab = page.getByRole('tab', { name: 'Genel bakış' });
    await expect(overviewTab).toHaveAttribute('aria-selected', 'true');
    const overview = page.getByTestId('home-overview');
    await expect(overview).toBeVisible();
    await expect(overview.locator('canvas')).toBeVisible();
    await expect(overview).toHaveAttribute('data-stage', 'out');

    // Plan: one SVG per level with its rooms; the room list names every room of the level.
    await page.getByRole('tab', { name: 'Plan' }).click();
    const plan = page.getByTestId('home-plan');
    await expect(plan).toBeVisible();
    await expect(page.getByTestId('home-room-list')).toContainText('Merdiven holü');
    await expect(page.getByTestId('home-room-list')).toContainText('Salon');
    await expect(page.getByTestId('home-stairs')).toBeVisible();

    // The other level: the bedroom above the hall.
    await page.getByRole('tab', { name: home.upperLevelName }).click();
    await expect(page.getByTestId('home-room-list')).toContainText('Yatak odası');

    // 3D dollhouse.
    await page.getByRole('tab', { name: '3B' }).click();
    const dollhouse = page.getByTestId('home-dollhouse');
    await expect(dollhouse).toBeVisible();
    await expect(dollhouse.locator('canvas')).toBeVisible();

    // Back to the overview: nothing broke while the canvases were swapped.
    await overviewTab.click();
    await expect(page.getByTestId('home-overview')).toBeVisible();

    expect(errors).toEqual([]);
  });
});
