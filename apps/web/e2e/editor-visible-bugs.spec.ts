import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { type Material, type Mesh, type Object3D } from 'three';

test.beforeEach(keepModuleEntries);

async function runtime(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
    );
    const { useEditorStore } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
    );
    const root = _roots.get(document.querySelector('canvas'))?.store.getState();
    return { ready: !!root?.scene, loaded: !!useEditorStore.getState().scene };
  });
}

test.beforeEach(async ({ page }) => {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Visible bugs',
      email: `visible-${Date.now()}-${Math.random()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = await registration.json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Regression room', width: 8, depth: 6, ceilingHeight: 2.7 },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = await room.json();
  const design = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Regression design' },
  });
  const { id } = await design.json();
  // The module URLs looked up via resource timing sit past the default 250-entry buffer.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  await page.goto(`/editor/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect.poll(() => runtime(page)).toEqual({ ready: true, loaded: true });
});

for (const anchor of ['FLOOR', 'CEILING']) {
  test(`${anchor} grabbed point follows the cursor across an L room`, async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop', 'Mouse drag regression');
    const points = await page.evaluate(async (anchor) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
      );
      const { useEditorStore: store } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const state = store.getState();
      store.setState({
        room: {
          ...state.room,
          floorPolygon: [
            [0, 0],
            [8, 0],
            [8, 3],
            [3, 3],
            [3, 6],
            [0, 6],
          ],
        },
      });
      const product = {
        id: 'drag-fixture',
        name: 'Drag fixture',
        slug: 'drag-fixture',
        price: 0,
        currency: 'TRY',
        width: 0.5,
        depth: 0.5,
        height: 0.4,
        anchorType: anchor,
        fixtureType: 'NONE',
        thumbnailUrl: null,
        available: true,
        vendor: { id: 'v', slug: 'v', companyName: 'v' },
        variants: [],
        asset: null,
        assetVersions: [],
      };
      store.getState().addProducts([product]);
      const id = 'drag-item';
      store.setState({
        scene: {
          ...store.getState().scene,
          items: [
            {
              id,
              productId: product.id,
              variantId: null,
              assetVersion: 1,
              position: { x: 4, y: anchor === 'FLOOR' ? 0 : 2.3, z: 1.5 },
              rotationY: 0,
              anchor,
              origin: 'MANUAL',
            },
          ],
        },
      });
      store.getState().moveItem(id, { x: 4, y: anchor === 'FLOOR' ? 0 : 2.3, z: 1.5 });
      store.getState().select(null);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const root = _roots.get(document.querySelector('canvas')).store.getState();
      // Freeze a tilted camera for a deterministic, non-top-down projection.
      root.controls.enabled = false;
      root.camera.position.set(4, 10, 9);
      root.controls.target.set(4, 1, 2);
      root.controls.update();
      root.camera.lookAt(4, 1, 2);
      root.camera.updateMatrixWorld();
      const item = store.getState().scene.items.find((i: { id: string }) => i.id === id);
      const y = item.position.y + 0.4;
      const rect = root.gl.domElement.getBoundingClientRect();
      const project = (x: number, z: number) => {
        const p = root.camera.position.clone().set(x, y, z).project(root.camera);
        return {
          x: rect.left + ((p.x + 1) * rect.width) / 2,
          y: rect.top + ((1 - p.y) * rect.height) / 2,
        };
      };
      return { id, y, points: [4.1, 4.5, 5, 5.5, 6].map((x) => project(x, 1.55)) };
    }, anchor);
    await page.waitForTimeout(500);
    await page.mouse.move(points.points[0]!.x, points.points[0]!.y);
    await page.mouse.down();
    for (const point of points.points.slice(1)) {
      await page.mouse.move(point.x, point.y, { steps: 5 });
      await expect
        .poll(() =>
          page.evaluate(
            async ({ id, y, point }) => {
              const resources = performance.getEntriesByType('resource').map((e) => e.name);
              const { _roots } = await import(
                /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
              );
              const root = _roots.get(document.querySelector('canvas')).store.getState();
              const mesh = root.scene.getObjectByName(`placed-item-${id}`);
              const p = mesh.position
                .clone()
                .set(mesh.position.x + 0.1, y, mesh.position.z + 0.05)
                .project(root.camera);
              const r = root.gl.domElement.getBoundingClientRect();
              return Math.hypot(
                r.left + ((p.x + 1) * r.width) / 2 - point.x,
                r.top + ((1 - p.y) * r.height) / 2 - point.y,
              );
            },
            { id: points.id, y: points.y, point },
          ),
        )
        .toBeLessThan(4);
    }
    await page.mouse.up();
  });
}

