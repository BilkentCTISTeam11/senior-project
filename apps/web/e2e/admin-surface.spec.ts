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
/** Stage 2 of the rollout (4.3): the same map with `default=consumer`. Start the server with that and set E2E_SURFACE_DEFAULT=consumer. */
const consumerDefault = process.env.E2E_SURFACE_DEFAULT === 'consumer';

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
  await page.getByTestId('mfa-code-step').getByRole('button', { name: 'Doğrula', exact: true }).click();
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
  await page.getByTestId('mfa-code-step').getByRole('button', { name: 'Doğrula', exact: true }).click();
  await expect(page.getByText('E-posta veya şifre yanlış.')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

/** A ticket as the API makes it: the page reads its lifetime from it (`exp - iat`). */
const ticketFor = (seconds: number) => `${part({ alg: 'HS256' })}.${part({ typ: 'mfa', iat: 1000, exp: 1000 + seconds })}.e2e`;

test('admin.localhost: an accepted invite goes on to the code set-up, the recovery codes and the console (GENEL-01)', async ({ page }) => {
  let accepts = 0;
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    if (path === '/auth/admin-invites/inv') return route.fulfill({ json: { email: 'new@e2e.local', name: 'Ada Admin', role: 'MODERATOR' } });
    if (path === '/auth/admin-invites/accept') {
      accepts++;
      return route.fulfill({ status: 401, json: { statusCode: 401, code: 'MFA_ENROLL_REQUIRED', message: 'x', details: { ticket: ticketFor(300) } } });
    }
    if (path === '/auth/mfa/enroll/start')
      return route.fulfill({ json: { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Renoda:new?secret=JBSWY3DPEHPK3PXP&issuer=Renoda' } });
    if (path === '/auth/mfa/enroll/confirm')
      return route.fulfill({ json: { accessToken: tokenFor('ADMIN'), refreshToken: 'r', expiresIn: 900, recoveryCodes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'] } });
    if (path === '/users/me') return route.fulfill({ json: { id: 'u-e2e', name: 'Ada Admin', email: 'new@e2e.local', role: 'ADMIN', locale: 'tr' } });
    if (path === '/admin/me') return route.fulfill({ json: { id: 'u-e2e', name: 'Ada Admin', role: 'MODERATOR', areas: ALL_AREAS, readOnly: false } });
    return route.fulfill({ status: 404, json: { statusCode: 404, code: 'NOT_FOUND', message: 'Not mocked.' } });
  });

  await page.goto(hostUrl('admin.localhost', '/admin-invite?token=inv'));
  await page.getByLabel('Yeni şifre', { exact: true }).fill('password-1');
  await page.getByLabel('Yeni şifre (tekrar)').fill('password-1');
  await page.getByRole('button', { name: 'Hesabı oluştur' }).click();
  await expect(page.getByTestId('mfa-setup-qr')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.locator('input[autocomplete="one-time-code"]').fill('123456');
  await page.getByRole('button', { name: 'Kodu doğrula ve kurulumu bitir' }).click();
  await expect(page.getByText('AAAAA-BBBBB')).toBeVisible();
  await page.getByRole('button', { name: 'Kodları kaydettim, devam et' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  expect(accepts).toBe(1);
});

test('admin.localhost: the code step says when its time is up and leads back to the sign-in (GENEL-01)', async ({ page }) => {
  await page.clock.install();
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ status: 401, json: { statusCode: 401, code: 'MFA_REQUIRED', message: 'x', details: { ticket: ticketFor(300) } } }),
  );
  await page.goto(hostUrl('admin.localhost', '/login'));
  const signIn = async () => {
    await page.getByLabel('E-posta').fill('admin@e2e.local');
    await page.getByLabel('Şifre').fill('password-1');
    await page.getByRole('button', { name: 'Giriş yap', exact: true }).click();
    await expect(page.getByTestId('mfa-code-step')).toBeVisible();
  };
  await signIn();
  await page.getByRole('button', { name: 'Farklı hesapla giriş yap' }).click();
  await expect(page.getByLabel('E-posta')).toHaveValue('');
  await signIn();
  await page.clock.runFor(301_000);
  await expect(page.getByRole('status').filter({ hasText: 'süresi doldu' })).toBeVisible();
  await expect(page.locator('input[autocomplete="one-time-code"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Baştan giriş yap' }).click();
  await expect(page.getByLabel('E-posta')).toHaveValue('admin@e2e.local');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('admin.localhost: an expired Access session (API redirected to the Access login) reloads the page once, never again', async ({ page }) => {
  let apiCalls = 0;
  await page.route('**/api/v1/**', (route) => {
    apiCalls++;
    // Mixed on purpose: one call still answers (a cached edge, a call that raced the expiry), the rest are redirected.
    if (new URL(route.request().url()).pathname === '/api/v1/users/me')
      return route.fulfill({ json: { id: 'u-e2e', name: 'Ada Admin', email: 'admin@e2e.local', role: 'ADMIN', locale: 'tr' } });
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

test('localhost (not in the map as admin), `default=all`: today\'s sign-in page with its register link, and /admin still exists', async ({ page }) => {
  test.skip(consumerDefault, 'this run has default=consumer');
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 401, json: { statusCode: 401, code: 'TOKEN_INVALID', message: 'x' } }));
  await page.goto(hostUrl('localhost', '/login'));
  await expect(page.getByRole('link', { name: 'Hesap oluştur' })).toBeVisible();
  await page.goto(hostUrl('localhost', '/admin'));
  await expect(page).toHaveURL(/\/login$/);
});

test('localhost with `default=consumer`: /admin is not found there, the admin host still serves it', async ({ page }) => {
  test.skip(!consumerDefault, 'needs a server with default=consumer and E2E_SURFACE_DEFAULT=consumer');
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 401, json: { statusCode: 401, code: 'TOKEN_INVALID', message: 'x' } }));
  await page.goto(hostUrl('localhost', '/admin'));
  await expect(page.getByText('404').first()).toBeVisible();
  await expect(page).toHaveURL(/localhost:\d+\/admin$/);
  await page.goto(hostUrl('admin.localhost', '/admin'));
  await expect(page).toHaveURL(/admin\.localhost.*\/login$/);
  await expect(page.getByTestId('admin-login')).toBeVisible();
});
