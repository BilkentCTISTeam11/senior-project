import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A room (with the given structures) and an empty design on it, opened in the editor. */
async function setup(page: Page, room: { openings?: unknown[]; structures?: unknown[]; structureOpenings?: unknown[] }) {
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
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Opening products design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  // The module URLs looked up via resource timing can sit past the default 250-entry buffer.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers };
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

test('a spot is recessed into the ceiling from its toolbar, saved and reloaded (54-B)', async ({ page }) => {
  test.setTimeout(120_000);
  const spots = await page.request.get('/api/v1/products?category=spot&has3d=true&pageSize=10');
  const spot = ((await spots.json()) as { items: { id: string; name: string; height: number }[] }).items.find((p) => p.name === 'Gömme LED Spot')!;
  const { designId, headers } = await setup(page, {});
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  // Place the spot and select it through the store (the toolbar is what is under test).
  await store(
    page,
    `const p = arg; return fetch('/api/v1/products/batch?ids=' + p.id).then((r) => r.json()).then(([full]) => {
       s.getState().addProducts([full]);
       const placed = s.getState().addItem(full);
       if (!placed.ok) throw new Error('addItem failed: ' + JSON.stringify(placed));
       const id = placed.value;
       s.getState().select(id);
       return id;
     });`,
    spot,
  );
  const field = page.getByLabel('Tavana gömme (cm)');
  await expect(field).toBeVisible();
  await field.fill('4');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const read = async () => {
    const body = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
      scene: { items: { id: string; position: { y: number } }[]; lighting: { fixtures?: { itemId: string; recess?: number }[] } };
    };
    return { recess: body.scene.lighting.fixtures?.[0]?.recess, y: body.scene.items[0]?.position.y };
  };
  await expect.poll(async () => (await read()).recess).toBe(0.04);
  // 2.7 m ceiling - 6 cm spot + 4 cm recess.
  expect((await read()).y).toBeCloseTo(2.68, 3);
  await page.reload();
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  expect(await store(page, 'return s.getState().scene.items[0].position.y')).toBeCloseTo(2.68, 3);
});

test('a ceiling spot fades with the ceiling; floor furniture stays (54-E)', async ({ page }) => {
  test.setTimeout(120_000);
  const list = async (q: string) =>
    ((await (await page.request.get(`/api/v1/products?${q}&has3d=true&pageSize=40`)).json()) as {
      items: { id: string; name: string; anchorType: string }[];
    }).items;
  const spot = (await list('category=spot')).find((p) => p.name === 'Gömme LED Spot')!;
  const chair = (await list('')).find((p) => p.anchorType === 'FLOOR')!;
  await setup(page, {});
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  const ids = (await store(
    page,
    `return fetch('/api/v1/products/batch?ids=' + arg.join(',')).then((r) => r.json()).then((list) => {
       s.getState().addProducts(list);
       // In the order asked for (the batch answer has its own order).
       return arg.map((id) => {
         const placed = s.getState().addItem(list.find((p) => p.id === id));
         if (!placed.ok) throw new Error('addItem failed: ' + JSON.stringify(placed));
         return placed.value;
       });
     });`,
    [spot.id, chair.id],
  )) as string[];
  // How faded each item is: its meshes' opacity over their own (1 when never faded).
  const fadeOf = () =>
    page.evaluate(async (ids) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = _roots.get(document.querySelector('canvas')).store.getState();
      return ids.map((id) => {
        let alpha = 1;
        type Mat = { opacity: number; userData: { itemOpacity?: number } };
        root.scene.getObjectByName(`placed-item-${id}`)?.traverse((o: { isMesh?: boolean; material?: Mat | Mat[] }) => {
          if (!o.isMesh || !o.material) return;
          for (const m of Array.isArray(o.material) ? o.material : [o.material])
            if (m?.userData.itemOpacity) alpha = Math.min(alpha, m.opacity / m.userData.itemOpacity);
        });
        return Math.round(alpha * 10) / 10;
      });
    }, ids);
  // The default 3D view looks in from above the ceiling: the ceiling is faded, and the spot fades
  // with it to a grabbable ghost; the sofa stays. Selected, the spot shows at least half.
  await store(page, 's.getState().select(null)');
  await expect.poll(fadeOf, { timeout: 10_000 }).toEqual([0.3, 1]);
  await store(page, 's.getState().select(arg)', ids[0]);
  await expect.poll(fadeOf, { timeout: 10_000 }).toEqual([0.5, 1]);
  await store(page, 's.getState().select(null)');
  // From inside the room, under the ceiling, both show fully.
  await store(page, 's.getState().enterWalkthrough()');
  await expect.poll(fadeOf, { timeout: 10_000 }).toEqual([1, 1]);
});

