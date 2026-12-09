/* eslint-disable @typescript-eslint/no-explicit-any -- the editor store is reached through a dynamic import inside the page, so it is untyped here */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { keepModuleEntries } from './moduleEntries';
import { seedAdminPassword } from './seedAccounts';

/**
 * Task 63 placement rules, end to end against the real API (validation + save) and the editor (pills).
 * The seed has no cushion, vase or air conditioner, so an approved vendor lists them with a generated Tier 2
 * model (the worker must run). Items are placed by scene (the same PUT /designs/:id the editor makes) because a
 * synthetic pointer drag does not reach react-three-fiber here; the editor store is driven for the in-page checks.
 * Evidence: docs/tasks/63-evidence/*.png.
 */
test.beforeEach(keepModuleEntries);
test.describe.configure({ mode: 'serial' });

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const EVIDENCE = fileURLToPath(new URL('../../../docs/tasks/63-evidence/', import.meta.url));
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
  details?: { kind?: string; reason?: string; a?: string; b?: string };
}

async function login(
  request: APIRequestContext,
  email: string,
  password: string,
): Promise<Headers> {
  const response = await request.post('/api/v1/auth/login', { data: { email, password } });
  expect(response.ok()).toBeTruthy();
  return {
    Authorization: `Bearer ${((await response.json()) as { accessToken: string }).accessToken}`,
  };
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
  const email = `e2e-rules-vendor-${stamp()}@test.local`;
  const registration = await request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'E2E Kurallar',
      email,
      password: 'password123',
      companyName: `E2E Kurallar ${stamp()}`,
      taxId: '1234567890',
      privacyConsent: true,
      location: { name: 'Merkez', address: 'Test Cad. 10', city: 'İstanbul' },
    },
  });
  expect(registration.ok()).toBeTruthy();
  const admin = await login(request, 'admin@keyif.local', seedAdminPassword());
  const pending = await request.get(
    `/api/v1/admin/vendors?status=PENDING&q=${encodeURIComponent(email)}`,
    { headers: admin },
  );
  const { items } = (await pending.json()) as { items: { id: string; user: { email: string } }[] };
  const vendor = items.find((v) => v.user.email === email);
  expect(vendor).toBeTruthy();
  expect(
    (
      await request.post(`/api/v1/admin/vendors/${vendor!.id}/approve`, {
        headers: admin,
        data: {},
      })
    ).ok(),
  ).toBeTruthy();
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
  const parametric = await request.post(`/api/v1/vendor/products/${id}/assets/parametric`, {
    headers,
    data: {},
  });
  expect(parametric.ok(), await parametric.text()).toBeTruthy();
  const { id: assetId } = (await parametric.json()) as { id: string };
  await expect
    .poll(
      async () =>
        (
          (await (
            await request.get(`/api/v1/vendor/products/${id}/assets/${assetId}`, { headers })
          ).json()) as { status: string }
        ).status,
      { message: 'parametric model generated (is the worker running?)', timeout: 60_000 },
    )
    .toBe('VALIDATED');
  expect(
    (await request.post(`/api/v1/vendor/products/${id}/activate`, { headers })).ok(),
  ).toBeTruthy();
  return id;
}

interface World {
  auth: Headers;
  token: string;
  roomId: string;
  designId: string;
  version: number;
  ids: Record<'sofa' | 'painting' | 'cushion' | 'vase' | 'ac', string>;
}
let world: World;

