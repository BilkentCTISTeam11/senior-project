/* eslint-disable @typescript-eslint/no-explicit-any -- the editor store is reached through a dynamic import inside the page, so it is untyped here */
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

/**
 * Shared world helpers of the bedding specs (66-D bedding-fit.spec.ts, 66-E bedding-drape.spec.ts): an approved vendor lists beds with
 * generated parametric models, the SIZE-family products of the catalogue window's fixture (`apps/web/e2e/fixtures/bedding-family.sql`,
 * ids `e2e-bedfam-*`) are placed on them, and the store is read through the `inPage` pattern of the other specs.
 */
export const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
export interface CategoryNode {
  id: string;
  slug: string;
  children: CategoryNode[];
}
export type Headers = Record<string, string>;
export interface Issue {
  code: string;
  severity: string;
  itemIds: string[];
  details?: { reason?: string };
}

export async function login(request: APIRequestContext, email: string, password: string): Promise<Headers> {
  const response = await request.post('/api/v1/auth/login', { data: { email, password } });
  expect(response.ok(), 'login (does the scratch database hold the dev admin?)').toBeTruthy();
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

export async function approvedVendor(request: APIRequestContext): Promise<Headers> {
  const email = `e2e-bedding-vendor-${stamp()}@test.local`;
  const registration = await request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'E2E Yatak Tekstili',
      email,
      password: 'password123',
      companyName: `E2E Yatak Tekstili ${stamp()}`,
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

export async function publishProduct(
  request: APIRequestContext,
  headers: Headers,
  categorySlug: string,
  anchorType: string,
  fields: { name: string; width: number; depth: number; height: number },
): Promise<string> {
  // The bedding categories are "thin" (fewer than 2 cards) and stay out of the public tree: ask for the sparse one.
  const tree = await request.get('/api/v1/categories?sparse=1');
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

/** The fixture's product ids (`bedding-family.sql`: id = slug). The 90..180 numbers are the bed widths the members are cut for. */
export const FIXTURE = {
  duvet: (w: 90 | 100 | 120 | 140 | 160 | 180) => `e2e-bedfam-yorgan-nevresim-ranforce-gri-${w}`,
  sheet: (w: 90 | 100 | 120 | 140 | 160 | 180) => `e2e-bedfam-carsaf-ranforce-gri-${w}`,
  pillow1: 'e2e-bedfam-yastik-ranforce-gri-1adet',
  pillow2: 'e2e-bedfam-yastik-ranforce-gri-2li',
  throwSmall: 'e2e-bedfam-battaniye-orgu-krem-kucuk',
  throwBig: 'e2e-bedfam-battaniye-orgu-krem-buyuk',
};
/** The fixture's measured numbers (drape side / foot / down, outer depth and fold footprint), from `bedding-family.sql`. */
export const DUVET160 = { down: 0.096634, foot: 0.166616, depth: 1.627501, height: 0.226071, fold: { width: 1.0, depth: 0.55, height: 0.24 } };
export const DUVET120 = { down: 0.09476 };
export const DUVET90 = { fold: { width: 0.775, depth: 0.5375, height: 0.24 } };
export const SHEET160 = { down: 0.233, depth: 2.014, height: 0.24 };
export const PILLOW = { depth: 0.5 };
/** Beds are soft hosts with the seat at 0.9 x their height (the low-model rule, below 0.6 m). */
export const SEAT_FRACTION = 0.9;

const FAMILIES: Record<string, string[]> = {
  duvet: ([90, 100, 120, 140, 160, 180] as const).map(FIXTURE.duvet),
  sheet: ([90, 100, 120, 140, 160, 180] as const).map(FIXTURE.sheet),
  pillow: [FIXTURE.pillow1, FIXTURE.pillow2],
  throw: [FIXTURE.throwSmall, FIXTURE.throwBig],
};

/**
 * The fixture's GLB urls are placeholders (http://localhost:5274/cv224-assets/...): aborted, so the scene stays quiet. The family read
 * `GET /products/:id/family` takes a UUID (ParseUUIDPipe) and the fixture ids are slugs, so the API answers 400 for them: it is answered
 * here with the members the fixture holds (the only part the editor's size pick reads), so the pick runs on the real batch data.
 */
export async function routeFixture(page: Page) {
  await page.route('http://localhost:5274/**', (route) => route.abort());
  await page.route('**/products/e2e-bedfam-*/family', (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(-2)[0]!);
    const members = Object.values(FAMILIES).find((ids) => ids.includes(id));
    return route.fulfill({
      json: members
        ? { familyId: `fixture-${members[0]}`, selectedProductId: id, members: members.map((productId, i) => ({ productId, label: productId, axis: 'SIZE', available: true, has3d: true, sortOrder: i })) }
        : null,
    });
  });
}

/** Runs `fn(useEditorStore)` inside the page. */
export async function storeEval<T>(page: Page, fn: (store: any) => T | Promise<T>, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ src, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('store', 'arg', `return (${src})(store, arg)`)(useEditorStore, arg);
    },
    { src: fn.toString(), arg },
  );
}

