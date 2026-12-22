import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { loginWithRetry, skipOrFail, tokenOrThrow } from './modularAuth';
import { seedAdminPassword } from './seedAccounts';

/**
 * MOD-3a §2.4: the standalone modular sofa configurator (`/configure/:systemSlug`), end to end in the browser. Needs the
 * fixture of `e2e/fixtures/modular-bagley.sql` (the `e2e-bagley-config` vendor, its Dove and Linen products and an end
 * user; idempotent, `-v purge_only=1` cleans up) and an API started with MODULAR_ENABLED=true. The ACTIVE system is built
 * through the admin API in `beforeAll` (Dove fully mapped, Linen mapped for three of the four modules).
 *
 * `E2E_MODULAR_OFF=1` is the second run: the API is started without MODULAR_ENABLED and only the "not available" page is
 * checked. Assertions use roles, texts and test ids, never WebGL pixels.
 */
const FLAG_OFF = process.env.E2E_MODULAR_OFF === '1';
const SLUG = 'e2e-bagley-config';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@keyif.local';
const USER_EMAIL = 'e2e-bagley-user@test.local';
/** The fixed password the fixture gives its end user. */
const USER_PASSWORD = 'e2e-analyst-password-1';

/** Fixture prices (TRY): the total is their sum. */
const PRICE = { armlessDove: 49450, armlessLinen: 22000, cornerDove: 39000, rafDove: 49000, rafLinen: 30000 };

test.describe.configure({ mode: 'serial' });

const tokenOf = (request: APIRequestContext, email: string, password: string) => tokenOrThrow(request, email, password);

const moduleDef = (key: string, moduleType: string, w: number, d: number, labelTr: string) => {
  const half = { w: w / 2, d: d / 2 };
  const left = { key: 'l', x: -half.w, z: -half.d, side: 'LEFT', profile: 'seat' };
  const right = { key: 'r', x: half.w, z: -half.d, side: 'RIGHT', profile: 'seat' };
  const connectors =
    moduleType === 'ARM_LEFT' ? [right] : moduleType === 'ARM_RIGHT' ? [left] : moduleType === 'CORNER' ? [left, { key: 'f', x: half.w, z: half.d, side: 'FRONT', profile: 'seat', mates: 'LEFT' }] : [left, right];
  return { key, moduleType, labelTr, labelEn: labelTr, footprint: { w, d }, connectors };
};
const PAYLOAD = {
  payloadVersion: 1,
  modules: [
    moduleDef('laf-loveseat', 'ARM_LEFT', 1.388, 0.991, 'Sol kollu loveseat'),
    moduleDef('armless-chair', 'ARMLESS', 0.674, 1.02, 'Kolsuz koltuk'),
    moduleDef('raf-loveseat', 'ARM_RIGHT', 1.388, 0.991, 'Sağ kollu loveseat'),
    moduleDef('corner', 'CORNER', 1.084, 1.146, 'Köşe'),
  ],
  finishes: [
    { key: 'dove', labelTr: 'Dove', labelEn: 'Dove', colourHex: '#d9d4cc' },
    { key: 'linen', labelTr: 'Keten', labelEn: 'Linen', colourHex: '#c9b99a' },
  ],
  presets: [
    { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
    { key: 'l-right', labelTr: 'L sağ', shape: 'L_RIGHT', chain: ['armless-chair', 'corner', 'raf-loveseat'] },
  ],
  rules: { maxModules: 8, openEnd: 'WARN' },
};
/** module|finish -> the product name (without the "E2E " prefix) of the fixture. */
const MAPPING: [string, string, string][] = [
  ['laf-loveseat', 'dove', 'Cfg Left-Facing Loveseat, Dove'],
  ['armless-chair', 'dove', 'Cfg Armless Chair, Dove'],
  ['raf-loveseat', 'dove', 'Cfg Right-Facing Loveseat, Dove'],
  ['corner', 'dove', 'Cfg Corner, Dove'],
  ['laf-loveseat', 'linen', 'Cfg Left-Facing Loveseat, Linen'],
  ['armless-chair', 'linen', 'Cfg Armless Chair, Linen'],
  ['raf-loveseat', 'linen', 'Cfg Right-Facing Loveseat, Linen'],
];

/** The ACTIVE system, built through the admin API once (a rerun finds it and keeps it; the fixture removes it). */
async function ensureSystem(request: APIRequestContext) {
  const existing = await request.get(`/api/v1/modular-systems/${SLUG}`);
  if (existing.ok()) return;
  const headers = { authorization: `Bearer ${await tokenOf(request, ADMIN_EMAIL, seedAdminPassword())}` };
  const vendors = (await (await request.get('/api/v1/admin/vendors?q=E2E%20Bagley%20config', { headers })).json()) as { items: { id: string; slug: string }[] };
  const vendorId = vendors.items.find((v) => v.slug === 'e2e-bagley-config')!.id;
  type Node = { id: string; slug: string; children: Node[] };
  const find = (nodes: Node[]): string => {
    for (const n of nodes) {
      const hit = n.slug === 'moduler-kanepe' ? n.id : find(n.children);
      if (hit) return hit;
    }
    return '';
  };
  const categoryId = find((await (await request.get('/api/v1/categories?sparse=1')).json()) as Node[]);
  expect(categoryId).not.toBe('');
  const created = await request.post('/api/v1/admin/modular-systems', { headers, data: { vendorId, name: 'E2E Bagley kanepe', slug: SLUG, categoryId } });
  expect(created.status()).toBe(201);
  const system = (await created.json()) as { id: string; contentVersion: number };
  expect((await request.post(`/api/v1/admin/modular-systems/${system.id}/revisions`, { headers, data: { baseRev: null, payload: PAYLOAD } })).status()).toBe(201);
  const candidates = (await (await request.get(`/api/v1/admin/modular-systems/${system.id}/candidates?q=Cfg`, { headers })).json()) as { items: { id: string; name: string }[] };
  const set = MAPPING.map(([moduleKey, finishKey, name]) => {
    const product = candidates.items.find((c) => c.name === `E2E ${name}`);
    expect(product, name).toBeTruthy();
    return { moduleKey, finishKey, productId: product!.id, variantId: null };
  });
  const detail = (await (await request.get(`/api/v1/admin/modular-systems/${system.id}`, { headers })).json()) as { contentVersion: number };
  const mapped = await request.put(`/api/v1/admin/modular-systems/${system.id}/mapping`, { headers, data: { contentVersion: detail.contentVersion, set, remove: [] } });
  expect(mapped.status()).toBe(200);
  const after = (await mapped.json()) as { contentVersion: number };
  const active = await request.patch(`/api/v1/admin/modular-systems/${system.id}`, { headers, data: { contentVersion: after.contentVersion, status: 'ACTIVE' } });
  expect(active.status()).toBe(200);
}

async function signIn(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: value }, version: 0 })), token);
}
const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const digits = (text: string | null) => (text ?? '').replace(/[^\d]/g, '');