const item = (
  id: string,
  productId: string,
  anchor: string,
  x: number,
  y: number,
  z: number,
  extra: Record<string, unknown> = {},
) => ({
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
const wallItem = (id: string, productId: string, x: number, y: number, depth: number) =>
  item(id, productId, 'WALL', x, y, depth / 2, { wallIndex: 0 });
const sceneOf = (items: unknown[]) => ({ schemaVersion: 1, roomId: world.roomId, items });

test.beforeAll(async ({ playwright }, testInfo) => {
  test.setTimeout(240_000);
  const request = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL! });
  const vendor = await approvedVendor(request);
  const [cushion, vase, ac] = [
    await publishProduct(request, vendor, 'kirlent', 'SURFACE', {
      name: `E2E Kırlent ${stamp()}`,
      width: 0.45,
      depth: 0.15,
      height: 0.45,
    }),
    await publishProduct(request, vendor, 'vazo-obje', 'SURFACE', {
      name: `E2E Vazo ${stamp()}`,
      width: 0.2,
      depth: 0.2,
      height: 0.3,
    }),
    await publishProduct(request, vendor, 'klima', 'WALL', {
      name: `E2E Klima ${stamp()}`,
      width: 0.9,
      depth: 0.2,
      height: 0.3,
    }),
  ];
  const idOf = async (slug: string) =>
    ((await (await request.get(`/api/v1/products/${slug}`)).json()) as { id: string }).id;
  const registration = await request.post('/api/v1/auth/register', {
    data: {
      name: 'Rules Test',
      email: `e2e-rules-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  const room = await request.post('/api/v1/rooms/rect', {
    headers: auth,
    data: { name: 'Kurallar salonu', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await request.post('/api/v1/designs', {
    headers: auth,
    data: { roomId, name: 'Kurallar' },
  });
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  world = {
    auth,
    token: accessToken,
    roomId,
    designId,
    version,
    ids: {
      sofa: await idOf('mercan-ikili-kanepe'),
      painting: await idOf('sessiz-sahil-tablo'),
      cushion,
      vase,
      ac,
    },
  };
  await request.dispose();
});

async function check(request: APIRequestContext, items: unknown[]) {
  const response = await request.post(`/api/v1/designs/${world.designId}/check`, {
    headers: world.auth,
    data: { scene: sceneOf(items) },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return ((await response.json()) as { validation: { ok: boolean; issues: Issue[] } }).validation;
}
async function save(request: APIRequestContext, items: unknown[]) {
  const response = await request.put(`/api/v1/designs/${world.designId}`, {
    headers: world.auth,
    data: { scene: sceneOf(items), baseVersion: world.version },
  });
  if (response.ok()) world.version = ((await response.json()) as { version: number }).version;
  return response;
}
const sofa = () => item('sofa', world.ids.sofa, 'FLOOR', 2.1, 0, 0.45);
const guest = (id: string, product: string, y: number) =>
  item(id, product, 'SURFACE', 2.1, y, 0.45, { parentItemId: 'sofa' });

async function openEditor(page: Page) {
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    world.token,
  );
  await page.goto(`/editor/${world.designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect
    .poll(() => storeEval(page, (s) => !!s.getState().scene), { timeout: 20_000 })
    .toBe(true);
  await page.waitForTimeout(2500); // models and canvas settle
}
/** Runs `fn(useEditorStore)` inside the page. */
async function storeEval<T>(
  page: Page,
  fn: (store: any) => T | Promise<T>,
  arg?: unknown,
): Promise<T> {
  return page.evaluate(
    async ({ src, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      return new Function('store', 'arg', `return (${src})(store, arg)`)(useEditorStore, arg);
    },
    { src: fn.toString(), arg },
  );
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${EVIDENCE}${name}-${test.info().project.name}.png` });

test('a cushion rests on the sofa seat; above the sofa or a vase it is refused', async ({
  page,
  request,
}) => {
  const seat = await check(request, [sofa(), guest('k', world.ids.cushion, 0.42)]);
  expect(seat.issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
  expect((await save(request, [sofa(), guest('k', world.ids.cushion, 0.42)])).ok()).toBeTruthy();

  const floating = await check(request, [sofa(), guest('k', world.ids.cushion, 1.3)]);
  expect(floating.issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({
    severity: 'BLOCK',
    details: { reason: 'base-height' },
  });
  const vase = await check(request, [sofa(), guest('v', world.ids.vase, 0.42)]);
  expect(vase.issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({
    severity: 'BLOCK',
    details: { reason: 'host-disabled' },
  });

  await openEditor(page);
  await expect(page.getByText(/uygun bir yüzeye/)).toHaveCount(0);
  await shot(page, 'cushion-sofa');

  // Catalogue path: the cushion is added with the store action the catalogue card calls; the sofa is its only host.
  const placed = await storeEval(page, async (store: any) => {
    const state = store.getState();
    const product =
      state.products[
        Object.keys(state.products).find(
          (id: string) => state.products[id].categorySlug === 'kirlent',
        )!
      ];
    const r = state.addItem(product);
    const preview = store.getState().surfacePick?.preview ?? null;
    const ok = store.getState().placeSurface();
    const items = store.getState().scene.items.filter((i: any) => i.anchor === 'SURFACE');
    return {
      r: r.ok,
      ok,
      preview: preview && { y: preview.position.y, host: preview.parentItemId },
      ys: items.map((i: any) => i.position.y),
    };
  });
  expect(placed.r).toBe(true);
  expect(placed.preview?.host).toBe('sofa');
  expect(placed.preview!.y).toBeGreaterThan(0.2);
  expect(placed.preview!.y).toBeLessThan(0.65);
  await shot(page, 'cushion-added-from-catalogue');
});

test('a vase is not offered the sofa as a host', async ({ page }) => {
  await openEditor(page);
  const result = await storeEval(
    page,
    async (store: any) => {
      const state = store.getState();
      const before = state.scene.items.length;
      const [product] = await (await fetch(`/api/v1/products/batch?ids=${arg}`)).json();
      const r = state.addItem(product);
      return {
        ok: r.ok,
        pick: !!store.getState().surfacePick,
        before,
        after: store.getState().scene.items.length,
      };
    },
    world.ids.vase,
  );
  expect(result.pick).toBe(false);
  expect(result.after).toBe(result.before);
  await shot(page, 'vase-refused');
});

test('two wall items overlap: BLOCK that cannot be saved; moved apart it saves', async ({
  page,
  request,
}) => {
  const painting = wallItem('painting', world.ids.painting, 2.1, 1.4, 0.04);
  const overlapping = [painting, wallItem('ac', world.ids.ac, 2.2, 1.5, 0.2)];
  const result = await check(request, overlapping);
  const issue = result.issues.find((i) => i.code === 'ITEM_OVERLAP');
  expect(issue).toMatchObject({ severity: 'BLOCK', details: { kind: 'wall' } });
  expect(issue!.details!.a).toBeTruthy();
  expect(result.ok).toBe(false);
  expect((await save(request, overlapping)).status()).toBe(400);

  const apart = [painting, wallItem('ac', world.ids.ac, 2.1, 2.2, 0.2)];
  expect((await check(request, apart)).issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  expect((await save(request, apart)).ok()).toBeTruthy();

  // Editor: dragging the AC over the painting shows the error pill naming both items; moving it back clears it.
  await openEditor(page);
  await storeEval(page, (store: any) =>
    store
      .getState()
      .commit((s: any) => ({
        ...s,
        items: s.items.map((i: any) =>
          i.id === 'ac' ? { ...i, position: { ...i.position, x: 2.2, y: 1.5 } } : i,
        ),
      })),
  );
  await expect(page.getByText(/duvarda üst üste biniyor/).first()).toBeVisible();
  await shot(page, 'wall-overlap-block');
  await storeEval(page, (store: any) =>
    store
      .getState()
      .commit((s: any) => ({
        ...s,
        items: s.items.map((i: any) =>
          i.id === 'ac' ? { ...i, position: { ...i.position, x: 2.1, y: 2.2 } } : i,
        ),
      })),
  );
  await expect
    .poll(() =>
      storeEval(
        page,
        (s: any) =>
          s.getState().validation.issues.filter((i: any) => i.code === 'ITEM_OVERLAP').length,
      ),
    )
    .toBe(0);
});

test('a painting behind the sofa warns; above the backrest it passes', async ({
  page,
  request,
}) => {
  const behind = [sofa(), wallItem('painting', world.ids.painting, 2.1, 0.3, 0.04)];
  const warned = await check(request, behind);
  expect(warned.issues.find((i) => i.code === 'ITEM_OVERLAP')).toMatchObject({
    severity: 'WARNING',
    details: { kind: 'wall-floor' },
  });
  expect(warned.ok).toBe(true);
  const above = [sofa(), wallItem('painting', world.ids.painting, 2.1, 1.3, 0.04)];
  expect((await check(request, above)).issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  expect((await save(request, above)).ok()).toBeTruthy();

  await openEditor(page);
  await storeEval(page, (store: any) =>
    store
      .getState()
      .commit((s: any) => ({
        ...s,
        items: s.items.map((i: any) =>
          i.id === 'painting' ? { ...i, position: { ...i.position, y: 0.3 } } : i,
        ),
      })),
  );
  await expect(page.getByText(/içine ya da arkasına/).first()).toBeVisible();
  await shot(page, 'art-behind-sofa-warning');
  await storeEval(page, (store: any) =>
    store
      .getState()
      .commit((s: any) => ({
        ...s,
        items: s.items.map((i: any) =>
          i.id === 'painting' ? { ...i, position: { ...i.position, y: 1.3 } } : i,
        ),
      })),
  );
  await expect
    .poll(() =>
      storeEval(
        page,
        (s: any) =>
          s.getState().validation.issues.filter((i: any) => i.code === 'ITEM_OVERLAP').length,
      ),
    )
    .toBe(0);
  await shot(page, 'art-above-sofa-clean');
});
