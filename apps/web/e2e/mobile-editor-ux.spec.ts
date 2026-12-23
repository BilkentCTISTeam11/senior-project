import { expect, test, type Page } from '@playwright/test';

/**
 * Task 60-A/B/C: on a phone every editor panel is a draggable, non-modal bottom sheet (small / half / full); a finish
 * pick drops it to small with undo one tap away; the canvas around it stays live; lighting opens at half and its frame
 * follows the sheet. Canvas points are projected through the live camera (as in shell-selection.spec.ts).
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/60-evidence/${name}`;
type Vec3 = [number, number, number];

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

const cameraPosition = (page: Page) =>
  inPage<Vec3>(page, 'const p = root.camera.position; return [p.x, p.y, p.z];');

/**
 * Waits until the camera is idle: no flight and no OrbitControls damping glide. The glide advances once per
 * rendered frame, so this counts frames, not milliseconds (a loaded phone emulation renders few of them).
 */
const cameraIdle = (page: Page) =>
  expect
    .poll(
      () =>
        inPage<boolean>(
          page,
          `return new Promise((resolve) => {
             const p = root.camera.position, last = p.clone();
             let still = 0, frames = 0;
             const tick = () => {
               if (p.distanceToSquared(last) < 1e-10) still++; else { still = 0; last.copy(p); }
               if (still >= 10) return resolve(true);
               if (++frames >= 120) return resolve(false);
               requestAnimationFrame(tick);
             };
             requestAnimationFrame(tick);
           });`,
        ),
      { timeout: 15_000 },
    )
    .toBe(true);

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

/** The sun/moon handle's pixel (the handle group is the one tagged `editorInteraction: 'handle'`). */
const sunHandleScreen = (page: Page) =>
  inPage<{ x: number; y: number } | null>(
    page,
    `if (!root) return null;
     let handle = null;
     root.scene.traverse((o) => { if (!handle && o.userData && o.userData.editorInteraction === 'handle' && o.children[0]) handle = o.children[0]; });
     if (!handle) return null;
     const v = handle.getWorldPosition(root.camera.position.clone()).project(root.camera);
     const rect = root.gl.domElement.getBoundingClientRect();
     return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };`,
  );

async function view(page: Page, mode: string, wall = 0) {
  await inPage(page, `const s = store.getState(); s.setCameraMode(arg.mode); s.setElevationWall(arg.wall);`, { mode, wall });
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene)'), { timeout: 30_000 }).toBe(true);
}

/** One finger from `from` to `to`, in `steps` moves (CDP touch: Chrome turns it into touch pointer events). */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let step = 1; step <= steps; step++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps, id: 1 }],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

const panel = (page: Page) => page.getByTestId('editor-sheet-panel');
const snap = (page: Page) => inPage<string>(page, 'return store.getState().sheetSnap');
/** Settled panel height (after the 220 ms transition). */
async function panelHeight(page: Page) {
  await page.waitForTimeout(350);
  return (await panel(page).boundingBox())!.height;
}

/** A 4.2 × 3.6 m room with a door on wall 0 and a window on wall 2; signed in and open in the editor. */
async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Sheet', email: `sheet-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Sheet room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
      ],
    },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Sheet design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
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
}

const FLOOR: Vec3 = [3.1, 0, 2.6];
const WALL0: Vec3 = [3.5, 1.6, 0.01];
/** High on wall 2 (z = 3.6), clear of the window (x 1.5–2.7). */
const WALL2: Vec3 = [0.5, 2.3, 3.59];

