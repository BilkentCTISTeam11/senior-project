/* eslint-disable @typescript-eslint/no-explicit-any -- the editor store is reached through a dynamic import inside the page, so it is untyped here */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { keepModuleEntries } from './moduleEntries';
import { seedAdminPassword } from './seedAccounts';

/**
 * Task 66-A: "Üzerindekiler", the list of products on a selected product, end to end. The world is built through the API
 * like placement-rules.spec.ts (a vendor with a cushion and a vase that have generated Tier 2 models: the worker must run;
 * the seeded sofa and dining table), each test saves its own scene, then the editor is driven through the toolbar, the
 * sheet and the catalogue. Items are selected through the store: on touch a finger on an unselected item orbits the camera
 * (task 65), and the 3D canvas is not what this spec is about.
 * Evidence: docs/tasks/66-evidence/*.png (the 360 px shots come from the mobile project).
 */
test.beforeEach(keepModuleEntries);
test.describe.configure({ mode: 'serial' });

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const EVIDENCE = fileURLToPath(new URL('../../../docs/tasks/66-evidence/', import.meta.url));
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
interface CategoryNode {
  id: string;
  slug: string;
  children: CategoryNode[];
}
type Headers = Record<string, string>;
interface Issue {
  code: string;
  severity: string;
  itemIds: string[];
}

async function login(request: APIRequestContext, email: string, password: string): Promise<Headers> {
  const response = await request.post('/api/v1/auth/login', { data: { email, password } });
  expect(response.ok()).toBeTruthy();
  return { Authorization: `Bearer ${((await response.json()) as { accessToken: string }).accessToken}` };
}
const findSlug = (nodes: CategoryNode[], slug: string): CategoryNode | undefined => {
  for (const node of nodes) {
    if (node.slug === slug) return node;
    const found = findSlug(node.children, slug);
    if (found) return found;
  }
  return undefined;
};

async function approvedVendor(request: APIRequestContext): Promise<Headers> {
  const email = `e2e-guests-vendor-${stamp()}@test.local`;
  const registration = await request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'E2E Üzerindekiler',
      email,
      password: 'password123',
      companyName: `E2E Üzerindekiler ${stamp()}`,
      taxId: '1234567890',
      privacyConsent: true,
      location: { name: 'Merkez', address: 'Test Cad. 10', city: 'İstanbul' },
    },
  });
  expect(registration.ok()).toBeTruthy();
  const admin = await login(request, 'admin@keyif.local', seedAdminPassword());
  const pending = await request.get(`/api/v1/admin/vendors?status=PENDING&q=${encodeURIComponent(email)}`, { headers: admin });
  const { items } = (await pending.json()) as { items: { id: string; user: { email: string } }[] };
  const vendor = items.find((v) => v.user.email === email);
  expect(vendor).toBeTruthy();
  expect((await request.post(`/api/v1/admin/vendors/${vendor!.id}/approve`, { headers: admin, data: {} })).ok()).toBeTruthy();
  return login(request, email, 'password123');
}

