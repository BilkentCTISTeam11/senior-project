import { expect, test, type CDPSession, type Page } from '@playwright/test';

/**
 * Task 64: columns and interior walls (`room.structures`) stop a dragged floor item. It stops flush at the structure,
 * slides along it, reaches the other side only when the pointer's own target there is fully free, and is never stored
 * overlapping a structure. Real pointer events (mouse on desktop, CDP touch on the phone project); the store is only
 * read, never written, during the drags.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/64-evidence/${name}`;

/** Room 5 x 4 m: x 0..5, z 0..4. A free-standing 2 m wall at z = 2 (x 1.5..3.5) and a 0.4 m column at (4.3, 3.1). */
const WALL = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2.0, width: 2, depth: 0.1, rotationY: 0 };
const COLUMN = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 4.3, z: 3.1, width: 0.4, depth: 0.4, rotationY: 0 };
const WALL_RECT = { minX: 1.5, maxX: 3.5, minZ: 1.95, maxZ: 2.05 };
const COLUMN_RECT = { minX: 4.1, maxX: 4.5, minZ: 2.9, maxZ: 3.3 };
const TOL = 0.001; // 1 mm penetration tolerance; the engine keeps 0.5 mm clearance

type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };
type Sample = { x: number; z: number; r: number; collisions: number };

/** Runs `fn` with the editor store and the r3f root (the existing specs' `inPage` pattern). */
async function inPage<T, A = undefined>(page: Page, fn: string, arg?: A): Promise<T> {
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

/** Oriented rectangle (centre, size, yaw as in the engine: local x -> (cos, -sin)) against an axis-aligned one. */
function penetration(c: { x: number; z: number; w: number; d: number; r: number }, rect: Rect): number {
  const cos = Math.cos(c.r);
  const sin = Math.sin(c.r);
  const hw = c.w / 2;
  const hd = c.d / 2;
  const corners = ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as const).map(
    ([lx, lz]) => [c.x + lx * cos + lz * sin, c.z - lx * sin + lz * cos] as const,
  );
  const rc = [[rect.minX, rect.minZ], [rect.maxX, rect.minZ], [rect.maxX, rect.maxZ], [rect.minX, rect.maxZ]] as const;
  const axes: [number, number][] = [[1, 0], [0, 1], [cos, -sin], [sin, cos]];
  let min = Infinity;
  for (const [ax, az] of axes) {
    const a = corners.map(([x, z]) => x * ax + z * az);
    const b = rc.map(([x, z]) => x * ax + z * az);
    const overlap = Math.min(Math.max(...a), Math.max(...b)) - Math.max(Math.min(...a), Math.min(...b));
    min = Math.min(min, overlap);
  }
  return min; // > 0: the interiors overlap by that much along the best separating axis
}

async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Drag Stop', email: `drag-stop-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Drag stop room', ceilingHeight: 2.7, width: 5, depth: 4 },
  });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const patched = await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: { structures: [WALL, COLUMN] } });
  expect(patched.ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Drag stop design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  const chair = await page.request.get('/api/v1/products/ince-ahsap-sandalye');
  expect(chair.ok()).toBeTruthy();
  const product = (await chair.json()) as {
    id: string; width: number; depth: number; asset?: { boundsWidth?: number | null; boundsDepth?: number | null } | null;
  };
  // The footprint the engine uses (geometricSize): measured GLB bounds first, listing size as the fallback.
  const dims = {
    w: product.asset?.boundsWidth && product.asset.boundsWidth > 0 ? product.asset.boundsWidth : product.width,
    d: product.asset?.boundsDepth && product.asset.boundsDepth > 0 ? product.asset.boundsDepth : product.depth,
  };
  const save = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: [
          {
            id: 'chair', productId: product.id, variantId: null, assetVersion: 1,
            position: { x: 2.5, y: 0, z: 1.0 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
          },
        ],
      },
    },
  });
  expect(save.ok()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(() => inPage<boolean>(page, 'return Boolean(root?.scene && store.getState().scene?.items.length);'), { timeout: 30_000 })
    .toBe(true);
  return { designId, roomId, headers, dims };
}