test.beforeAll(async ({ request }) => {
  // A throttled login is retried for up to 90 s (modularAuth.ts), longer than the default hook timeout.
  test.setTimeout(150_000);
  const user = await loginWithRetry(request, USER_EMAIL, USER_PASSWORD);
  if (!user.ok) return skipOrFail('modular fixture missing: run apps/web/e2e/fixtures/modular-bagley.sql on the e2e database');
  if (!FLAG_OFF) await ensureSystem(request);
});

test.describe('flag off', () => {
  test.skip(!FLAG_OFF, 'needs an API started without MODULAR_ENABLED (E2E_MODULAR_OFF=1)');
  test('the configurator route shows the "not available" page', async ({ page }) => {
    await page.goto(`/configure/${SLUG}`);
    // The API must really be flag-off: a flag-on API would serve the configurator, and this test must then fail, not pass by chance.
    await expect(page.getByTestId('modular-configurator'), 'the API is flag-on: start it without MODULAR_ENABLED').toHaveCount(0);
    await expect(page.getByTestId('configurator-unavailable')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bu sistem şu anda sunulmuyor' })).toBeVisible();
    await expect(page.getByTestId('modular-configurator')).toHaveCount(0);
    expect(await noHorizontalScroll(page)).toBe(true);
  });
});

test.describe('flag on', () => {
  test.skip(FLAG_OFF, 'the flag-off run checks only the "not available" page');
  // The free plan allows one room, and the two projects share the user: each run removes its room and design again.
  const created: { designId?: string; roomId?: string } = {};
  test.afterEach(async ({ request }) => {
    const headers = { authorization: `Bearer ${await tokenOf(request, USER_EMAIL, USER_PASSWORD)}` };
    if (created.designId) await request.delete(`/api/v1/designs/${created.designId}`, { headers });
    if (created.roomId) await request.delete(`/api/v1/rooms/${created.roomId}`, { headers });
    created.designId = undefined;
    created.roomId = undefined;
  });

  test('picks L sağ, adds an armless module, goes Linen (partial), overrides one module, checks price and size, and places it in a room', async ({ page, request }, info) => {
    const lane = info.project.name;
    const userToken = await tokenOf(request, USER_EMAIL, USER_PASSWORD);
    // A room with a design of the user's own, created through the API.
    const headers = { authorization: `Bearer ${userToken}` };
    const room = await request.post('/api/v1/rooms/rect', { headers, data: { name: `E2E Salon ${lane}`, width: 8, depth: 8, ceilingHeight: 2.7 } });
    expect(room.status()).toBe(201);
    const roomId = ((await room.json()) as { id: string }).id;
    created.roomId = roomId;
    const design = await request.post('/api/v1/designs', { headers, data: { roomId, name: `E2E tasarım ${lane}` } });
    expect(design.status()).toBe(201);
    const designId = ((await design.json()) as { id: string }).id;
    created.designId = designId;
    await signIn(page, userToken);

    // 1. open: the first preset (Düz) is the draft
    await page.goto(`/configure/${SLUG}`);
    const configurator = page.getByTestId('modular-configurator');
    await expect(configurator).toBeVisible();
    await expect(page.getByRole('heading', { name: 'E2E Bagley kanepe', level: 1 })).toBeVisible();
    await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
    const straightSize = await page.getByTestId('dimensions').innerText();
    expect(straightSize).toMatch(/^\d+ × \d+ cm$/);
    await expect(page.getByTestId('total')).toContainText(/147\.?450/);
    expect(await noHorizontalScroll(page)).toBe(true);

    // 2. L sağ
    await page.getByTestId('preset-l-right').click();
    await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
    await expect(page.getByTestId('total')).toContainText(/137\.?450/);
    const lSize = await page.getByTestId('dimensions').innerText();
    expect(lSize).not.toBe(straightSize);
    await expect(page.getByTestId('legs')).toBeVisible();

    // 3. an armless module at the left end
    await page.getByTestId('add-start').click();
    const picker = page.getByRole('dialog', { name: 'Eklenecek modül' });
    await picker.getByTestId('candidate-armless-chair').click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByTestId('module-count')).toHaveText('toplam 4 modül');
    await expect(page.getByTestId('total')).toContainText(/186\.?900/);
    const widerSize = await page.getByTestId('dimensions').innerText();
    expect(widerSize).not.toBe(lSize);
    expect(await noHorizontalScroll(page)).toBe(true);

    // 4. the group finish Linen: the corner has no Linen product and stays Dove. It exists in one finish only, so no
    // "N modülde yok" notice (MOD-7 7a-2).
    await page.getByTestId('finish-linen').click();
    await expect(page.getByTestId('finish-linen')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /^Köşe, Dove$/ })).toBeVisible();
    await expect(page.getByTestId('notice')).toHaveCount(0);
    // two Linen armless chairs, the Dove corner, the Linen right-arm loveseat
    const linenTotal = PRICE.armlessLinen * 2 + PRICE.cornerDove + PRICE.rafLinen;
    expect(linenTotal).toBe(113000);
    await expect(page.getByTestId('total')).toContainText(/113\.?000/);

    // 5. override one module (the right-arm loveseat) back to Dove
    await page.getByRole('button', { name: /^Sağ kollu loveseat, Keten$/ }).click();
    await page.getByTestId('finish-dove').click();
    await expect(page.getByRole('button', { name: /^Sağ kollu loveseat, Dove$/ })).toBeVisible();
    await expect(page.getByTestId('finish-same')).toBeVisible();

    // 6. the total is the sum of the fixture prices, the size text follows the layout
    const total = PRICE.armlessLinen * 2 + PRICE.cornerDove + PRICE.rafDove;
    expect(total).toBe(132000);
    await expect(page.getByTestId('total')).toContainText(/132\.?000/);
    expect(digits(await page.getByTestId('total').innerText())).toMatch(/^132000/);
    await expect(page.getByTestId('dimensions')).toHaveText(widerSize);
    await expect(page.getByTestId('module-count')).toHaveText('toplam 4 modül');
    expect(await noHorizontalScroll(page)).toBe(true);

    // 7. Odaya yerleştir: the room chooser, with the product and the draft in the URL
    await page.getByTestId('place').click();
    await page.waitForURL(/\/rooms\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get('place')).toMatch(/^[0-9a-f-]{36}$/);
    const compose = url.searchParams.get('compose');
    expect(compose).toBeTruthy();
    expect(compose!.length).toBeLessThanOrEqual(2048);
    expect(await noHorizontalScroll(page)).toBe(true);

    // 8. choose the design: the editor URL keeps place and compose
    await page.locator(`a[href^="/editor/${designId}"]`).click();
    await page.waitForURL(new RegExp(`/editor/${designId}\\?`));
    const editorUrl = new URL(page.url());
    expect(editorUrl.searchParams.get('place')).toBe(url.searchParams.get('place'));
    expect(editorUrl.searchParams.get('compose')).toBe(compose);
  });

  test('a ?compose= over 2,048 characters shows a notice and starts from the first preset', async ({ page }) => {
    await page.goto(`/configure/${SLUG}?compose=${'a'.repeat(2100)}`);
    await expect(page.getByTestId('modular-configurator')).toBeVisible();
    await expect(page.getByTestId('notice')).toContainText('çok uzun');
    await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
    await expect(page.getByTestId('total')).toContainText(/147\.?450/);
    expect(await noHorizontalScroll(page)).toBe(true);
  });
});
