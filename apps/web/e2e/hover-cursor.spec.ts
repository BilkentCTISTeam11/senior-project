import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Hover Test',
      email: `hover-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Hover room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Hover design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { designId, headers };
}

// Two things this file does not cover, because neither was observed to reach the canvas here
// through Playwright's synthetic input: the hover-only behaviour (yellow outline, spacing, the
// "move" cursor — react-three-fiber's own raycaster never registered a page.mouse.move() or a
// scripted canvas pointermove) and the orbit-glyph cursor while actively turning the camera
// (three.js's OrbitControls never fired its "start" event for a page.mouse down+move+up drag
// either, a separate native listener from r3f's). Both are exercised live instead (Claude in
// Chrome, see the task report). What follows covers what does not depend on either: selection (a
// real DOM action — addItem selects synchronously, no raycast needed) and the idle cursor, which
// is deliberately the platform default now (not a hint) so there is nothing to synthesize.

test('dimensions show once a product is selected, and the idle cursor is the platform default', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const canvas = page.locator('canvas').first();

  // Idle over the 3D view, nothing hovered and nothing being dragged: the platform default: no
  // hint sits over empty space doing nothing (feedback on an earlier version of this task).
  await expect(canvas).toHaveCSS('cursor', 'auto');

  // Turn on "product dimensions"; a design with nothing selected shows no badge.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Ölçüleri göster' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Ürün boyutları' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('item-measurement')).toHaveCount(0);

  // Adding a product selects it (editor.store's addItem, not a canvas click): the badge appears
  // with its size, and no spacing line (spacing needs a hover, which nothing here provides).
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('İnce Ahşap Sandalye');
  await catalog.locator('button').filter({ hasText: 'İnce Ahşap Sandalye' }).first().click();
  // 60.4: on a phone the add leaves the catalogue at small instead of closing it; close it here.
  if (isMobile) await catalog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await catalog.waitFor({ state: 'detached' });
  // Task 54-D: one dimension line per edge, each with its own label, instead of one badge.
  const badge = page.getByTestId('item-measurement');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('48 cm');
  await expect(page.getByTestId('item-measurement-depth')).toHaveText('52 cm');
  await expect(page.getByTestId('item-measurement-height')).toHaveText('84 cm');
  await expect(page.getByTestId('item-spacing')).toHaveCount(0);

  // Removing the selected item (a real DOM button, the toolbar's delete) takes the badge with it —
  // the badge cannot outlive the selection it is drawn for.
  await page.getByRole('button', { name: 'Kaldır' }).click();
  await expect(page.getByTestId('item-measurement')).toHaveCount(0);
});
