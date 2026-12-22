import { expect, type Locator, type Page } from '@playwright/test';

/**
 * CV3-09k shared helpers for the storage specs (`storage-editor.spec.ts`, `storage-perf.spec.ts`): a fresh user, room and design
 * on the real API, store/R3F access through the page's own modules (as the kitchen specs do), the hub and wall-pick flow, and
 * the screen point of a storage item for taps and drags. The stack must have both flags on and the `renoda-dolap` line seeded.
 */
export const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export interface RoomSpec {
  width?: number;
  depth?: number;
  ceilingHeight?: number;
  name?: string;
}

export async function setup(page: Page, room: RoomSpec = {}) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Storage editor', email: `storage-editor-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: room.name ?? 'Yatak odası', ceilingHeight: room.ceilingHeight ?? 2.6, width: room.width ?? 4, depth: room.depth ?? 3.5 },
  });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Dolap tasarımı' } });
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth')) localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  return { designId, roomId, headers };
}

export async function openEditor(page: Page, designId: string, query = '') {
  await page.goto(`/editor/${designId}${query}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
}

async function r3fReady(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const url = resources.find((n) => n.includes('/@react-three_fiber.js'));
    if (!url) return false;
    const { _roots } = await import(/* @vite-ignore */ url);
    return !!_roots.get(document.querySelector('canvas'))?.store.getState().scene;
  });
}

/**
 * The resource-timing based wait needs the R3F module's entry: the buffer is raised again here (on top of `keepModuleEntries`), so a
 * page that came up without the init script (a reload, a popup) does not stall at Chromium's default of 250 entries.
 */
export async function waitForR3f(page: Page) {
  await page.evaluate(() => performance.setResourceTimingBufferSize(10_000));
  await expect.poll(() => r3fReady(page), { timeout: 30_000 }).toBe(true);
}

/** Runs `fn` (a function body over `s`, the editor store) in the page. */
export async function store<T>(page: Page, fn: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('s', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

/** The storage view store (open doors, drawers, sliding panels; view state, never the scene). */
export async function viewStore<T>(page: Page, fn: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useStorageView } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/storageView.store.ts'))!);
      return new Function('v', 'arg', fn)(useStorageView, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

export const openItemIds = (page: Page) => viewStore<string[]>(page, 'return [...v.getState().order]');

/** The storage runs of the scene: id, preset-bearing template types, member ids, member configs. */
export const storageItems = (page: Page) =>
  store<{ id: string; type: string; seedKey: string | null; runId: string | null; width: number; height: number; depth: number; options: Record<string, unknown>; interior: unknown }[]>(
    page,
    `const st = s.getState();
     return st.scene.items.filter((i) => i.runId && String(st.templates.get(i.productId)?.moduleType ?? '').startsWith('STORAGE')).map((i) => ({
       id: i.id, type: st.templates.get(i.productId).moduleType, seedKey: st.templates.get(i.productId).seedKey ?? null, runId: i.runId,
       width: i.config.width, height: i.config.height, depth: i.config.depth, options: i.config.options ?? {}, interior: i.config.interior ?? null }));`,
  );

/** Opens the hub from the editor menu. */
export async function openHub(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Özel tasarım', exact: true }).click();
  const hub = page.getByTestId('custom-design-hub');
  await expect(hub).toBeVisible();
  return hub;
}

export interface StorageFlowOptions {
  /** Wardrobe type card at step 2 ("Kapaklı", "Sürgülü", "Açık"); clicked before the height (a type change clears it). */
  type?: string;
  /** Height chip at step 2: its name, `null` to keep the flow's own default ("Tavana kadar" when it fits). Default for a wardrobe: "240 cm", the geometry the specs were written on. */
  height?: string | null;
  /**
   * CV3-09w: the width choice at step 2. A new run no longer fills its wall by default (the family's standard width, centred), so the specs written on
   * the whole wall ask for "Tüm duvar" (the default of this helper); `'default'` keeps the flow's own choice, a number (cm) picks that width. Ignored for two or three walls.
   */
  width?: 'wall' | 'default' | number;
  /** More edits at step 2. */
  setup?: (sheet: Locator) => Promise<void>;
  /** Interior card at step 3 by name ("Uzun askı"); absent keeps the preselected default. */
  interior?: string;
}

/**
 * Hub → card → wall(s) → Devam (step 2: `type`, `height`, `setup`) → Devam (step 3: `interior`) → Devam. Returns the sheet on step 4
 * (Görünüm), ready for `storage-create` (the caller clicks it, or edits the look first).
 */
export async function startStorage(page: Page, card: 'wardrobe' | 'bookcase' | 'tv' | 'vestiyer', wall: number | number[], options: StorageFlowOptions = {}) {
  const hub = await openHub(page);
  await hub.getByTestId(`hub-card-${card}`).click();
  const sheet = page.getByTestId('storage-sheet');
  await expect(sheet).toBeVisible();
  const stepIs = (n: number) => expect(sheet.getByTestId('storage-flow')).toHaveAttribute('data-step', String(n));
  await stepIs(1);
  for (const w of [wall].flat()) await sheet.getByRole('button', { name: new RegExp(`^Duvar ${w} ·`) }).click();
  await sheet.getByTestId('storage-next').click();
  await stepIs(2);
  if (options.type) await sheet.getByTestId('storage-type').getByRole('radio', { name: options.type }).click();
  const height = options.height === undefined ? (card === 'wardrobe' ? '240 cm' : null) : options.height;
  if (height) await sheet.getByTestId('storage-height').getByRole('radio', { name: height }).click();
  const width = options.width ?? 'wall';
  if ([wall].flat().length === 1 && width !== 'default') {
    const group = sheet.getByTestId('storage-width');
    if (width === 'wall') await group.getByRole('radio', { name: 'Tüm duvar' }).click();
    else {
      const chosen = group.getByRole('radio', { name: /^\d+ cm$/ });
      if ((await chosen.getAttribute('aria-checked')) !== 'true') await chosen.click();
      // Steps of 10 cm toward the width, then single centimetres.
      const value = sheet.getByTestId('storage-width-value');
      for (let guard = 0; guard < 80; guard++) {
        const now = Number.parseInt((await value.textContent()) ?? '0', 10);
        if (now === width) break;
        await sheet.getByTestId(`storage-width-${now < width ? 'inc' : 'dec'}${Math.abs(width - now) >= 10 ? '10' : '1'}`).click();
      }
      await expect(value).toHaveText(`${width} cm`);
    }
  }
  await options.setup?.(sheet);
  await sheet.getByTestId('storage-next').click();
  await stepIs(3);
  if (options.interior) await sheet.getByTestId('storage-presets').getByRole('radio', { name: new RegExp(`^${options.interior}`) }).click();
  await sheet.getByTestId('storage-next').click();
  await stepIs(4);
  return sheet;
}

/** The screen point of an item's front centre in CSS px. */
export const screenOf = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    const canvas = document.querySelector('canvas')!;
    const { camera } = _roots.get(canvas).store.getState();
    const item = useEditorStore.getState().scene.items.find((i: { id: string }) => i.id === id);
    const rect = canvas.getBoundingClientRect();
    const V = camera.position.constructor;
    const fx = Math.sin(item.rotationY), fz = Math.cos(item.rotationY);
    const v = new V(item.position.x + (fx * item.config.depth) / 2, item.position.y + item.config.height / 2, item.position.z + (fz * item.config.depth) / 2).project(camera);
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  }, id);

/** The camera projection offset a phone sheet adds (0 once the sheet is closed). */
export const viewOffset = (page: Page) =>
  page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const camera = _roots.get(document.querySelector('canvas'))?.store.getState().camera;
    return camera?.view?.enabled ? camera.view.offsetY : 0;
  });

async function press(page: Page, p: { x: number; y: number }, touch: boolean) {
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
    await page.waitForTimeout(60);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else await page.mouse.click(p.x, p.y);
}

/** The screen points of the centres of the item's front leaves (an open leaf has swung away from the closed front plane). */
export const leafPoints = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const canvas = document.querySelector('canvas')!;
    const { camera, scene } = _roots.get(canvas).store.getState();
    const rect = canvas.getBoundingClientRect();
    const points: { x: number; y: number }[] = [];
    scene.getObjectByName(`placed-item-${id}`)?.traverse((o: { name: string; isMesh?: boolean; geometry?: { boundingBox: unknown; computeBoundingBox(): void }; matrixWorld: unknown }) => {
      if (!o.isMesh || o.name !== 'cabinet-front' || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const box = (o.geometry.boundingBox as { clone(): { applyMatrix4(m: unknown): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number }; getCenter(v: unknown): unknown } } }).clone().applyMatrix4(o.matrixWorld);
      // The leaf's world box centre, plus points a third of the way from it toward each corner (a swung leaf is thin on screen).
      const V = camera.position.constructor;
      const centre = box.getCenter(new V()) as { x: number; y: number; z: number };
      const shot = (x: number, y: number, z: number) => {
        const v = new V(x, y, z).project(camera);
        return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
      };
      points.push(shot(centre.x, centre.y, centre.z));
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1])
        points.push(shot(centre.x + (sx * (box.max.x - box.min.x)) / 6, centre.y + (sy * (box.max.y - box.min.y)) / 6, centre.z + (sz * (box.max.z - box.min.z)) / 6));
    });
    return points;
  }, id);

/** The first leaf's point (null when the item draws none). */
export const leafPoint = async (page: Page, id: string) => (await leafPoints(page, id))[0] ?? null;

/**
 * The screen points (sampled on the item's front leaves) where the nearest storage part under the pointer belongs to one of
 * `groups`: the same ray the editor's tap uses (R3F picks the nearest hit; `faceIndex` into the mesh's part ranges).
 */
export const pointsOnGroups = (page: Page, id: string, groups: string[]) =>
  leafPoints(page, id).then((points) =>
    page.evaluate(
      async ({ points, groups }) => {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
        const canvas = document.querySelector('canvas')!;
        const st = _roots.get(canvas).store.getState();
        const r = canvas.getBoundingClientRect();
        return points.filter(({ x, y }) => {
          st.raycaster.setFromCamera({ x: ((x - r.left) / r.width) * 2 - 1, y: -((y - r.top) / r.height) * 2 + 1 }, st.camera);
          type Pick = { ranges: { key: string; start: number; count: number }[]; groupOf: Map<string, string> };
          // R3F hands the tap to the nearest object with pointer handlers (its own `interaction` list), so a point counts only when
          // that is a storage part: a leaf swung into a side wall sits behind the wall's face and is not tappable there.
          type Hit = { distance: number; faceIndex: number; object: { userData: { storagePick?: Pick } } };
          const hit = (st.internal.interaction as unknown[]).flatMap((o) => st.raycaster.intersectObject(o, true) as Hit[]).sort((a, b) => a.distance - b.distance)[0];
          if (!hit?.object.userData.storagePick) return false;
          const pick = hit.object.userData.storagePick as Pick;
          const range = pick.ranges.find((q) => hit.faceIndex >= q.start && hit.faceIndex < q.start + q.count);
          return !!range && groups.includes(pick.groupOf.get(range.key) ?? '');
        });
      },
      { points, groups },
    ),
  );

/**
 * Taps the item where the nearest part belongs to one of `groups` (an open door: the tap lands on the leaf, not on a drawer
 * behind it), once the swing has settled and the phone sheet is closed. False when no sampled point lands on those groups.
 */
export async function tapGroup(page: Page, id: string, touch: boolean, groups: string[]) {
  await expect.poll(() => viewOffset(page)).toBe(0);
  let last = JSON.stringify(await leafPoints(page, id));
  await expect.poll(async () => { const now = JSON.stringify(await leafPoints(page, id)); const same = now === last; last = now; return same; }, { timeout: 10_000 }).toBe(true);
  const [p] = await pointsOnGroups(page, id, groups);
  if (!p) return false;
  await store(page, 's.getState().select(arg)', id);
  await press(page, p, touch);
  return true;
}

/** A tap (touch) or click (mouse) at the item's front centre, measured when the camera is at rest. */
export async function tapItem(page: Page, id: string, touch: boolean) {
  await expect.poll(() => viewOffset(page)).toBe(0);
  let p = await screenOf(page, id);
  await expect
    .poll(async () => {
      const q = await screenOf(page, id);
      const moved = Math.hypot(q.x - p.x, q.y - p.y);
      p = q;
      return moved;
    })
    .toBeLessThan(0.5);
  await press(page, p, touch);
}
