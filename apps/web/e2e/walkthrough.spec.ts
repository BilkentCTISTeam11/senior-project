import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Walkthrough Test', email: `e2e-walk-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Walk room', width: 4, depth: 3.5, ceilingHeight: 2.7, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Walk design' } });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  return designId;
}

test('walkthrough controls mirror keyboard input and reset safely', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  await page.getByRole('button', { name: 'Odada gez' }).click();

  const joystick = page.getByRole('group', { name: 'Hareket joystick\'i' });
  const left = page.getByRole('button', { name: 'Sola dön' });
  const right = page.getByRole('button', { name: 'Sağa dön' });
  const run = page.getByRole('button', { name: 'Koş' });
  await expect(joystick).toBeVisible();
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await expect(run).toBeVisible();

  await page.keyboard.down('q');
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('q');
  await expect(left).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('e');
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('e');
  await expect(right).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('Shift');
  await expect(run).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Shift');
  await expect(run).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('w');
  await expect(joystick).toHaveAttribute('data-dir', 'forward');
  await page.keyboard.up('w');
  await expect(joystick).toHaveAttribute('data-dir', 'idle');

  const box = await joystick.boundingBox();
  expect(box).not.toBeNull();
  await joystick.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: box!.x + box!.width / 2, clientY: box!.y + box!.height / 2 });
  await joystick.dispatchEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: box!.x + box!.width / 2, clientY: box!.y + 8 });
  await expect(joystick).toHaveAttribute('data-dir', 'forward');
  await joystick.dispatchEvent('pointerup', { pointerId: 7, pointerType: 'touch' });
  await expect(joystick).toHaveAttribute('data-dir', 'idle');

  await page.getByRole('button', { name: 'Turdan çık' }).click();
  await expect(page.getByRole('button', { name: 'Odada gez' })).toBeVisible();
});