test('a finish pick drops the sheet to small with undo reachable; the handle drags between snaps', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  test.setTimeout(120_000);
  await setup(page);
  const vh = page.viewportSize()!.height;

  // Floor through the 58-C shell toolbar: the sheet opens at half, with no backdrop.
  await view(page, 'TOP_3D');
  const at = await settledScreenOf(page, FLOOR);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('shell-selection-label')).toHaveText('Zemin');
  await page.getByRole('button', { name: 'Malzeme' }).click();
  const sheet = page.getByRole('dialog', { name: 'Zemin' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('aria-modal', 'false');
  expect(await snap(page)).toBe('half');
  expect(Math.abs((await panelHeight(page)) - vh / 2)).toBeLessThan(4);
  await page.screenshot({ path: evidence('sheet-half-mobile.png') });

  // A swatch pick (a real tap) changes the floor and drops the sheet to small.
  const before = await inPage<string>(page, 'return store.getState().scene.floor.key');
  await sheet.locator('.grid > button[aria-pressed="false"]').first().tap();
  await expect.poll(() => inPage<string>(page, 'return store.getState().scene.floor.key')).not.toBe(before);
  expect(await snap(page)).toBe('small');
  expect(await panelHeight(page)).toBeLessThan(130);
  await page.screenshot({ path: evidence('sheet-small-after-pick-mobile.png') });

  // B2: undo rides on the small sheet and is clickable.
  const undo = page.getByRole('button', { name: 'Geri al', exact: true });
  await expect(undo).toBeVisible();
  const undoBox = (await undo.boundingBox())!;
  const sheetBox = (await panel(page).boundingBox())!;
  expect(undoBox.y + undoBox.height).toBeLessThanOrEqual(sheetBox.y + 1);
  await undo.click();
  await expect.poll(() => inPage<string>(page, 'return store.getState().scene.floor.key')).toBe(before);

  // Tab at small skips the inert content: focus goes from the handle to the close button, never into the swatches.
  await page.getByTestId('sheet-handle').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(
    await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="editor-sheet-panel"] .grid'))),
  ).toBe(false);

  // Drag the handle up: half from small, then full; then down to half.
  const handle = (await page.getByTestId('sheet-handle').boundingBox())!;
  const grab = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await swipe(page, grab, { x: grab.x, y: vh * 0.5 + 10 }, 10);
  await expect.poll(() => snap(page)).toBe('half');
  let top = (await page.getByTestId('sheet-handle').boundingBox())!;
  await swipe(page, { x: grab.x, y: top.y + 20 }, { x: grab.x, y: 90 }, 10);
  await expect.poll(() => snap(page)).toBe('full');
  expect(Math.abs((await panelHeight(page)) - (vh - 72))).toBeLessThan(4);
  await page.screenshot({ path: evidence('sheet-full-mobile.png') });
  top = (await page.getByTestId('sheet-handle').boundingBox())!;
  await swipe(page, { x: grab.x, y: top.y + 20 }, { x: grab.x, y: vh * 0.5 }, 10);
  await expect.poll(() => snap(page)).toBe('half');
  // Q6: a swipe down from small stays at small; the X still closes.
  await page.getByTestId('sheet-handle').press('Home');
  expect(await snap(page)).toBe('small');
  top = (await page.getByTestId('sheet-handle').boundingBox())!;
  await swipe(page, { x: grab.x, y: top.y + 20 }, { x: grab.x, y: vh - 4 }, 4);
  await page.waitForTimeout(300);
  expect(await snap(page)).toBe('small');
  await expect(sheet).toBeVisible();

  // S2: the rail menu opened over a half sheet lowers it; the menu is entirely above the sheet.
  await page.getByTestId('sheet-handle').press('ArrowUp');
  expect(await snap(page)).toBe('half');
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  const menu = page.getByRole('menu', { name: 'Özelleştir' });
  await expect(menu).toBeVisible();
  expect(await snap(page)).toBe('small');
  await page.waitForTimeout(300);
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual((await panel(page).boundingBox())!.y);
  await page.keyboard.press('Escape');
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(sheet).toHaveCount(0);

  // S5: a short panel (the cost summary of an empty design) stops at its natural height, well under half.
  await page.getByRole('button', { name: 'Özet' }).click();
  const cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  await expect(cost).toBeVisible();
  expect(await panelHeight(page)).toBeLessThan(vh * 0.5);
  await expect(page.getByTestId('sheet-handle')).toHaveAttribute('aria-valuemax', '1');
});

