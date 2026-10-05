import { expect, test } from '@playwright/test';

test('product → saved design places once and survives save/reload', async ({ page }) => {
  const response = await page.request.post('/api/v1/auth/register', { data: {
    name: 'Placement QA', email: `place-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`, password: 'password123', privacyConsent: true,
  } });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = await response.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/from-template', { headers, data: { templateKey: 'bedroom-small', name: 'Saved bedroom' } });
  expect(roomResponse.ok()).toBeTruthy();
  const room = await roomResponse.json() as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', { headers, data: { roomId: room.id, name: 'Placement design' } });
  expect(designResponse.ok()).toBeTruthy();
  const design = await designResponse.json() as { id: string };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  await page.goto('/p/ince-ahsap-sandalye');
  await page.getByRole('button', { name: 'Odama yerleştir', exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole('status')).toContainText('İnce Ahşap Sandalye');
  await page.getByRole('link', { name: 'Buraya yerleştir', exact: true }).click();
  await expect(page).toHaveURL(`/editor/${design.id}`);
  await expect(page.getByTestId('running-total')).toContainText('9.800');
  const saved = page.waitForResponse((r) => r.url().endsWith(`/designs/${design.id}`) && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  expect((await saved).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('running-total')).toContainText('9.800');
  const stored = await page.request.get(`/api/v1/designs/${design.id}`, { headers });
  expect((await stored.json() as { itemCount: number }).itemCount).toBe(1);
});
