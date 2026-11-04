import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { type Camera, type Material, type Mesh, type Object3D, type Vector3 } from 'three';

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
  expect(casters.length).toBeGreaterThan(10);
  expect(casters.every((side) => side === 2)).toBe(true);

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

function floorLightProbe(page: Page) {
  const configure = async (
    intensity: number,
    block: boolean,
    elevation = 90,
    world = [4, 0.01, 3],
  ) =>
    page.evaluate(
      async ({ intensity, block, elevation, world }) => {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const { _roots } = await import(
          /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
        );
        const { useEditorStore } = await import(
          /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
        );
        useEditorStore.getState().setExteriorLight({ azimuth: 0, elevation, intensity });
        const root = _roots.get(document.querySelector('canvas')).store.getState();
        root.controls.target.set(4, 0, 3);
        root.camera.position.set(4, 10, 3.01);
        root.controls.update();
        root.camera.updateMatrixWorld();
        root.scene.traverse((node: Mesh) => {
          if (node.name === 'shell-shadow-caster') node.castShadow = block;
        });
        // The probe changes shadow casters behind the store's back: tell the static shadow maps (the sun's map is drawn
        // on demand since CV3-02b review 3a).
        const lampShadows = resources.find((n) => n.includes('/src/editor/three/lampShadows.ts'));
        if (lampShadows) (await import(/* @vite-ignore */ lampShadows)).requestLampShadowRefresh();
        const point = root.camera.position
          .clone()
          .set(world[0], world[1], world[2])
          .project(root.camera);
        return { x: (point.x + 1) / 2, y: (1 - point.y) / 2 };
      },
      { intensity, block, elevation, world },
    );
  const sample = async (point: { x: number; y: number }) => {
    // Screenshot capture forces a completed WebGL frame; average a small floor patch.
    const buffer = await page.locator('canvas').first().screenshot();
    return page.evaluate(
      async ({ data, point }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(
          Math.round(point.x * img.width) - 3,
          Math.round(point.y * img.height) - 3,
          7,
          7,
        ).data;
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 4)
          sum += (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3;
        return sum / 49;
      },
      { data: buffer.toString('base64'), point },
    );
  };
  return { configure, sample };
}

test('an overhead sun cannot illuminate a sealed room through its camera-hidden roof', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { configure, sample } = floorLightProbe(page);
  const point = await configure(0, true);
  await page.waitForTimeout(1000);
  const ambient = await sample(point);
  await configure(3, true);
  await page.waitForTimeout(500);
  const sealed = await sample(point);
  expect(Math.abs(sealed - ambient)).toBeLessThan(6);
  // Positive control: the same light really reaches this floor if its blockers are removed.
  await configure(3, false);
  await page.waitForTimeout(500);
  const exposed = await sample(point);
  expect(exposed - sealed).toBeGreaterThan(20);
  console.log({ ambient, sealed, exposed });
});

/**
 * Task 57: a probe that keeps the live store and R3F root at hand, sets day or night, and averages
 * 5×5 pixel patches around world points (lamps are off: the regression room has none). Readings wait
 * for the picture to settle (two consecutive samples agree) instead of sleeping a fixed time.
 */
interface EditorState57 {
  room: Record<string, unknown> & { openings: Record<string, unknown>[] };
  setExteriorLight: (light: Record<string, unknown>, options: { transient: boolean }) => void;
  enterWalkthrough: () => void;
  exitWalkthrough: () => void;
  setCameraMode: (mode: string) => void;
  requestCamera: (request: string) => void;
  addProducts: (products: unknown[]) => void;
  setOpeningProduct: (openingId: string, finish: { productId: string }) => void;
  toggleDoorOpen: (openingId: string) => void;
  openDoors: Record<string, true>;
}
/** What `roomLightProbe` keeps on `window` for later `page.evaluate` calls. */
interface Window57 {
  __store57: { getState: () => EditorState57; setState: (state: Partial<EditorState57>) => void };
  __root57: () => {
    camera: Camera;
    controls: { target: Vector3; update: () => void };
    scene: Object3D;
    gl: { info: { programs?: unknown[] } };
  };
}