test('selected items show dimension lines; hovered ones their spacing, hidden while dragging (54-D)', async ({ page }) => {
  test.setTimeout(120_000);
  const sofas = ((await (await page.request.get('/api/v1/products?has3d=true&pageSize=40')).json()) as {
    items: { id: string; anchorType: string; width: number; depth: number }[];
  }).items
    // Small floor items only: they fit the 4.2 x 3.6 m room at both spots without wall snapping (a 2.2 m wardrobe does not).
    .filter((p) => p.anchorType === 'FLOOR' && p.width <= 1 && p.depth <= 1)
    .slice(0, 2);
  expect(sofas).toHaveLength(2);
  await setup(page, {});
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  const ids = (await store(
    page,
    `return fetch('/api/v1/products/batch?ids=' + arg.join(',')).then((r) => r.json()).then((list) => {
       s.getState().addProducts(list);
       const placed = arg.map((id) => {
         const r = s.getState().addItem(list.find((p) => p.id === id));
         if (!r.ok) throw new Error('addItem failed: ' + JSON.stringify(r));
         return r.value;
       });
       s.getState().moveItem(placed[0], { x: 1, y: 0, z: 1 });
       s.getState().moveItem(placed[1], { x: 3.2, y: 0, z: 2.6 });
       s.getState().select(placed[0]);
       return placed;
     });`,
    sofas.map((p) => p.id),
  )) as string[];
  await store(page, 's.setState({ measurements: { ...s.getState().measurements, dimensions: true, spacing: true } })');
  await expect(page.getByTestId('item-measurement')).toHaveCount(1);
  await expect(page.getByTestId('item-measurement-depth')).toHaveCount(1);
  await expect(page.getByTestId('item-measurement-height')).toHaveCount(1);
  await expect(page.getByTestId('item-spacing')).toHaveCount(0);
  await store(page, 's.getState().setHoveredItem(arg)', ids[1]);
  // The nearest wall and the other sofa.
  await expect(page.getByTestId('item-spacing')).toHaveCount(2);
  await expect(page.getByTestId('item-spacing').first()).toContainText('cm');
  await store(page, 's.getState().setDragging(true)');
  await expect(page.getByTestId('item-spacing')).toHaveCount(0);
});

test('a curtain rail is added over a window and a curtain hangs on it in front of the glass (54-C)', async ({ page }) => {
  test.setTimeout(120_000);
  const curtain = (await (await page.request.get('/api/v1/products/blackout-perde')).json()) as { id: string };
  // Window on wall 2 (z = 3.6, running toward −x from x = 4.2), 1.2 m wide at 1.0 m along it.
  const { designId, headers } = await setup(page, {
    openings: [{ wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.0, swing: 'NONE' }],
  });
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const panel = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await panel.getByRole('button', { name: 'Rail ekle (duvar)' }).click();
  await expect(panel.getByLabel('Rail uzunluğu (cm)')).toHaveValue('150');
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  // Drop the curtain anywhere on wall 2: it snaps onto the rail.
  await store(
    page,
    `return fetch('/api/v1/products/batch?ids=' + arg).then((r) => r.json()).then(([p]) => {
       s.getState().addProducts([p]);
       const placed = s.getState().addItem(p);
       if (!placed.ok) throw new Error('addItem failed: ' + JSON.stringify(placed));
       const id = placed.value;
       s.getState().moveItem(id, { x: 0.5, y: 1, z: 3.55 }, 2);
     });`,
    curtain.id,
  );
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect
    .poll(async () => {
      const body = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
        scene: { curtainRails?: { id: string }[]; items: { position: { x: number; z: number } }[] };
      };
      return { rails: body.scene.curtainRails?.length ?? 0, items: body.scene.items.length };
    })
    .toEqual({ rails: 1, items: 1 });
  const saved = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
    scene: { curtainRails: { id: string }[]; items: { position: { x: number; z: number } }[] };
  };
  // On the rail (x 3.35..1.85 along wall 2), in front of the frame and sill.
  expect(saved.scene.items[0]!.position.x).toBeGreaterThan(1.8);
  expect(saved.scene.items[0]!.position.x).toBeLessThan(3.4);
  expect(3.6 - saved.scene.items[0]!.position.z).toBeGreaterThan(0.17);
  await page.reload();
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  const hasRail = await page.evaluate(async (id) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    return !!_roots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName(`curtain-rail-${id}`);
  }, saved.scene.curtainRails[0]!.id);
  expect(hasRail).toBe(true);
});