test('61-G: the ceiling rim fades with its wall like the floor slab and is opaque at rest, bay included, in orbit and dollhouse', async ({
  page,
}) => {
  test.setTimeout(120_000);
  // A bay on the east wall: two reflex corners and an extra pair of convex ones. A dropped-ceiling
  // area and a whole-room ceiling frame too, so every ceiling surface is checked, not only the plane.
  const bay = [[0, 0], [8, 0], [8, 2], [9, 2], [9, 4], [8, 4], [8, 6], [0, 6]];
  await page.evaluate(async (bay) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
    );
    useEditorStore.setState({
      room: {
        ...useEditorStore.getState().room,
        floorPolygon: bay,
        ceilingAreas: [{ id: 'drop-57c', x: 3, z: 2.5, width: 1.5, depth: 1, elevation: 0.2 }],
        ceilingFrame: { width: 0.3, elevation: 0.25 },
      },
    });
  }, bay);
  const look = (mode: string, pos: number[], target: number[]) =>
    page.evaluate(
      async ({ mode, pos, target }) => {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const { _roots } = await import(
          /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
        );
        const { useEditorStore } = await import(
          /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
        );
        if (useEditorStore.getState().cameraMode !== mode) useEditorStore.getState().setCameraMode(mode);
        const root = _roots.get(document.querySelector('canvas')).store.getState();
        const controls = root.controls;
        if (controls) {
          controls.enabled = false;
          controls.minPolarAngle = 0;
          controls.maxPolarAngle = Math.PI;
          controls.target.set(target[0], target[1], target[2]);
        }
        root.camera.position.set(pos[0], pos[1], pos[2]);
        controls?.update();
        root.camera.lookAt(target[0], target[1], target[2]);
        root.camera.updateMatrixWorld();
      },
      { mode, pos, target },
    );
  const inspect = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
      );
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const { shellFade } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/three/shellFade.ts'))!
      );
      const root = _roots.get(document.querySelector('canvas')).store.getState();
      const h = useEditorStore.getState().room.ceilingHeight;
      const shown = (o: Object3D) => {
        for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
        return true;
      };
      const fade = shellFade.walls as number[];
      let roofs = 0,
        roofsShown = 0,
        // 61-G: a rim piece shown while one of its walls is faded out, or hidden while its walls stand.
        wrongRoofs = 0,
        // A shown rim piece that is not fully opaque (an opaque material) at rest.
        halfRoofs = 0;
      // 57-C: the ceiling plane, the dropped-ceiling area and the ceiling frame, by mesh name; 61-G: the slab's
      // inner edge, which goes with the plane.
      const ceiling = { plane: [0, 0], dropped: [0, 0], frame: [0, 0], edge: [0, 0] };
      const casters: number[] = [];
      root.scene.traverse((node: Mesh) => {
        if (!node.isMesh) return;
        const material = node.material as Material;
        if (node.name.startsWith('shell-roof')) {
          roofs++;
          const walls = node.userData.rimWalls as number[];
          const standing = walls.every((w) => (fade[w] ?? 1) >= 0.999);
          const gone = walls.some((w) => (fade[w] ?? 1) < 0.02);
          const on = shown(node);
          if (on) roofsShown++;
          if ((standing && !on) || (gone && on)) wrongRoofs++;
          if (on && standing && (material.transparent || material.opacity < 1)) halfRoofs++;
        } else if (node.name === 'shell-shadow-caster') {
          casters.push(material.shadowSide!);
        } else if (node.name.startsWith('shell-ceiling')) {
          const kind = node.name.startsWith('shell-ceiling-dropped-')
            ? ceiling.dropped
            : node.name.startsWith('shell-ceiling-frame-')
              ? ceiling.frame
              : node.name === 'shell-ceiling-edge'
                ? ceiling.edge
                : ceiling.plane;
          kind[0]++;
          if (shown(node) && material.opacity > 0.02) kind[1]++;
        }
      });
      return {
        mode: useEditorStore.getState().cameraMode as string,
        camAboveH: root.camera.position.y > h,
        roofs,
        roofsShown,
        wrongRoofs,
        halfRoofs,
        ceiling,
        ceilingShown: ceiling.plane[1] + ceiling.dropped[1] + ceiling.frame[1] + ceiling.edge[1],
        fadedWalls: fade.filter((a) => a < 0.02).length,
        casters,
      };
    });
  // 8 walls → 8 bands × (top + edge); 6 convex corners → 6 × (top + two edges). 61-G: every piece sits in its wall's
  // (or corner block's) fade group and goes with it; at rest it is opaque, dollhouse (walls at 0.85) included.
  const rimMeshes = 8 * 2 + 6 * 3;
  const views: [number[], number[]][] = [
    [[12, 2.78, 7.5], [8.5, 2.7, 3]], // just above h, from beyond the bay (its walls fade)
    [[13, 6, 9], [8.5, 1.2, 3]], // high, over the bay
    [[-4, 4, 3], [4, 1, 3]], // from the west: the west wall fades
  ];
  for (const mode of ['ORBIT', 'DOLLHOUSE']) {
    for (const [pos, target] of views) {
      await look(mode, pos, target);
      await page.waitForTimeout(mode === 'DOLLHOUSE' && pos === views[0]![0] ? 2500 : 900);
      await look(mode, pos, target);
      await expect
        .poll(inspect, { timeout: 10_000 })
        .toMatchObject({ mode, camAboveH: true, roofs: rimMeshes, wrongRoofs: 0, halfRoofs: 0, ceilingShown: 0 });
      const settled = await inspect();
      expect(settled.fadedWalls).toBeGreaterThan(0);
      // The faded walls take their rim with them; the standing ones keep theirs.
      expect(settled.roofsShown).toBeGreaterThan(0);
      expect(settled.roofsShown).toBeLessThan(rimMeshes);
    }
  }
  const { casters, ceiling } = await inspect();
  // One plane; the dropped area and the frame each add a top and a riser (at least).
  expect(ceiling.plane[0]).toBe(1);
  expect(ceiling.dropped[0]).toBeGreaterThanOrEqual(2);
  expect(ceiling.frame[0]).toBeGreaterThanOrEqual(2);
  expect(ceiling.edge[0]).toBe(1);
  // S1-03a: the shell's sun-shadow stand-ins are retired (the display rig's key is shadowed by products only).
  expect(casters).toEqual([]);

  // The step: the ceiling plane at h is shown from just below h and gone at h + 0.05, right away
  // (no hysteresis on the way up, no fade-out).
  // Back to orbit: let its camera transition settle, then place the camera just below h.
  await look('ORBIT', [12, 2.6, 7.5], [8.5, 2.6, 3]);
  await page.waitForTimeout(2500);
  await look('ORBIT', [12, 2.6, 7.5], [8.5, 2.6, 3]);
  const allShown = async () => {
    const { ceiling } = await inspect();
    return [ceiling.plane, ceiling.dropped, ceiling.frame, ceiling.edge].every(([n, on]) => n > 0 && on === n);
  };
  await expect.poll(allShown, { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(1500);
  await look('ORBIT', [12, 2.75, 7.5], [8.5, 2.7, 3]);
  await page.waitForTimeout(100);
  expect(await inspect()).toMatchObject({ camAboveH: true, ceilingShown: 0, wrongRoofs: 0, halfRoofs: 0 });

  // From inside (walkthrough) every ceiling surface is back: plane, dropped area and frame.
  await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
    );
    useEditorStore.getState().enterWalkthrough();
  });
  await expect
    .poll(async () => {
      const { mode, camAboveH } = await inspect();
      return { mode, camAboveH, all: await allShown() };
    }, { timeout: 10_000 })
    .toEqual({ mode: 'WALKTHROUGH', camAboveH: false, all: true });
});

/*
 * S1-03a (docs/tasks/S1-03-display-lighting.md, owner decision 2026-12-08, overriding task 57-A): the task 57 light probes that stood
 * here were retired with the behaviour they pinned: a sealed room kept dark (floor < 35/255 by day), the overhead sun blocked by the
 * shell's shadow stand-ins, daylight entering only through windows / glazed doors as window-fill area lights in buckets, and the
 * fitted-product sun casters. The live view is now lit by the display rig whether or not the room has openings; its acceptance is
 * `display-lighting.spec.ts` (own config, mocked API). The window-fill facts still feed the render's daylight and are unit-tested
 * there (`windowFillFacts.slide.test.ts`, `renderWebFacts.test.ts`).
 */