/** The 3D top view, then wait until the camera has stopped moving so projected points stay valid. */
async function topView(page: Page) {
  await inPage(page, `store.getState().setCameraMode('TOP_3D');`);
  let previous = '';
  let stable = 0;
  await expect
    .poll(
      async () => {
        const now = await inPage<string>(page, 'return root.camera.position.toArray().map((n) => n.toFixed(4)).join(",");');
        stable = now === previous ? stable + 1 : 0;
        previous = now;
        return stable;
      },
      { intervals: [200], timeout: 20_000, message: 'camera settles in the top view' },
    )
    .toBeGreaterThanOrEqual(4);
}

/** A floor point at `y` metres, projected through the live camera to page pixels. */
const screenOf = (page: Page, x: number, y: number, z: number) =>
  inPage<{ x: number; y: number }>(
    page,
    `const r = root.gl.domElement.getBoundingClientRect();
     root.camera.updateMatrixWorld();
     const p = root.camera.position.clone().set(arg.x, arg.y, arg.z).project(root.camera);
     return { x: r.left + ((p.x + 1) * r.width) / 2, y: r.top + ((1 - p.y) * r.height) / 2 };`,
    { x, y, z },
  );

/** One pointer: the mouse on desktop, a single CDP touch on the phone project. */
function makePointer(page: Page, touch: boolean) {
  let cdp: CDPSession | null = null;
  const point = (p: { x: number; y: number }) => [{ x: p.x, y: p.y, id: 1 }];
  return {
    async down(p: { x: number; y: number }) {
      if (!touch) {
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        return;
      }
      cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(p) });
    },
    async move(p: { x: number; y: number }) {
      if (!touch) await page.mouse.move(p.x, p.y);
      else await cdp!.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(p) });
    },
    async up() {
      if (!touch) {
        await page.mouse.up();
        return;
      }
      await cdp!.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp!.detach();
      cdp = null;
    },
  };
}

const chairState = (page: Page) =>
  inPage<{ x: number; z: number; r: number; collisions: number; codes: string[] }>(
    page,
    `const s = store.getState();
     const it = s.scene.items.find((i) => i.id === 'chair');
     const codes = s.validation.issues.map((i) => i.code);
     return { x: it.position.x, z: it.position.z, r: it.rotationY,
       collisions: codes.filter((c) => c === 'STRUCTURE_COLLISION').length, codes };`,
  );

/** Records every store change of the chair (position, yaw, STRUCTURE_COLLISION count) so no intermediate state is missed. */
const startRecording = (page: Page) =>
  inPage(
    page,
    `window.__dragLog = [];
     window.__dragUnsub?.();
     window.__dragUnsub = store.subscribe((s) => {
       const it = s.scene?.items.find((i) => i.id === 'chair');
       if (!it) return;
       const last = window.__dragLog[window.__dragLog.length - 1];
       const collisions = s.validation.issues.filter((i) => i.code === 'STRUCTURE_COLLISION').length;
       if (last && last.x === it.position.x && last.z === it.position.z && last.collisions === collisions) return;
       window.__dragLog.push({ x: it.position.x, z: it.position.z, r: it.rotationY, collisions });
     });`,
  );
const readLog = (page: Page) => inPage<Sample[]>(page, 'return window.__dragLog;');

