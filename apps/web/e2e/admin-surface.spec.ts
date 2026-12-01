import { expect, test } from '@playwright/test';

/**
 * Phase P6 of docs/architecture/subdomains-partner-admin.md: the admin host's own sign-in page.
 *
 * Needs a web server built with an admin host in the surface map, so it is skipped in the normal run. Locally:
 *   VITE_SURFACE_HOSTS='admin=admin.localhost;default=all' pnpm exec vite --port 5291 --strictPort
 *   E2E_BASE_URL=http://localhost:5291 E2E_ADMIN_SURFACE=1 pnpm exec playwright test admin-surface
 * (Chromium resolves every `*.localhost` name to this machine.) The API is mocked: no database is touched. That the API
 * itself refuses an admin password on a non-admin host is P3a's rule and is tested in the API, not here.
 */
test.skip(!process.env.E2E_ADMIN_SURFACE, 'needs a server with VITE_SURFACE_HOSTS listing admin.localhost (see the header)');

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenFor = (role: string) =>
  `${part({ alg: 'none' })}.${part({ sub: 'u-e2e', email: 'admin@e2e.local', role, exp: Math.floor(Date.now() / 1000) + 3600 })}.e2e`;
const ALL_AREAS = ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'];

function hostUrl(host: string, path: string): string {
  const base = new URL(process.env.E2E_BASE_URL ?? 'http://localhost:5173');
  base.hostname = host;
  return new URL(path, base).toString();
}

test('admin.localhost: `/` goes to the console, a guest gets the admin sign-in page, the code step signs in', async ({ page }) => {
  const role = { current: 'ADMIN' };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    if (path === '/auth/login')
      return route.fulfill({ status: 401, json: { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: 'T1' } } });
    if (path === '/auth/mfa/verify') return route.fulfill({ json: { accessToken: tokenFor(role.current), refreshToken: 'r', expiresIn: 900 } });
    if (path === '/auth/logout') return route.fulfill({ status: 204 });
    if (path === '/users/me') return route.fulfill({ json: { id: 'u-e2e', name: 'Ada Admin', email: 'admin@e2e.local', role: role.current, locale: 'tr' } });
    if (path === '/admin/me') return route.fulfill({ json: { id: 'u-e2e', name: 'Ada Admin', role: 'SUPER_ADMIN', areas: ALL_AREAS, readOnly: false } });
    return route.fulfill({ status: 404, json: { statusCode: 404, code: 'NOT_FOUND', message: 'Not mocked.' } });
  });

  await page.goto(hostUrl('admin.localhost', '/'));
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Yönetim paneline giriş' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Hesap oluştur' })).toHaveCount(0);

  await page.getByLabel('E-posta').fill('admin@e2e.local');
  await page.getByLabel('Şifre').fill('password-1');
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(page.getByTestId('mfa-code-step')).toBeVisible();
  await page.locator('input[autocomplete="one-time-code"]').fill('123456');
  await page.getByTestId('mfa-code-step').getByRole('button', { name: /doğrula|devam|giriş/i }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('navigation', { name: /Admin|Yönetim/i })).toBeVisible();

  // Sign-out on the admin host leads back to its own sign-in page.
  await page.locator('header').getByRole('button', { name: 'Çıkış yap' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // A vendor account with the right password and code is answered like a wrong password.
  role.current = 'VENDOR_USER';
  await page.getByLabel('E-posta').fill('vendor@e2e.local');
  await page.getByLabel('Şifre').fill('password-1');
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.locator('input[autocomplete="one-time-code"]').fill('123456');
  await page.getByTestId('mfa-code-step').getByRole('button', { name: /doğrula|devam|giriş/i }).click();
  await expect(page.getByText('E-posta veya şifre yanlış.')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test('admin.localhost: an expired Access session (API redirected to the Access login) reloads the page once, never again', async ({ page }) => {
  let apiCalls = 0;
  await page.route('**/api/v1/**', (route) => {
    apiCalls++;
    // What Cloudflare Access answers when its session is over: a redirect to its login page on another origin.
    return route.fulfill({ status: 302, headers: { location: 'https://renoda.cloudflareaccess.com/cdn-cgi/access/login/admin.localhost' } });
  });
  await page.addInitScript((accessToken) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken }, version: 0 }));
  }, tokenFor('ADMIN'));
  let loads = 0;
  page.on('load', () => loads++);

  await page.goto(hostUrl('admin.localhost', '/admin'));
  await expect.poll(() => loads, { timeout: 10_000 }).toBe(2);
  // Give a would-be loop time to show itself.
  await page.waitForTimeout(2_000);
  expect(loads).toBe(2);
  expect(apiCalls).toBeGreaterThan(0);
  await expect(page).toHaveURL(/admin\.localhost.*\/admin$/);
});

test('localhost (not in the map as admin): today\'s sign-in page with its register link, and /admin still exists', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 401, json: { statusCode: 401, code: 'TOKEN_INVALID', message: 'x' } }));
  await page.goto(hostUrl('localhost', '/login'));
  await expect(page.getByRole('link', { name: 'Hesap oluştur' })).toBeVisible();
  await page.goto(hostUrl('localhost', '/admin'));
  await expect(page).toHaveURL(/\/login$/);
});