test('the canvas beside an open sheet orbits, and a wall tap retargets the wall sheet', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  test.setTimeout(120_000);
  await setup(page);
  const vh = page.viewportSize()!.height;
  await view(page, 'ELEVATION', 0);
  const at = await settledScreenOf(page, WALL0);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('shell-selection-label')).toHaveText('Duvar 1');
  await page.getByRole('button', { name: 'Malzeme' }).click();
  const sheet = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(sheet).toBeVisible();
  expect(await inPage(page, 'return store.getState().wallTarget')).toBe(0);

  // A swipe on the canvas above the sheet turns the camera; the sheet stays.
  const camera = await cameraPosition(page);
  await swipe(page, { x: 120, y: vh * 0.25 }, { x: 260, y: vh * 0.3 });
  await page.waitForTimeout(400);
  const moved = await cameraPosition(page);
  expect(Math.hypot(moved[0] - camera[0], moved[1] - camera[1], moved[2] - camera[2])).toBeGreaterThan(0.05);
  await expect(sheet).toBeVisible();
  await page.screenshot({ path: evidence('canvas-orbit-with-sheet-mobile.png') });

  // A tap on another wall moves the sheet's target to it.
  await view(page, 'ELEVATION', 2);
  const wall2 = await settledScreenOf(page, WALL2);
  expect(wall2.y).toBeLessThan((await panel(page).boundingBox())!.y);
  await page.mouse.click(wall2.x, wall2.y);
  await expect.poll(() => inPage(page, 'return store.getState().wallTarget')).toBe(2);
  expect(await inPage(page, 'return store.getState().sheet')).toBe('wall');
  await expect(sheet.getByRole('button', { name: 'Duvar 3', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('lighting opens at half with the sun handle above the sheet; a snap change reframes', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  test.setTimeout(120_000);
  await setup(page);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma' }).click();
  const sheet = page.getByRole('dialog', { name: 'Aydınlatma' });
  await expect(sheet).toBeVisible();
  expect(await snap(page)).toBe('half');
  await expect.poll(() => sunHandleScreen(page), { timeout: 15_000 }).not.toBeNull();
  await page.waitForTimeout(900); // the 600 ms camera flight
  const sheetTop = (await panel(page).boundingBox())!.y;
  const sun = (await sunHandleScreen(page))!;
  expect(sun.y).toBeGreaterThan(0);
  expect(sun.y).toBeLessThan(sheetTop);
  await page.screenshot({ path: evidence('lighting-half-mobile.png') });

  // Small: the frame follows (the camera moves); the handle stays above the sheet and the lifted bottom row.
  const before = await cameraPosition(page);
  await page.getByTestId('sheet-handle').press('Home');
  await page.waitForTimeout(1000);
  await cameraIdle(page);
  const after = await cameraPosition(page);
  expect(Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2])).toBeGreaterThan(0.05);
  const smallTop = (await panel(page).boundingBox())!.y;
  expect((await sunHandleScreen(page))!.y).toBeLessThan(smallTop);
  await page.screenshot({ path: evidence('lighting-small-mobile.png') });

  // A plain tap on the canvas is not a camera move: the next snap change still reframes.
  const vh = page.viewportSize()!.height;
  await page.mouse.click(40, vh * 0.2);
  await page.waitForTimeout(300);
  const tapped = await cameraPosition(page);
  await page.getByTestId('sheet-handle').press('ArrowUp');
  await page.waitForTimeout(1000);
  await cameraIdle(page);
  const reframed = await cameraPosition(page);
  expect(Math.hypot(reframed[0] - tapped[0], reframed[1] - tapped[1], reframed[2] - tapped[2])).toBeGreaterThan(0.05);

  // Q7: after the user turns the camera, a snap change keeps their view.
  await swipe(page, { x: 120, y: vh * 0.3 }, { x: 240, y: vh * 0.35 });
  await cameraIdle(page); // the swipe's damping glide has ended
  const turned = await cameraPosition(page);
  await page.getByTestId('sheet-handle').press('Home');
  await page.waitForTimeout(1000);
  await cameraIdle(page);
  const kept = await cameraPosition(page);
  expect(Math.hypot(kept[0] - turned[0], kept[1] - turned[1], kept[2] - turned[2])).toBeLessThan(0.02);
});