test('columns and interior walls stop a dragged chair, which slides along them and crosses only into free space', async ({ page }, info) => {
  test.setTimeout(180_000);
  const project = info.project.name;
  const touch = project === 'mobile';
  const { designId, headers, dims } = await setup(page);
  await topView(page);
  // Keep a chair-sized margin: the item's footprint (axis-aligned, yaw 0 from the seeded scene) and its half depth.
  const hd = dims.d / 2;
  const hw = dims.w / 2;
  const flushNorthZ = WALL_RECT.minZ - hd; // chair centre z when flush against the wall's north face
  console.log(`[${project}] chair footprint ${dims.w.toFixed(3)} x ${dims.d.toFixed(3)} m; flush z = ${flushNorthZ.toFixed(3)}`);

  const pointer = makePointer(page, touch);
  const GRAB_Y = 0.4;
  /** Pointer positions for chair-centre targets, in sub-steps of at most 8 cm, sampling the store after each. */
  const dragThrough = async (from: { x: number; z: number }, waypoints: { x: number; z: number }[]) => {
    let last = from;
    const samples: { target: { x: number; z: number }; state: Awaited<ReturnType<typeof chairState>> }[] = [];
    for (const wp of waypoints) {
      const n = Math.max(1, Math.ceil(Math.hypot(wp.x - last.x, wp.z - last.z) / 0.08));
      for (let i = 1; i <= n; i++) {
        const t = { x: last.x + ((wp.x - last.x) * i) / n, z: last.z + ((wp.z - last.z) * i) / n };
        await pointer.move(await screenOf(page, t.x, GRAB_Y, t.z));
        await inPage(page, 'return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));');
        samples.push({ target: t, state: await chairState(page) });
      }
      last = wp;
    }
    return samples;
  };
  const noOverlap = (samples: Sample[], rects: Rect[]) => {
    for (const s of samples)
      for (const rect of rects)
        expect(penetration({ x: s.x, z: s.z, w: dims.w, d: dims.d, r: s.r }, rect), `chair (${s.x.toFixed(3)}, ${s.z.toFixed(3)}) vs structure`).toBeLessThanOrEqual(TOL);
  };

  const start = await chairState(page);
  expect(start).toMatchObject({ x: 2.5, z: 1, collisions: 0 });
  // Task 65: on touch a finger on an unselected item orbits the camera; a tap selects it first, then it drags.
  if (touch) {
    await pointer.down(await screenOf(page, start.x, GRAB_Y, start.z));
    await pointer.up();
    await expect.poll(() => inPage<string | null>(page, 'return store.getState().selectedId;')).toBe('chair');
  }
  await startRecording(page);

  // 2. Toward and slightly past the wall (the chair's far edge would be inside the wall until z > 2.30).
  await pointer.down(await screenOf(page, start.x, GRAB_Y, start.z));
  const toWall = await dragThrough(start, [
    { x: 2.5, z: 1.4 }, { x: 2.5, z: 1.7 }, { x: 2.5, z: 1.9 }, { x: 2.5, z: 2.0 }, { x: 2.5, z: 2.1 }, { x: 2.5, z: 2.15 },
  ]);
  await expect.poll(async () => (await chairState(page)).z, { message: 'chair moved at all' }).toBeGreaterThan(1.3);
  for (const s of toWall) {
    expect(s.state.collisions, `STRUCTURE_COLLISION at target z=${s.target.z.toFixed(2)}`).toBe(0);
    expect(s.state.z, 'still on the starting side').toBeLessThan(WALL_RECT.minZ);
  }
  const stopped = await chairState(page);
  console.log(`[${project}] stop: chair at (${stopped.x.toFixed(3)}, ${stopped.z.toFixed(3)}), flush target z ${flushNorthZ.toFixed(3)}, issues ${JSON.stringify(stopped.codes)}`);
  expect(stopped.codes, 'no issue at all while stopped').toEqual([]);
  expect(stopped.z).toBeGreaterThan(flushNorthZ - 0.03); // it did come up flush, not stop far away
  expect(stopped.z).toBeLessThanOrEqual(flushNorthZ + TOL);
  noOverlap(await readLog(page), [WALL_RECT, COLUMN_RECT]);
  await page.screenshot({ path: evidence(`stop-${project}.png`) });

  // 3. Pointer still down: move along the wall; the chair slides and stays flush.
  const slide = await dragThrough({ x: 2.5, z: 2.15 }, [{ x: 2.9, z: 2.15 }, { x: 3.2, z: 2.15 }]);
  const slid = await chairState(page);
  console.log(`[${project}] slide: chair at (${slid.x.toFixed(3)}, ${slid.z.toFixed(3)})`);
  expect(slid.x - stopped.x, 'along-wall coordinate changed').toBeGreaterThan(0.3);
  for (const s of slide) {
    expect(s.state.collisions).toBe(0);
    expect(Math.abs(s.state.z - flushNorthZ), 'distance to the wall stays flush').toBeLessThan(0.01);
  }
  noOverlap(await readLog(page), [WALL_RECT, COLUMN_RECT]);
  await pointer.up();
  await expect.poll(async () => (await chairState(page)).collisions).toBe(0);

  // 4. A second drag to a point well past the wall where the chair fits: it ends on the other side.
  const here = await chairState(page);
  await pointer.down(await screenOf(page, here.x, GRAB_Y, here.z));
  await dragThrough(here, [{ x: 2.9, z: 1.9 }, { x: 2.7, z: 2.4 }, { x: 2.5, z: 3.1 }]);
  await pointer.up();
  const far = await chairState(page);
  console.log(`[${project}] far side: chair at (${far.x.toFixed(3)}, ${far.z.toFixed(3)}), codes ${JSON.stringify(far.codes)}`);
  expect(far.z, 'on the other side of the wall').toBeGreaterThan(WALL_RECT.maxZ + hd - TOL);
  expect(far.collisions).toBe(0);
  noOverlap(await readLog(page), [WALL_RECT, COLUMN_RECT]); // the whole crossing, including every intermediate state
  await page.screenshot({ path: evidence(`far-side-${project}.png`) });

  // 5. Into the column from the west: it stops beside it. (Pointer targets stop at x = 4.5, so the 0.48 m gap between
  //    the column's east face and the room wall never lets the chair's own target be free on that side.)
  await startRecording(page);
  const aimZ = far.z;
  await pointer.down(await screenOf(page, far.x, GRAB_Y, aimZ));
  const toColumn = await dragThrough({ x: far.x, z: aimZ }, [{ x: 3.4, z: aimZ }, { x: 3.9, z: aimZ }, { x: 4.3, z: aimZ }, { x: 4.5, z: aimZ }]);
  await pointer.up();
  const beside = await chairState(page);
  console.log(`[${project}] column: chair at (${beside.x.toFixed(3)}, ${beside.z.toFixed(3)}), west face of column ${(COLUMN_RECT.minX - hw).toFixed(3)}`);
  for (const s of toColumn) expect(s.state.collisions).toBe(0);
  expect(beside.x).toBeLessThanOrEqual(COLUMN_RECT.minX - hw + TOL);
  expect(beside.x).toBeGreaterThan(COLUMN_RECT.minX - hw - 0.05);
  expect(beside.collisions).toBe(0);
  noOverlap(await readLog(page), [WALL_RECT, COLUMN_RECT]);
  await page.screenshot({ path: evidence(`column-${project}.png`) });

  // 6. Save: it succeeds and the stored position is the one on screen.
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(page.getByText(/Kaydedilemedi/)).toHaveCount(0);
  await expect
    .poll(async () => {
      const res = await page.request.get(`/api/v1/designs/${designId}`, { headers });
      const body = (await res.json()) as { scene: { items: { id: string; position: { x: number; z: number } }[] } };
      const saved = body.scene.items.find((i) => i.id === 'chair')!;
      return Math.hypot(saved.position.x - beside.x, saved.position.z - beside.z);
    }, { timeout: 15_000 })
    .toBeLessThan(0.002);
  await expect(page.getByText(/Kaydedilemedi/)).toHaveCount(0);
});
