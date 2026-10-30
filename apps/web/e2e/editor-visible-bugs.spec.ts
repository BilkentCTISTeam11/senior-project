import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import { type Material, type Mesh } from 'three';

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

test('dollhouse removes roof meshes while all shell shadow casters stay double-sided', async ({
  page,
}) => {
  const inspect = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
      );
      const root = _roots.get(document.querySelector('canvas')).store.getState();
      const roofs: string[] = [],
        casters: number[] = [];
      root.scene.traverse((node: Mesh) => {
        if (node.name.startsWith('shell-roof')) roofs.push(node.name);
        if (node.name === 'shell-shadow-caster')
          casters.push((node.material as Material).shadowSide!);
      });
      return { roofs: roofs.length, casters };
    });
  const before = await inspect();
  expect(before.roofs).toBeGreaterThan(0);
  expect(before.casters.length).toBeGreaterThan(10);
  expect(before.casters.every((side) => side === 2)).toBe(true);
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Bebek evi', exact: true }).click();
  await expect.poll(inspect).toEqual({ roofs: 0, casters: before.casters });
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

test('sunlight enters through window glass but not the adjacent solid wall', async ({ page }) => {
  test.setTimeout(90_000);
  await page.evaluate(async () => {
    const path = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('/src/editor/editor.store.ts'))!;
    const { useEditorStore: store } = await import(/* @vite-ignore */ path);
    store.setState({
      room: {
        ...store.getState().room,
        openings: [
          {
            id: 'window-test',
            wallIndex: 0,
            type: 'WINDOW',
            offset: 3,
            width: 2,
            height: 1.4,
            sillHeight: 0.8,
            swing: 'NONE',
          },
        ],
      },
    });
  });
  await page.waitForTimeout(1200);
  const { configure, sample } = floorLightProbe(page);
  const windowPoint = await configure(0, true, 45, [3.6, 0.01, 1.4]);
  const wallPoint = await configure(0, true, 45, [5.6, 0.01, 1.4]);
  await page.waitForTimeout(500);
  const windowAmbient = await sample(windowPoint);
  const wallAmbient = await sample(wallPoint);
  await configure(3, true, 45);
  await page.waitForTimeout(500);
  const windowLit = await sample(windowPoint);
  const wallShaded = await sample(wallPoint);
  expect(windowLit - windowAmbient).toBeGreaterThan(20);
  expect(Math.abs(wallShaded - wallAmbient)).toBeLessThan(6);
  console.log({ windowAmbient, windowLit, wallAmbient, wallShaded });
});
