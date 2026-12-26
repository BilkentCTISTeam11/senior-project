import { expect, test, type Page } from '@playwright/test';

/**
 * z8tj1hg56j: a recessed LED spot (9 x 9 x 6 cm) is hovered, selected and dragged with the mouse from 11 cm beside it, in the
 * 3D, 3D top and dollhouse views; a press well outside the pick area still belongs to the camera. Real mouse input against
 * the dev stack (seeded database).
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const CEILING = 2.7;

/** Runs `fn(store, root, arg)` in the page; `root` is the canvas's react-three-fiber state. */
async function inPage<T, A = undefined>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = _roots.get(document.querySelector('canvas'))?.store.getState();
      return new Function('store', 'root', 'arg', fn)(useEditorStore, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

async function openDesignWithSpot(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const listed = await page.request.get('/api/v1/products?category=spot');
  expect(listed.ok()).toBeTruthy();
  const spot = ((await listed.json()) as { items: { id: string; slug: string; height: number }[] }).items.find((p) => p.slug === 'gomme-led-spot');
  test.skip(!spot, 'seed spot not present');
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Pick', email: `pick-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok(), await registration.text()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Pick room', ceilingHeight: CEILING, width: 4.6, depth: 4, openings: [] },
  });
  expect(room.ok(), await room.text()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const created = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Pick design' } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id: designId, version, scene } = (await created.json()) as { id: string; version: number; scene: Record<string, unknown> };
  const saved = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        ...scene,
        items: [
          {
            id: 'spot',
            productId: spot!.id,
            variantId: null,
            assetVersion: 1,
            position: { x: 2.3, y: CEILING - spot!.height, z: 2 },
            rotationY: 0,
            anchor: 'CEILING',
            origin: 'MANUAL',
          },
        ],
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
    .poll(() => inPage<boolean>(page, `return !!root?.scene.getObjectByName('small-item-pick')`).catch(() => false), { timeout: 30_000 })
    .toBe(true);
}

/** Screen point `dx` metres (world x) beside the spot's centre. */
const beside = (page: Page, dx: number) =>
  inPage<{ x: number; y: number }>(
    page,
    `const o = root.scene.getObjectByName('small-item-pick');
     root.camera.updateMatrixWorld();
     const p = o.getWorldPosition(root.camera.position.clone());
     p.x += arg;
     p.project(root.camera);
     const r = root.gl.domElement.getBoundingClientRect();
     return { x: r.left + ((p.x + 1) * r.width) / 2, y: r.top + ((1 - p.y) * r.height) / 2 };`,
    dx,
  );
const selected = (page: Page) => inPage<string | null>(page, 'return store.getState().selectedId');
const spotX = (page: Page) => inPage<number>(page, `return store.getState().scene.items.find((i) => i.id === 'spot').position.x`);
const camera = (page: Page) => inPage<number[]>(page, 'return root.camera.position.toArray().map((n) => Math.round(n * 1000) / 1000)');
/** Waits until the camera has stopped (view transition, damping). */
async function settled(page: Page) {
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await camera(page));
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [400], timeout: 20_000 },
    )
    .toBe(true);
}

for (const mode of ['ORBIT', 'TOP_3D', 'DOLLHOUSE'] as const) {
  test(`${mode}: the spot is hovered, selected and dragged from 11 cm beside it; a miss leaves it alone`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'mouse input');
    test.setTimeout(90_000);
    await openDesignWithSpot(page);
    await inPage(page, 'store.getState().setCameraMode(arg)', mode);
    await settled(page);

    // Outside the area: nothing is hovered or selected, and in the 3D view the drag turns the camera.
    const miss = await beside(page, 0.45);
    await page.mouse.move(miss.x, miss.y);
    expect(await inPage(page, 'return store.getState().hoveredItemId')).toBeNull();
    const before = await camera(page);
    await page.mouse.down();
    await page.mouse.move(miss.x + 60, miss.y, { steps: 6 });
    await page.mouse.up();
    expect(await selected(page)).toBeNull();
    expect(await spotX(page)).toBeCloseTo(2.3, 3);
    await settled(page);
    if (mode === 'ORBIT') expect(await camera(page)).not.toEqual(before);

    // On the area, beside the spot itself: hover, then select without a jump.
    const grab = await beside(page, 0.11);
    await page.mouse.move(grab.x, grab.y);
    await expect.poll(() => inPage(page, 'return store.getState().hoveredItemId')).toBe('spot');
    const still = await camera(page);
    await page.mouse.down();
    await page.mouse.up();
    expect(await selected(page)).toBe('spot');
    expect(await spotX(page)).toBeCloseTo(2.3, 3);

    // Drag 0.6 m along x: the spot follows the pointer and the camera stays.
    const to = await beside(page, 0.71);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    expect(Math.abs((await spotX(page)) - 2.9)).toBeLessThan(0.12);
    expect(await camera(page)).toEqual(still);
  });
}
