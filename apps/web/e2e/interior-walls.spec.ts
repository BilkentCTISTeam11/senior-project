import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A room (with the given structures) and an empty design on it, opened in the editor. */
async function setup(page: Page, room: { openings?: unknown[]; structures?: unknown[]; structureOpenings?: unknown[] }) {
  // The r3f/store modules are found through resource timing; the dev server loads more than the default 250 entries.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Opening Products Test', email: `opening-products-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Opening products room', ceilingHeight: 2.7, width: 4.2, depth: 3.6 },
  });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const patched = await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: room });
  expect(patched.ok()).toBeTruthy();
  // CV3-01a-1: the API gives new structures its own ids; the ones sent only link the openings of the same request.
  const { document } = (await patched.json()) as { document: { structures?: { id: string; kind: string }[] } };
  const idOf = (kind: 'WALL' | 'COLUMN') => document.structures?.find((x) => x.kind === kind)?.id ?? '';
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Opening products design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers, wallId: idOf('WALL'), columnId: idOf('COLUMN') };
}

/** The seeded paint both the button and the saved scene must name. */
async function seededPaint(page: Page): Promise<string> {
  const { items } = (await (await page.request.get('/api/v1/products?kind=SURFACE&pageSize=60')).json()) as { items: { id: string; name: string }[] };
  const paint = items.filter((p) => p.name === 'Beyaz iç cephe boya');
  expect(paint).toHaveLength(1);
  return paint[0]!.id;
}

async function r3f(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    return !!_roots.get(document.querySelector('canvas'))?.store.getState().scene;
  });
}

const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.1, z: 1.8, width: 2, depth: 0.1, rotationY: 0 };
// In front of the interior wall as the default camera sees the room, so a press lands on it.
const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 1, z: 2.8, width: 0.4, depth: 0.4, rotationY: 0 };

test('a column is dragged in 3D, saved and kept after reload (53-A)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'Mouse drag in the 3D view');
  test.setTimeout(120_000);
  const { roomId, headers, columnId } = await setup(page, { structures: [wall, column] });
  await expect.poll(() => r3f(page)).toBe(true);
  // Project the column's centre and a point 1.5 m along +x, 1 m up, through the live camera.
  const [from, to] = await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const root = _roots.get(document.querySelector('canvas')).store.getState();
    const r = root.gl.domElement.getBoundingClientRect();
    const at = (x: number, y: number, z: number) => {
      const p = root.camera.position.clone().set(x, y, z).project(root.camera);
      return { x: r.left + ((p.x + 1) * r.width) / 2, y: r.top + ((1 - p.y) * r.height) / 2 };
    };
    // Grab the middle of the column's front face; the drag follows the floor plane under the ray.
    return [at(1, 1.2, 3.01), at(2.5, 1.2, 3.01)];
  });
  await page.mouse.move(from!.x, from!.y);
  await page.mouse.down();
  await page.mouse.move(to!.x, to!.y, { steps: 12 });
  await page.mouse.up();
  const read = async () => {
    const res = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
    const { document } = (await res.json()) as { document: { structures: { id: string; x: number; z: number }[] } };
    return document.structures.find((s) => s.id === columnId);
  };
  // Perspective: the floor-plane move under a ray grabbed 1.2 m up is not exactly 1.5 m.
  await expect.poll(async () => (await read())?.x ?? 0, { timeout: 15_000 }).toBeGreaterThan(1.6);
  const saved = await read();
  expect(Math.abs(saved!.z - 2.8)).toBeLessThan(0.5);
  await page.reload();
  await expect.poll(() => r3f(page)).toBe(true);
  expect((await read())!.x).toBeCloseTo(saved!.x, 5);
});

test('the baseboard runs round columns and interior walls (53-B)', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId, headers, wallId, columnId } = await setup(page, { structures: [wall, column] });
  const d = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
    version: number;
    scene: Record<string, unknown>;
  };
  const put = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: { baseVersion: d.version, scene: { ...d.scene, baseboard: { key: 'wall/paint-white', height: 0.1, thickness: 0.015 } } },
  });
  expect(put.ok()).toBeTruthy();
  await page.reload();
  await expect.poll(() => r3f(page)).toBe(true);
  const names = () =>
    page.evaluate(async (ids) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = _roots.get(document.querySelector('canvas')).store.getState();
      return ids.map((id) => !!root.scene.getObjectByName(`structure-baseboard-${id}`));
    }, [wallId, columnId]);
  await expect.poll(names).toEqual([true, true]);
});

test('the wall sheet lists interior walls and columns and paints them (53-C)', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId, headers, wallId } = await setup(page, { structures: [wall, column] });
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Duvar ve tavan', exact: true });
  await expect(panel.getByRole('button', { name: 'Kolon 1', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'İç duvar 1', exact: true }).click();
  // CV2-19 C: with catalogue products for walls the built-in colours are hidden, so a seeded paint is picked.
  const paint = await seededPaint(page);
  await panel.getByRole('button', { name: /Beyaz iç cephe boya/ }).click();
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect
    .poll(async () => {
      const body = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
        scene: { structureFinishes?: { structureId: string; material: { productId?: string } }[]; walls: unknown[] };
      };
      return {
        painted: body.scene.structureFinishes?.map((f) => [f.structureId, f.material.productId]),
        walls: body.scene.walls,
      };
    })
    .toEqual({ painted: [[wallId, paint]], walls: [] });
});

test('a kept interior-wall passage is drawn on the 2D plan and its card shows the kind label (P3-2g-e)', async ({ page }) => {
  test.setTimeout(120_000);
  const passage = { id: 'ip', structureId: 'iw', type: 'OPENING', kind: 'PASSAGE', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE' };
  const { wallId } = await setup(page, { structures: [wall], structureOpenings: [passage] });
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Plan', exact: true }).click();
  const drawn = page.getByTestId('floor-plan').getByTestId('structure-opening-plan');
  await expect(drawn).toHaveCount(1);
  await expect(drawn).toHaveAttribute('data-structure-id', wallId);
  // The wall axis runs x 1.1..3.1 at z 1.8, so the passage spans x 1.6..2.5 on it.
  const line = drawn.locator('line').last();
  expect(Number(await line.getAttribute('x1'))).toBeCloseTo(1.6, 2);
  expect(Number(await line.getAttribute('y1'))).toBeCloseTo(1.8, 2);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const sheet = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await expect(sheet.getByTestId('opening-card').first()).toContainText('Kapısız geçiş');
});