function roomLightProbe(page: Page) {
  const ready = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
      );
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const w = window as unknown as Window57;
      w.__store57 = useEditorStore;
      w.__root57 = () => _roots.get(document.querySelector('canvas'))?.store.getState();
      // The walkthrough's one-time how-to panel would sit over the floor and lift the reading.
      localStorage.setItem('keyif.editor.walkthroughHintSeen', 'true');
    });
  const mode = (m: 'SUN' | 'MOON', extra: Record<string, number> = {}) =>
    page.evaluate(
      ({ m, extra }) =>
        (window as unknown as Window57).__store57
          .getState()
          .setExteriorLight(
            m === 'SUN'
              ? { mode: 'SUN', intensity: 1, colorTemp: null, ...extra }
              : { mode: 'MOON', intensity: 0.1, colorTemp: 6500, ...extra },
            { transient: false },
          ),
      { m, extra },
    );
  const orbitAbove = () =>
    page.evaluate(() => {
      const root = (window as unknown as Window57).__root57();
      root.controls.target.set(4, 0, 3);
      root.camera.position.set(4, 10, 3.01);
      root.controls.update();
      root.camera.updateMatrixWorld();
    });
  const orbitDefault = () =>
    page.evaluate(() => {
      const s = (window as unknown as Window57).__store57.getState();
      s.exitWalkthrough();
      s.setCameraMode('ORBIT');
      s.requestCamera('reset');
    });
  /** Enters the walkthrough and holds the camera at the probe pose until it stays there. */
  const walk = async () => {
    await page.evaluate(() => (window as unknown as Window57).__store57.getState().enterWalkthrough());
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const cam = (window as unknown as Window57).__root57().camera;
            const held =
              Math.abs(cam.position.x - 4) < 1e-3 &&
              Math.abs(cam.position.z - 5.3) < 1e-3 &&
              Math.abs(cam.rotation.x + 0.6) < 1e-3 &&
              Math.abs(cam.rotation.y) < 1e-3;
            cam.position.x = 4;
            cam.position.z = 5.3;
            cam.rotation.order = 'YXZ';
            cam.rotation.set(-0.6, 0, 0);
            return held;
          }),
        { timeout: 15_000, intervals: [300] },
      )
      .toBe(true);
  };
  const sample = async (world: [number, number, number][]) => {
    const points = await page.evaluate((world) => {
      const root = (window as unknown as Window57).__root57();
      root.camera.updateMatrixWorld();
      return world
        .map(([x, y, z]) => root.camera.position.clone().set(x, y, z).project(root.camera))
        .filter((p: Vector3) => p.z > -1 && p.z < 1 && Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.95)
        .map((p: Vector3) => ({ x: (p.x + 1) / 2, y: (1 - p.y) / 2 }));
    }, world);
    expect(points.length).toBeGreaterThan(0);
    const buffer = await page.locator('canvas').first().screenshot();
    return page.evaluate(
      async ({ data, points }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        let total = 0;
        for (const p of points) {
          const px = ctx.getImageData(Math.round(p.x * img.width) - 2, Math.round(p.y * img.height) - 2, 5, 5).data;
          let sum = 0;
          for (let i = 0; i < px.length; i += 4)
            sum += 0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!;
          total += sum / 25;
        }
        return total / points.length;
      },
      { data: buffer.toString('base64'), points },
    );
  };
  /** A reading once two consecutive samples agree within half a level (shader compiles, transitions). */
  const settled = async (world: [number, number, number][]) => {
    let previous = Number.NaN;
    let value = Number.NaN;
    await expect
      .poll(
        async () => {
          value = await sample(world);
          const agrees = Math.abs(value - previous) <= 0.5;
          previous = value;
          return agrees;
        },
        { timeout: 30_000, intervals: [400] },
      )
      .toBe(true);
    return value;
  };
  /** The window-fill area lights: opening id and intensity per mounted slot. */
  const fills = () =>
    page.evaluate(() => {
      const out: { openingId: string | null; intensity: number }[] = [];
      (window as unknown as Window57).__root57().scene.traverse((o: Object3D) => {
        if ((o as unknown as { isRectAreaLight?: boolean }).isRectAreaLight)
          out.push({
            openingId: (o.userData.openingId as string | null) ?? null,
            intensity: (o as unknown as { intensity: number }).intensity,
          });
      });
      return out;
    });
  /** Fitted-product sun casters: opening id, whether it is a shut leaf, and its vertex count. */
  const fittedCasters = () =>
    page.evaluate(() => {
      const out: { openingId: string; leaf: boolean; vertices: number }[] = [];
      (window as unknown as Window57).__root57().scene.traverse((o: Object3D) => {
        if (o.name !== 'shell-shadow-caster' || !o.userData.fittedOpening) return;
        out.push({
          openingId: o.userData.fittedOpening as string,
          leaf: Boolean(o.userData.leaf),
          vertices: (o as Mesh).geometry.getAttribute('position').count,
        });
      });
      return out;
    });
  return { ready, mode, orbitAbove, orbitDefault, walk, sample, settled, fills, fittedCasters };
}