/** The sheet's scroll box and the first catalogue card visible in it (top edge at or below the box top − 1 card). */
const catalogScroll = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('[data-sheet-content]')!.parentElement!;
    const top = box.getBoundingClientRect().top;
    const first = [...box.querySelectorAll<HTMLElement>('[data-product-id]')].find(
      (card) => card.getBoundingClientRect().bottom > top,
    );
    return {
      scrollTop: box.scrollTop,
      firstId: first?.dataset.productId ?? null,
      offset: first ? Math.round(first.getBoundingClientRect().top - top) : null,
    };
  });

test('60-D: the catalogue reopens on the same card and search, also after adding and deleting an item', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone catalogue memory');
  test.setTimeout(120_000);
  await setup(page);
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  const openCatalog = async () => {
    await page.getByRole('button', { name: /Ürün ekle/ }).click();
    await expect(catalog).toBeVisible();
    await expect(catalog.locator('[data-product-id]').first()).toBeVisible();
  };
  await openCatalog();
  expect(await snap(page)).toBe('full');
  const cards = await catalog.locator('[data-product-id]').count();
  expect(cards).toBeGreaterThan(12);
  // A real finger scroll in the list (CDP touch), then a precise one to a mid-card offset.
  const box = (await catalog.locator('[data-sheet-content]').boundingBox())!;
  await swipe(page, { x: box.x + box.width / 2, y: box.y + 600 }, { x: box.x + box.width / 2, y: box.y + 150 }, 10);
  await page.evaluate(() => {
    const el = document.querySelector('[data-sheet-content]')!.parentElement!;
    el.scrollTop = Math.min(el.scrollTop + 900, el.scrollHeight - el.clientHeight - 10);
  });
  await page.waitForTimeout(300);
  const before = await catalogScroll(page);
  expect(before.scrollTop).toBeGreaterThan(400);
  expect(before.firstId).not.toBeNull();
  await catalog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(catalog).toHaveCount(0);

  await openCatalog();
  await expect.poll(async () => (await catalogScroll(page)).firstId).toBe(before.firstId);
  const restored = await catalogScroll(page);
  expect(Math.abs(restored.offset! - before.offset!)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: evidence('catalog-scroll-restored-mobile.png') });

  // Search is remembered with its own scroll; adding an item drops the sheet to small (owner, test 60.4: it no longer
  // closes on a phone), closing and deleting keep the memory.
  await catalog.getByRole('searchbox').fill('Koltuk');
  await expect(catalog.locator('[data-product-id]')).toHaveCount(4); // search is fuzzy: two armchairs + two near matches
  await catalog.locator('[data-product-id]').filter({ hasText: 'İz Geniş Koltuk' }).locator('button').first().click();
  await expect.poll(() => inPage<number>(page, 'return store.getState().scene.items.length')).toBe(1);
  await expect(catalog).toBeVisible();
  await expect.poll(() => inPage<string>(page, 'return store.getState().sheetSnap')).toBe('small');
  await page.screenshot({ path: evidence('catalog-small-after-add-mobile.png') });
  await catalog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(catalog).toHaveCount(0);
  await page.getByRole('button', { name: 'Kaldır' }).click();
  await expect.poll(() => inPage<number>(page, 'return store.getState().scene.items.length')).toBe(0);
  await openCatalog();
  await expect(catalog.getByRole('searchbox')).toHaveValue('Koltuk');
  await expect(catalog.locator('[data-product-id]')).toHaveCount(4);
  // A search change inside one open sheet starts that list at the top (memory restores on open only).
  await catalog.getByRole('searchbox').fill('');
  await expect.poll(() => catalog.locator('[data-product-id]').count()).toBe(cards);
  expect((await catalogScroll(page)).scrollTop).toBe(0);
});

