import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);
// Keeps each shader's source, so the test can tell whether a material's current program still bakes alpha to 1 (`OPAQUE`).
test.beforeEach(({ page }) =>
  page.addInitScript(() => {
    const sources = new WeakMap<WebGLShader, string>();
    (window as unknown as { __shaderSources: WeakMap<WebGLShader, string> }).__shaderSources = sources;
    for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      const original = proto.shaderSource;
      proto.shaderSource = function (shader: WebGLShader, source: string) {
        sources.set(shader, source);
        return original.call(this, shader, source);
      };
    }
  }),
);

/**
 * CV3-03c (§8.6, §11): kitchen-run modules fade with their run's room wall (D10) while free floor furniture stays, and a
 * design write declares `custom-furniture-v1`. The runs are loaded into the editor store directly (as the other
 * renderer specs do), with ordinary catalogue products as members: no template line is needed for the fade, which
 * follows the run frame, not the module type.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page, roomPatch?: Record<string, unknown>) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Kitchen runs', email: `kitchen-runs-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Mutfak', ceilingHeight: 2.6, width: 4, depth: 3.2 } });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  if (roomPatch) expect((await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: roomPatch })).ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Runs' } });
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { designId, headers };
}

async function r3f(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    return !!_roots.get(document.querySelector('canvas'))?.store.getState().scene;
  });
}

/** The R3F root is ready (its first render can take several seconds on a loaded machine; the default 5 s poll is too tight). */
async function waitForR3f(page: Page) {
  await expect.poll(() => r3f(page), { timeout: 20_000 }).toBe(true);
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

test('run modules fade with their wall; free floor furniture stays; the save declares custom-furniture-v1 and v2', async ({ page }) => {
  test.setTimeout(120_000);
  const floor = ((await (await page.request.get('/api/v1/products?has3d=true&pageSize=40')).json()) as {
    items: { id: string; anchorType: string; width: number; depth: number }[];
  }).items.filter((p) => p.anchorType === 'FLOOR' && p.width <= 1.2 && p.depth <= 1);
  expect(floor.length).toBeGreaterThan(0);
  await setup(page);
  await waitForR3f(page);
  // One run on each room wall (by its stable id), one member each; a free floor item in the middle. The member product
  // is given a BASE template entry, so the engine derives the members' poses (on their walls) when the store loads them.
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
       const templates = new Map([[full.id, {
         lineId: 'line', lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 1, available: true, revisions: new Map(),
         lineOptions: { frontFinish: [], handle: [], carcass: [], worktop: [] },
         lineCarcass: { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 }, lineCarcassKnown: true,
       }]]);
       st.load({ designId: st.designId, roomId: st.roomId, name: st.name, version: st.version, room: st.room, scene, products: [full],
         templates, customFurnitureEnabled: true });
       s.setState({ selectedId: null });
       return s.getState().scene.items.filter((i) => i.runId).map((i) => [i.id, i.position.x, i.position.z, i.rotationY]);
     });`,
    floor[0],
  );
  const ids = ['m0', 'm1', 'm2', 'm3', 'free'];
  // Derived poses: each member stands 0.4 m + half its width along its wall, against it, facing into the room.
  // (Facing as a unit vector, so ±π compare equal.)
  const derived = (await store(
    page,
    'return s.getState().scene.items.filter((i) => i.runId).map((i) => [i.id, Math.round(Math.sin(i.rotationY)) + 0, Math.round(Math.cos(i.rotationY)) + 0])',
  )) as [string, number, number][];
  expect(derived).toEqual([['m0', 0, 1], ['m1', -1, 0], ['m2', 0, -1], ['m3', 1, 0]]);
  // Each member's fade equals its own wall's fade (D10); the free floor item never fades.
  const wallFades = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { shellFade } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/three/shellFade.ts'))!);
      return [0, 1, 2, 3].map((i) => Math.round((shellFade.walls[i] ?? 1) * 100) / 100);
    });
  await expect.poll(async () => (await wallFades()).some((a) => a < 1), { timeout: 15_000 }).toBe(true);
  await expect
    .poll(async () => {
      const [walls, fades] = [await wallFades(), await fadeOf(page, ids)];
      return { members: fades.slice(0, 4), walls, free: fades[4] };
    }, { timeout: 15_000 })
    .toEqual(expect.objectContaining({ free: 1 }));
  const walls = await wallFades();
  const fades = await fadeOf(page, ids);
  for (let i = 0; i < 4; i++) expect(Math.abs(fades[i]! - walls[i]!), `member on wall ${i}`).toBeLessThanOrEqual(0.02);
  expect(fades[4]).toBe(1);

  // Phone test: the members fade WITH the wall transition, not after it. Turn the camera a quarter round the room, so
  // one faded wall comes back and another goes, and read every member and its wall after each frame (in one task per
  // frame, so both are from the same rendered frame): mid-way, a member is part-way too, at its wall's alpha, and drawn
  // with a program that honours its opacity (not `OPAQUE`, which kept it solid until it popped out at the end).
  const frames = (await page.evaluate(async (ids) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { shellFade } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/three/shellFade.ts'))!);
    const { scene, gl, camera, controls } = _roots.get(document.querySelector('canvas')).store.getState();
    const sources = (window as unknown as { __shaderSources: WeakMap<WebGLShader, string> }).__shaderSources;
    type Mat = { opacity: number; userData: { itemOpacity?: number } };
    const read = () =>
      ids.map((id: string, wall: number) => {
        let alpha = 1;
        let opaqueProgram = false;
        scene.getObjectByName(`placed-item-${id}`)?.traverse((o: { isMesh?: boolean; material?: Mat | Mat[] }) => {
          if (!o.isMesh || !o.material) return;
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            if (!m?.userData.itemOpacity) continue;
            alpha = Math.min(alpha, m.opacity / m.userData.itemOpacity);
            const program = gl.properties.get(m).currentProgram as { fragmentShader?: WebGLShader } | undefined;
            if (program?.fragmentShader && sources.get(program.fragmentShader)?.includes('#define OPAQUE')) opaqueProgram = true;
          }
        });
        return { wall: (shellFade.walls[wall] as number | undefined) ?? 1, alpha, opaqueProgram };
      });
    const start = read().map((m) => m.wall);
    const t = controls.target;
    const [dx, dz] = [camera.position.x - t.x, camera.position.z - t.z];
    camera.position.set(t.x - dz, camera.position.y, t.z + dx);
    controls.update();
    const out = [];
    for (let k = 0; k < 120; k++) {
      await new Promise((r) => requestAnimationFrame(r));
      const frame = read();
      out.push(frame);
      // Settled on the new side: every wall fully shown or gone, and not as before.
      if (frame.every((m) => m.wall === 0 || m.wall === 1) && frame.some((m, i) => m.wall !== start[i])) break;
    }
    return { start, out };
  }, ids.slice(0, 4))) as { start: number[]; out: { wall: number; alpha: number; opaqueProgram: boolean }[][] };
  const last = frames.out.at(-1)!;
  expect(last.map((m) => m.wall), 'a quarter turn changes which walls are faded').not.toEqual(frames.start);
  expect(frames.out.some((f) => f.some((m) => m.wall > 0.02 && m.wall < 0.98)), 'some frame is mid-transition').toBe(true);
  for (const [k, frame] of frames.out.entries())
    for (const [i, m] of frame.entries()) {
      expect(Math.abs(m.alpha - m.wall), `frame ${k}: member on wall ${i} follows its wall`).toBeLessThanOrEqual(0.02);
      // This is the check that catches the phone-test bug: `opacity` was written every frame before the fix too, so the
      // alpha comparison above passes either way; only the program shows whether that opacity is drawn (review N4).
      if (m.wall > 0.02 && m.wall < 1) expect(m.opaqueProgram, `frame ${k}: member on wall ${i} drawn OPAQUE mid-fade`).toBe(false);
    }

  // A design write declares the capability (the header is what is under test, not the save's outcome).
  const request = page.waitForRequest((r) => r.method() === 'PUT' && /\/api\/v1\/designs\//.test(r.url()));
  await store(page, 's.getState().setFloor("floor/walnut")');
  await page.getByRole('button', { name: 'Kaydet' }).click();
  // Other features (the ceiling recess) add their own capabilities; this test is about the two furniture ones.
  const capabilities = ((await request).headers()['x-scene-capabilities'] ?? '').split(',');
  expect(capabilities).toEqual(expect.arrayContaining(['custom-furniture-v1', 'custom-furniture-v2']));
});

test('CV3-03d: a partition run renders on its face and never fades, while a room-wall run fades with its wall', async ({ page }) => {
  test.setTimeout(120_000);
  const floor = ((await (await page.request.get('/api/v1/products?has3d=true&pageSize=40')).json()) as {
    items: { id: string; anchorType: string; width: number; depth: number; height: number }[];
    // The wall unit hangs top-aligned under the 2.6 m ceiling (1.45 + height, clipped): a module taller than 1.15 m
    // (a floor lamp, a wardrobe) would sit lower than the line's 1.45 m bottom, so the test uses a low product.
  }).items.filter((p) => p.anchorType === 'FLOOR' && p.width <= 1.2 && p.depth <= 1 && p.height <= 1);
  await setup(page, { structures: [{ id: 'p', kind: 'WALL', shape: 'RECT', x: 2, z: 1.6, width: 2, depth: 0.1, rotationY: 0 }] });
  await waitForR3f(page);
  // A run on each room wall and one on each partition face, one member each; poses are derived on load.
  const placed = (await store(
    page,
    `const product = arg;
     return fetch('/api/v1/products/batch?ids=' + product.id).then((r) => r.json()).then(([full]) => {
       const st = s.getState();
       const walls = st.room.walls.map((w) => w.id);
       const sid = st.room.structures[0].id;
       const refs = [0, 1, 2, 3].map((w) => ({ wallId: walls[w] })).concat([{ structureId: sid, side: 'A' }, { structureId: sid, side: 'B' }]);
       // Members face out of their wall (§5.1): room walls 0..3, face A (+z), face B (−z).
       const facing = [0, -Math.PI / 2, Math.PI, Math.PI / 2, 0, Math.PI];
       const items = refs.map((_, k) => ({
         id: 'm' + k, productId: full.id, variantId: null, assetVersion: full.asset?.version ?? 1, position: { x: 2, y: 0, z: 1 },
         rotationY: facing[k], anchor: 'FLOOR', origin: 'MANUAL', runId: 'r' + k, runOffset: 0.4,
         config: { templateRev: 1, width: full.width, height: full.height, depth: full.depth, options: {} },
       }));
       // 03d review m2: and a WALL run on face A, its unit hung top-aligned (bottom 1.45 m) and never faded.
       items.push({ ...items[4], id: 'm6', runId: 'r6', anchor: 'WALL', rotationY: 0 });
       const runs = refs.map((wall, k) => ({ id: 'r' + k, kind: 'BASE', wall, fixedEnd: 'START', inset: 0 }))
         .concat([{ id: 'r6', kind: 'WALL', wall: refs[4], fixedEnd: 'START', inset: 0 }]);
       const scene = { ...st.scene, items, kitchenRuns: runs };
       const templates = new Map([[full.id, {
         lineId: 'line', lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 1, available: true, revisions: new Map(),
         lineOptions: { frontFinish: [], handle: [], carcass: [], worktop: [] },
         lineCarcass: { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 }, lineCarcassKnown: true,
       }]]);
       st.load({ designId: st.designId, roomId: st.roomId, name: st.name, version: st.version, room: st.room, scene, products: [full], templates, customFurnitureEnabled: true });
       s.setState({ selectedId: null });
       return s.getState().scene.items.map((i) => [i.id, Math.round(i.position.z * 100) / 100, Math.round(i.position.y * 1000) / 1000, i.wallIndex ?? null]);
     });`,
    floor[0],
  )) as [string, number, number, number | null][];
  const depth = floor[0]!.depth;
  // The face members stand out of their faces (z = 1.65 + d/2 on A, 1.55 − d/2 on B).
  expect(placed.find(([id]) => id === 'm4')![1]).toBeCloseTo(1.65 + depth / 2, 1);
  expect(placed.find(([id]) => id === 'm5')![1]).toBeCloseTo(1.55 - depth / 2, 1);
  // The face WALL unit: bottom at the line's 1.45 m (top = 1.45 + its height, the run's tallest), no wall index.
  expect(placed.find(([id]) => id === 'm6')!.slice(2)).toEqual([1.45, null]);
  const ids = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6'];
  // Some room wall is faded in the default view; its member follows it, the partition members never fade.
  await expect.poll(async () => (await fadeOf(page, ids)).slice(0, 4).some((a) => a >= 0 && a < 1), { timeout: 15_000 }).toBe(true);
  const fades = await fadeOf(page, ids);
  expect(fades.slice(4)).toEqual([1, 1, 1]);
});

/**
 * CV3-04c (§8, §9): the run parts of the perf kitchen (worktop, plinth, cornice) on the real renderer. The Renoda line
 * catalogue and the perf scene come from the test kit the unit tests use (served by Vite), loaded into the store: the
 * parts need real template revisions, and no line has to be seeded for that.
 */
async function loadPerfKitchen(page: Page, readOnly = false) {
  return store(
    page,
    `return import(arg.kit).then((kit) => {
       const st = s.getState();
       const walls = st.room.walls.map((w) => w.id);
       const sid = st.room.structures[0].id;
       const base = kit.perfPartitionScene();
       const scene = { ...base,
         kitchenRuns: base.kitchenRuns.map((r) => ({ ...r, wall: 'wallId' in r.wall ? { wallId: walls[Number(r.wall.wallId.slice(1))] } : { ...r.wall, structureId: sid } })) };
       st.load({ designId: st.designId, roomId: st.roomId, name: st.name, version: st.version, room: st.room, scene,
         products: kit.lineProducts(), templates: kit.lineCatalog(), customFurnitureEnabled: true,
         ...(arg.readOnly ? { readOnly: true, publicCost: { currency: 'TRY', surfaceLines: [], lines: [], configuredLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] } } : {}) });
       s.setState({ selectedId: null });
       return s.getState().scene.items.length;
     });`,
    { kit: '/src/editor/three/cabinetTestKit.ts', readOnly },
  );
}

/** The run-part meshes: name, opacity over its own, cast shadow. */
const runPartsOf = (page: Page) =>
  page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const out: { name: string; alpha: number; cast: boolean }[] = [];
    _roots.get(document.querySelector('canvas')).store.getState().scene.traverse(
      (o: { isMesh?: boolean; name: string; castShadow: boolean; userData: { runPart?: string }; material: { opacity: number; userData: { itemOpacity?: number } } }) => {
        if (!o.isMesh || !o.userData.runPart) return;
        const own = o.material.userData.itemOpacity ?? 1;
        out.push({ name: o.name, alpha: Math.round((o.material.opacity / own) * 100) / 100, cast: o.castShadow });
      },
    );
    return out.sort((a, b) => (a.name < b.name ? -1 : 1));
  });

/**
 * Looks down at `point` from above and `back` metres towards the wall (so the ray goes on into the room past it), taps it
 * and returns the selection afterwards.
 */
async function tapFromAbove(page: Page, point: { x: number; y: number; z: number }, back = 0.001) {
  const screen = (await page.evaluate(async (p) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const three = await import(/* @vite-ignore */ resources.find((n) => n.includes('/three.js') && !n.includes('three_examples'))!);
    const { camera, controls, size } = _roots.get(document.querySelector('canvas')).store.getState();
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI;
    camera.position.set(p.x, 4, p.z - p.back);
    controls.target.set(p.x, p.y, p.z);
    controls.update();
    camera.updateMatrixWorld();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const v = new three.Vector3(p.x, p.y, p.z).project(camera);
    return { x: ((v.x + 1) / 2) * size.width, y: ((1 - v.y) / 2) * size.height };
  }, { ...point, back })) as { x: number; y: number };
  await store(page, 's.setState({ selectedId: null })');
  await page.locator('canvas').click({ position: screen });
  return store(page, 'return s.getState().selectedId');
}

test('CV3-04c: run parts render, fade with their wall (the partition run never), take no tap, and the share route mounts the layer', async ({ page }) => {
  test.setTimeout(150_000);
  const { designId, headers } = await setup(page, { structures: [{ id: 'perf-partition', kind: 'WALL', shape: 'RECT', x: 2, z: 2.0, width: 1.6, depth: 0.1, rotationY: 0 }] });
  await waitForR3f(page);
  expect(await loadPerfKitchen(page)).toBe(29);
  // run-part:<runId>:<group>: worktop and plinth on the four base runs, a cornice on the four wall runs.
  await expect.poll(async () => (await runPartsOf(page)).map((p) => p.name)).toEqual([
    'run-part:perf-run-b0:plinth', 'run-part:perf-run-b0:worktop', 'run-part:perf-run-b1:plinth', 'run-part:perf-run-b1:worktop',
    'run-part:perf-run-b3:plinth', 'run-part:perf-run-b3:worktop', 'run-part:perf-run-pb:plinth', 'run-part:perf-run-pb:worktop',
    'run-part:perf-run-pw:cornice', 'run-part:perf-run-w0:cornice', 'run-part:perf-run-w1:cornice', 'run-part:perf-run-w3:cornice',
  ]);
  expect((await runPartsOf(page)).filter((p) => p.cast).map((p) => p.name.split(':')[2])).toEqual(['worktop', 'worktop', 'worktop', 'worktop']);
  // D10: some room wall fades in the default view; its run's parts follow its members, the partition runs stay at 1.
  await expect.poll(async () => (await fadeOf(page, ['perf-02', 'perf-11', 'perf-08']).then((f) => f.some((a) => a >= 0 && a < 1))), { timeout: 15_000 }).toBe(true);
  const wallOf: Record<string, string> = { 'perf-02': 'perf-run-b0', 'perf-11': 'perf-run-b1', 'perf-08': 'perf-run-b3' };
  await expect
    .poll(async () => {
      const [fades, parts] = [await fadeOf(page, Object.keys(wallOf)), await runPartsOf(page)];
      return Object.keys(wallOf).every((id, k) => Math.abs(parts.find((p) => p.name === `run-part:${wallOf[id]}:worktop`)!.alpha - fades[k]!) <= 0.02);
    }, { timeout: 15_000 })
    .toBe(true);
  const parts = await runPartsOf(page);
  expect(parts.some((p) => p.alpha < 1)).toBe(true);
  expect(parts.filter((p) => p.name.includes(':perf-run-p')).map((p) => p.alpha)).toEqual([1, 1, 1]);

  // m11: a tap on the worktop over a module selects the module beneath; a tap on the 20 mm front overhang beside the
  // dishwasher's handle (nothing under it but the floor, no wall unit over it) selects nothing.
  const sink = (await store(page, 'const i = s.getState().scene.items.find((x) => x.id === "perf-03"); return [i.position.x, i.position.z]')) as [number, number];
  expect(await tapFromAbove(page, { x: sink[0], y: 0.86, z: 0.5 })).toBe('perf-03'); // in front of the wall units
  expect(await tapFromAbove(page, { x: 2.35, y: 0.86, z: 0.615 }, 0.5)).toBeNull();

  // §8.9 (05a5d): the CostSheet lists the run quantities inside the estimate group, which replaces the quote-only rows.
  await store(page, 's.getState().openSheet("cost")');
  await expect(page.getByTestId('cost-run-lines')).toHaveCount(0);
  const rows = page.getByTestId('cost-estimate-line').filter({ hasText: /^(Tezgâh|Baza|Korniş)/ });
  await expect(rows).toHaveCount(12);
  await expect(rows.first()).toHaveText(/^Tezgâh · Meşe laminat · \d+,\d{2} m · \d+ ek · Dizi \d+, (Alt|Üst)/);
  await store(page, 's.getState().openSheet(null)');

  // The share page draws the same layer (read-only): its own route, with the kitchen loaded into its store.
  const share = await page.request.post(`/api/v1/designs/${designId}/shares`, { headers, data: {} });
  expect(share.ok()).toBeTruthy();
  const { token } = (await share.json()) as { token: string };
  await page.goto(`/share/${token}`);
  await waitForR3f(page);
  await expect.poll(() => store(page, 'return !!s.getState().room')).toBe(true);
  expect(await loadPerfKitchen(page, true)).toBe(29);
  await expect.poll(async () => (await runPartsOf(page)).length).toBe(12);
});

/**
 * CV3-04c review 4: the share page from a real published share payload (no store swap). The Renoda line must be seeded
 * and ACTIVE in the API's database (`config-line:seed --apply --activate`, e2e database) and the API must run with
 * custom furniture on; otherwise the case is skipped with that reason.
 */
test('CV3-04c share: a saved kitchen with worktop, plinth and cornice renders its run parts and run rows on /share', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId, headers } = await setup(page);
  const palette = await page.request.get('/api/v1/config-lines/renoda-standart', { headers });
  test.skip(!palette.ok(), 'the Renoda line is not seeded and ACTIVE (or custom furniture is off) on this API');
  type Template = { productId: string; slug: string; currentRev: number; width: number; height: number; depth: number; payload: { finishKinds: string[] } };
  const { templates } = (await palette.json()) as { templates: Template[] };
  const base = templates.find((t) => t.slug === 'alt-dolap')!;
  const wall = templates.find((t) => t.slug === 'ust-dolap')!;
  expect(base && wall).toBeTruthy();
  const roomId = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()).roomId as string;
  const room = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as { document: { walls: { id: string }[] } };
  const wallId = room.document.walls[0]!.id;
  const module = (t: Template, id: string, runId: string, at: number, hung: boolean) => ({
    id, productId: t.productId, variantId: null, assetVersion: 1, position: { x: 1, y: hung ? 1.45 : 0, z: 1 }, rotationY: 0,
    anchor: hung ? 'WALL' : 'FLOOR', ...(hung ? { wallIndex: 0 } : {}), origin: 'MANUAL', runId, runOffset: at,
    config: {
      templateRev: t.currentRev, width: t.width, height: t.height, depth: t.depth, options: {},
      ...(t.payload.finishKinds.includes('frontFinish') ? { frontFinish: hung ? 'white-matt' : 'anthracite-matt' } : {}),
      ...(t.payload.finishKinds.includes('handle') ? { handle: 'bar-steel' } : {}),
      ...(t.payload.finishKinds.includes('carcass') ? { carcass: 'white' } : {}),
    },
  });
  const stored = await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json();
  const scene = {
    ...stored.scene,
    items: [0, 0.6, 1.2].map((at, i) => module(base, `b${i}`, 'b0', at, false)).concat([0, 0.6].map((at, i) => module(wall, `w${i}`, 'w0', at, true))),
    kitchenRuns: [
      { id: 'b0', kind: 'BASE', wall: { wallId }, fixedEnd: 'START', inset: 0, worktop: { finish: 'oak' }, plinth: { height: 0.1, recess: 0.05, finish: 'anthracite-matt' } },
      { id: 'w0', kind: 'WALL', wall: { wallId }, fixedEnd: 'START', inset: 0, cornice: { height: 0.06, finish: 'white-matt' } },
    ],
  };
  const saved = await page.request.put(`/api/v1/designs/${designId}`, {
    headers: { ...headers, 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2' },
    data: { scene, baseVersion: stored.version },
  });
  expect(saved.status(), (await saved.text()).slice(0, 300)).toBe(200);
  const share = await page.request.post(`/api/v1/designs/${designId}/shares`, { headers, data: {} });
  const { token } = (await share.json()) as { token: string };
  const pub = (await (await page.request.get(`/api/v1/public/shares/${token}`)).json()) as { design: { cost: { runLines?: { runId: string }[] } } };
  expect(pub.design.cost.runLines?.map((l) => l.runId)).toEqual(['b0', 'w0']);

  await page.goto(`/share/${token}`);
  await waitForR3f(page);
  await expect
    .poll(async () => (await runPartsOf(page)).map((p) => p.name), { timeout: 20_000 })
    .toEqual(['run-part:b0:plinth', 'run-part:b0:worktop', 'run-part:w0:cornice']);
  // The cost rows come from the share's own cost (the server's run lines).
  await store(page, 's.getState().openSheet("cost")');
  const rows = page.getByTestId('cost-run-lines').locator('li');
  await expect(rows).toHaveText(['Tezgâh · Meşe laminat · 1,80 m', 'Baza · Mat antrasit · 1,80 m', 'Korniş · Mat beyaz · 1,20 m']);
});