/** Reads a module of the running app (same instance the app uses) inside the page and calls `fn(module, arg)`. */
export async function moduleEval<T>(page: Page, file: string, fn: (mod: any, arg: any) => T | Promise<T>, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ file, src, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const url = resources.find((n) => n.includes(file));
      if (!url) throw new Error(`module ${file} is not loaded in the page`);
      const mod = await import(/* @vite-ignore */ url);
      return new Function('mod', 'arg', `return (${src})(mod, arg)`)(mod, arg);
    },
    { file, src: fn.toString(), arg },
  );
}

export async function openEditor(page: Page, token: string, designId: string) {
  await page.goto('/');
  await page.evaluate((t) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })), token);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => storeEval(page, (s) => !!s.getState().scene), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => storeEval(page, (s) => s.getState().placementLimit !== undefined), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(2500); // models and canvas settle
}
/** On touch a finger on an unselected item orbits the camera (task 65): the host is selected through the store, as guest-list.spec.ts does. */
export const select = (page: Page, id: string) => storeEval(page, (s: any, id: string) => s.getState().select(id), id);
export const phone360 = async (page: Page) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(800);
};

/** Every item of the scene that is a guest of `hostId`, with the store's dims of its product. */
export const guestsOf = (page: Page, hostId = 'bed') =>
  storeEval(
    page,
    (s: any, hostId: string) => {
      const state = s.getState();
      return state.scene.items
        .filter((i: any) => i.parentItemId === hostId)
        .map((i: any) => {
          const p = state.products[i.productId];
          return { id: i.id, productId: i.productId, fold: i.fold === true, x: i.position.x, y: i.position.y, z: i.position.z, rotationY: i.rotationY, width: p.width, depth: p.depth, height: p.height };
        });
    },
    hostId,
  );
export const issuesOf = (page: Page) => storeEval(page, (s: any) => s.getState().validation.issues.map((i: any) => ({ code: i.code, severity: i.severity, reason: i.details?.reason })));
export const blocksOf = async (page: Page) => (await issuesOf(page)).filter((i: any) => i.severity === 'BLOCK');

/**
 * What the catalogue's "add" does for a bedding product, with a chosen size member: reads the size family first (so the pick sees the
 * siblings), fetches the product batch like the catalogue and calls `addOnTop`. `prefetch: false` places the member as chosen (family uncached).
 */
export async function addMemberOnTop(page: Page, hostId: string, productId: string, prefetch = true) {
  return page.evaluate(
    async ({ hostId, productId, prefetch }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const find = (f: string) => resources.find((n) => n.includes(f))!;
      const { useEditorStore } = await import(/* @vite-ignore */ find('/src/editor/editor.store.ts'));
      const { prefetchBeddingFamily } = await import(/* @vite-ignore */ find('/src/editor/beddingPrefetch.ts'));
      const { fetchProductsBatch } = await import(/* @vite-ignore */ find('/src/editor/editor.api.ts'));
      const [product] = await fetchProductsBatch([productId]);
      if (!product) throw new Error(`product ${productId} is not in the batch`);
      useEditorStore.getState().addProducts([product]);
      if (prefetch) await prefetchBeddingFamily(product);
      const before = useEditorStore.getState().scene.items.length;
      const result = useEditorStore.getState().addOnTop(hostId, useEditorStore.getState().products[productId]);
      return { result, before, after: useEditorStore.getState().scene.items.length, notice: useEditorStore.getState().placementNotice };
    },
    { hostId, productId, prefetch },
  );
}

/** What the editor's bed replace does: reads the size families of the bed's guests, then `replaceItem`. Returns the result and the past length before. */
export async function replaceBed(page: Page, hostId: string, productId: string) {
  return page.evaluate(
    async ({ hostId, productId }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const find = (f: string) => resources.find((n) => n.includes(f))!;
      const { useEditorStore } = await import(/* @vite-ignore */ find('/src/editor/editor.store.ts'));
      const { prefetchGuestFamilies } = await import(/* @vite-ignore */ find('/src/editor/beddingPrefetch.ts'));
      const { fetchProductsBatch } = await import(/* @vite-ignore */ find('/src/editor/editor.api.ts'));
      const [product] = await fetchProductsBatch([productId]);
      useEditorStore.getState().addProducts([product]);
      await prefetchGuestFamilies(hostId);
      const pastBefore = useEditorStore.getState().past.length;
      const result = useEditorStore.getState().replaceItem(hostId, useEditorStore.getState().products[productId]);
      return { result, pastBefore, pastAfter: useEditorStore.getState().past.length };
    },
    { hostId, productId },
  );
}