test('60-E: Değiştir opens on similar products with a category path; Tüm katalog and the path open the full list', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone replace sheet');
  test.setTimeout(120_000);
  await setup(page);
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox').fill('İz Geniş Koltuk');
  await catalog.locator('[data-product-id]').filter({ hasText: 'İz Geniş Koltuk' }).locator('button').first().click();
  // 60.4: the add leaves the catalogue at small on a phone; close it before replacing.
  await catalog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(catalog).toHaveCount(0);

  await page.getByRole('button', { name: 'Değiştir' }).click();
  const replace = page.getByRole('dialog', { name: 'Ürünü değiştir' });
  await expect(replace).toBeVisible();
  await expect(replace.getByRole('tab', { name: 'Benzer ürünler' })).toHaveAttribute('aria-selected', 'true');
  const crumbs = replace.getByRole('navigation', { name: 'Kategori yolu' });
  await expect(crumbs).toHaveText('Oturma › Koltuk');
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText('Koltuk');
  await expect(replace.getByRole('heading', { name: 'Benzer boyut' })).toBeVisible();
  const equivalents = replace.locator('[data-product-id]');
  // The only other armchair; the placed one and other categories are not listed.
  await expect(equivalents).toHaveCount(1);
  await expect(equivalents.first()).toContainText('Nisan Kadife Koltuk');
  await page.waitForTimeout(350);
  await page.screenshot({ path: evidence('replace-equivalents-mobile.png') });

  await replace.getByRole('tab', { name: 'Tüm katalog' }).click();
  await expect(replace.getByRole('tab', { name: 'Tüm katalog' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => replace.locator('[data-product-id]').count()).toBeGreaterThan(10);
  await expect(replace.getByRole('button', { name: 'Tümü' })).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: evidence('replace-full-catalog-mobile.png') });

  // An ancestor segment of the path opens the full list at that category.
  await replace.getByRole('tab', { name: 'Benzer ürünler' }).click();
  await crumbs.getByRole('button', { name: 'Oturma' }).click();
  await expect(replace.getByRole('tab', { name: 'Tüm katalog' })).toHaveAttribute('aria-selected', 'true');
  // GENEL-05: in the full list the category rows show where it is, not a written path.
  await expect(replace.getByRole('group', { name: 'Kategori', exact: true }).getByRole('button', { name: 'Oturma', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(replace.getByRole('button', { name: 'Kanepe', exact: true })).toBeVisible();

  // Picking an equivalent swaps the product in place.
  await replace.getByRole('tab', { name: 'Benzer ürünler' }).click();
  await replace.locator('[data-product-id]').first().locator('button').first().click();
  await expect(replace).toHaveCount(0);
  await expect
    .poll(() => inPage<string>(page, 'const s = store.getState(); return s.products[s.scene.items[0].productId].name'))
    .toBe('Nisan Kadife Koltuk');
});

test('infinite scroll (2026-11-03): a touch scroll to the end of the catalogue loads more without a button', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone catalogue');
  test.setTimeout(120_000);
  // The local seed has ~36 placeable products: the full-catalogue listing (pageSize 40) is served as 5 pages of 40
  // cards cloned from the real first page, so scrolling has something to load. Only listing requests are mocked.
  const listings: number[] = [];
  await page.route(/\/api\/v1\/products\?.*pageSize=40/, async (route) => {
    const url = new URL(route.request().url());
    const pageNo = Number(url.searchParams.get('page') ?? 1);
    listings.push(pageNo);
    url.searchParams.set('page', '1');
    const real = await route.fetch({ url: url.toString() });
    const body = (await real.json()) as { items: { id: string; slug: string; family: unknown }[] };
    const items = Array.from({ length: 40 }, (_, i) => {
      const source = body.items[i % body.items.length]!;
      return { ...source, id: `${source.id}-p${pageNo}-${i}`, slug: `${source.slug}-p${pageNo}-${i}`, family: null };
    });
    await route.fulfill({ json: { ...body, items, page: pageNo, pageSize: 40, total: 200 } });
  });
  await setup(page);
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  await expect(catalog.locator('[data-product-id]')).toHaveCount(40);
  expect(listings).toEqual([1]);
  // The visible fallback button is there, but only finger scrolls are used.
  await expect(catalog.getByRole('button', { name: 'Daha fazla göster' })).toBeVisible();
  const box = (await catalog.locator('[data-sheet-content]').boundingBox())!;
  const scrollBox = catalog.locator('[data-sheet-content]').locator('..');
  // Stop swiping as soon as more cards arrived, or at the very end of the list.
  const done = async () =>
    (await catalog.locator('[data-product-id]').count()) > 40 ||
    (await scrollBox.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2));
  const x = box.x + box.width / 2;
  const viewport = page.viewportSize()!;
  for (let i = 0; i < 40 && !(await done()); i++) {
    await swipe(page, { x, y: viewport.height - 120 }, { x, y: viewport.height - 620 }, 10);
  }
  await expect.poll(() => catalog.locator('[data-product-id]').count(), { timeout: 10_000 }).toBeGreaterThan(40);
  expect(listings.slice(0, 2)).toEqual([1, 2]);
  expect(new Set(listings).size).toBe(listings.length); // never the same page twice
  await expect(catalog.getByRole('status').filter({ hasText: 'ürün daha yüklendi' })).toHaveCount(1);
  await page.screenshot({ path: evidence('catalog-infinite-scroll-mobile.png') });
});

