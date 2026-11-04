import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Task 61-C/D: lowering a 285 cm room to 200 cm in "Odayı özelleştir" previews what happens to the design (too-tall
 * wardrobe, door above the ceiling, shortened chandelier, lowered wall item), asks "Yine de kaydet", and the design
 * still saves; then the chandelier's drop is dragged with the orange handle / typed in "Sarkma (cm)" and undone.
 * Review fixes: the armed state ("Kaydedilmedi." message, amber button, "Vazgeç", Enter submits) and the new copy.
 * Desktop and phone (touch drag on the enlarged target). Setup pattern as in mobile-editor-ux.spec.ts.
 *
 * Catalogue stand-ins (dev DB): the 218 cm "Arca" wardrobe for the spec's 240 cm wardrobe and a wall painting ("tablo")
 * for the AC — both cover the same rules (too tall for 200 cm; a wall item whose top is above 200 cm).
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/61-evidence/${name}`;
type Vec3 = [number, number, number];
const ROOM = { width: 4.6, depth: 4.0, ceilingHeight: 2.85 };
const DROP = 0.3;

async function inPage<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = [...document.querySelectorAll('canvas')]
        .map((canvas) => _roots.get(canvas)?.store.getState())
        .find((state) => state?.scene);
      return new Function('store', 'root', 'arg', fn)(useEditorStore, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

const screenOf = (page: Page, point: Vec3) =>
  inPage<{ x: number; y: number } | null>(
    page,
    `if (!root) return null;
     const v = root.camera.position.clone().set(arg[0], arg[1], arg[2]).project(root.camera);
     const rect = root.gl.domElement.getBoundingClientRect();
     return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };`,
    point,
  );

/** World centre of the orange handle of item `id` (its group is tagged `heightHandle`). */
const handleWorld = (page: Page, id: string) =>
  inPage<Vec3 | null>(
    page,
    `let handle = null;
     root.scene.traverse((o) => { if (!handle && o.userData && o.userData.heightHandle === arg) handle = o; });
     if (!handle) return null;
     const p = handle.getWorldPosition(root.camera.position.clone());
     return [p.x, p.y, p.z];`,
    id,
  );

/** Waits until the camera has stopped moving, then returns the point's pixel. */
async function settledScreenOf(page: Page, point: Vec3) {
  let last = { x: NaN, y: NaN };
  await expect
    .poll(
      async () => {
        const next = await screenOf(page, point);
        if (!next) return false;
        const still = Math.hypot(next.x - last.x, next.y - last.y) < 0.5;
        last = next;
        return still;
      },
      { timeout: 15_000, intervals: [250] },
    )
    .toBe(true);
  return last;
}

interface Listed {
  id: string;
  height: number;
  depth: number;
  anchorType: string;
  has3d: boolean;
}
async function first(request: APIRequestContext, category: string, ok: (p: Listed) => boolean) {
  const response = await request.get(`/api/v1/products?category=${category}`);
  if (!response.ok()) return null;
  return ((await response.json()) as { items: Listed[] }).items.find(ok) ?? null;
}

const item = (id: string, productId: string, x: number, y: number, z: number, extra: object = {}) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...extra,
});

/** 285 cm room (door 210 cm on wall 0) with a chandelier (30 cm drop), a tall wardrobe and a high wall item. */
async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const [chandelier, wardrobe, wallItem] = await Promise.all([
    first(page.request, 'avize-sarkit', (p) => p.anchorType === 'CEILING' && p.height < 1 && p.has3d),
    first(page.request, 'gardirop', (p) => p.height > 2.0 && p.height < ROOM.ceilingHeight),
    first(page.request, 'tablo', (p) => p.height < 0.8),
  ]);
  test.skip(!chandelier || !wardrobe || !wallItem, 'seed chandelier / wardrobe / wall painting not present');
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Height', email: `height-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Height room',
      ...ROOM,
      openings: [{ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' }],
    },
  });
  expect(room.ok(), await room.text()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const created = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Height design' } });
  expect(created.ok()).toBeTruthy();
  const { id: designId, version } = (await created.json()) as { id: string; version: number };
  const top = ROOM.ceilingHeight;
  const saved = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: [
          item('c', chandelier!.id, 2.3, top - chandelier!.height - DROP, 1.7, { anchor: 'CEILING' }),
          item('w', wardrobe!.id, 2.3, 0, ROOM.depth - wardrobe!.depth / 2 - 0.02),
          item('a', wallItem!.id, ROOM.width - wallItem!.depth / 2 - 0.01, 2.0, 1.8, {
            anchor: 'WALL',
            wallIndex: 1,
            rotationY: -Math.PI / 2,
          }),
        ],
        floor: { key: 'floor/oak-light' },
        defaultWall: { key: 'wall/paint-white' },
        walls: [],
        openings: [],
        lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene && store.getState().scene)'), { timeout: 20_000 })
    .toBe(true);
  return { designId, headers, chandelierHeight: chandelier!.height };
}

