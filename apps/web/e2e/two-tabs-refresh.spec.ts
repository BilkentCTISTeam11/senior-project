import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

/**
 * GENEL-22 (ClickUp z8tj1j2xb0): two tabs of one browser whose access token runs out at the same moment, against the real API. A token with a
 * broken signature stands for one that ran out: the API refuses it in the same way.
 */
const PASSWORD = 'password123';
/** Milliseconds between the two tabs. The second refresh is lost when it leaves before the first answer has brought the new cookie. */
const GAPS = [0, 10, 20, 40, 60, 80, 40, 60];
/** How long the answer to a refresh takes back, as on a phone line; on the local machine the window would be a few milliseconds. */
const WAY_BACK = 120;

/** A new customer, signed in in this browser: the cookie comes with the answer, the access token goes where the app keeps it. */
async function newCustomer(context: BrowserContext, page: Page): Promise<string> {
  const email = `e2e-sekme-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}@test.local`;
  const res = await context.request.post('/api/v1/auth/register', {
    data: { name: 'E2E Sekme', email, password: PASSWORD, privacyConsent: true },
  });
  expect(res.status()).toBe(201);
  const { accessToken } = (await res.json()) as { accessToken: string };
  if (!page.url().startsWith('http')) await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.locale', 'tr');
    localStorage.setItem(
      'keyif.auth',
      JSON.stringify({ state: { accessToken: token }, version: 0 }),
    );
  }, accessToken);
  return email;
}

const profileOf = (tab: Page, email: string) =>
  tab.getByText(email).filter({ visible: true }).first();
const signInGate = (tab: Page) => tab.getByRole('heading', { name: 'Devam etmek için giriş yap' });

/**
 * Sends a refresh with the cookie the browser has now, and gives the browser the answer, its new cookie included, only after the way back.
 * Not `route.fetch()`: that puts the new cookie into the browser at once.
 */
async function slowRefresh(route: Route) {
  const request = route.request();
  const cookies = await request.frame().page().context().cookies(request.url());
  const res = await fetch(request.url(), {
    method: 'POST',
    headers: {
      ...request.headers(),
      cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
    },
    body: request.postData(),
  });
  const body = await res.text();
  await new Promise((resolve) => setTimeout(resolve, WAY_BACK));
  const cookie = res.headers.get('set-cookie');
  await route.fulfill({
    status: res.status,
    contentType: 'application/json',
    headers: cookie ? { 'set-cookie': cookie } : {},
    body,
  });
}

/** A tab whose requests (all but the refresh) wait until `go`. */
async function heldTab(page: Page) {
  let open = () => {};
  let gate = Promise.resolve();
  let asked = () => {};
  await page.route('**/api/v1/**', async (route) => {
    if (route.request().url().endsWith('/auth/refresh')) return slowRefresh(route);
    if (route.request().headers().authorization) asked();
    await gate;
    await route.continue().catch(() => undefined); // the page may have moved on
  });
  return {
    /** Opens the profile and waits until the tab wants something as the person. */
    load: async () => {
      gate = new Promise((resolve) => (open = resolve));
      const wants = new Promise<void>((resolve) => (asked = resolve));
      await page.goto('/profile');
      await wants;
    },
    /** Sends the requests. True once the person's data is there, false when the page asks to sign in instead. */
    go: () => {
      const answered = page
        .waitForResponse((res) => res.url().endsWith('/users/me') && res.ok())
        .then(() => true);
      const gone = page
        .getByRole('link', { name: 'Giriş yap' })
        .first()
        .waitFor()
        .then(() => false);
      open();
      return Promise.any([answered, gone]);
    },
  };
}

test('two tabs whose token runs out together stay signed in', async ({ context, page }) => {
  test.setTimeout(120_000);
  const one = await heldTab(page);
  const two = await heldTab(await context.newPage());
  let refreshes = 0;
  context.on('request', (request) => {
    if (request.url().endsWith('/auth/refresh')) refreshes++;
  });

  let email = '';
  const lost: string[] = [];
  for (const [round, gap] of GAPS.entries()) {
    email ||= await newCustomer(context, page);
    await page.evaluate(() => {
      const item = localStorage.getItem('keyif.auth')!;
      localStorage.setItem('keyif.auth', item.replace(/\.[^."]*"/, '.ranout"'));
    });
    await Promise.all([one.load(), two.load()]);
    const first = one.go();
    await page.waitForTimeout(gap);
    const kept = await Promise.all([first, two.go()]);
    if (kept.includes(false)) {
      lost.push(`round ${round + 1}, ${gap} ms`);
      email = '';
    }
  }
  expect(lost, `signed out in ${lost.length} of ${GAPS.length} rounds`).toEqual([]);
  expect(refreshes).toBe(GAPS.length);
});

test('signed out in one tab: the other one does not bring the person back', async ({
  context,
  page,
}) => {
  const email = await newCustomer(context, page);
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto('/profile');
    await expect(profileOf(tab, email)).toBeVisible();
  }
  // The sign-out does not reach the server, so the cookie is still good.
  await page.route('**/api/v1/auth/logout', (route) => route.abort());
  await page.getByRole('button', { name: 'Çıkış yap' }).click();
  await expect(page.getByRole('link', { name: 'Giriş yap' }).first()).toBeVisible();

  // The other tab still has its token. Now that one runs out, too.
  let token: string | undefined;
  await other.route('**/api/v1/**', (route) => {
    const sent = route.request().headers().authorization;
    token ??= sent;
    return sent && sent === token
      ? route.fulfill({ status: 401, json: { statusCode: 401, code: 'TOKEN_INVALID' } })
      : route.continue();
  });
  await other.getByRole('link', { name: 'Odalarım' }).filter({ visible: true }).first().click();
  await expect(signInGate(other)).toBeVisible();
  await other.reload();
  await expect(signInGate(other)).toBeVisible();
});