const floorGrid = (x0: number, x1: number, z0: number, z1: number, step: number) => {
  const out: [number, number, number][] = [];
  for (let x = x0; x <= x1 + 1e-6; x += step)
    for (let z = z0; z <= z1 + 1e-6; z += step) out.push([x, 0.01, z]);
  return out;
};

test('task 57: a sealed room stays dark by day and night, from inside and in orbit', async ({ page }) => {
  test.setTimeout(120_000);
  const probe = roomLightProbe(page);
  await probe.ready();
  // Points away from the walls.
  const floor = floorGrid(1, 7, 1, 4, 1);
  const readings: Record<string, number> = {};
  // 61-G: the slab rim fades with its wall again, so nothing over the faded near walls covers these floor points on
  // screen (57-C hid a non-fading rim group here). The sun stays sealed by the shadow stand-ins, which never fade.
  for (const view of ['orbit', 'walk'] as const) {
    if (view === 'orbit') await probe.orbitDefault();
    else await probe.walk();
    for (const m of ['SUN', 'MOON'] as const) {
      await probe.mode(m);
      readings[`${view}/${m}`] = await probe.settled(floor);
    }
  }
  console.log(readings);
  expect(readings['orbit/SUN']).toBeLessThan(35);
  expect(readings['walk/SUN']).toBeLessThan(35);
  expect(readings['orbit/MOON']).toBeLessThan(15);
  expect(readings['walk/MOON']).toBeLessThan(15);
  // Dark, not black: the base light still shows the room.
  expect(readings['orbit/MOON']).toBeGreaterThan(2);
  // A sealed room mounts no window-fill area light at all.
  expect(await probe.fills()).toEqual([]);
});

type Opening57 = { id: string; wallIndex: number; type: string; offset: number; width: number; height: number; sillHeight: number; swing: string };

async function setOpenings(page: Page, openings: Opening57[]) {
  await page.evaluate((openings) => {
    const store = (window as unknown as Window57).__store57;
    store.setState({ room: { ...store.getState().room, openings } });
  }, openings);
}

/** Window on wall 0 (z = 0), sun due −z at 45°: its patch lands on z ≈ 0.8…0.8 + height. */
const testWindow = (width: number, height: number, id = 'window-test', offset = 3): Opening57 => ({
  id,
  wallIndex: 0,
  type: 'WINDOW',
  offset,
  width,
  height,
  sillHeight: 0.8,
  swing: 'NONE',
});

test('task 57: sunlight lands on the floor behind a window, clearly brighter than beside it', async ({ page }) => {
  test.setTimeout(90_000);
  const probe = roomLightProbe(page);
  await probe.ready();
  await setOpenings(page, [testWindow(2, 1.4)]);
  await probe.mode('SUN', { azimuth: 0, elevation: 45 });
  await probe.orbitAbove();
  const windowPatch = await probe.settled(floorGrid(3.3, 4.7, 1.1, 1.9, 0.3));
  const wallPatch = await probe.settled(floorGrid(5.6, 6.8, 1.1, 1.9, 0.3));
  console.log({ windowPatch, wallPatch });
  expect(windowPatch - wallPatch).toBeGreaterThanOrEqual(40);
});