/** The chandelier's position.y and drop below the flat ceiling (the room has no dropped areas). */
const chandelierNow = (page: Page) =>
  inPage<{ y: number; drop: number; past: number }>(
    page,
    `const s = store.getState();
     const it = s.scene.items.find((i) => i.id === 'c');
     const h = s.products[it.productId].height;
     return { y: it.position.y, drop: s.room.ceilingHeight - h - it.position.y, past: s.past.length };`,
  );

/** One finger from `from` to `to`; `during` runs before the finger lifts (CDP touch → touch pointer events). */
async function touchDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  during: () => Promise<void>,
  steps = 10,
) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let step = 1; step <= steps; step++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps, id: 1 }],
    });
  await during();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('285 -> 200 cm: the form warns, "Yine de kaydet" saves, the chandelier follows; its drop drags and undoes', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(180_000);
  const tag = isMobile ? 'mobile' : 'desktop';
  const { designId, headers, chandelierHeight } = await setup(page);
  expect((await chandelierNow(page)).drop).toBeCloseTo(DROP, 3);
  await page.waitForTimeout(800);
  await page.screenshot({ path: evidence(`285-before-${tag}.png`) });

  // C: open "Odayı özelleştir", lower the ceiling and read the live, polite preview.
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
  const ceiling = page.getByLabel('Tavan yüksekliği (cm)');
  await ceiling.fill('200');
  const impact = page.getByTestId('room-impact');
  // Review A-S2: the visible box is not live; a visually hidden polite node announces the settled preview.
  await expect(impact).not.toHaveAttribute('role', /.+/);
  await expect(impact).toContainText('Bu değişiklikle:');
  await expect(impact).toContainText('1 ürün tavana sığmıyor');
  await expect(impact).toContainText('1 kapı/pencere tavandan yüksek');
  await expect(impact).toContainText('1 avizenin sarkması kısaltılacak');
  await expect(impact).toContainText('1 duvar ürünü aşağı alınacak');
  const announcer = page.getByTestId('room-announce');
  await expect(announcer).toHaveAttribute('aria-live', 'polite');
  await expect(announcer).toContainText('1 ürün tavana sığmıyor');
  const summaryId = await impact.locator('> div').getAttribute('id');
  expect(await ceiling.getAttribute('aria-describedby')).toContain(summaryId!);

  // First save only arms the explicit confirm; the room is unchanged until "Yine de kaydet".
  const save = page.getByTestId('room-save');
  await expect(save).toHaveText('Ölçüleri kaydet');
  await save.click();
  const anyway = page.getByRole('button', { name: 'Yine de kaydet' });
  await expect(anyway).toBeVisible();
  // Review A-B1: the armed button looks different and points at the "Kaydedilmedi." message in the polite region.
  await expect(save).toHaveAttribute('data-armed', 'true');
  const armed = page.getByTestId('room-armed');
  await expect(armed).toContainText('Kaydedilmedi.');
  await expect(armed).toContainText("Bu değişiklikleri uygulamak için 'Yine de kaydet'e basın.");
  await expect(page.getByTestId('room-status')).toHaveAttribute('aria-live', 'polite');
  expect(await save.getAttribute('aria-describedby')).toContain((await armed.getAttribute('id'))!);
  expect(await inPage<number>(page, 'return store.getState().room.ceilingHeight')).toBe(ROOM.ceilingHeight);

  // "Vazgeç" disarms (focus back on the save button); a second save arms again.
  const cancel = page.getByRole('button', { name: 'Vazgeç' });
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(save).toHaveText('Ölçüleri kaydet');
  await expect(save).not.toHaveAttribute('data-armed', 'true');
  await expect(armed).toHaveCount(0);
  await expect(save).toBeFocused();
  // Enter in the ceiling field submits the form: it arms the confirm again.
  await ceiling.press('Enter');
  await expect(anyway).toBeVisible();
  await expect(armed).toBeVisible();
  await impact.scrollIntoViewIfNeeded();
  await page.screenshot({ path: evidence(`200-form-warning-${tag}.png`) });
  await save.scrollIntoViewIfNeeded();
  await page.screenshot({ path: evidence(`200-armed-${tag}.png`) });
  expect(await inPage<number>(page, 'return store.getState().room.ceilingHeight')).toBe(ROOM.ceilingHeight);
  // Past the 400 ms double-tap guard.
  await page.waitForTimeout(450);
  await anyway.click();
  await expect(page.getByText('Oda ölçüleri güncellendi.', { exact: false })).toBeVisible();
  expect(await inPage<number>(page, 'return store.getState().room.ceilingHeight')).toBe(2);

  // The chandelier keeps a 1.90 m bottom or goes flush (here: flush; 200 − its height < 190).
  const after = await chandelierNow(page);
  expect(after.y >= 1.9 - 1e-6 || Math.abs(after.drop) < 1e-6).toBe(true);
  expect(after.y + chandelierHeight).toBeLessThanOrEqual(2 + 1e-6);
  const issues = await inPage<{ ok: boolean; codes: string[] }>(
    page,
    'const v = store.getState().validation; return { ok: v.ok, codes: v.issues.map((i) => i.code) };',
  );
  expect(issues.ok).toBe(true);
  expect(issues.codes).toEqual(expect.arrayContaining(['TOO_TALL_FOR_ROOM', 'OPENING_ABOVE_CEILING']));

  await page.getByRole('dialog', { name: 'Odayı özelleştir' }).getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect.poll(() => inPage<string | null>(page, 'return store.getState().sheet')).toBeNull();
  await page.waitForTimeout(500);
  await page.screenshot({ path: evidence(`200-after-${tag}.png`) });

  // D: select the chandelier and drag its orange handle down ~20 cm.
  await inPage(page, `store.getState().select('c')`);
  await expect.poll(() => handleWorld(page, 'c'), { timeout: 10_000 }).not.toBeNull();
  const world = await handleWorld(page, 'c');
  const from = await settledScreenOf(page, world!);
  const to = (await screenOf(page, [world![0], world![1] - 0.2, world![2]]))!;
  const before = await chandelierNow(page);
  const readout = page.getByTestId('drop-readout');
  const duringDrag = async () => {
    await expect(readout).toBeVisible();
    await expect(readout).toContainText(/Sarkma \d+ cm/);
    await page.screenshot({ path: evidence(`drop-handle-drag-${tag}.png`) });
  };
  if (isMobile) {
    await touchDrag(page, from, to, duringDrag);
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++)
      await page.mouse.move(from.x + ((to.x - from.x) * step) / 10, from.y + ((to.y - from.y) * step) / 10);
    await duringDrag();
    await page.mouse.up();
  }
  await expect(readout).toHaveCount(0);
  const dragged = await chandelierNow(page);
  expect(dragged.drop).toBeGreaterThan(0.1);
  expect(dragged.drop).toBeLessThan(0.3);
  expect(Math.abs(dragged.drop * 100 - Math.round(dragged.drop * 100))).toBeLessThan(1e-3); // 1 cm steps (float32 product height)
  expect(dragged.past).toBe(before.past + 1); // the whole drag is one undo entry
  const field = page.getByRole('spinbutton', { name: 'Sarkma (cm)' });
  // Review A-S4: a visible "Sarkma" in the label around the field.
  await expect(page.getByTestId('drop-field')).toContainText('Sarkma');
  await expect(field).toHaveValue(String(Math.round(dragged.drop * 100)));

  await page.getByRole('button', { name: 'Geri al', exact: true }).click();
  await expect.poll(async () => (await chandelierNow(page)).y).toBeCloseTo(before.y, 6);
  await expect(field).toHaveValue(String(Math.round(before.drop * 100)));

  // The accessible alternative: type the drop, Enter commits one undo entry; undo restores.
  await field.fill('25');
  await field.press('Enter');
  await expect.poll(async () => (await chandelierNow(page)).drop).toBeCloseTo(0.25, 6);
  await page.getByRole('button', { name: 'Geri al', exact: true }).click();
  await expect.poll(async () => (await chandelierNow(page)).y).toBeCloseTo(before.y, 6);

  // The design saves (warnings only) and the server stores the followed chandelier (after the drop undo: unchanged).
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect.poll(() => inPage<boolean>(page, 'return store.getState().dirty'), { timeout: 15_000 }).toBe(false);
  await expect(page.getByText('Kaydedilemedi', { exact: false })).toHaveCount(0);
  const stored = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(stored.ok()).toBeTruthy();
  const storedY = ((await stored.json()) as { scene: { items: { id: string; position: { y: number } }[] } }).scene.items.find(
    (i) => i.id === 'c',
  )!.position.y;
  expect(storedY).toBeCloseTo(after.y, 6);
});

