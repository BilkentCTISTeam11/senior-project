import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

/**
 * CV3-03c (§8.6, §11): kitchen-run modules fade with their run's room wall (D10) while free floor furniture stays, and a
 * design write declares `custom-furniture-v1`. The runs are loaded into the editor store directly (as the other
 * renderer specs do), with ordinary catalogue products as members: no template line is needed for the fade, which
 * follows the run frame, not the module type.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Kitchen runs', email: `kitchen-runs-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Mutfak', ceilingHeight: 2.6, width: 4, depth: 3.2 } });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Runs' } });
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { designId };
}

async function r3f(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    return !!_roots.get(document.querySelector('canvas'))?.store.getState().scene;
  });
}

async function store(page: Page, fn: string, arg?: unknown) {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('s', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  );
}

/** Each item's fade: its meshes' opacity over their own (1 when never faded). */
const fadeOf = (page: Page, ids: string[]) =>
  page.evaluate(async (ids) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const root = _roots.get(document.querySelector('canvas')).store.getState();
    return ids.map((id) => {
      let alpha = 1;
      let meshes = 0;
      type Mat = { opacity: number; userData: { itemOpacity?: number } };
      root.scene.getObjectByName(`placed-item-${id}`)?.traverse((o: { isMesh?: boolean; material?: Mat | Mat[] }) => {
        if (!o.isMesh || !o.material) return;
        meshes++;
        for (const m of Array.isArray(o.material) ? o.material : [o.material])
          if (m?.userData.itemOpacity) alpha = Math.min(alpha, m.opacity / m.userData.itemOpacity);
      });
      return meshes ? Math.round(alpha * 100) / 100 : -1;
    });
  }, ids);

test('run modules fade with their wall; free floor furniture stays; the save declares custom-furniture-v1', async ({ page }) => {
  test.setTimeout(120_000);
  const floor = ((await (await page.request.get('/api/v1/products?has3d=true&pageSize=40')).json()) as {
    items: { id: string; anchorType: string; width: number; depth: number }[];
  }).items.filter((p) => p.anchorType === 'FLOOR' && p.width <= 1.2 && p.depth <= 1);
  expect(floor.length).toBeGreaterThan(0);
  await setup(page);
  await expect.poll(() => r3f(page)).toBe(true);
  // One run on each room wall (by its stable id), one member each; a free floor item in the middle.
  await store(
    page,
    `const product = arg;
     return fetch('/api/v1/products/batch?ids=' + product.id).then((r) => r.json()).then(([full]) => {
       const st = s.getState();
       const walls = st.room.walls.map((w) => w.id);
       const member = (wall) => ({
         id: 'm' + wall, productId: full.id, variantId: null, assetVersion: full.asset?.version ?? 1, position: { x: 2, y: 0, z: 1.6 },
         rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', runId: 'r' + wall, runOffset: 0.4,
         config: { templateRev: 1, width: full.width, height: full.height, depth: full.depth, options: {} },
       });
       const free = { id: 'free', productId: full.id, variantId: null, assetVersion: full.asset?.version ?? 1, position: { x: 2, y: 0, z: 1.6 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
       const scene = { ...st.scene, items: [0, 1, 2, 3].map(member).concat([free]),
         kitchenRuns: [0, 1, 2, 3].map((wall) => ({ id: 'r' + wall, kind: 'BASE', wall: { wallId: walls[wall] }, fixedEnd: 'START', inset: 0 })) };
       st.load({ designId: st.designId, roomId: st.roomId, name: st.name, version: st.version, room: st.room, scene, products: [full],
         templates: st.templates, customFurnitureEnabled: true });
       // The members stand at their cached poses (no template here): move them onto their walls so they are visible.
       const placed = s.getState().scene.items.map((i) => {
         if (!i.runId) return i;
         const w = Number(i.runId.slice(1));
         const pos = [{ x: 0.7, z: 0.4 }, { x: 3.6, z: 0.7 }, { x: 3.3, z: 2.8 }, { x: 0.4, z: 2.5 }][w];
         return { ...i, position: { x: pos.x, y: 0, z: pos.z } };
       });
       s.setState({ scene: { ...s.getState().scene, items: placed }, selectedId: null });
       return s.getState().readOnly;
     });`,
    floor[0],
  );
  const ids = ['m0', 'm1', 'm2', 'm3', 'free'];
  // The default orbit view looks in over the near wall: that wall fades, and its run's member with it. The free floor
  // item never fades, and members of walls that stay opaque stay at 1.
  await expect.poll(async () => (await fadeOf(page, ids)).some((a, i) => i < 4 && a >= 0 && a < 1), { timeout: 15_000 }).toBe(true);
  const fades = await fadeOf(page, ids);
  expect(fades[4]).toBe(1);
  expect(fades.slice(0, 4).filter((a) => a === 1).length).toBeGreaterThan(0);
  // A design write declares the capability (the header is what is under test, not the save's outcome).
  const request = page.waitForRequest((r) => r.method() === 'PUT' && /\/api\/v1\/designs\//.test(r.url()));
  await store(page, 's.getState().setFloor("floor/walnut")');
  await page.getByRole('button', { name: 'Kaydet' }).click();
  expect((await request).headers()['x-scene-capabilities']).toBe('custom-furniture-v1');
});
