import { expect, test } from '@playwright/test';
import { captureRoom, collectErrors, premiumCustomer, rectPolygon, readHome, signIn } from './homeSeed';

/**
 * P3-4 S6 (docs/tasks/mobile/P3-4-open-plan-zones.md §5, §11): zone management on the home plan. A 6 x 4 m salon is cut by a line across
 * the middle into two zones of 12 m², each named; the area table shows the sub-rows; one zone is deleted. WRITTEN, NOT RUN: the dev
 * stack was not started when this was written. Assumes the Turkish texts of `homes.zones` and the test ids of `ZonePanel` / `HomePlanSvg`.
 */
const SHOTS = '/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/20edcab4-09fa-464e-a7fc-011b4a810820/scratchpad/zone-shots';

test.describe('home zones', () => {
  test('a line across the room makes two zones, the area table lists them, one can be deleted', async ({ page, request }, info) => {
    const customer = await premiumCustomer(request, 'e2e-home-zones');
    const salon = await captureRoom(request, customer, { name: 'Salon', polygon: rectPolygon(0, 0, 6, 4), roomType: 'LIVING', homeName: 'E2E Bölge Evi' });
    await signIn(page, customer);
    const errors = collectErrors(page);

    await page.goto(`/homes/${salon.homeId}`);
    await page.getByRole('tab', { name: 'Plan' }).click();
    const plan = page.getByTestId('home-plan');
    await expect(plan).toBeVisible();

    // Selecting the room offers "Bölgeler".
    await page.getByTestId(`home-plan-room-${salon.spaceId}`).click();
    const panel = page.getByTestId('zone-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Bölgeler' })).toBeVisible();
    await panel.getByTestId('zone-start-cut').click();
    await expect(page.getByTestId('home-plan-zone-draw')).toHaveAttribute('data-mode', 'cut'); // an empty <g> has no box, so not toBeVisible

    // Two taps across the middle of the room, on the top and the bottom wall (they snap to the walls).
    const box = (await page.locator(`[data-testid="home-plan-room-${salon.spaceId}"] polygon`).first().boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.click(x, box.y + 2);
    await expect(page.getByTestId('home-plan-zone-point')).toHaveCount(1);
    await page.mouse.click(x, box.y + box.height - 2);

    // Escape would cancel here; instead both halves are named.
    await expect(page.getByTestId('zone-form')).toBeVisible();
    await expect(page.getByTestId('home-plan-zone-preview-0')).toBeVisible();
    await expect(page.getByTestId('home-plan-zone-preview-1')).toBeVisible();
    if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/zone-panel-preview-${info.project.name}.png` });
    await page.getByTestId('zone-side-name-0').fill('Mutfak');
    await page.getByTestId('zone-side-type-0').selectOption('KITCHEN');
    await page.getByTestId('zone-side-name-1').fill('Yemek köşesi');
    await page.getByTestId('zone-side-type-1').selectOption('DINING');
    // TERRACE and GARDEN are not offered (the API rejects them).
    await expect(page.getByTestId('zone-side-type-0').locator('option[value="TERRACE"]')).toHaveCount(0);
    await expect(page.getByTestId('zone-side-type-0').locator('option[value="GARDEN"]')).toHaveCount(0);
    const patch = page.waitForResponse((r) => r.url().includes(`/rooms/${salon.roomId}`) && r.request().method() === 'PATCH');
    await page.getByTestId('zone-save').click();
    expect((await patch).status()).toBe(200);

    // The panel lists both zones; the plan draws them; the area table has the sub-rows (12 + 12 m²).
    await expect(panel.locator('[data-testid^="zone-row-"]')).toHaveCount(2);
    await expect(page.getByTestId('home-plan-zone-draw')).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/plan-after-cut-${info.project.name}.png` });
    const table = page.getByTestId('area-table');
    await expect(table.getByTestId(`area-zone-${salon.spaceId}-0`)).toContainText('Mutfak');
    await expect(table.getByTestId(`area-zone-${salon.spaceId}-1`)).toContainText('Yemek köşesi');
    const stored = (await readHome(request, customer, salon.homeId)) as unknown as { spaces: { room: { zones?: { name: string; source: string }[] } }[] };
    expect(stored.spaces[0]!.room.zones?.map((z) => [z.name, z.source])).toEqual([['Mutfak', 'USER'], ['Yemek köşesi', 'USER']]);

    // Rename one zone.
    await panel.locator('[data-testid^="zone-rename-"]:not([data-testid*="input"]):not([data-testid*="save"])').first().click();
    await panel.locator('[data-testid^="zone-rename-input-"]').fill('Mutfak 2');
    await panel.locator('[data-testid^="zone-rename-save-"]').click();
    await expect(panel.locator('[data-testid^="zone-name-"]').first()).toHaveText('Mutfak 2');

    // Delete one zone: after the confirmation the list and the area table drop it.
    await panel.locator('[data-testid^="zone-delete-"]').first().click();
    await panel.locator('[data-testid^="zone-confirm-yes-"]').click();
    await expect(panel.locator('[data-testid^="zone-row-"]')).toHaveCount(1);
    await expect(table).not.toContainText('Mutfak 2');
    await expect(table).toContainText('Yemek köşesi');

    expect(errors).toEqual([]);
  });

  test('Escape cancels a half-drawn polygon without a request', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-zones-esc');
    const salon = await captureRoom(request, customer, { name: 'Salon', polygon: rectPolygon(0, 0, 6, 4), roomType: 'LIVING', homeName: 'E2E Bölge Evi 2' });
    await signIn(page, customer);
    await page.goto(`/homes/${salon.homeId}`);
    await page.getByRole('tab', { name: 'Plan' }).click();
    await page.getByTestId(`home-plan-room-${salon.spaceId}`).click();
    await page.getByTestId('zone-start-area').click();
    const box = (await page.locator(`[data-testid="home-plan-room-${salon.spaceId}"] polygon`).first().boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await expect(page.getByTestId('home-plan-zone-point')).toHaveCount(1);
    const requests: string[] = [];
    page.on('request', (r) => { if (r.method() === 'PATCH') requests.push(r.url()); });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('home-plan-zone-draw')).toHaveCount(0);
    await expect(page.getByTestId('zone-panel')).toBeVisible(); // the room stays selected
    expect(requests).toEqual([]);
  });
});