test('task 57: window fills mount in buckets; a second window in the same bucket compiles no new shader', async ({ page }) => {
  test.setTimeout(90_000);
  const probe = roomLightProbe(page);
  await probe.ready();
  await probe.mode('SUN', { azimuth: 0, elevation: 45 });
  await probe.orbitAbove();
  await setOpenings(page, [testWindow(1.2, 1.2)]);
  await expect.poll(probe.fills).toHaveLength(2);
  const one = await probe.fills();
  expect(one.filter((f) => f.intensity > 0)).toEqual([{ openingId: 'window-test', intensity: expect.any(Number) }]);
  expect(one.filter((f) => f.intensity === 0)).toHaveLength(1);
  await probe.settled(floorGrid(3.3, 4.1, 1.1, 1.7, 0.4));
  const programs = await page.evaluate(() => (window as unknown as Window57).__root57().gl.info.programs?.length ?? -1);
  expect(programs).toBeGreaterThan(0);
  await setOpenings(page, [testWindow(1.2, 1.2), testWindow(1.2, 1.2, 'window-two', 5.6)]);
  await expect.poll(async () => (await probe.fills()).filter((f) => f.intensity > 0).length).toBe(2);
  expect(await probe.fills()).toHaveLength(2);
  await probe.settled(floorGrid(5.9, 6.5, 1.1, 1.7, 0.3));
  expect(await page.evaluate(() => (window as unknown as Window57).__root57().gl.info.programs?.length ?? -1)).toBe(programs);
});

type SeedProduct = {
  id: string;
  name: string;
  width: number;
  height: number;
  opening?: { openingType: string };
  asset?: { glbUrl: string };
};

/** Seed opening products with a model, of one category. */
async function seedOpeningProducts(page: Page, category: string, type: string): Promise<SeedProduct[]> {
  const products = await (await page.request.get(`/api/v1/products?category=${category}&has3d=true&pageSize=20`)).json();
  const ids = (products.items as { id: string }[]).map((p) => p.id);
  if (!ids.length) return [];
  const batch = (await (await page.request.get(`/api/v1/products/batch?ids=${ids.join(',')}`)).json()) as SeedProduct[];
  return batch.filter((p) => p.opening?.openingType === type && p.asset?.glbUrl);
}

async function fitProduct(page: Page, openingId: string, product: SeedProduct) {
  await page.evaluate(
    ({ openingId, product }) => {
      const s = (window as unknown as Window57).__store57.getState();
      s.addProducts([product]);
      s.setOpeningProduct(openingId, { productId: product.id });
    },
    { openingId, product: product as unknown as Record<string, unknown> },
  );
}

test('task 57: a fitted window product lets the sun through like a procedural window', async ({ page }) => {
  test.setTimeout(120_000);
  const product = (await seedOpeningProducts(page, 'pencere', 'WINDOW'))[0];
  test.skip(!product, 'no seeded window product with a model');
  const probe = roomLightProbe(page);
  await probe.ready();
  await setOpenings(page, [testWindow(product!.width, product!.height)]);
  await probe.mode('SUN', { azimuth: 0, elevation: 45 });
  await probe.orbitAbove();
  const patch = floorGrid(3.3, 3 + product!.width - 0.3, 1.1, 0.8 + product!.height - 0.3, 0.3);
  const wall = floorGrid(5.6, 6.8, 1.1, 0.8 + product!.height - 0.3, 0.3);
  const procedural = await probe.settled(patch);
  await fitProduct(page, 'window-test', product!);
  // The model has loaded once its sun stand-in (the frame ring) is in place.
  await expect.poll(probe.fittedCasters, { timeout: 30_000 }).toEqual([
    { openingId: 'window-test', leaf: false, vertices: 4 * 24 },
  ]);
  const fitted = await probe.settled(patch);
  const beside = await probe.settled(wall);
  console.log({ procedural, fitted, beside });
  expect(Math.abs(fitted - procedural)).toBeLessThanOrEqual(15);
  expect(fitted - beside).toBeGreaterThanOrEqual(40);
});

