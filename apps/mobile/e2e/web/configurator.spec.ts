import { expect, test, type Page } from '@playwright/test';

async function start(page: Page) {
  await page.goto('http://localhost:8081/auth/register/user');
  await page.getByRole('textbox', { name: 'Full name' }).fill('Configurator QA');
  await page.getByRole('textbox', { name: 'E-mail' }).fill(`config-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.local`);
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('checkbox').first().click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
  await page.goto('http://localhost:8081/rooms');
  await page.getByTestId('rooms-onboarding-build').click();
  await expect(page.getByTestId('configurator-name')).toBeVisible();
}
async function corners(page: Page, points: number[][]) {
  const grid = page.getByTestId('freeform-grid');
  await grid.scrollIntoViewIfNeeded();
  const box = (await grid.boundingBox())!;
  for (const [x, y] of points) {
    await page.mouse.click(box.x + x! / 15 * box.width, box.y + y! / 12 * box.height);
  }
}
async function backToRooms(page: Page, name: string) {
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+/);
  const editor = page.frameLocator('iframe[title="3D room editor"]');
  await editor.getByRole('button', { name: 'Menu', exact: true }).click();
  await editor.getByRole('link', { name: 'Back to My Rooms' }).click();
  await expect(page).toHaveURL('http://localhost:8081/rooms');
  await expect(page.getByTestId('rooms-quota')).toContainText('1 /');
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
}
test('quick room with window opens editor and appears in My Rooms', async ({ page }) => {
  await start(page);
  await page.getByTestId('configurator-name').fill('Quick with window');
  await page.getByTestId('configurator-width').fill('4,2');
  await page.getByTestId('configurator-window').click();
  await expect(page.getByText('Window 2', { exact: true })).toBeVisible();
  const response = page.waitForResponse((r) => r.url().endsWith('/rooms/rect') && r.request().method() === 'POST');
  await page.getByTestId('configurator-save').click();
  expect((await (await response).json()).document).toMatchObject({ originClass: 'C', floorPolygon: [[0, 0], [4.2, 0], [4.2, 3.6], [0, 3.6]], openings: [expect.objectContaining({ type: 'DOOR' }), expect.objectContaining({ type: 'WINDOW' })] });
  await backToRooms(page, 'Quick with window');
});
test('freeform corners close, wall length applies, and save opens editor', async ({ page }) => {
  await start(page);
  await page.getByTestId('configurator-name').fill('Freeform room');
  await page.getByTestId('configurator-mode-freeform').click();
  // AI-13e: Freeform opens with the default rectangle; Clear gives the empty grid.
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await corners(page, [[2, 2], [7, 2], [7, 7], [2, 7], [2, 2]]);
  await expect(page.getByTestId('polygon-error')).toHaveCount(0);
  await corners(page, [[4.5, 2]]);
  await expect(page.getByTestId('wall-length')).toBeVisible();
  await page.getByTestId('wall-length').fill('4.5');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Selected wall 4.50 m', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Door', exact: true }).click();
  await corners(page, [[4, 2]]);
  await expect(page.getByRole('heading', { name: 'Door 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Window', exact: true }).click();
  await corners(page, [[4.5, 7]]);
  await expect(page.getByRole('heading', { name: 'Window 2', exact: true })).toBeVisible();
  const response = page.waitForResponse((r) => r.url().endsWith('/rooms/polygon') && r.request().method() === 'POST');
  await page.getByTestId('configurator-save').click();
  const saved = (await (await response).json()).document;
  expect(saved.floorPolygon).toEqual([[0, 0], [4.5, 0], [5, 5], [0, 5]]);
  expect(saved.openings).toMatchObject([{ type: 'DOOR', wallIndex: 0 }, { type: 'WINDOW', wallIndex: 2 }]);
  await backToRooms(page, 'Freeform room');
});
test('self-intersecting polygon shows offending walls and prevents saving', async ({ page }) => {
  await start(page);
  await page.getByTestId('configurator-mode-freeform').click();
  // AI-13e: Freeform opens with the default rectangle; Clear gives the empty grid.
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await corners(page, [[2, 2], [7, 7], [2, 7], [7, 2], [2, 2]]);
  await expect(page.getByTestId('polygon-error')).toHaveText('Polygon must be closed and non-self-intersecting');
  await expect(page.getByTestId('configurator-save')).toBeDisabled();
  await expect(page.getByTestId('freeform-grid').locator('line[stroke="#b3261e"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByText('Leave without saving your room?', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('freeform-grid').locator('circle')).toHaveCount(4);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/rooms');
});