test('wall- and ceiling-fixed items stay in the catalogue tree: curtains, spots and LED strips (decision z8tj1hgkuz)', async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page, {});
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  // Dekorasyon is no longer a rail tool; everything is reached from the catalogue tree (A6).
  await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Katalog', exact: true });
  // Curtains: under Tekstil ve Dekor, narrowed by their own chip.
  await panel.getByRole('button', { name: 'Tekstil ve Dekor', exact: true }).click();
  await expect(panel.getByRole('button', { name: /^Perde$/i })).toBeVisible();
  await expect(panel.locator('button').filter({ hasText: 'Blackout Perde' }).first()).toBeVisible();
  await panel.getByRole('button', { name: /^Perde$/i }).click();
  await expect(panel.locator('button').filter({ hasText: 'Blackout Perde' }).first()).toBeVisible();
  // Spots and LED strips: under Aydınlatma.
  await panel.getByRole('button', { name: 'Geri', exact: true }).click();
  await panel.getByRole('button', { name: 'Geri', exact: true }).click();
  await panel.getByRole('button', { name: 'Aydınlatma', exact: true }).click();
  for (const chip of ['Spot', 'LED Şerit'])
    await expect(panel.getByRole('button', { name: new RegExp(`^${chip}$`, 'i') })).toBeVisible();
  await panel.getByRole('button', { name: /^Spot$/i }).click();
  await expect(panel.locator('button').filter({ hasText: 'Gömme LED Spot' }).first()).toBeVisible();
  await expect(panel.locator('button').filter({ hasText: 'Blackout Perde' })).toHaveCount(0);
});

test('a door is given a swing, shown open, and a chair in its swing is blocked (55)', async ({ page }) => {
  test.setTimeout(120_000);
  const chairs = ((await (await page.request.get('/api/v1/products?q=İnce Ahşap Sandalye&has3d=true&pageSize=5')).json()) as {
    items: { id: string; name: string }[];
  }).items;
  const chair = chairs.find((p) => p.name === 'İnce Ahşap Sandalye')!;
  // A door on wall 0 (z = 0) from x = 1.0 to 1.9, saved without a swing (as editor doors were).
  const { roomId, headers } = await setup(page, {
    openings: [{ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.0, swing: 'NONE' }],
  });
  await expect.poll(() => r3f(page), { timeout: 30_000 }).toBe(true);
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const panel = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await expect(panel.getByRole('button', { name: 'Kapıyı aç' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'İçe, sola', exact: true }).click();
  await expect
    .poll(async () => {
      const body = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
        document: { openings: { swing: string }[] };
      };
      return body.document.openings[0]!.swing;
    })
    .toBe('INWARD_LEFT');
  await panel.getByRole('button', { name: 'Kapıyı aç' }).click();
  await expect(panel.getByRole('button', { name: 'Kapıyı kapat' })).toHaveAttribute('aria-pressed', 'true');
  // A chair just inside the door, where the leaf sweeps.
  const codes = (await store(
    page,
    `return fetch('/api/v1/products/batch?ids=' + arg).then((r) => r.json()).then(([p]) => {
       s.getState().addProducts([p]);
       const placed = s.getState().addItem(p);
       if (!placed.ok) throw new Error('addItem failed: ' + JSON.stringify(placed));
       const id = placed.value;
       s.getState().moveItem(id, { x: 1.35, y: 0, z: 0.45 });
       return s.getState().validation.issues.filter((i) => i.itemIds.includes(id)).map((i) => i.code);
     });`,
    chair.id,
  )) as string[];
  expect(codes).toContain('DOOR_SWING');
});
