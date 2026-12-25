import { type APIRequestContext, type Browser, type BrowserContextOptions, expect, type Locator, type Page, test } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

/**
 * GENEL-24 (docs/tasks/GENEL-24-messages.md): one message per send, a readable reason when a message was not sent, and a
 * conversation that fits the phone. Every test makes its own shops and buyer on the running stack.
 * MESSAGES_SHOTS=<folder> keeps the pictures.
 */
const API = '/api/v1';
const PASSWORD = 'password123';
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'tr-TR' };
const DESKTOP: BrowserContextOptions = { viewport: { width: 1280, height: 900 }, locale: 'tr-TR' };
const optionsFor = (project: string) => (project === 'mobile' ? PHONE : DESKTOP);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4mWKFFTEMLQkANZVZwekzLL4AAAAASUVORK5CYII=',
  'base64',
);
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

type Shop = { id: string; name: string; token: string };
type Product = { id: string; slug: string };
type Thread = { id: string; vendor: { id: string }; product: unknown };

async function call<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, token?: string, data?: object): Promise<T> {
  const res = await request[method](`${API}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, ...(data ? { data } : {}) });
  const text = await res.text();
  expect(res.ok(), `${method} ${path} ${text}`).toBeTruthy();
  return (text ? JSON.parse(text) : null) as T;
}
const login = async (request: APIRequestContext, email: string, password: string) =>
  (await call<{ accessToken: string }>(request, 'post', '/auth/login', undefined, { email, password })).accessToken;

let admin: string;
let leaf: string;
test.beforeAll(async ({ request }) => {
  admin = await login(request, 'admin@keyif.local', seedAdminPassword());
  type Category = { id: string; children?: Category[] };
  let category = (await call<Category[]>(request, 'get', '/categories'))[0]!;
  while (category.children?.length) category = category.children[0]!;
  leaf = category.id;
});

async function makeShop(request: APIRequestContext, name: string): Promise<Shop> {
  const email = `e2e-send-shop-${stamp()}@test.local`;
  const pending = await call<{ accessToken: string }>(request, 'post', '/auth/register-vendor', undefined, {
    name: 'Satıcı', email, password: PASSWORD, companyName: name, taxId: '1234567890', privacyConsent: true,
    location: { name: 'Merkez', address: 'Cad. 1', city: 'İstanbul' },
  });
  const { id } = await call<{ id: string }>(request, 'get', '/vendor/me', pending.accessToken);
  await call(request, 'post', `/admin/vendors/${id}/approve`, admin, {});
  await call(request, 'post', `/admin/vendors/${id}/plan`, admin, { planCode: 'vendor_pro_monthly' });
  return { id, name, token: await login(request, email, PASSWORD) };
}
async function makeProduct(request: APIRequestContext, shop: Shop): Promise<Product> {
  const product = await call<Product>(request, 'post', '/vendor/products', shop.token, {
    name: `Sehpa ${stamp()}`, categoryId: leaf, price: 3200, width: 1, depth: 0.6, height: 0.45, anchorType: 'FLOOR',
  });
  const image = await request.post(`${API}/vendor/products/${product.id}/images`, {
    headers: { Authorization: `Bearer ${shop.token}` },
    multipart: { file: { name: 'p.png', mimeType: 'image/png', buffer: PNG } },
  });
  expect(image.ok(), await image.text()).toBeTruthy();
  await call(request, 'post', `/vendor/products/${product.id}/activate`, shop.token, {});
  return product;
}
const makeBuyer = async (request: APIRequestContext) =>
  (
    await call<{ accessToken: string }>(request, 'post', '/auth/register', undefined, {
      name: 'Alıcı', email: `e2e-send-buyer-${stamp()}@test.local`, password: PASSWORD, privacyConsent: true,
    })
  ).accessToken;
async function makeDesign(request: APIRequestContext, buyer: string, products: Product[]): Promise<string> {
  const room = await call<{ id: string }>(request, 'post', '/rooms/rect', buyer, { name: 'Oda', ceilingHeight: 2.6, width: 5, depth: 5 });
  const design = await call<{ id: string; version: number; scene: object }>(request, 'post', '/designs', buyer, { roomId: room.id, name: 'Salon' });
  await call(request, 'put', `/designs/${design.id}`, buyer, {
    baseVersion: design.version,
    scene: {
      ...design.scene,
      items: products.map((p, i) => ({
        id: `i${i}`, productId: p.id, variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 + i * 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
      })),
    },
  });
  return design.id;
}
const ask = async (request: APIRequestContext, buyer: string, body: object) =>
  (await call<{ thread: Thread }>(request, 'post', '/inquiries', buyer, body)).thread.id;
const suspend = (request: APIRequestContext, shop: Shop) =>
  call(request, 'post', `/admin/vendors/${shop.id}/suspend`, admin, { reason: 'GENEL-24 deneme' });
/** The messages one shop has from this buyer. */
async function messagesTo(request: APIRequestContext, buyer: string, shop: Shop): Promise<string[]> {
  const threads = (await call<Thread[]>(request, 'get', '/inquiries', buyer)).filter((t) => t.vendor.id === shop.id);
  const all = await Promise.all(threads.map((t) => call<{ messages: { body: string }[] }>(request, 'get', `/inquiries/${t.id}`, buyer)));
  return all.flatMap((t) => t.messages.map((m) => m.body));
}

/** A browser of its own for one person: the phone project is 390 px wide. */
async function browse(browser: Browser, project: string, token: string): Promise<Page> {
  const context = await browser.newContext({ ...optionsFor(project), baseURL: test.info().project.use.baseURL });
  await context.addInitScript((accessToken) => {
    if (!localStorage.getItem('keyif.auth')) localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken }, version: 0 }));
  }, token);
  return context.newPage();
}
const shot = async (page: Page, name: string) => {
  const folder = process.env.MESSAGES_SHOTS;
  if (folder) await page.screenshot({ path: `${folder}/${test.info().project.name}-${name}.png` });
};
const box = (page: Page) => page.getByLabel('Mesajını yaz…');
const send = (page: Page) => page.getByRole('button', { name: 'Gönder', exact: true });
const slow = (page: Page, path: string) =>
  page.route(path, async (route) => {
    if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 900));
    await route.continue();
  });
/** Nothing is wider than the screen, and the control can be reached. */
async function expectInside(page: Page, control: Locator) {
  const width = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const rect = (await control.boundingBox())!;
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(width);
  // `overflow: hidden` cuts off silently: the element at the control's centre must be the control itself.
  expect(
    await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.right - 6, r.top + r.height / 2));
    }),
  ).toBe(true);
}

test.describe('GENEL-24 messages', () => {
  test.setTimeout(90_000);

  test('a question to two shops: a closed one is named, and after a failure only the rest is asked again', async ({ request, browser }, info) => {
    const [a, b] = [await makeShop(request, `Birinci ${stamp()}`), await makeShop(request, `İkinci ${stamp()}`)];
    const buyer = await makeBuyer(request);
    const design = await makeDesign(request, buyer, [await makeProduct(request, a), await makeProduct(request, b)]);
    const page = await browse(browser, info.project.name, buyer);

    // The second request gets no answer.
    const asked: string[] = [];
    await page.route('**/api/v1/inquiries', (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      asked.push((route.request().postDataJSON() as { vendorId: string }).vendorId);
      return asked.length === 2 ? route.abort('connectionreset') : route.continue();
    });
    await page.goto(`/messages/new?design=${design}`);
    await page.getByLabel(/için mesajın/).fill('Teslimat ne zaman?');
    await send(page).click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Mesajın gitti: ');
    const [first, second] = asked[0] === a.id ? [a, b] : [b, a];
    await expect(alert).toContainText(`Mesajın gitti: ${first.name}`);
    await expect(alert).toContainText(`Gitmedi: ${second.name}`);
    await expect(page.getByLabel(`${second.name} için mesajın`)).toHaveValue('Teslimat ne zaman?');
    await shot(page, 'design-partial');
    await page.getByRole('button', { name: 'Kalanlara gönder' }).click();
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    expect(asked).toEqual([first.id, second.id, second.id]);
    expect(await messagesTo(request, buyer, a)).toEqual(['Teslimat ne zaman?']);
    expect(await messagesTo(request, buyer, b)).toEqual(['Teslimat ne zaman?']);

    // One of the two closes: the other still gets the question, once.
    await suspend(request, a);
    await page.goto(`/messages/new?design=${design}`);
    await page.getByLabel(/için mesajın/).fill('İkinci soru');
    await send(page).click();
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    await expect(page.getByText(`${a.name} şu anda mesaj almıyor, bu yüzden atlandı.`)).toBeVisible();
    await shot(page, 'design-closed-shop');
    expect(await messagesTo(request, buyer, a)).toEqual(['Teslimat ne zaman?']);
    expect(await messagesTo(request, buyer, b)).toEqual(['Teslimat ne zaman?', 'İkinci soru']);

    // Both closed: nobody can be asked, and the page says who.
    await suspend(request, b);
    await page.goto(`/messages/new?design=${design}`);
    await page.getByLabel(/için mesajın/).fill('Üçüncü soru');
    await send(page).click();
    const skipped = page.getByRole('status').filter({ hasText: 'mesaj almıyor' });
    await expect(skipped).toContainText(a.name);
    await expect(skipped).toContainText(b.name);
    await expect(send(page)).toBeDisabled();
    await shot(page, 'design-all-closed');
    await page.context().close();
  });

  test('Enter twice sends one message: first question, buyer and vendor', async ({ request, browser }, info) => {
    const shop = await makeShop(request, `Çift Enter ${stamp()}`);
    const product = await makeProduct(request, shop);
    const buyer = await makeBuyer(request);
    const page = await browse(browser, info.project.name, buyer);
    await slow(page, '**/api/v1/inquiries');
    await slow(page, '**/api/v1/inquiries/*/messages');
    await page.goto(`/messages/new?product=${product.slug}`);
    await page.getByLabel(/için mesajın/).fill('Soru');
    await send(page).dblclick();
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    const thread = page.url().split('/').pop()!;

    const twice = async (writer: Page, text: string) => {
      await box(writer).fill(text);
      await box(writer).press('Enter');
      await writer.waitForTimeout(150);
      await box(writer).press('Enter');
      await expect(box(writer)).toHaveValue('');
      await expect(writer.locator('p.whitespace-pre-wrap', { hasText: text })).toHaveCount(1);
    };
    await twice(page, 'Alıcı yazıyor');
    const vendor = await browse(browser, info.project.name, shop.token);
    await slow(vendor, '**/api/v1/inquiries/*/messages');
    await vendor.goto(`/vendor/inbox/${thread}`);
    await twice(vendor, 'Satıcı yazıyor');
    await shot(vendor, 'vendor-enter-twice');
    expect(await messagesTo(request, buyer, shop)).toEqual(['Soru', 'Alıcı yazıyor', 'Satıcı yazıyor']);
    await vendor.context().close();
    await page.context().close();
  });

  test('a message that was not sent says so; a closed conversation and a closed shop offer no box', async ({ request, browser }, info) => {
    const shop = await makeShop(request, `Kapanan ${stamp()}`);
    const buyer = await makeBuyer(request);
    const thread = await ask(request, buyer, { vendorId: shop.id, body: 'Merhaba' });
    const page = await browse(browser, info.project.name, buyer);
    await page.goto(`/messages/${thread}`);

    await page.context().setOffline(true);
    await box(page).fill('Bağlantı yokken');
    await box(page).press('Enter');
    await expect(page.getByRole('alert')).toHaveText('Mesajın gönderilemedi. Renoda’ya ulaşılamadı. Bağlantını kontrol edip tekrar dene.');
    await expect(box(page)).toHaveValue('Bağlantı yokken');
    await shot(page, 'buyer-not-sent');
    await page.context().setOffline(false);
    await send(page).click();
    await expect(box(page)).toHaveValue('');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await messagesTo(request, buyer, shop)).toEqual(['Merhaba', 'Bağlantı yokken']);

    // Closed while the buyer was writing, before the page has read it again.
    await box(page).fill('Tam yazarken');
    await call(request, 'post', `/vendor/inquiries/${thread}/close`, shop.token, {});
    await send(page).click();
    await expect(page.getByText('Bu görüşme kapatıldı; mesajlar okunabilir')).toBeVisible();
    await expect(box(page)).toHaveValue('Tam yazarken');
    await expect(send(page)).toBeDisabled();
    await shot(page, 'buyer-closed-while-writing');
    await page.reload();
    await expect(page.getByText('Bu görüşme kapatıldı; mesajlar okunabilir')).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);
    await shot(page, 'buyer-closed');

    const vendor = await browse(browser, info.project.name, shop.token);
    await vendor.goto(`/vendor/inbox/${thread}`);
    await expect(vendor.getByText('Bu konuşma kapalı; yanıt yazmak için yeniden açın.')).toBeVisible();
    await expect(box(vendor)).toBeDisabled();
    await shot(vendor, 'vendor-closed');
    await vendor.getByRole('button', { name: 'Yeniden aç' }).click();
    await expect(box(vendor)).toBeEnabled();
    await request.post(`${API}/inquiries/${thread}/block`, { headers: { Authorization: `Bearer ${buyer}` }, data: {} }).then((r) => expect(r.ok()).toBeTruthy());
    await vendor.reload();
    await expect(vendor.getByText('Müşteri bu görüşmeyi engelledi')).toBeVisible();
    await expect(box(vendor)).toBeDisabled();
    await vendor.context().close();
    await page.reload();
    await expect(page.getByText('Bu satıcıyı engelledin')).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);

    await suspend(request, shop);
    await page.reload();
    await expect(page.getByText('Bu mağaza şu anda mesaj almıyor; mesajlar okunabilir')).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);
    await shot(page, 'buyer-shop-closed');
    await page.context().close();
  });

  test('a product that is no longer public says so and leads on', async ({ request, browser }, info) => {
    const shop = await makeShop(request, `Yayından ${stamp()}`);
    const product = await makeProduct(request, shop);
    await call(request, 'post', `/vendor/products/${product.id}/deactivate`, shop.token, {});
    const page = await browse(browser, info.project.name, await makeBuyer(request));
    await page.goto(`/messages/new?product=${product.slug}`);
    await expect(page.getByText('Bu ürün artık yayında değil')).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);
    await shot(page, 'product-gone');
    await page.getByRole('link', { name: 'Diğer ürünlere bak' }).click();
    await expect(page).toHaveURL(/\/search/);
    await page.context().close();
  });

  test('a long shop name and an unbroken word stay inside the screen, for buyer and vendor', async ({ request, browser }, info) => {
    const shop = await makeShop(request, 'Yıldız Mobilya Sanayi ve Ticaret Limited Şirketi');
    const buyer = await makeBuyer(request);
    const word = 'https://example.com/'.padEnd(120, 'a');
    const thread = await ask(request, buyer, { vendorId: shop.id, body: `Merhaba, mağazanızda yemek masası var mı? ${word}` });
    await call(request, 'post', `/inquiries/${thread}/messages`, shop.token, { body: `Evet, burada: ${word}` });

    const page = await browse(browser, info.project.name, buyer);
    await page.goto(`/messages/${thread}`);
    await box(page).fill('Teşekkürler');
    await expectInside(page, send(page));
    for (const bubble of await page.locator('p.whitespace-pre-wrap').all())
      expect(await bubble.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, 'buyer-long-name');
    await page.goto('/messages');
    await expectInside(page, page.locator(`a[href="/messages/${thread}"]`));

    const vendor = await browse(browser, info.project.name, shop.token);
    await vendor.goto(`/vendor/inbox/${thread}`);
    await box(vendor).fill('Bekleriz');
    // The portal's bar at the bottom covers the end of the page: bring the button to the middle, as a person scrolls to it.
    await send(vendor).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expectInside(vendor, send(vendor));
    for (const bubble of await vendor.locator('p.whitespace-pre-wrap').all())
      expect(await bubble.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(vendor, 'vendor-long-word');
    await vendor.context().close();
    await page.context().close();
  });
});
