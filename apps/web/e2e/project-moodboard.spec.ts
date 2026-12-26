import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { assignPlan } from './assignPlan';

/**
 * PRO-V1-24 part 2a (docs/tasks/pro/PRO-V1-24-moodboard.md, section 10) with the real API, database and storage: the board of a project. What only
 * part 2b can add (products, materials, off-platform products, pictures) is put on it through the API. The API has to run with MOODBOARD_ENABLED=true and
 * EXTERNAL_PRODUCTS_ENABLED=true, otherwise the spec is skipped. Both sizes are contexts of their own, so it runs in the desktop project only:
 *   pnpm --filter @keyif/web exec playwright test project-moodboard.spec.ts --project=desktop --workers=1
 * MOODBOARD_SHOTS=<folder> keeps a picture of each screen.
 */
const API = '/api/v1';
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;
type Size = keyof typeof SIZES;

interface Product { id: string; name: string; available: boolean; variants: { id: string; name: string; available: boolean }[] }
interface Item { id: string; kind: string; text: string | null; productName: string | null; clientVisible: boolean; variantName: string | null }

async function world(request: APIRequestContext) {
  const made = await request.post(`${API}/auth/register`, {
    data: { name: 'E2E Tasarımcı', email: `e2e-board-${randomUUID()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(made.ok(), await made.text()).toBeTruthy();
  const { accessToken: token } = (await made.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${token}` };
  await assignPlan(request, headers, 'user_pro_monthly');
  const call = async <T>(method: 'post' | 'put' | 'get' | 'patch' | 'delete', path: string, data?: unknown): Promise<T> => {
    const res = await request[method](`${API}${path}`, { headers, data });
    expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBeTruthy();
    return (res.status() === 204 ? undefined : await res.json()) as T;
  };
  const project = await call<{ id: string; features: { moodboard?: boolean; externalProducts?: boolean } }>('post', '/projects', { name: 'Çankaya daire' });
  const base = `/projects/${project.id}/moodboard`;
  const names = async () => (await call<{ items: Item[] }>('get', base)).items.map((i) => i.productName ?? i.text ?? i.kind);
  return { token, headers, call, projectId: project.id, base, names, enabled: project.features.moodboard === true && project.features.externalProducts === true };
}
type World = Awaited<ReturnType<typeof world>>;

/** Four pieces of furniture, one of them with a variant, two materials, an off-platform product, a picture, a colour and a note. */
async function furnish(request: APIRequestContext, page: Page, w: World) {
  const pick = async (kind: 'OBJECT' | 'SURFACE') => {
    const listed = await Promise.all([1, 2, 3].map((n) =>
      w.call<{ items: { id: string; name: string; vendor: { companyName: string } }[] }>('get', `/products?kind=${kind}&pageSize=60&page=${n}`)));
    const all = listed.flatMap((l) => l.items);
    // The database may hold products of other suites ("… msg-my0pddrx-15u60h"); the pictures are taken with the demo catalogue.
    const items = all.filter((p) => !/\d{3}|e2e|test|-[a-z0-9]{5,}/i.test(`${p.name} ${p.vendor.companyName}`)).slice(0, 48);
    return (await w.call<Product[]>('get', `/products/batch?ids=${items.map((i) => i.id).join(',')}`)).filter((p) => p.available);
  };
  const furniture = await pick('OBJECT');
  const optional = furniture.find((p) => p.variants.some((v) => v.available))!;
  const variant = optional.variants.find((v) => v.available)!;
  const add = (body: unknown) => w.call<Item>('post', `${w.base}/items`, body);
  await add({ kind: 'PRODUCT', productId: optional.id, variantId: variant.id });
  for (const p of furniture.filter((f) => f !== optional).slice(0, 3)) await add({ kind: 'PRODUCT', productId: p.id });
  for (const p of (await pick('SURFACE')).slice(0, 2)) await add({ kind: 'PRODUCT', productId: p.id });
  const kilim = await w.call<{ id: string }>('post', `/projects/${w.projectId}/external-products`, {
    name: 'El dokuması kilim', kind: 'RUG', anchor: 'FLOOR', width: 2, depth: 3, height: 0.01, price: 8900, supplierName: null, link: null,
  });
  await add({ kind: 'EXTERNAL', externalProductId: kilim.id });
  const url = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
    const g = canvas.getContext('2d')!;
    for (let x = 0; x < 1200; x += 40) {
      g.fillStyle = x % 80 ? '#c9b28f' : '#b39a74';
      g.fillRect(x, 0, 40, 900);
    }
    return canvas.toDataURL('image/jpeg', 0.9);
  });
  const photo = await request.post(`${API}${w.base}/photos`, {
    headers: w.headers, multipart: { text: 'Perde kumaşı', photo: { name: 'kumas.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') } },
  });
  expect(photo.status(), await photo.text()).toBe(201);
  await add({ kind: 'COLOR', colorHex: '#7f9a7a', text: 'Adaçayı' });
  return { optional, variant };
}