/** Door on wall 0 (z = 0) at x 3…3 + width; sun due −z at 45° lands its light on z ≈ 0…height. */
const testDoor = (width: number, height: number): Opening57 => ({
  id: 'door-test',
  wallIndex: 0,
  type: 'DOOR',
  offset: 3,
  width,
  height,
  sillHeight: 0,
  swing: 'INWARD_LEFT',
});

async function doorSetup(page: Page, product: SeedProduct) {
  const probe = roomLightProbe(page);
  await probe.ready();
  await setOpenings(page, [testDoor(product.width, product.height)]);
  await probe.mode('SUN', { azimuth: 0, elevation: 45 });
  await probe.orbitAbove();
  await fitProduct(page, 'door-test', product);
  const patch = floorGrid(3.15, 3 + product.width - 0.15, 0.4, product.height - 0.2, 0.15);
  // Left of the door: on a phone the right of this view sits under the zoom buttons.
  const beside = floorGrid(0.6, 1.8, 0.4, product.height - 0.2, 0.3);
  const toggle = () =>
    page.evaluate(() => (window as unknown as Window57).__store57.getState().toggleDoorOpen('door-test'));
  return { probe, patch, beside, toggle };
}

test('task 57: a shut glazed door product lets in only its pane’s share of the sun', async ({ page }) => {
  test.setTimeout(150_000);
  const product = (await seedOpeningProducts(page, 'kapi', 'DOOR')).find((p) => /cam/i.test(p.name));
  test.skip(!product, 'no seeded glazed door product with a model');
  const { probe, patch, beside, toggle } = await doorSetup(page, product!);
  // Shut: the leaf caster has a hole at the glass (four boxes around it).
  await expect.poll(probe.fittedCasters, { timeout: 30_000 }).toEqual([
    { openingId: 'door-test', leaf: true, vertices: 4 * 24 },
  ]);
  const shut = await probe.settled(patch);
  const dark = await probe.settled(beside);
  const shutFill = (await probe.fills()).find((f) => f.openingId === 'door-test')!.intensity;
  await toggle();
  await expect.poll(probe.fittedCasters).toEqual([{ openingId: 'door-test', leaf: false, vertices: 3 * 24 }]);
  const open = await probe.settled(patch);
  const openFill = (await probe.fills()).find((f) => f.openingId === 'door-test')!.intensity;
  console.log({ shut, open, dark, shutFill, openFill });
  // The seed pane is ~0.44 × 0.7 of a 0.8 × 2 door: ~19 % of the opening.
  expect(shutFill / openFill).toBeGreaterThan(0.15);
  expect(shutFill / openFill).toBeLessThan(0.35);
  expect(open - dark).toBeGreaterThanOrEqual(30);
  expect(shut - dark).toBeGreaterThan(1);
  // The pane lights ~28 % of this patch; the fill adds a little everywhere (measured 0.46–0.48).
  expect((shut - dark) / (open - dark)).toBeLessThan(0.6);
});

test('task 57: opening a solid fitted door removes its full-leaf sun caster', async ({ page }) => {
  test.setTimeout(150_000);
  const product = (await seedOpeningProducts(page, 'kapi', 'DOOR')).find((p) => !/cam/i.test(p.name));
  test.skip(!product, 'no seeded solid door product with a model');
  const { probe, patch, beside, toggle } = await doorSetup(page, product!);
  await expect.poll(probe.fittedCasters, { timeout: 30_000 }).toEqual([
    { openingId: 'door-test', leaf: true, vertices: 24 },
  ]);
  const shut = await probe.settled(patch);
  const dark = await probe.settled(beside);
  expect((await probe.fills()).some((f) => f.openingId === 'door-test')).toBe(false);
  await toggle();
  await expect.poll(probe.fittedCasters).toEqual([{ openingId: 'door-test', leaf: false, vertices: 3 * 24 }]);
  const open = await probe.settled(patch);
  console.log({ shut, open, dark });
  expect(Math.abs(shut - dark)).toBeLessThanOrEqual(8);
  expect(open - dark).toBeGreaterThanOrEqual(30);
  expect((await probe.fills()).find((f) => f.openingId === 'door-test')?.intensity ?? 0).toBeGreaterThan(0);
});
