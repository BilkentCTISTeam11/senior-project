import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { openEditor, setup, stamp, startStorage, storageItems, store, viewOffset, viewStore, waitForR3f } from './storageEditor';

test.beforeEach(keepModuleEntries);

/**
 * CV3-09s-6 §7: a catalogue product (a vase) on the lower shelves of a storage module, end to end on the real API (storage
 * flags on, the Renoda storage line seeded): pick from the catalogue → tap a lower shelf → place (saved `shelf`, y = the cell
 * floor, that cell's fill gone) → an interior edit that removes the shelf re-seats it with the notice → undo → save + reload
 * keeps it; desktop drags it between shelves, the phone (iPhone 15 project) taps and steps ‹ ›. Door gating (provisional
 * policy `closedFronts: 'while-open'`): a hinged or sliding wardrobe offers its shelves only while they are open in the view.
 * Desktop and `iphone` only: the Pixel `mobile` project is the same phone path on another viewport and is not run here.
 */

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
type Headers = Record<string, string>;
interface CategoryNode { id: string; slug: string; children: CategoryNode[] }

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

/**
 * A small vase published by an approved vendor with a generated parametric model, as guest-list.spec.ts builds its world (the
 * worker must run): the editor's catalogue lists only products with a 3D model.
 */
async function publishVase(request: APIRequestContext, name: string) {
  const email = `e2e-shelf-vendor-${stamp()}@test.local`;
  const registration = await request.post('/api/v1/auth/register-vendor', {
    data: {
      name: 'E2E Raf', email, password: 'password123', companyName: `E2E Raf ${stamp()}`, taxId: '1234567890', privacyConsent: true,
      location: { name: 'Merkez', address: 'Test Cad. 10', city: 'İstanbul' },
    },
  });
  expect(registration.ok()).toBeTruthy();
  const admin = await login(request, 'admin@keyif.local', 'admin12345');
  const pending = await request.get(`/api/v1/admin/vendors?status=PENDING&q=${encodeURIComponent(email)}`, { headers: admin });
  const vendor = ((await pending.json()) as { items: { id: string; user: { email: string } }[] }).items.find((v) => v.user.email === email);
  expect(vendor).toBeTruthy();
  expect((await request.post(`/api/v1/admin/vendors/${vendor!.id}/approve`, { headers: admin, data: {} })).ok()).toBeTruthy();
  const headers = await login(request, email, 'password123');
  const category = findSlug((await (await request.get('/api/v1/categories')).json()) as CategoryNode[], 'vazo-obje');
  expect(category, 'vazo-obje leaf').toBeTruthy();
  const created = await request.post('/api/v1/vendor/products', {
    headers,
    data: { name, width: 0.14, depth: 0.14, height: 0.22, categoryId: category!.id, price: 1999, anchorType: 'SURFACE' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  const image = await request.post(`/api/v1/vendor/products/${id}/images`, { headers, multipart: { file: { name: 'p.png', mimeType: 'image/png', buffer: PNG } } });
  expect(image.ok()).toBeTruthy();
  const parametric = await request.post(`/api/v1/vendor/products/${id}/assets/parametric`, { headers, data: {} });
  expect(parametric.ok(), await parametric.text()).toBeTruthy();
  const { id: assetId } = (await parametric.json()) as { id: string };
  await expect
    .poll(async () => ((await (await request.get(`/api/v1/vendor/products/${id}/assets/${assetId}`, { headers })).json()) as { status: string }).status, {
      message: 'parametric model generated (is the worker running?)',
      timeout: 60_000,
    })
    .toBe('VALIDATED');
  expect((await request.post(`/api/v1/vendor/products/${id}/activate`, { headers })).ok()).toBeTruthy();
  return id;
}

let vase: { id: string; name: string };
test.beforeAll(async ({ playwright }, info) => {
  test.skip(info.project.name === 'mobile', 'the phone path runs on the iphone project');
  test.setTimeout(120_000);
  const request = await playwright.request.newContext({ baseURL: info.project.use.baseURL! });
  const name = `E2E Raf Vazo ${stamp()}`;
  vase = { id: await publishVase(request, name), name };
  await request.dispose();
});

/** "Ürün ekle" → search → the vase's card: the host pick opens. */
async function pickVase(page: Page) {
  await page.getByRole('button', { name: 'Ürün ekle' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill(vase.name);
  await dialog.locator(`[data-product-id="${vase.id}"] button`).first().click();
  await expect(page.getByTestId('surface-picker')).toContainText('Yerleştir');
}

interface Box { pose: { position: { x: number; z: number }; rotationY: number }; x: [number, number]; z: [number, number]; y: [number, number] }
interface Spot { hostId: string; key: string; cell: number | null; bay: number | null; level: number | null; floorY: number; ceilingY: number; front: { x: number; y: number; z: number } | null; box: Box | null }

/** The pick's spots: host, level key (`b1z1:2` or `top`), and for a cell its front-centre world point. */
const pickSpots = (page: Page) =>
  store<{ index: number; spots: Spot[] } | null>(
    page,
    `const pick = s.getState().surfacePick;
     if (!pick) return null;
     return { index: pick.index, spots: pick.spots.map((spot) => {
       const c = spot.cell;
       if (!c) return { hostId: spot.hostId, key: 'top', cell: null, box: null, bay: null, level: null, floorY: spot.position.y, ceilingY: 0, front: null };
       const { position, rotationY } = c.pose;
       const cos = Math.cos(rotationY), sin = Math.sin(rotationY);
       const lx = (c.x[0] + c.x[1]) / 2, lz = c.z[1];
       return { hostId: spot.hostId, key: spot.shelf.zone + ':' + spot.shelf.cell, cell: spot.shelf.cell, bay: c.bay,
         box: { pose: { position: { x: position.x, z: position.z }, rotationY }, x: [c.x[0], c.x[1]], z: [c.z[0], c.z[1]], y: [c.floorY, c.ceilingY] }, level: spot.level ?? null, floorY: c.floorY, ceilingY: c.ceilingY,
         front: { x: position.x + lx * cos + lz * sin, y: (c.floorY + c.ceilingY) / 2, z: position.z - lx * sin + lz * cos } };
     }) };`,
  );

/** World → CSS px through the live camera. */
const project = (page: Page, p: { x: number; y: number; z: number }) =>
  page.evaluate(async (p) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const canvas = document.querySelector('canvas')!;
    const { camera } = _roots.get(canvas).store.getState();
    const rect = canvas.getBoundingClientRect();
    const v = new camera.position.constructor(p.x, p.y, p.z).project(camera);
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  }, p);

/** Waits until a world point stops moving on screen (the camera at rest), then returns its screen point. */
async function settled(page: Page, p: { x: number; y: number; z: number }) {
  let last = await project(page, p);
  await expect.poll(async () => { const q = await project(page, p); const moved = Math.hypot(q.x - last.x, q.y - last.y); last = q; return moved; }, { timeout: 10_000 }).toBeLessThan(0.5);
  return last;
}

async function touchTap(page: Page, p: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  await page.waitForTimeout(60);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Total instances the storage fill draws (books, boxes, ...). */
const fillCount = (page: Page) =>
  page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { scene } = _roots.get(document.querySelector('canvas')).store.getState();
    let shown = 0;
    scene.traverse((o: { name?: string; count?: number; visible?: boolean }) => {
      if (o.name?.startsWith('storage-fill-')) shown += o.count ?? 0;
    });
    return shown;
  });

/** Fill instances whose centre lies inside a cell box (host-local x/z, world y). */
const fillIn = (page: Page, box: Box) =>
  page.evaluate(async (box) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { scene, camera } = _roots.get(document.querySelector('canvas')).store.getState();
    const V = camera.position.constructor;
    const M = camera.matrixWorld.constructor;
    const cos = Math.cos(box.pose.rotationY), sin = Math.sin(box.pose.rotationY);
    let n = 0;
    scene.traverse((o: { name?: string; count?: number; isInstancedMesh?: boolean; getMatrixAt?(i: number, m: unknown): void; matrixWorld: { clone(): unknown } }) => {
      if (!o.name?.startsWith('storage-fill-') || !o.isInstancedMesh) return;
      for (let i = 0; i < (o.count ?? 0); i++) {
        const m = new M();
        o.getMatrixAt!(i, m);
        const p = new V().setFromMatrixPosition((m as { premultiply(w: unknown): unknown }).premultiply(o.matrixWorld)) as { x: number; y: number; z: number };
        const dx = p.x - box.pose.position.x, dz = p.z - box.pose.position.z;
        const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
        if (lx > box.x[0] && lx < box.x[1] && lz > box.z[0] - 0.01 && lz < box.z[1] + 0.01 && p.y > box.y[0] - 0.01 && p.y < box.y[1]) n++;
      }
    });
    return n;
  }, box);

interface Guest { id: string; parentItemId: string | null; anchor: string; shelf: { zone: string; cell: number } | null; y: number }
const vaseGuests = (page: Page) =>
  store<Guest[]>(page, `return s.getState().scene.items.filter((i) => i.productId === arg).map((i) => ({ id: i.id, parentItemId: i.parentItemId ?? null, anchor: i.anchor, shelf: i.shelf ?? null, y: i.position.y }));`, vase.id);

async function closeSheet(page: Page) {
  const sheet = page.getByTestId('storage-sheet');
  if (await sheet.isVisible()) {
    await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
    await expect(sheet).toBeHidden();
  }
  await expect.poll(() => viewOffset(page)).toBe(0);
}

async function save(page: Page, designId: string) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`) && r.request().postDataJSON()?.autosave !== true);
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok(), `${response.status()} ${await response.text()}`).toBeTruthy();
  return response.json() as Promise<{ scene: { items: { productId: string; shelf?: unknown; position: { y: number } }[] }; validation: { ok: boolean } }>;
}

/** Creates a storage run through the hub (`width: 'default'`: the family's standard width) and closes the sheet. */
async function createStorage(page: Page, card: 'bookcase' | 'wardrobe', type?: string, interior?: string) {
  const sheet = await startStorage(page, card, 1, { width: 'default', type, interior });
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  const modules = (await storageItems(page)).filter((i) => i.type.startsWith('STORAGE'));
  await closeSheet(page);
  return modules;
}

const label = (page: Page) => page.getByTestId('surface-pick-label');
const spotOf = (spots: Spot[], hostId: string, key: string) => spots.find((s) => s.hostId === hostId && s.key === key)!;
const currentKey = async (page: Page) => { const p = (await pickSpots(page))!; return p.spots[p.index]!.key; };

/** The guest's base centre a little above its floor, on screen (a grab point for a drag). */
const guestPoint = (page: Page, id: string) =>
  store<{ x: number; y: number; z: number }>(page, 'const i = s.getState().scene.items.find((i) => i.id === arg); return { x: i.position.x, y: i.position.y + 0.08, z: i.position.z };', id);

/** The banner's stepper is on top at its centre: nothing (the sheet, the rail) covers it. */
const onTop = (page: Page, name: string) =>
  page.getByRole('button', { name }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit) && r.top >= 0 && r.bottom <= window.innerHeight && r.width >= 43.5 && r.height >= 43.5;
  });

test('a vase on a lower bookcase shelf: pick, place, fill yields, an edit that removes the shelf re-seats it with a notice, undo, save + reload', async ({ page }, info) => {
  test.setTimeout(180_000);
  const phone = info.project.name === 'iphone';
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const modules = await createStorage(page, 'bookcase');
  expect(modules.length).toBeGreaterThanOrEqual(1);
  await expect.poll(() => fillCount(page)).toBeGreaterThan(0);
  const fill0 = await fillCount(page);

  await pickVase(page);
  const { spots } = (await pickSpots(page))!;
  const hostId = spots[0]!.hostId;
  // The host lists its top, then each open cell bottom first ("Bölüm n · Raf m").
  expect(spots.filter((s) => s.hostId === hostId).map((s) => s.key).slice(0, 3)).toEqual(['top', 'b1z1:0', 'b1z1:1']);
  // A lower shelf (Raf 2 or 3) whose cell holds fill now (the fill is seeded per module, so which cells have books varies).
  const lower = spots.filter((s) => s.hostId === hostId && (s.cell === 1 || s.cell === 2)).sort((a, b) => a.cell! - b.cell! || a.bay! - b.bay!);
  let target: Spot | undefined;
  for (const spot of lower) if ((await fillIn(page, spot.box!)) > 0) { target = spot; break; }
  expect(target, 'a lower shelf with fill').toBeTruthy();
  const t = target!;
  const [zone, cellText] = t.key.split(':') as [string, string];
  const k = Number(cellText);
  const below = spotOf(spots, hostId, `${zone}:${k - 1}`);
  const fillBefore = await fillIn(page, t.box!);
  const levelText = `Bölüm ${t.bay} · Raf ${t.level}`;
  if (phone) {
    // Tap the shelf below, then step › to the target; ‹ goes back. The banner names the level and nothing covers its steppers.
    await touchTap(page, await settled(page, below.front!));
    await expect.poll(() => currentKey(page)).toBe(below.key);
    await expect(label(page)).toContainText(`Bölüm ${below.bay} · Raf ${below.level}`);
    expect(await onTop(page, 'Sonraki yüzey')).toBe(true);
    expect(await onTop(page, 'Önceki yüzey')).toBe(true);
    await page.getByRole('button', { name: 'Sonraki yüzey' }).click();
    await expect(label(page)).toContainText(levelText);
    await page.getByRole('button', { name: 'Önceki yüzey' }).click();
    await expect(label(page)).toContainText(`Bölüm ${below.bay} · Raf ${below.level}`);
    await page.getByRole('button', { name: 'Sonraki yüzey' }).click();
    await expect.poll(() => currentKey(page)).toBe(t.key);
  } else {
    // A click on the shelf's front picks that cell.
    const p = await settled(page, t.front!);
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => currentKey(page)).toBe(t.key);
    await expect(label(page)).toContainText(levelText);
  }
  await expect(page.getByTestId('surface-picker').getByRole('button', { name: 'Yerleştir' })).toBeEnabled();
  await page.getByTestId('surface-picker').getByRole('button', { name: 'Yerleştir' }).click();
  await expect.poll(() => vaseGuests(page)).toHaveLength(1);
  const [guest] = await vaseGuests(page);
  expect(guest).toMatchObject({ parentItemId: hostId, anchor: 'SURFACE', shelf: { zone, cell: k } });
  expect(guest!.y).toBeCloseTo(t.floorY, 3);
  // The occupied cell's fill is gone; the other cells keep theirs.
  await expect.poll(() => fillIn(page, t.box!)).toBe(0);
  expect(await fillCount(page)).toBe(fill0 - fillBefore);
  expect(await store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)")).toEqual([]);
  // A tap (finger) or click on the vase selects the vase, not the bookcase whose envelope hit box stands in front of it.
  const at = await settled(page, await guestPoint(page, guest!.id));
  if (phone) await touchTap(page, at);
  else await page.mouse.click(at.x, at.y);
  await expect.poll(() => store<string | null>(page, 'return s.getState().selectedId')).toBe(guest!.id);

  // Interior edit: that bölüm down to no shelves. Its shelf (cell k) is gone once n < k: re-seated on a cell left, with the
  // notice, in the same undo step as the edit.
  await store(page, 's.getState().select(arg)', hostId);
  await page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Ayarla' }).click();
  const sheet = page.getByTestId('storage-sheet');
  await expect(sheet.getByTestId('storage-interior-editor')).toBeVisible();
  await sheet.getByTestId(`storage-zone-${zone}`).click();
  const panel = sheet.getByTestId('storage-zone-panel');
  const nOf = () => store<number>(page, 'return s.getState().scene.items.find((i) => i.id === arg.hostId).config.interior.bays[arg.bay - 1].zones[0].n', { hostId, bay: t.bay });
  const n0 = await nOf();
  for (let n = n0 - 1; n >= k; n--) {
    await panel.getByTestId('storage-count-minus').click();
    await expect.poll(nOf).toBe(n);
    expect((await vaseGuests(page))[0]!.shelf).toEqual({ zone, cell: k }); // still there, re-levelled
  }
  // The stepper coalesces presses into one undo entry, written STEP_COALESCE_MS (600 ms) after the last press: let the chain
  // above land, so the press that removes the shelf is a step of its own.
  await page.waitForTimeout(800);
  const past = await store<number>(page, 'return s.getState().past.length');
  await panel.getByTestId('storage-count-minus').click();
  await expect.poll(nOf).toBe(k - 1);
  await expect.poll(async () => (await vaseGuests(page))[0]!.shelf?.cell).toBeLessThan(k);
  expect(await store<string | null>(page, 'return s.getState().runNotice?.refusal.key ?? null')).toBe('editor.storage.shelf.reseated');
  await expect(page.getByText('1 ürün yeniden yerleştirildi').first()).toBeVisible();
  await expect.poll(() => store<number>(page, 'return s.getState().past.length')).toBe(past + 1);
  // Undo: the shelf and the guest on it come back in one step.
  await store(page, 's.getState().undo()');
  await expect.poll(nOf).toBe(k);
  await expect.poll(async () => (await vaseGuests(page))[0]!.shelf).toEqual({ zone, cell: k });
  await closeSheet(page);
  await viewStore(page, 'v.getState().closeAll()');

  // Save + reload: the shelf guest is still there (server-validated).
  const saved = await save(page, designId);
  expect(saved.validation.ok).toBe(true);
  expect(saved.scene.items.find((i) => i.productId === vase.id)!.shelf).toEqual({ zone, cell: k });
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
  await expect.poll(() => vaseGuests(page)).toEqual([expect.objectContaining({ id: guest!.id, shelf: { zone, cell: k } })]);
  await expect.poll(() => fillCount(page)).toBeGreaterThan(0);
});

test('desktop: drag a shelf guest from one shelf to another, undo puts it back', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'mouse drag');
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  await createStorage(page, 'bookcase');
  await pickVase(page);
  const { spots } = (await pickSpots(page))!;
  const hostId = spots[0]!.hostId;
  const raf2 = spotOf(spots, hostId, 'b1z1:1');
  const raf3 = spotOf(spots, hostId, 'b1z1:2');
  await page.mouse.click(...Object.values(await settled(page, raf2.front!)) as [number, number]);
  await expect.poll(() => currentKey(page)).toBe('b1z1:1');
  await page.getByTestId('surface-picker').getByRole('button', { name: 'Yerleştir' }).click();
  await expect.poll(() => vaseGuests(page)).toHaveLength(1);
  const fillOne = await fillCount(page);
  const [guest] = await vaseGuests(page);
  const past = await store<number>(page, 'return s.getState().past.length');
  // Drag: grab the vase, move over the third shelf's front, release.
  const from = await settled(page, await guestPoint(page, guest!.id));
  const to = await project(page, raf3.front!);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++) await page.mouse.move(from.x + ((to.x - from.x) * k) / 12, from.y + ((to.y - from.y) * k) / 12);
  await page.mouse.up();
  await expect.poll(async () => (await vaseGuests(page))[0]!.shelf).toEqual({ zone: 'b1z1', cell: 2 });
  const moved = (await vaseGuests(page))[0]!;
  expect(moved.y).toBeCloseTo(raf3.floorY, 3);
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(past + 1);
  // One cell reserved either way: the fill moved with the guest, the count is the same when the cells hold the same fill.
  await expect.poll(() => fillCount(page)).toBeGreaterThan(0);
  void fillOne;
  await page.getByRole('button', { name: 'Geri al' }).click();
  await expect.poll(async () => (await vaseGuests(page))[0]!.shelf).toEqual({ zone: 'b1z1', cell: 1 });
  void designId;
});

test('door gating (provisional while-open policy): hinged and sliding wardrobe shelves are offered only while open', async ({ page }) => {
  test.setTimeout(180_000);
  const { designId } = await setup(page);
  await openEditor(page, designId);
  const hinged = await createStorage(page, 'wardrobe', 'Kapaklı', 'Raflı');
  const ids = new Set(hinged.map((m) => m.id));
  await pickVase(page);
  const shelfKeys = async () => ((await pickSpots(page))?.spots ?? []).filter((s) => ids.has(s.hostId) && s.key !== 'top');
  // Closed: only the tops.
  expect(await shelfKeys()).toEqual([]);
  expect(((await pickSpots(page))!.spots).some((s) => ids.has(s.hostId) && s.key === 'top')).toBe(true);
  // Open one module: the open pick re-lists and offers that module's shelf cells; closing takes them away again.
  const host = hinged[0]!.id;
  await viewStore(page, 'v.getState().toggleItem(arg)', host);
  await expect.poll(async () => (await shelfKeys()).length).toBeGreaterThan(0);
  expect(new Set((await shelfKeys()).map((s) => s.hostId))).toEqual(new Set([host]));
  await viewStore(page, 'v.getState().closeAll()');
  await expect.poll(async () => (await shelfKeys()).length).toBe(0);
  await store(page, 's.getState().cancelSurfacePick()');
  await store(page, 's.getState().undo()');
  await expect.poll(async () => (await storageItems(page)).length).toBe(0);

  // Sliding: only the bay its panels expose.
  const sliding = await createStorage(page, 'wardrobe', 'Sürgülü', 'Raflı');
  const slidingIds = new Set(sliding.map((m) => m.id));
  await pickVase(page);
  const slidingShelves = async () => ((await pickSpots(page))?.spots ?? []).filter((s) => slidingIds.has(s.hostId) && s.key !== 'top');
  expect(await slidingShelves()).toEqual([]);
  const slide = sliding[0]!.id;
  await viewStore(page, 'v.getState().toggleItem(arg)', slide);
  const bay = await viewStore<number | null>(page, 'return v.getState().open[arg]?.exposedBay ?? null', slide);
  expect(bay).not.toBeNull();
  await expect.poll(async () => (await slidingShelves()).length).toBeGreaterThan(0);
  expect([...new Set((await slidingShelves()).map((s) => `${s.hostId}:${s.bay}`))]).toEqual([`${slide}:${bay}`]);
  void designId;
});