async function open(browser: Browser, size: Size, token: string, locale: 'tr-TR' | 'en-US' = 'tr-TR') {
  const phone = size === 'phone';
  const context = await browser.newContext({ viewport: SIZES[size], isMobile: phone, hasTouch: phone, locale });
  await context.addInitScript((t) => localStorage.getItem('keyif.auth') ?? localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })), token);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name: string, on = page) => {
    const sideways = await on.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways, `${name}: no sideways scroll`).toBeLessThanOrEqual(0);
    if (process.env.MOODBOARD_SHOTS) await on.screenshot({ path: `${process.env.MOODBOARD_SHOTS}/${name}-${size}.png` });
  };
  return { page, errors, shot, context };
}
const tiles = (page: Page) => page.locator('[data-testid^="moodboard-tile-"]');
const group = (page: Page) => page.getByRole('group', { name: 'Moodboard' });
const said = (page: Page) => group(page).locator('p[role="status"].sr-only');
/** Presses the same spot of the screen, without looking where the button went. */
async function pressSpot(page: Page, size: Size, button: ReturnType<Page['locator']>, times: number) {
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  for (let i = 0; i < times; i++) {
    if (size === 'phone') await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
}

for (const size of Object.keys(SIZES) as Size[])
  test(`the moodboard of a project (${size})`, async ({ request, browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'both sizes run in the desktop project');
    test.setTimeout(180_000);
    const w = await world(request);
    test.skip(!w.enabled, 'the API runs with MOODBOARD_ENABLED=false or EXTERNAL_PRODUCTS_ENABLED=false');
    const { page, errors, shot, context } = await open(browser, size, w.token);

    // From the project to an empty board; what can be added here is added with the keyboard.
    await page.goto(`/projects/${w.projectId}`);
    const card = page.getByTestId('project-moodboard');
    await expect(card).toContainText('Panoda henüz kart yok.');
    await card.scrollIntoViewIfNeeded();
    await shot('1-project-card');
    await card.getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Moodboard');
    await expect(group(page).getByRole('button')).toHaveText(['Renk', 'Not']);
    await shot('2-empty');
    await page.getByRole('button', { name: 'Renk', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Renk kodu')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText('#c8b8a0 gibi bir renk kodu yaz')).toBeVisible();
    await page.keyboard.type('#C8B8A0');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Kum');
    await shot('3-add-colour');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Renk', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Not', exact: true }).click();
    await page.getByRole('textbox', { name: 'Not' }).fill('Sıcak ışık.\nAhşap ve keten.');
    await page.getByRole('button', { name: 'Ekle', exact: true }).click();
    await expect(tiles(page)).toHaveCount(2);
    await expect(tiles(page).nth(1)).toContainText('Müşteri görmez');

    // The other kinds, as part 2b will add them.
    const { optional, variant } = await furnish(request, page, w);
    await page.reload();
    await expect(tiles(page)).toHaveCount(11);
    await expect(tiles(page).nth(2)).toContainText(optional.name);
    await expect(tiles(page).nth(2)).toContainText(variant.name);
    await expect(tiles(page).nth(2)).toContainText('₺');
    await expect(tiles(page).nth(6)).toContainText(/₺.*\/(m²|L)/);
    await expect(tiles(page).nth(8)).toContainText('₺8.900');
    await expect(page.getByTestId('moodboard-palette').getByRole('listitem')).toHaveCount(2);
    await expect(group(page)).toContainText('11 / 60 kart');
    for (const img of await page.locator('[data-testid^="moodboard-tile-"] img').all()) await img.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('4-board');
    const small = await group(page).locator('ul button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length);
    expect(small, 'buttons under 44 px').toBe(0);

    // Order with the mouse or a finger: three quick presses at one spot move one card three places.
    const start = await w.names();
    const last = tiles(page).nth(10);
    await expect(last).toContainText('Adaçayı');
    await pressSpot(page, size, last.getByRole('button', { name: /^Öne al/ }), 3);
    await expect(said(page)).toHaveText('8. sıraya alındı');
    const moved = [...start.slice(0, 7), 'Adaçayı', ...start.slice(7, 10)];
    await expect.poll(w.names).toEqual(moved);
    // With the keyboard: the focus stays on the pressed button, also at the end.
    const first = tiles(page).filter({ hasText: /Kum/ });
    await first.getByRole('button', { name: /^Geriye al/ }).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
    await expect(first.getByRole('button', { name: /^Geriye al/ })).toBeFocused();
    await expect(first.getByRole('button', { name: /^Geriye al/ })).toHaveAccessibleName('Geriye al: Kum, 4. kart');
    await page.keyboard.press('Shift+Tab');
    for (let i = 0; i < 5; i++) await page.keyboard.press('Enter');
    await expect(first.getByRole('button', { name: /^Öne al/ })).toBeFocused();
    await expect(said(page)).toHaveText('1. sıraya alındı');
    await expect.poll(w.names).toEqual(moved);

    // The form says which card it belongs to; a variant, the client's view and a far place in one go.
    const chair = tiles(page).filter({ hasText: variant.name });
    const pencil = chair.getByRole('button', { name: /^Düzenle/ });
    await pencil.click();
    const form = page.getByRole('form');
    await expect(form.getByRole('heading')).toHaveText(`3. kartı düzenle: ${optional.name}`);
    await form.scrollIntoViewIfNeeded();
    await shot('5-edit');
    await form.getByLabel('Seçenek').selectOption({ label: 'Standart' });
    await form.getByLabel('Müşteri görür').uncheck();
    await form.getByLabel('Sıra').selectOption('11');
    await form.getByRole('button', { name: 'Kaydet' }).click();
    await expect(form).toHaveCount(0);
    await expect(tiles(page).nth(10)).toContainText(optional.name);
    await expect(tiles(page).nth(10).getByRole('button', { name: /^Düzenle/ })).toBeFocused();
    await expect.poll(async () => (await w.call<{ items: Item[] }>('get', w.base)).items[10]).toMatchObject({ productName: optional.name, variantName: null, clientVisible: false });

    // Another device adds a card: the old order is refused, the new board is shown, and nothing is sent again.
    await w.call('post', `${w.base}/items`, { kind: 'NOTE', text: 'Başka cihazdan' });
    const before = await w.names();
    await tiles(page).nth(8).getByRole('button', { name: /^Öne al/ }).click();
    await expect(group(page)).toContainText('Pano başka bir yerde değişti');
    // Seen at the pressed card too, not only above the board.
    await expect(page.locator('.animate-toast-in', { hasText: 'Pano başka bir yerde değişti' })).toBeInViewport({ ratio: 1 });
    await expect(said(page)).toHaveText('');
    await shot('6a-refused-at-the-card');
    await expect(tiles(page)).toHaveCount(12);
    expect(await w.names()).toEqual(before);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('6-changed-elsewhere');

    // Delete: a question; the focus goes to the next card.
    await page.getByRole('button', { name: /^Düzenle: Perde kumaşı/ }).click();
    await form.getByRole('button', { name: 'Sil' }).click();
    await expect(form.getByRole('alert')).toContainText('Fotoğraf dosyası da silinir');
    await expect(form.getByRole('button', { name: 'Vazgeç' })).toBeFocused();
    // Not under the bar at the bottom of a phone.
    expect(await form.getByRole('button', { name: 'Vazgeç' }).evaluate((b) => {
      const r = b.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.bottom - 2) === b;
    })).toBe(true);
    await shot('7-delete');
    // A refusal keeps the question, and the focus goes back to "Vazgeç" (both buttons are off while the delete runs).
    const items = `**/api/v1${w.base}/items/*`;
    await page.route(items, async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await new Promise((r) => setTimeout(r, 300));
      await route.fulfill({ status: 429, json: { statusCode: 429, code: 'RATE_LIMITED', message: 'x' } });
    });
    await form.getByRole('alert').getByRole('button', { name: 'Sil' }).click();
    await expect(form.getByRole('button', { name: 'Vazgeç' })).toBeDisabled();
    await expect(form.getByRole('alert')).toContainText('Çok fazla deneme');
    await expect(form.getByRole('button', { name: 'Vazgeç' })).toBeFocused();
    // The same refusal after the form was left is told above the board and in a toast; the form of the other card stays when the notice is closed.
    await form.getByRole('alert').getByRole('button', { name: 'Sil' }).click();
    await page.getByRole('button', { name: /^Düzenle: Kum/ }).click();
    await form.getByLabel('Rengin adı (isteğe bağlı)').fill('Kum beji');
    await expect(group(page)).toContainText(/"Perde kumaşı, \d+\. kart" silinemedi\./);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('7a-delete-refused-later');
    await group(page).getByRole('button', { name: 'Kapat' }).click();
    await expect(group(page)).not.toContainText('silinemedi');
    await expect(form.getByLabel('Rengin adı (isteğe bağlı)')).toHaveValue('Kum beji');
    await page.unroute(items);
    await page.getByRole('button', { name: /^Düzenle: Perde kumaşı/ }).click();
    await form.getByRole('button', { name: 'Sil' }).click();
    const next = await tiles(page).filter({ hasText: 'Perde kumaşı' }).evaluate((li) => {
      let n = li.nextElementSibling;
      while (n && !n.hasAttribute('data-testid')) n = n.nextElementSibling;
      return n!.getAttribute('data-testid')!;
    });
    await form.getByRole('alert').getByRole('button', { name: 'Sil' }).click();
    await expect(tiles(page)).toHaveCount(11);
    await expect(page.getByTestId(next).getByRole('button', { name: /^Düzenle/ })).toBeFocused();

    // Products that are not offered any more, that are gone, that lost the variant, and facts that cannot be read: never a price.
    await w.call('patch', `${w.base}/items/${(await w.call<{ items: Item[] }>('get', w.base)).items.find((i) => i.productName === optional.name)!.id}`, { variantId: variant.id });
    let facts: 'changed' | 'fail' = 'changed';
    await page.route('**/api/v1/products/batch*', async (route) => {
      if (facts === 'fail') return route.fulfill({ status: 503, json: { statusCode: 503, code: 'INTERNAL', message: 'x' } });
      const answer = await route.fetch();
      const rows = ((await answer.json()) as Product[]).map((p) => (p.id === optional.id ? { ...p, variants: [] } : p));
      const [a, b] = rows.filter((p) => p.id !== optional.id);
      return route.fulfill({ response: answer, json: rows.filter((p) => p !== b).map((p) => (p === a ? { ...p, available: false } : p)) });
    });
    await page.reload();
    for (const text of ['Şu anda sunulmuyor', 'Bu ürün katalogdan kaldırıldı', 'Bu seçenek artık sunulmuyor']) {
      const tile = tiles(page).filter({ hasText: text });
      await expect(tile).toHaveCount(1);
      await expect(tile).not.toContainText('₺');
    }
    await tiles(page).filter({ hasText: 'Bu seçenek artık sunulmuyor' }).scrollIntoViewIfNeeded();
    await shot('8-products-changed');
    facts = 'fail';
    await page.reload();
    await expect(group(page)).toContainText('Ürün bilgileri okunamadı', { timeout: 15_000 });
    await expect(tiles(page).filter({ hasText: optional.name })).not.toContainText('₺');
    await shot('9-facts-failed');
    await page.unroute('**/api/v1/products/batch*');
    await page.getByRole('button', { name: 'Tekrar dene' }).click();
    await expect(tiles(page).filter({ hasText: optional.name })).toContainText('₺');

    // Full.
    for (let i = (await w.names()).length; i < 60; i++) await w.call('post', `${w.base}/items`, { kind: 'NOTE', text: `Not ${i + 1}` });
    await page.reload();
    await expect(group(page)).toContainText('60 / 60 kart · Pano dolu. Yeni eklemek için bir kart sil.');
    await expect(page.getByRole('button', { name: 'Not', exact: true })).toBeDisabled();
    await shot('10-full');

    // English.
    const english = await open(browser, size, w.token, 'en-US');
    await english.page.goto(`/projects/${w.projectId}/moodboard`);
    await expect(group(english.page)).toContainText('60 / 60 cards · The board is full.');
    await english.shot('11-english');

    // The feature turned off after use: no way, no request and no code on the project page; the address still shows and deletes.
    const off = await open(browser, size, w.token);
    const asked: string[] = [];
    off.page.on('request', (r) => {
      if (r.url().includes('moodboard')) asked.push(r.url());
    });
    await off.page.route(`**/api/v1/projects/${w.projectId}`, async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { features: object };
      await route.fulfill({ response: answer, json: { ...body, features: { ...body.features, moodboard: false } } });
    });
    await off.page.goto(`/projects/${w.projectId}`);
    await expect(off.page.getByTestId('project-external-products')).toContainText('El dokuması kilim');
    await off.page.waitForLoadState('networkidle');
    await expect(off.page.getByText('Moodboard')).toHaveCount(0);
    expect(asked).toEqual([]);
    await off.page.goto(`/projects/${w.projectId}/moodboard`);
    await expect(tiles(off.page)).toHaveCount(60);
    await expect(group(off.page)).toContainText('Bu özellik şu an kapalı');
    await expect(off.page.getByRole('button', { name: /^(Öne al|Geriye al|Düzenle)/ })).toHaveCount(0);
    await off.page.getByRole('button', { name: /^Sil: Kum/ }).click();
    await off.shot('12-off');
    await off.page.getByRole('alert').getByRole('button', { name: 'Sil' }).click();
    await expect(tiles(off.page)).toHaveCount(59);

    expect([...errors, ...english.errors, ...off.errors]).toEqual([]);
    for (const c of [context, english.context, off.context]) await c.close();
  });
