import { expect, test } from '@playwright/test';

/**
 * ClickUp z8tj1j0285 — admin profile settings: reached from the avatar and from Ayarlar, the interface language
 * switches the whole console at once, is saved on the account and survives a reload, at phone and desktop width.
 * The API is mocked here (no database is written); the real `PATCH /users/me` is covered by the API's own tests.
 */
const token = (() => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${part({ alg: 'none' })}.${part({ sub: 'admin-e2e', email: 'admin@e2e.local', role: 'ADMIN', exp })}.e2e`;
})();
const ALL_AREAS = ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'];

test('admin opens profile settings from the avatar and from Ayarlar, and the language choice sticks', async ({ page }) => {
  const account = { id: 'admin-e2e', name: 'Ada Admin', email: 'admin@e2e.local', role: 'ADMIN', locale: 'tr' };
  const saved: unknown[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/users/me') {
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON() as { locale?: string };
        saved.push(body);
        if (body.locale) account.locale = body.locale;
      }
      return route.fulfill({ json: account });
    }
    if (path === '/admin/me') {
      return route.fulfill({ json: { id: account.id, name: account.name, role: 'SUPER_ADMIN', areas: ALL_AREAS, readOnly: false } });
    }
    // Every other screen's data: a plain refusal, which those screens show as their error state.
    return route.fulfill({ status: 404, json: { statusCode: 404, code: 'NOT_FOUND', message: 'Not mocked.' } });
  });
  // The session only; the language key is left alone so the reload below proves the choice persisted.
  await page.addInitScript((accessToken) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken }, version: 0 }));
  }, token);

  // 1) From the avatar in the top bar.
  await page.goto('/admin/account/password');
  await page.locator('header').first().getByRole('link', { name: 'Profil ayarları' }).click();
  await expect(page).toHaveURL('/admin/account');
  await expect(page.getByRole('heading', { level: 1, name: 'Profil ayarları' })).toBeVisible();
  await expect(page.getByText('admin@e2e.local')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Türkçe' })).toBeChecked();

  // 2) English: the page and the console chrome change at once, and the account is updated.
  await page.getByText('English', { exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Profile settings' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'English' })).toBeChecked();
  await expect(page.getByText('Language preference saved.')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Admin sections' })).toBeVisible();
  expect(saved).toEqual([{ locale: 'en' }]);

  // Fits the viewport (the phone project is 412 px wide): no sideways page scroll, both choices on screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByText('Türkçe', { exact: true })).toBeInViewport();
  await expect(page.getByText('English', { exact: true })).toBeInViewport();

  // 3) Survives a reload.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Profile settings' })).toBeVisible();

  // 4) From the Settings section.
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL('/admin/settings');
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Profile settings' }).click();
  await expect(page).toHaveURL('/admin/account');

  // 5) And back to Turkish.
  await page.getByText('Türkçe', { exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Profil ayarları' })).toBeVisible();
  expect(saved).toEqual([{ locale: 'en' }, { locale: 'tr' }]);
});