/** A ceiling point between the camera and wall 0 in the elevation view that lands on the bare canvas. */
async function ceilingOnCanvas(page: Page) {
  await view(page, 'ELEVATION', 0);
  await expect
    .poll(() => inPage<boolean>(page, 'const c = root.scene.getObjectByName("shell-ceiling"); return Boolean(c && c.visible);'))
    .toBe(true);
  for (const z of [0.4, 0.7, 1, 1.3]) {
    const p = await settledScreenOf(page, [3.2, 2.7, z]);
    const onCanvas = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'CANVAS' && y > 40, p);
    if (onCanvas) return p;
  }
  throw new Error('no ceiling point on the canvas');
}

test('60-F: the 3D ceiling\'s Malzeme opens "Duvar ve tavan" on Tavan; a catalogue pick drops it to small', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  test.setTimeout(120_000);
  await setup(page);
  // The menu has no "Tavan" tool any more.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Tavan', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  const at = await ceilingOnCanvas(page);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('shell-selection-label')).toHaveText('Tavan');
  await page.getByRole('button', { name: 'Malzeme' }).click();
  const sheet = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(sheet).toBeVisible();
  const chip = sheet.getByRole('button', { name: 'Tavan', exact: true });
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(chip).toBeInViewport();
  await expect(sheet.getByRole('switch', { name: 'Süpürgeliği aç/kapat' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Kütüphaneye dön' })).toHaveCount(0);
  expect(await inPage(page, 'const s = store.getState(); return [s.sheet, s.wallTarget, s.selectedShell?.kind];')).toEqual([
    'wall',
    'ceiling',
    'ceiling',
  ]);
  await page.waitForTimeout(400);
  await page.screenshot({ path: evidence('wall-sheet-ceiling-chip-mobile.png') });

  // A catalogue finish (a real tap) goes to the ceiling and drops the sheet to small.
  await sheet.getByRole('tab', { name: 'Katalog', exact: true }).click();
  const card = sheet.locator('[data-product-id]').first();
  await expect(card).toBeVisible();
  const productId = await card.getAttribute('data-product-id');
  const productName = (await card.locator('p').first().textContent())!.trim();
  await card.locator('button').first().tap();
  await expect.poll(() => inPage<string>(page, 'return store.getState().scene.ceiling?.productId ?? null')).toBe(productId);
  await expect.poll(() => snap(page)).toBe('small');
  expect(await inPage(page, 'return store.getState().scene.walls.length')).toBe(0);

  // On Kütüphane (now remembered for the ceiling) the applied product is still named, also after a reopen.
  await page.getByTestId('sheet-handle').focus();
  await page.keyboard.press('ArrowUp');
  await sheet.getByRole('tab', { name: 'Kütüphane', exact: true }).click();
  await expect(sheet.getByTestId('surface-current-product')).toHaveText(`Uygulanan ürün: ${productName}`);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Malzeme' }).click();
  await expect(sheet.getByRole('tab', { name: 'Kütüphane', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(sheet.getByTestId('surface-current-product')).toHaveText(`Uygulanan ürün: ${productName}`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: evidence('ceiling-product-on-library-mobile.png') });
});

test('60-F: the baseboard is a live section of "Odayı özelleştir" below "Ölçüleri kaydet"; undo reverts it', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  test.setTimeout(120_000);
  await setup(page);
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Odayı özelleştir' });
  await expect(sheet).toBeVisible();
  const save = sheet.getByRole('button', { name: 'Ölçüleri kaydet' });
  const section = sheet.getByTestId('baseboard-section');
  await expect(section.getByText('Süpürgelik değişiklikleri hemen uygulanır.')).toBeAttached();
  const toggle = section.getByRole('switch', { name: 'Süpürgeliği aç/kapat' });
  await toggle.scrollIntoViewIfNeeded();
  expect((await section.boundingBox())!.y).toBeGreaterThan((await save.boundingBox())!.y);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => inPage(page, 'return Boolean(store.getState().scene.baseboard)')).toBe(true);
  // Nothing was sent for the room: the dimensions draft is untouched and still needs "Ölçüleri kaydet".
  expect(await inPage(page, 'return store.getState().past.length')).toBe(1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: evidence('customize-room-baseboard-mobile.png') });

  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Geri al', exact: true }).click();
  await expect.poll(() => inPage(page, 'return store.getState().scene.baseboard ?? null')).toBeNull();

  // The wall sheet no longer has it.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true }).click();
  const walls = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(walls).toBeVisible();
  await expect(walls.getByRole('switch', { name: 'Süpürgeliği aç/kapat' })).toHaveCount(0);
});

test('60-F: the surface catalogue keeps its tab, search and scroll after a pick and a reopen, and loads on scroll', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone bottom sheet');
  test.setTimeout(150_000);
  // The local seed has five floor finishes: the floor listing is served as 5 pages of 24 cards cloned from the real
  // first page (ids `<real>_p<page>_<i>`), and the batch maps those ids back to the real products.
  const listings: number[] = [];
  await page.route(/\/api\/v1\/products\?.*surfaceTarget=FLOOR/, async (route) => {
    const url = new URL(route.request().url());
    const pageNo = Number(url.searchParams.get('page') ?? 1);
    listings.push(pageNo);
    url.searchParams.set('page', '1');
    const real = await route.fetch({ url: url.toString() });
    const body = (await real.json()) as { items: { id: string; slug: string }[] };
    const items = Array.from({ length: 24 }, (_, i) => {
      const source = body.items[i % body.items.length]!;
      return { ...source, id: `${source.id}_p${pageNo}_${i}`, slug: `${source.slug}-p${pageNo}-${i}` };
    });
    await route.fulfill({ json: { ...body, items, page: pageNo, pageSize: 24, total: 120 } });
  });
  await page.route(/\/api\/v1\/products\/batch\?/, async (route) => {
    const url = new URL(route.request().url());
    const ids = (url.searchParams.get('ids') ?? '').split(',');
    if (!ids.some((id) => id.includes('_p'))) return route.continue();
    url.searchParams.set('ids', [...new Set(ids.map((id) => id.split('_p')[0]))].join(','));
    const real = await route.fetch({ url: url.toString() });
    const products = (await real.json()) as { id: string; surface: { productId: string } | null }[];
    const byId = new Map(products.map((p) => [p.id, p]));
    const json = ids.flatMap((id) => {
      const source = byId.get(id.split('_p')[0]!);
      return source ? [{ ...source, id, surface: source.surface && { ...source.surface, productId: id } }] : [];
    });
    await route.fulfill({ json });
  });
  await setup(page);
  const openFloor = async () => {
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Zemin', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Zemin' });
    await expect(sheet).toBeVisible();
    return sheet;
  };
  let sheet = await openFloor();
  await sheet.getByRole('tab', { name: 'Katalog', exact: true }).click();
  await sheet.getByRole('searchbox').fill('parke');
  await expect(sheet.locator('[data-product-id]')).toHaveCount(24);
  // Scrolling (finger swipes only) loads the next page without the button.
  const scrollBox = sheet.locator('[data-sheet-content]').locator('..');
  const box = (await sheet.locator('[data-sheet-content]').boundingBox())!;
  const viewport = page.viewportSize()!;
  const x = box.x + box.width / 2;
  for (let i = 0; i < 30 && (await sheet.locator('[data-product-id]').count()) <= 24; i++)
    await swipe(page, { x, y: viewport.height - 120 }, { x, y: viewport.height - 520 }, 10);
  await expect.poll(() => sheet.locator('[data-product-id]').count(), { timeout: 10_000 }).toBeGreaterThan(24);
  expect(listings.filter((p) => p === 2)).toHaveLength(1);
  await expect(sheet.getByRole('status').filter({ hasText: 'ürün daha yüklendi' })).toHaveCount(1);
  // Settle somewhere in the middle and pick the first card in view.
  await swipe(page, { x, y: viewport.height - 200 }, { x, y: viewport.height - 420 }, 10);
  await page.waitForTimeout(400);
  const anchor = await scrollBox.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const card = [...el.querySelectorAll<HTMLElement>('[data-product-id]')].find((c) => c.getBoundingClientRect().top >= top);
    return { id: card!.dataset.productId!, offset: card!.getBoundingClientRect().top - top, scrollTop: el.scrollTop };
  });
  expect(anchor.scrollTop).toBeGreaterThan(300);
  await sheet.locator(`[data-product-id="${anchor.id}"] button`).first().tap();
  await expect.poll(() => snap(page)).toBe('small');
  await expect.poll(() => inPage<string>(page, 'return store.getState().scene.floor.productId ?? null')).toBe(anchor.id);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await expect(sheet).toHaveCount(0);

  // Reopen: the Katalog tab, the search and the position are back.
  sheet = await openFloor();
  await expect(sheet.getByRole('tab', { name: 'Katalog', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(sheet.getByRole('searchbox')).toHaveValue('parke');
  await expect
    .poll(() =>
      scrollBox.evaluate(
        (el, id) => {
          const card = el.querySelector<HTMLElement>(`[data-product-id="${id}"]`);
          return card ? Math.round(card.getBoundingClientRect().top - el.getBoundingClientRect().top) : null;
        },
        anchor.id,
      ),
    )
    .toBeCloseTo(anchor.offset, -1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: evidence('surface-memory-restored-mobile.png') });
});