async function publishProduct(
  request: APIRequestContext,
  headers: Headers,
  categorySlug: string,
  anchorType: string,
  fields: { name: string; width: number; depth: number; height: number },
): Promise<string> {
  const tree = await request.get('/api/v1/categories');
  const category = findSlug((await tree.json()) as CategoryNode[], categorySlug);
  expect(category, `${categorySlug} leaf`).toBeTruthy();
  const created = await request.post('/api/v1/vendor/products', {
    headers,
    data: { ...fields, categoryId: category!.id, price: 1999, anchorType },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  expect(
    (
      await request.post(`/api/v1/vendor/products/${id}/images`, {
        headers,
        multipart: { file: { name: 'p.png', mimeType: 'image/png', buffer: PNG } },
      })
    ).ok(),
  ).toBeTruthy();
  const parametric = await request.post(`/api/v1/vendor/products/${id}/assets/parametric`, { headers, data: {} });
  expect(parametric.ok(), await parametric.text()).toBeTruthy();
  const { id: assetId } = (await parametric.json()) as { id: string };
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/v1/vendor/products/${id}/assets/${assetId}`, { headers })).json()) as { status: string }).status,
      { message: 'parametric model generated (is the worker running?)', timeout: 60_000 },
    )
    .toBe('VALIDATED');
  expect((await request.post(`/api/v1/vendor/products/${id}/activate`, { headers })).ok()).toBeTruthy();
  return id;
}

interface World {
  auth: Headers;
  token: string;
  roomId: string;
  designId: string;
  version: number;
  ids: Record<'sofa' | 'table' | 'cushion' | 'vase', string>;
  names: Record<'cushion' | 'vase', string>;
  tableHeight: number;
}
let world: World;

const item = (id: string, productId: string, anchor: string, x: number, y: number, z: number, extra: Record<string, unknown> = {}) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor,
  origin: 'MANUAL',
  ...extra,
});
const sceneOf = (items: unknown[]) => ({ schemaVersion: 1, roomId: world.roomId, items });
const sofa = () => item('sofa', world.ids.sofa, 'FLOOR', 2.1, 0, 0.45);
const cushion = (id: string, x: number) => item(id, world.ids.cushion, 'SURFACE', x, 0.42, 0.45, { parentItemId: 'sofa' });
const table = () => item('table', world.ids.table, 'FLOOR', 2.1, 0, 2.4);
const vase = () => item('vase', world.ids.vase, 'SURFACE', 2.1, world.tableHeight, 2.4, { parentItemId: 'table' });

test.beforeAll(async ({ playwright }, testInfo) => {
  test.setTimeout(240_000);
  const request = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL! });
  const vendor = await approvedVendor(request);
  const names = { cushion: `E2E Kırlent ${stamp()}`, vase: `E2E Vazo ${stamp()}` };
  const cushionId = await publishProduct(request, vendor, 'kirlent', 'SURFACE', { name: names.cushion, width: 0.45, depth: 0.15, height: 0.45 });
  const vaseId = await publishProduct(request, vendor, 'vazo-obje', 'SURFACE', { name: names.vase, width: 0.2, depth: 0.2, height: 0.3 });
  const productOf = async (slug: string) => (await (await request.get(`/api/v1/products/${slug}`)).json()) as { id: string; height: number };
  const registration = await request.post('/api/v1/auth/register', {
    data: { name: 'Guests Test', email: `e2e-guests-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: { name: 'Üzerindekiler salonu', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await request.post('/api/v1/designs', { headers: auth, data: { roomId, name: 'Üzerindekiler' } });
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  const [sofaProduct, tableProduct] = [await productOf('mercan-ikili-kanepe'), await productOf('liman-alti-kisilik-yemek-masasi')];
  world = {
    auth,
    token: accessToken,
    roomId,
    designId,
    version,
    ids: { sofa: sofaProduct.id, table: tableProduct.id, cushion: cushionId, vase: vaseId },
    names,
    tableHeight: tableProduct.height,
  };
  await request.dispose();
});

/** Checks a scene (no BLOCK) and saves it as the design's current scene. */
async function saveScene(request: APIRequestContext, items: unknown[]) {
  const checked = await request.post(`/api/v1/designs/${world.designId}/check`, { headers: world.auth, data: { scene: sceneOf(items) } });
  expect(checked.ok(), await checked.text()).toBeTruthy();
  const { validation } = (await checked.json()) as { validation: { issues: Issue[] } };
  expect(validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  const saved = await request.put(`/api/v1/designs/${world.designId}`, {
    headers: world.auth,
    data: { scene: sceneOf(items), baseVersion: world.version },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  world.version = ((await saved.json()) as { version: number }).version;
}

/** Runs `fn(useEditorStore)` inside the page. */
async function storeEval<T>(page: Page, fn: (store: any) => T | Promise<T>, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ src, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('store', 'arg', `return (${src})(store, arg)`)(useEditorStore, arg);
    },
    { src: fn.toString(), arg },
  );
}

async function openEditor(page: Page) {
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    world.token,
  );
  await page.goto(`/editor/${world.designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => storeEval(page, (s) => !!s.getState().scene), { timeout: 20_000 }).toBe(true);
  // The plan's placement limit arrives with the account; adding on top needs it.
  await expect.poll(() => storeEval(page, (s) => s.getState().placementLimit !== undefined), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(2500); // models and canvas settle
}
const select = (page: Page, id: string) => storeEval(page, (s: any, id: string) => s.getState().select(id), id);
const guestsOf = (page: Page, hostId: string) =>
  storeEval(
    page,
    (s: any, hostId: string) =>
      s
        .getState()
        .scene.items.filter((i: any) => i.parentItemId === hostId)
        .map((i: any) => ({ id: i.id, productId: i.productId, anchor: i.anchor, y: i.position.y })),
    hostId,
  );
const shot = (page: Page, name: string) => page.screenshot({ path: `${EVIDENCE}${name}-${test.info().project.name}.png` });
const phone360 = async (page: Page) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(800);
};
const isMobile = () => test.info().project.name === 'mobile';
/** A replacement opens on "Benzer ürünler"; the product is searched in the full catalogue tab (an add has no tabs). */
async function searchCatalogue(page: Page, text: string) {
  const search = page.getByRole('searchbox');
  await expect(search).toBeVisible();
  const all = page.getByRole('tab', { name: /Tüm katalog/ });
  if (await all.count()) await all.click();
  await search.fill(text);
}

test('a sofa with two cushions: open the list, pick a row, go back to the carrier, remove one', async ({ page, request }) => {
  await saveScene(request, [sofa(), cushion('c1', 1.65), cushion('c2', 2.55)]);
  await openEditor(page);
  if (isMobile()) await phone360(page);
  await select(page, 'sofa');

  const toolbar = page.getByRole('toolbar');
  const button = page.getByTestId('guests-button');
  await expect(button).toBeVisible();
  await expect(button).toHaveAccessibleName('Üzerindekiler, 2 ürün');
  await expect(page.getByTestId('guests-count')).toHaveText('2');
  // The toolbar wraps at 360 px but stays inside the screen.
  const box = (await toolbar.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  await shot(page, 'toolbar-with-guests' + (isMobile() ? '-360' : ''));
  await toolbar.screenshot({ path: `${EVIDENCE}toolbar-with-guests-toolbar-${test.info().project.name}.png` });

  await button.click();
  const panel = page.getByTestId('guests-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Üzerindekiler' })).toBeVisible();
  await expect(page.getByTestId('guest-row')).toHaveCount(2);
  await expect(page.getByTestId('guest-row').first()).toContainText(world.names.cushion);
  await expect(page.getByTestId('guest-row').first()).toContainText(/1\.999/);
  await expect(button).toHaveCount(0); // the toolbar is hidden while the sheet is open
  expect(await storeEval(page, (s) => s.getState().sheet)).toBe('guests');
  await shot(page, 'guest-list-open' + (isMobile() ? '-360' : ''));

  // Hovering a row highlights that guest in 3D (the store's hover).
  await page.getByTestId('guest-row').nth(1).hover();
  if (!isMobile()) expect(await storeEval(page, (s) => s.getState().hoveredItemId)).toBe('c2');

  // A row body selects the cushion and closes the sheet; its toolbar shows "Taşıyıcı".
  await page.getByTestId('guest-select').first().click();
  await expect(panel).toHaveCount(0);
  expect(await storeEval(page, (s) => s.getState().selectedId)).toBe('c1');
  const carrier = page.getByTestId('carrier-button');
  await expect(carrier).toBeVisible();
  await expect(carrier).toHaveAccessibleName(/Taşıyıcı/);
  await expect(page.getByTestId('guests-button')).toHaveCount(0);
  await shot(page, 'guest-toolbar-carrier' + (isMobile() ? '-360' : ''));
  await carrier.click();
  expect(await storeEval(page, (s) => s.getState().selectedId)).toBe('sofa');
  await expect(page.getByTestId('guests-button')).toBeFocused();

  // Remove one cushion from the list: one undo step, the list stays open and shows one row.
  const past = await storeEval(page, (s) => s.getState().past.length);
  await page.getByTestId('guests-button').click();
  await page.getByTestId('guest-remove').first().click();
  await expect(page.getByTestId('guest-row')).toHaveCount(1);
  expect(await storeEval(page, (s) => s.getState().past.length)).toBe(past + 1);
  expect((await guestsOf(page, 'sofa')).map((g: any) => g.id)).toEqual(['c2']);
  await expect(panel).toBeVisible();

  // Escape closes the list and focus returns to the toolbar button.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('guests-button')).toBeFocused();
});

test('a table with a vase: replace the vase from the list and it stays on the table', async ({ page, request }) => {
  await saveScene(request, [table(), vase()]);
  await openEditor(page);
  await select(page, 'table');
  await page.getByTestId('guests-button').click();
  await expect(page.getByTestId('guest-row')).toHaveCount(1);
  await expect(page.getByTestId('guest-row')).toContainText(world.names.vase);

  await page.getByTestId('guest-replace').click();
  await expect(page.getByTestId('guests-panel')).toHaveCount(0);
  const search = page.getByRole('searchbox');
  await searchCatalogue(page, world.names.cushion);
  const card = page.locator(`[data-product-id="${world.ids.cushion}"]`);
  await expect(card).toBeVisible();
  await shot(page, 'replace-from-list-catalogue');
  await card.getByRole('button').first().click();

  // The list is back on the same host, and the replacement is a guest of the table.
  await expect(page.getByTestId('guests-panel')).toBeVisible();
  await expect(page.getByTestId('guest-row')).toHaveCount(1);
  await expect(page.getByTestId('guest-row')).toContainText(world.names.cushion);
  expect(await guestsOf(page, 'table')).toEqual([expect.objectContaining({ id: 'vase', productId: world.ids.cushion, anchor: 'SURFACE' })]);
  expect(await storeEval(page, (s) => s.getState().selectedId)).toBe('table');
  expect(await storeEval(page, (s) => s.getState().validation.issues.filter((i: any) => i.severity === 'BLOCK').length)).toBe(0);
  await shot(page, 'replace-from-list-back');

  // Cancelling a replace (the X of the catalogue) also returns to the list.
  await page.getByTestId('guest-replace').click();
  await expect(search).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('guests-panel')).toBeVisible();
});

test('a sofa without guests: the empty state, and "Üstüne ekle" offers only what a sofa carries', async ({ page, request }) => {
  await saveScene(request, [sofa()]);
  await openEditor(page);
  if (isMobile()) await phone360(page);
  await select(page, 'sofa');
  const button = page.getByTestId('guests-button');
  await expect(button).toHaveAccessibleName('Üzerindekiler');
  await expect(page.getByTestId('guests-count')).toHaveCount(0);
  const box = (await page.getByRole('toolbar').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await shot(page, 'toolbar-without-guests' + (isMobile() ? '-360' : ''));

  await button.click();
  await expect(page.getByTestId('guest-row')).toHaveCount(0);
  await expect(page.getByTestId('guests-panel')).toContainText('Üzerinde henüz ürün yok.');
  await shot(page, 'guest-list-empty' + (isMobile() ? '-360' : ''));

  await page.getByTestId('guest-add').click();
  const search = page.getByRole('searchbox');
  await expect(search).toBeVisible();
  // A sofa carries cushions only: the vase is not offered, the cushion is.
  await search.fill(world.names.vase);
  await expect(page.getByText(/3D modeli olan ürün yok/)).toBeVisible(); // the vase is filtered out: nothing is left
  await expect(page.locator(`[data-product-id="${world.ids.vase}"]`)).toHaveCount(0);
  await search.fill(world.names.cushion);
  const card = page.locator(`[data-product-id="${world.ids.cushion}"]`);
  await expect(card).toBeVisible();
  await shot(page, 'add-on-top-catalogue' + (isMobile() ? '-360' : ''));
  await card.getByRole('button').first().click();

  // The list comes back, with the new cushion marked, on the seat plane of the sofa.
  await expect(page.getByTestId('guests-panel')).toBeVisible();
  await expect(page.getByTestId('guest-row')).toHaveCount(1);
  await expect(page.getByTestId('guest-row')).toHaveAttribute('data-new', 'true');
  const guests = await guestsOf(page, 'sofa');
  expect(guests).toHaveLength(1);
  expect(guests[0]).toMatchObject({ productId: world.ids.cushion, anchor: 'SURFACE' });
  expect(guests[0]!.y).toBeGreaterThan(0.2);
  expect(guests[0]!.y).toBeLessThan(0.65);
  await shot(page, 'guest-list-after-add' + (isMobile() ? '-360' : ''));

  // A second cushion lands beside the first, not on it.
  await page.getByTestId('guest-add').click();
  await search.fill(world.names.cushion);
  await page.locator(`[data-product-id="${world.ids.cushion}"]`).getByRole('button').first().click();
  await expect(page.getByTestId('guest-row')).toHaveCount(2);
  const both = await storeEval(page, (s) => s.getState().scene.items.filter((i: any) => i.parentItemId === 'sofa').map((i: any) => i.position));
  expect(Math.hypot(both[0].x - both[1].x, both[0].z - both[1].z)).toBeGreaterThan(0.15);
  expect(await storeEval(page, (s) => s.getState().validation.issues.filter((i: any) => i.severity === 'BLOCK').length)).toBe(0);
});

test('a cushion on a sofa cannot be replaced by a vase: the replace list leaves vases out and the store refuses', async ({ page, request }) => {
  await saveScene(request, [sofa(), cushion('c1', 2.1)]);
  await openEditor(page);
  await select(page, 'sofa');
  await page.getByTestId('guests-button').click();
  await page.getByTestId('guest-replace').click();
  await searchCatalogue(page, world.names.vase);
  await expect(page.getByText(/3D modeli olan ürün yok|Aramanızla eşleşen ürün yok/)).toBeVisible();
  await expect(page.locator(`[data-product-id="${world.ids.vase}"]`)).toHaveCount(0);
  const refused = await storeEval(
    page,
    async (store: any, vaseId: string) => {
      const [product] = await (await fetch(`/api/v1/products/batch?ids=${vaseId}`)).json();
      const result = store.getState().replaceItem('c1', product);
      return { result, productId: store.getState().scene.items.find((i: any) => i.id === 'c1').productId };
    },
    world.ids.vase,
  );
  expect(refused.result).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
  expect(refused.productId).toBe(world.ids.cushion);
});