/**
 * Task 61-I (phone test 61.9): the real phone flow. The chandelier is selected by a tap (not through the store), then
 * its orange handle is pressed and dragged with one finger in the default view. The drop changes, the chandelier
 * stays where it is on the ceiling, the camera does not orbit, and the "Sarkma" readout never sits under the finger.
 */
test('61-I: tap the chandelier, then drag its drop handle with a finger', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch flow');
  test.setTimeout(120_000);
  const { chandelierHeight } = await setup(page);
  const start = await chandelierNow(page);
  const centre: Vec3 = [2.3, start.y + chandelierHeight / 2, 1.7];
  const tapAt = await settledScreenOf(page, centre);
  await touchDrag(page, tapAt, tapAt, async () => {}, 0);
  await expect.poll(() => inPage<string | null>(page, 'return store.getState().selectedId')).toBe('c');
  await expect.poll(() => handleWorld(page, 'c'), { timeout: 10_000 }).not.toBeNull();
  const world = await handleWorld(page, 'c');
  const from = await settledScreenOf(page, world!);
  const to = (await screenOf(page, [world![0], world![1] - 0.2, world![2]]))!;
  const before = await inPage<{ x: number; z: number; y: number; past: number; camera: Vec3 }>(
    page,
    `const s = store.getState(); const it = s.scene.items.find((i) => i.id === 'c'); const p = root.camera.position;
     return { x: it.position.x, z: it.position.z, y: it.position.y, past: s.past.length, camera: [p.x, p.y, p.z] };`,
  );
  await touchDrag(page, from, to, async () => {
    await expect(page.getByTestId('drop-readout')).toBeVisible();
    // The readout is beside the finger, never the element under it (WebKit sent the release to it).
    const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, to);
    expect(under).toBe('CANVAS');
    await page.screenshot({ path: evidence('61I-drop-handle-finger-mobile.png') });
  });
  await expect(page.getByTestId('drop-readout')).toHaveCount(0);
  const after = await inPage<{ x: number; z: number; y: number; past: number; camera: Vec3; dragging: boolean }>(
    page,
    `const s = store.getState(); const it = s.scene.items.find((i) => i.id === 'c'); const p = root.camera.position;
     return { x: it.position.x, z: it.position.z, y: it.position.y, past: s.past.length, camera: [p.x, p.y, p.z], dragging: s.dragging };`,
  );
  expect(after.dragging).toBe(false);
  expect(before.y - after.y).toBeGreaterThan(0.1); // dragged ~20 cm lower: a longer drop
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.z).toBeCloseTo(before.z, 6);
  for (let axis = 0; axis < 3; axis++) expect(after.camera[axis]).toBeCloseTo(before.camera[axis], 4);
  expect(after.past).toBe(before.past + 1);
});