test('60-F desktop: "Duvar ve tavan" floats with the Tavan chip and no baseboard', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop evidence');
  test.setTimeout(90_000);
  await setup(page);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await expect(page.getByRole('menuitem', { name: 'Tavan', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('sheet-handle')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Tavan', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Sıcak beyaz' })).toBeVisible();
  await expect(sheet.getByRole('switch', { name: 'Süpürgeliği aç/kapat' })).toHaveCount(0);
  const box = (await panel(page).boundingBox())!;
  expect(box.width).toBe(420);
  // The floating card stays inside the viewport with the extra chip.
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.waitForTimeout(400);
  await page.screenshot({ path: evidence('wall-sheet-ceiling-chip-desktop.png') });
});

test('desktop: the floating panels are unchanged', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop evidence');
  test.setTimeout(90_000);
  await setup(page);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Zemin' }).click();
  const floor = page.getByRole('dialog', { name: 'Zemin' });
  await expect(floor).toBeVisible();
  await expect(page.getByTestId('sheet-handle')).toHaveCount(0);
  const box = (await panel(page).boundingBox())!;
  expect(box.width).toBe(420);
  await floor.locator('.grid > button[aria-pressed="false"]').first().click();
  await expect(floor).toBeVisible();
  expect((await panel(page).boundingBox())!.height).toBeCloseTo(box.height, 0);
  await page.screenshot({ path: evidence('panel-desktop-unchanged.png') });
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma' }).click();
  await expect(page.getByRole('dialog', { name: 'Aydınlatma' })).toBeVisible();
  await page.waitForTimeout(900);
  await page.screenshot({ path: evidence('lighting-desktop-unchanged.png') });
});
