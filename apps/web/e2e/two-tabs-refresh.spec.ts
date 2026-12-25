import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test';

/**
 * GENEL-22 (ClickUp z8tj1j2xb0): two tabs of one browser whose access token runs out at the same moment, against the real API. A token with a
 * broken signature stands for one that ran out: the API refuses it in the same way.
 */
const PASSWORD = 'password123';
const NAME = 'E2E Sekme';
/** Milliseconds between the two tabs. The second refresh is lost when it leaves before the first answer has brought the new cookie. */
const GAPS = [0, 10, 20, 40, 60, 80, 40, 60];
/** How long the answer to a refresh takes back, as on a phone line; on the local machine the window would be a few milliseconds. */
const WAY_BACK = 120;

async function register(request: APIRequestContext, name: string) {
  const email = `e2e-sekme-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}@test.local`;
  const res = await request.post('/api/v1/auth/register', {
    data: { name, email, password: PASSWORD, privacyConsent: true },
  });
  expect(res.status()).toBe(201);
  return { email, accessToken: ((await res.json()) as { accessToken: string }).accessToken };
}

/** A new customer, signed in in this browser: the cookie comes with the answer, the access token goes where the app keeps it. */
async function newCustomer(context: BrowserContext, page: Page): Promise<string> {
  const { email, accessToken } = await register(context.request, NAME);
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

for (const next of ['nobody', 'somebody else'] as const)
  test(`signed out elsewhere, then ${next} is signed in: this tab stays signed out and forgets the person`, async ({
    context,
    page,
    playwright,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const theirs = await playwright.request.newContext({ baseURL }); // its own cookies
    const second = await register(theirs, 'E2E Sonraki');
    await theirs.dispose();
    const first = await newCustomer(context, page);
    const other = await context.newPage();
    for (const tab of [page, other]) {
      await tab.goto('/profile');
      await expect(profileOf(tab, first)).toBeVisible();
    }
    await expect(other.getByText(NAME).filter({ visible: true }).first()).toBeVisible();

    // The first person's token runs out in the other tab (the API itself accepts it for minutes).
    const old = await page.evaluate(
      () => JSON.parse(localStorage.getItem('keyif.auth')!).state.accessToken as string,
    );
    if (next === 'nobody') await page.route('**/api/v1/auth/logout', (route) => route.abort()); // the cookie stays good
    await page.getByRole('button', { name: 'Çıkış yap' }).click();
    await expect(page.getByRole('link', { name: 'Giriş yap' }).first()).toBeVisible();
    if (next === 'somebody else') {
      await page.goto('/login');
      await page.getByLabel('E-posta').fill(second.email);
      await page.getByLabel('Şifre', { exact: true }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Giriş yap' }).click();
      await page.waitForURL((url) => url.pathname === '/');
    }
    const sent: string[] = [];
    other.on('request', (request) =>
      sent.push(`${new URL(request.url()).pathname} ${request.headers().authorization ?? '-'}`),
    );
    const refused = other.waitForResponse(
      (res) => res.url().endsWith('/inquiries/unread-count') && res.status() === 401,
    );
    await other.route('**/api/v1/**', (route) =>
      route.request().headers().authorization === `Bearer ${old}`
        ? route.fulfill({ status: 401, json: { statusCode: 401, code: 'TOKEN_INVALID' } })
        : route.continue(),
    );
    await refused; // the layout asks every 15 seconds
    await other.waitForTimeout(3_000); // React Query asks once more after about a second

    await expect(
      other.getByRole('link', { name: 'Giriş yap' }).filter({ visible: true }).first(),
    ).toBeVisible();
    for (const text of [first, NAME, second.email])
      await expect(other.getByText(text)).toHaveCount(0);
    await other.getByRole('link', { name: 'Odalarım' }).filter({ visible: true }).first().click();
    await expect(signInGate(other)).toBeVisible();
    expect(sent.filter((line) => line.includes('Bearer') && !line.endsWith(old))).toEqual([]);
    expect(sent.filter((line) => line.includes('/auth/refresh'))).toEqual([]);

    await other.goto('/profile');
    if (next === 'somebody else') await expect(profileOf(other, second.email)).toBeVisible();
    else
      await expect(
        other.getByRole('link', { name: 'Giriş yap' }).filter({ visible: true }).first(),
      ).toBeVisible();
    await expect(other.getByText(first)).toHaveCount(0);
  });

test('signed out elsewhere while a product page is loading: the product still shows', async ({
  context,
  page,
}) => {
  const email = await newCustomer(context, page);
  const list = await context.request.get('/api/v1/products?pageSize=1');
  const [product] = ((await list.json()) as { items: { slug: string; name: string }[] }).items;
  await page.goto('/profile');
  await expect(profileOf(page, email)).toBeVisible();

  const other = await context.newPage();
  let signedOut = () => undefined as void;
  const until = new Promise<void>((resolve) => (signedOut = resolve));
  await other.route('**/api/v1/inquiries/unread-count', async (route) => {
    await until;
    await route.fulfill({ status: 401, json: { statusCode: 401, code: 'TOKEN_INVALID' } });
  });
  let asked = 0;
  // The first answer is still on its way when the session ends; only a second request can bring the product.
  await other.route(`**/api/v1/products/${product!.slug}`, (route) =>
    asked++ ? route.continue() : undefined,
  );
  await other.goto(`/p/${product!.slug}`);
  await expect.poll(() => asked).toBe(1);

  await page.getByRole('button', { name: 'Çıkış yap' }).click();
  await expect(page.getByRole('link', { name: 'Giriş yap' }).first()).toBeVisible();
  signedOut();
  await expect(other.getByRole('heading', { name: product!.name, level: 1 })).toBeVisible();
  expect(asked).toBe(2);
});
