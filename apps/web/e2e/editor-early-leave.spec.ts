import { expect, test } from '@playwright/test';

/**
 * ClickUp z8tj1j0w3r: leaving the editor before the 3D canvas has mounted must not raise an uncaught
 * "Cannot read properties of null (reading 'addEventListener')" (R3F `onCreated` -> `events.connect(null)` after unmount).
 * The race is timing dependent, so the page is opened and left several times with different delays; the unit test in
 * `src/editor/three/handlePriority.test.ts` pins the guard itself.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('opening the editor and leaving at once raises no uncaught page error', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Early leave', email: `early-leave-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Early leave room', ceilingHeight: 2.7, width: 4, depth: 3.5, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Early leave design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };

  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );

  for (const delay of [0, 30, 80, 150, 300, 600]) {
    await page.goto(`/editor/${designId}`, { waitUntil: 'commit' });
    await page.waitForTimeout(delay);
    await page.goto('/', { waitUntil: 'commit' });
    await page.waitForTimeout(400);
  }
  expect(errors.filter((message) => /addEventListener/.test(message))).toEqual([]);

  // The editor still opens normally afterwards.
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
});
