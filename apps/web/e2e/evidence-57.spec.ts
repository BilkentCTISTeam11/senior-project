/* eslint-disable @typescript-eslint/no-explicit-any -- evidence probe: loose three.js/store access inside page.evaluate */
/**
 * Evidence probe for task 57 (sun through ceiling / glass, ceiling slab over stick-outs): the
 * before/after generator, not a regression test. Skipped unless EVIDENCE_57=1. Writes PNG screenshots
 * and JSON numbers to docs/tasks/57-evidence/<EVIDENCE_57_LABEL>/ (default `before`).
 * Run: cd apps/web && EVIDENCE_57=1 EVIDENCE_57_LABEL=after-AB E2E_BASE_URL=http://localhost:5683 \
 *   pnpm exec playwright test evidence-57 --project=desktop --workers=1
 *
 * Conditions keep the `before` names so numbers stay comparable: `hemi0` zeroes the room's base fill
 * (the hemisphere before 57-A, the ambient base after it), `sun0` the sun/moon directional light.
 * Interior lamps are always off; the 57-A window fills are left as they are.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const LABEL = process.env.EVIDENCE_57_LABEL ?? 'before';
const OUT = fileURLToPath(new URL(`../../../docs/tasks/57-evidence/${LABEL}/`, import.meta.url));

test.skip(process.env.EVIDENCE_57 !== '1', 'evidence generator: set EVIDENCE_57=1 to run');
test.beforeAll(() => {
  if (process.env.EVIDENCE_57 === '1') mkdirSync(OUT, { recursive: true });
});


async function setup(page: Page, name: string) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Evidence 57',
      email: `ev57-${name}-${Date.now()}-${Math.random()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = await registration.json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Evidence room', width: 8, depth: 6, ceilingHeight: 2.7 },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = await room.json();
  const design = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Evidence design' },
  });
  const { id } = await design.json();
  await page.setViewportSize({ width: 1280, height: 800 });
  // The default 250-entry resource-timing buffer can drop the module URLs looked up below.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  // Stash the live store and R3F root on window for the probes below.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const fiber = resources.find((n) => n.includes('/@react-three_fiber.js'));
        const storePath = resources.find((n) => n.includes('/src/editor/editor.store.ts'));
        if (!fiber || !storePath) return false;
        const { _roots } = await import(/* @vite-ignore */ fiber);
        const { useEditorStore } = await import(/* @vite-ignore */ storePath);
        const w = window as unknown as Record<string, unknown>;
        w.__store = useEditorStore;
        w.__root = () => _roots.get(document.querySelector('canvas'))?.store.getState();
        const root = (w.__root as () => { scene?: unknown } | undefined)();
        return !!root?.scene && !!useEditorStore.getState().scene;
      }),
      { timeout: 60_000 },
    )
    .toBe(true);
  await page.waitForTimeout(1500);
}

/** Canvas screenshot to file + mean luminance of 5x5 patches around the given floor points. */
async function shoot(page: Page, file: string, world: [number, number, number][] = []) {
  const points = await page.evaluate((world) => {
    const root = (window as any).__root();
    root.camera.updateMatrixWorld();
    return world
      .map(([x, y, z]) => root.camera.position.clone().set(x, y, z).project(root.camera))
      .filter((p: any) => p.z > -1 && p.z < 1 && Math.abs(p.x) < 0.97 && Math.abs(p.y) < 0.97)
      .map((p: any) => ({ x: (p.x + 1) / 2, y: (1 - p.y) / 2 }));
  }, world);
  const buffer = await page.locator('canvas').first().screenshot({ path: `${OUT}${file}.png` });
  if (!points.length) return { mean: null, n: 0 };
  const mean = await page.evaluate(
    async ({ data, points }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      let total = 0;
      for (const p of points) {
        const px = ctx.getImageData(Math.round(p.x * img.width) - 2, Math.round(p.y * img.height) - 2, 5, 5).data;
        let s = 0;
        for (let i = 0; i < px.length; i += 4) s += 0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!;
        total += s / 25;
      }
      return total / points.length;
    },
    { data: buffer.toString('base64'), points },
  );
  return { mean: Math.round(mean * 10) / 10, n: points.length };
}

const floorGrid = (x0: number, x1: number, z0: number, z1: number, step: number) => {
  const out: [number, number, number][] = [];
  for (let x = x0; x <= x1 + 1e-6; x += step) for (let z = z0; z <= z1 + 1e-6; z += step) out.push([x, 0.01, z]);
  return out;
};

/** Manual camera; widens the orbit limits so a side view is not clamped. */
async function camera(page: Page, pos: [number, number, number], target: [number, number, number]) {
  await page.evaluate(
    ({ pos, target }) => {
      const root = (window as any).__root();
      const c = root.controls;
      if (c) {
        c.enabled = false;
        c.minPolarAngle = 0;
        c.maxPolarAngle = Math.PI;
        c.target.set(...target);
      }
      root.camera.position.set(...pos);
      c?.update();
      root.camera.lookAt(...target);
      root.camera.updateMatrixWorld();
    },
    { pos, target },
  );
  await page.waitForTimeout(900);
}

async function walk(page: Page, x: number, z: number, yaw: number, pitch: number) {
  await page.evaluate(() => (window as any).__store.getState().enterWalkthrough());
  await page.waitForTimeout(1200);
  await page.evaluate(
    ({ x, z, yaw, pitch }) => {
      const cam = (window as any).__root().camera;
      cam.position.x = x;
      cam.position.z = z;
      cam.rotation.order = 'YXZ';
      cam.rotation.set(pitch, yaw, 0);
    },
    { x, z, yaw, pitch },
  );
  await page.waitForTimeout(1200);
}

async function setMode(page: Page, mode: 'SUN' | 'MOON', extra: Record<string, number> = {}) {
  await page.evaluate(
    ({ mode, extra }) =>
      (window as any).__store
        .getState()
        .setExteriorLight(
          mode === 'SUN'
            ? { mode: 'SUN', intensity: 1, colorTemp: null, ...extra }
            : { mode: 'MOON', intensity: 0.1, colorTemp: 6500, ...extra },
          { transient: false },
        ),
    { mode, extra },
  );
  await page.waitForTimeout(900);
}

type Cond = 'asIs' | 'hemi0' | 'sun0' | 'noCasters' | 'hemi0sun0';

/** Applies a lighting condition (always with interior lights off); returns the light inventory. */
async function condition(page: Page, cond: Cond) {
  return page.evaluate((cond) => {
    const root = (window as any).__root();
    const lights: { type: string; intensity: number; castShadow: boolean }[] = [];
    root.scene.traverse((o: any) => {
      if (o.isLight) {
        if (o.userData.__orig === undefined) o.userData.__orig = o.intensity;
        const orig = o.userData.__orig;
        if (o.isPointLight || o.isSpotLight) o.intensity = 0;
        else if (o.isHemisphereLight || o.isAmbientLight)
          o.intensity = cond === 'hemi0' || cond === 'hemi0sun0' ? 0 : orig;
        else if (o.isDirectionalLight) o.intensity = cond === 'sun0' || cond === 'hemi0sun0' ? 0 : orig;
        lights.push({ type: o.type, intensity: o.intensity, castShadow: !!o.castShadow });
      }
      if (o.name === 'shell-shadow-caster') o.visible = cond !== 'noCasters';
    });
    return {
      lights,
      environment: !!root.scene.environment,
      toneMapping: root.gl.toneMapping,
      exposure: root.gl.toneMappingExposure,
      cameraMode: (window as any).__store.getState().cameraMode,
      camera: root.camera.position.toArray().map((v: number) => Math.round(v * 100) / 100),
    };
  }, cond);
}

/** Forget recorded original intensities (after a mode change React has re-applied fresh values). */
async function resetLights(page: Page) {
  await page.evaluate(() => {
    (window as any).__root().scene.traverse((o: any) => {
      if (o.isLight) {
        if (o.userData.__orig !== undefined) o.intensity = o.userData.__orig;
        delete o.userData.__orig;
      }
      if (o.name === 'shell-shadow-caster') o.visible = true;
    });
  });
}

test('H1 sealed room: what lights the floor (hemisphere vs sun vs casters)', async ({ page }) => {
  test.setTimeout(300_000);
  await setup(page, 'h1');
  const room = floorGrid(1, 7, 1, 5, 1);
  const results: Record<string, unknown> = {};
  const views: { name: string; enter: () => Promise<void> }[] = [
    { name: 'walk', enter: () => walk(page, 4, 5.3, 0, -0.6) },
    {
      name: 'orbitDefault',
      enter: async () => {
        await page.evaluate(() => {
          const s = (window as any).__store.getState();
          s.exitWalkthrough();
          s.setCameraMode('ORBIT');
          s.requestCamera('reset');
        });
        await page.waitForTimeout(2000);
      },
    },
    { name: 'orbitAbove', enter: () => camera(page, [4, 10, 9], [4, 0, 3]) },
  ];
  for (const view of views) {
    await view.enter();
    for (const mode of ['SUN', 'MOON'] as const) {
      await resetLights(page);
      await setMode(page, mode);
      for (const cond of ['asIs', 'hemi0', 'sun0', 'noCasters', 'hemi0sun0'] as Cond[]) {
        const info = await condition(page, cond);
        await page.waitForTimeout(400);
        const shot = await shoot(page, `h1-${view.name}-${mode}-${cond}`, room);
        results[`${view.name}/${mode}/${cond}`] = { ...shot, ...(cond === 'asIs' ? info : {}) };
      }
    }
    await resetLights(page);
  }
  writeFileSync(`${OUT}h1-sealed-room.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
});

test('H2 fitted window product vs procedural window: sun patch on the floor', async ({ page }) => {
  test.setTimeout(240_000);
  await setup(page, 'h2');
  const products = await (await page.request.get('/api/v1/products?category=pencere&has3d=true&pageSize=20')).json();
  const ids = (products.items as { id: string }[]).map((p) => p.id);
  const batch = (await (await page.request.get(`/api/v1/products/batch?ids=${ids.join(',')}`)).json()) as {
    id: string;
    name: string;
    width: number;
    height: number;
    opening?: { openingType: string };
    asset?: { glbUrl: string };
  }[];
  const product = batch.find((p) => p.opening?.openingType === 'WINDOW' && p.asset?.glbUrl)!;
  expect(product).toBeTruthy();
  const W = product.width;
  const H = product.height;
  await page.evaluate(
    ({ W, H }) => {
      const store = (window as any).__store;
      store.setState({
        room: {
          ...store.getState().room,
          openings: [
            { id: 'w1', wallIndex: 0, type: 'WINDOW', offset: 3, width: W, height: H, sillHeight: 0.8, swing: 'NONE' },
          ],
        },
      });
    },
    { W, H },
  );
  await page.waitForTimeout(1200);
  // Sun from -z (outside wall 0), 45° high: the window's light lands on z ≈ 0.8..(0.8+H).
  const winPatch = floorGrid(3.3, 3 + W - 0.3, 1.1, 0.8 + H - 0.3, 0.3);
  const wallPatch = floorGrid(5.6, 6.8, 1.1, 0.8 + H - 0.3, 0.3);
  const results: Record<string, unknown> = { product: { id: product.id, name: product.name, W, H, glb: product.asset?.glbUrl } };
  const measure = async (label: string) => {
    await camera(page, [4, 10, 3.01], [4, 0, 3]);
    for (const cond of ['asIs', 'sun0'] as Cond[]) {
      await condition(page, cond);
      await page.waitForTimeout(400);
      const win = await shoot(page, `h2-${label}-${cond}`, winPatch);
      const wall = await shoot(page, `h2-${label}-${cond}-wall`, wallPatch);
      results[`${label}/${cond}`] = { window: win.mean, wall: wall.mean };
    }
    await resetLights(page);
  };
  await setMode(page, 'SUN', { azimuth: 0, elevation: 45 });
  await measure('procedural');
  const listMeshes = () =>
    page.evaluate(() => {
      const root = (window as any).__root();
      const out: Record<string, unknown>[] = [];
      root.scene.traverse((o: any) => {
        if (o.userData?.editorInteraction !== 'opening') return;
        o.traverse((m: any) => {
          if (!m.isMesh || m.userData.openingHighlight) return;
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats)
            out.push({
              mesh: m.name,
              material: mat.name,
              type: mat.type,
              transparent: mat.transparent,
              opacity: mat.opacity,
              transmission: mat.transmission,
              alphaTest: mat.alphaTest,
              castShadow: m.castShadow,
              receiveShadow: m.receiveShadow,
            });
        });
      });
      return out;
    });
  results.proceduralMeshes = await listMeshes();
  await page.evaluate(
    (product) => {
      const s = (window as any).__store.getState();
      s.addProducts([product]);
      s.setOpeningProduct('w1', { productId: product.id });
    },
    product as unknown as Record<string, unknown>,
  );
  await expect.poll(async () => (await listMeshes()).some((m) => m.mesh !== ''), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(1500);
  results.productMeshes = await listMeshes();
  await measure('product');
  // Root-cause check: the same GLB with shadow casting off on glass-like meshes only, then on all.
  const glassOff = await page.evaluate(() => {
    const names: string[] = [];
    (window as any).__root().scene.traverse((o: any) => {
      if (o.userData?.editorInteraction !== 'opening') return;
      o.traverse((m: any) => {
        if (!m.isMesh) return;
        const mat = Array.isArray(m.material) ? m.material[0] : m.material;
        if (/glass|cam|pane/i.test(`${m.name} ${mat.name}`) || mat.transmission > 0 || mat.opacity < 0.99) {
          m.castShadow = false;
          names.push(m.name);
        }
      });
    });
    return names;
  });
  results.glassMeshesShadowOff = glassOff;
  await measure('product-glassNoShadow');
  await page.evaluate(() => {
    (window as any).__root().scene.traverse((o: any) => {
      if (o.userData?.editorInteraction !== 'opening') return;
      o.traverse((m: any) => {
        if (m.isMesh) m.castShadow = false;
      });
    });
  });
  await measure('product-allNoShadow');
  writeFileSync(`${OUT}h2-window-product.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
});

/** A seed window product with a model (the same pick as H2). */
async function windowProduct(page: Page) {
  const products = await (await page.request.get('/api/v1/products?category=pencere&has3d=true&pageSize=20')).json();
  const ids = (products.items as { id: string }[]).map((p) => p.id);
  const batch = (await (await page.request.get(`/api/v1/products/batch?ids=${ids.join(',')}`)).json()) as {
    id: string;
    name: string;
    width: number;
    height: number;
    opening?: { openingType: string };
    asset?: { glbUrl: string };
  }[];
  const product = batch.find((p) => p.opening?.openingType === 'WINDOW' && p.asset?.glbUrl)!;
  expect(product).toBeTruthy();
  return product;
}

test('H1b sealed room: a placed product stays readable (lamps off)', async ({ page }) => {
  test.setTimeout(240_000);
  await setup(page, 'h1b');
  const list = await (await page.request.get('/api/v1/products?has3d=true&pageSize=40')).json();
  const ids = (list.items as { id: string }[]).map((p) => p.id);
  const batch = (await (await page.request.get(`/api/v1/products/batch?ids=${ids.join(',')}`)).json()) as {
    id: string;
    name: string;
    width: number;
    depth: number;
    height: number;
    anchorType?: string;
    fixtureType?: string;
    opening?: unknown;
    asset?: { glbUrl: string };
  }[];
  const product = batch.find(
    (p) =>
      p.asset?.glbUrl &&
      !p.opening &&
      (p.anchorType ?? 'FLOOR') === 'FLOOR' &&
      (p.fixtureType ?? 'NONE') === 'NONE' &&
      p.height > 0.5 &&
      p.width > 0.6,
  )!;
  expect(product).toBeTruthy();
  const itemId = await page.evaluate(
    (product) => {
      const s = (window as any).__store.getState();
      s.addProducts([product]);
      const result = s.addItem(product, { x: 4, z: 2.5 });
      s.select?.(null);
      return result?.value ?? result;
    },
    product as unknown as Record<string, unknown>,
  );
  await page.waitForTimeout(3000);
  const pos = await page.evaluate((id) => {
    const item = (window as any).__store.getState().scene.items.find((i: any) => i.id === id || i.productId === id);
    return item ? [item.position.x, item.position.y, item.position.z] : null;
  }, typeof itemId === 'string' ? itemId : product.id);
  expect(pos).toBeTruthy();
  const [x, y, z] = pos as [number, number, number];
  // The front face (toward +z, where both cameras stand) across its middle.
  const face: [number, number, number][] = [];
  for (const fx of [-0.25, 0, 0.25])
    for (const fy of [0.35, 0.55, 0.75]) face.push([x + fx * product.width, y + fy * product.height, z + product.depth / 2 + 0.01]);
  const results: Record<string, unknown> = { product: { id: product.id, name: product.name, W: product.width, D: product.depth, H: product.height } };
  const views: { name: string; enter: () => Promise<void> }[] = [
    { name: 'walk', enter: () => walk(page, 4, 5.3, 0, -0.35) },
    {
      name: 'orbitDefault',
      enter: async () => {
        await page.evaluate(() => {
          const s = (window as any).__store.getState();
          s.exitWalkthrough();
          s.setCameraMode('ORBIT');
          s.requestCamera('reset');
        });
        await page.waitForTimeout(2000);
      },
    },
  ];
  for (const view of views) {
    await view.enter();
    for (const mode of ['SUN', 'MOON'] as const) {
      await resetLights(page);
      await setMode(page, mode);
      await condition(page, 'asIs');
      await page.waitForTimeout(400);
      results[`${view.name}/${mode}`] = await shoot(page, `h1b-${view.name}-${mode}-product`, face);
    }
    await resetLights(page);
  }
  writeFileSync(`${OUT}h1b-product-readable.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
});

test('H4 window room from inside and above, day and night, procedural and fitted', async ({ page }) => {
  test.setTimeout(300_000);
  await setup(page, 'h4');
  const product = await windowProduct(page);
  const W = product.width;
  const H = product.height;
  await page.evaluate(
    ({ W, H }) => {
      const store = (window as any).__store;
      store.setState({
        room: {
          ...store.getState().room,
          openings: [
            { id: 'w1', wallIndex: 0, type: 'WINDOW', offset: 3, width: W, height: H, sillHeight: 0.8, swing: 'NONE' },
          ],
        },
      });
    },
    { W, H },
  );
  await page.waitForTimeout(1200);
  const winPatch = floorGrid(3.3, 3 + W - 0.3, 1.1, 0.8 + H - 0.3, 0.3);
  const wallPatch = floorGrid(5.6, 6.8, 1.1, 0.8 + H - 0.3, 0.3);
  const room = floorGrid(1, 7, 1, 5, 1);
  const results: Record<string, unknown> = { product: { id: product.id, name: product.name, W, H } };
  const measure = async (label: string) => {
    for (const mode of ['SUN', 'MOON'] as const) {
      await resetLights(page);
      await setMode(page, mode, { azimuth: 0, elevation: 45 });
      await condition(page, 'asIs');
      await camera(page, [4, 10, 3.01], [4, 0, 3]);
      const win = await shoot(page, `h4-${label}-top-${mode}`, winPatch);
      const wall = await shoot(page, `h4-${label}-top-${mode}-wall`, wallPatch);
      const whole = await shoot(page, `h4-${label}-top-${mode}-room`, room);
      await walk(page, 4, 5.3, 0, -0.45);
      await condition(page, 'asIs');
      const inside = await shoot(page, `h4-${label}-walk-${mode}`, room);
      const insideWin = await shoot(page, `h4-${label}-walk-${mode}-winpatch`, winPatch);
      await page.evaluate(() => {
        const s = (window as any).__store.getState();
        s.exitWalkthrough();
        s.setCameraMode('ORBIT');
      });
      await page.waitForTimeout(1200);
      results[`${label}/${mode}`] = {
        topWindow: win.mean,
        topWall: wall.mean,
        topRoom: whole.mean,
        walkRoom: inside.mean,
        walkWindowPatch: insideWin.mean,
      };
    }
    await resetLights(page);
  };
  await measure('procedural');
  await page.evaluate(
    (product) => {
      const s = (window as any).__store.getState();
      s.addProducts([product]);
      s.setOpeningProduct('w1', { productId: product.id });
    },
    product as unknown as Record<string, unknown>,
  );
  await page.waitForTimeout(3000);
  await measure('product');
  writeFileSync(`${OUT}h4-window-room.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
});

const SHAPES: Record<
  string,
  { poly: [number, number][]; side: { pos: [number, number, number]; target: [number, number, number] }; high: [number, number, number]; walk: [number, number, number, number] }
> = {
  bay: {
    poly: [[0, 0], [8, 0], [8, 2], [9, 2], [9, 4], [8, 4], [8, 6], [0, 6]],
    side: { pos: [12, 2.78, 7.5], target: [8.5, 2.7, 3] },
    high: [13, 6, 9],
    walk: [6, 3, -Math.PI / 2, 0.45],
  },
  L: {
    poly: [[0, 0], [8, 0], [8, 3], [3, 3], [3, 6], [0, 6]],
    side: { pos: [7.5, 2.78, 7.5], target: [3, 2.7, 3] },
    high: [9, 6, 9],
    walk: [1.2, 1.2, (-3 * Math.PI) / 4, 0.45],
  },
};

for (const [shape, def] of Object.entries(SHAPES)) {
  test(`H3 ceiling slab over a ${shape} room`, async ({ page }) => {
    test.setTimeout(240_000);
    await setup(page, `h3-${shape}`);
    await page.evaluate((poly) => {
      const store = (window as any).__store;
      store.setState({ room: { ...store.getState().room, floorPolygon: poly } });
    }, def.poly);
    await page.waitForTimeout(1500);
    const inventory = () =>
      page.evaluate(() => {
        const root = (window as any).__root();
        const h = (window as any).__store.getState().room.ceilingHeight;
        const worldVisible = (o: any) => {
          for (let p = o; p; p = p.parent) if (!p.visible) return false;
          return true;
        };
        const groups: Record<string, { count: number; visible: number; opacities: number[] }> = {};
        const add = (key: string, m: any) => {
          const g = (groups[key] ??= { count: 0, visible: 0, opacities: [] });
          g.count++;
          const op = Math.round((m.material.opacity ?? 1) * 100) / 100;
          if (worldVisible(m) && op > 0.02) g.visible++;
          if (!g.opacities.includes(op)) g.opacities.push(op);
        };
        root.scene.traverse((m: any) => {
          if (!m.isMesh) return;
          if (m.name === 'shell-roof-band' || m.name === 'shell-roof-corner') add(m.name, m);
          else if (m.name !== 'shell-shadow-caster' && Math.abs(m.position.y - h) < 1e-6 && !m.parent?.userData?.editorInteraction)
            add('ceiling-plane(y=h)', m);
          else if (m.name === 'shell-shadow-caster') add('shadow-caster', m);
        });
        return { cameraMode: (window as any).__store.getState().cameraMode, cam: root.camera.position.toArray().map((v: number) => Math.round(v * 100) / 100), groups };
      });
    const results: Record<string, unknown> = { poly: def.poly };
    // Default 3D orbit: side view just above ceiling level, just below it, and a high oblique.
    await camera(page, def.side.pos, def.side.target);
    await shoot(page, `h3-${shape}-orbit-side-above-h`);
    results['orbit-side-above-h'] = await inventory();
    await camera(page, [def.side.pos[0], 2.6, def.side.pos[2]], def.side.target);
    await shoot(page, `h3-${shape}-orbit-side-below-h`);
    results['orbit-side-below-h'] = await inventory();
    await camera(page, def.high, [def.side.target[0], 1.2, def.side.target[2]]);
    await shoot(page, `h3-${shape}-orbit-high`);
    results['orbit-high'] = await inventory();
    // Dollhouse: its own default pose, then the same side / high views.
    await page.evaluate(() => (window as any).__store.getState().setCameraMode('DOLLHOUSE'));
    await page.waitForTimeout(2500);
    await shoot(page, `h3-${shape}-dollhouse-default`);
    results['dollhouse-default'] = await inventory();
    await camera(page, def.side.pos, def.side.target);
    await shoot(page, `h3-${shape}-dollhouse-side-above-h`);
    results['dollhouse-side-above-h'] = await inventory();
    await camera(page, def.high, [def.side.target[0], 1.2, def.side.target[2]]);
    await shoot(page, `h3-${shape}-dollhouse-high`);
    results['dollhouse-high'] = await inventory();
    // Walkthrough, looking up toward the stick-out / reflex corner.
    await page.evaluate(() => (window as any).__store.getState().setCameraMode('ORBIT'));
    await page.waitForTimeout(1500);
    await walk(page, def.walk[0], def.walk[1], def.walk[2], def.walk[3]);
    await shoot(page, `h3-${shape}-walk-up`);
    results['walk-up'] = await inventory();
    writeFileSync(`${OUT}h3-${shape}.json`, JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results));
  });
}

/** ms per frame of `frames` synchronous renders of the current view (a 1×1 readPixels drains the GPU). */
async function bench(page: Page, frames = 60) {
  return page.evaluate((frames) => {
    const root = (window as any).__root();
    const gl = root.gl;
    const ctx = gl.getContext();
    const px = new Uint8Array(4);
    const draw = () => {
      gl.render(root.scene, root.camera);
      ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, px);
    };
    for (let i = 0; i < 5; i++) draw(); // warm-up: shader compiles, shadow maps
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) draw();
    const ms = (performance.now() - t0) / frames;
    let rectAreaLights = 0;
    root.scene.traverse((o: any) => {
      if (o.isRectAreaLight) rectAreaLights++;
    });
    return { msPerFrame: Math.round(ms * 100) / 100, rectAreaLights, programs: gl.info.programs?.length ?? null };
  }, frames);
}

test('H5 walkthrough frame cost: sealed room and a one-window room', async ({ page }) => {
  test.setTimeout(240_000);
  await setup(page, 'h5');
  const results: Record<string, unknown> = {};
  await setMode(page, 'SUN', { azimuth: 0, elevation: 45 });
  await walk(page, 4, 5.3, 0, -0.45);
  results.sealed = await bench(page);
  await page.evaluate(() => {
    const store = (window as any).__store;
    store.setState({
      room: {
        ...store.getState().room,
        openings: [{ id: 'w1', wallIndex: 0, type: 'WINDOW', offset: 3, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' }],
      },
    });
  });
  await page.waitForTimeout(2000);
  results.oneWindow = await bench(page);
  writeFileSync(`${OUT}h5-frame-cost.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
});

test('H6 korniş (ceiling) and rail (wall) with curtains, orbit and walkthrough (57-D)', async ({ page }) => {
  test.setTimeout(180_000);
  await setup(page, 'h6');
  const { id: curtainId } = (await (await page.request.get('/api/v1/products/blackout-perde')).json()) as { id: string };
  const [curtain] = (await (await page.request.get(`/api/v1/products/batch?ids=${curtainId}`)).json()) as Record<string, unknown>[];
  // Wall 0 runs along z = 0 (x 0..8), facing +z: a korniş over one window, a rail over the other.
  await page.evaluate((curtain) => {
    const store = (window as any).__store;
    store.getState().setRoom({
      ...store.getState().room,
      openings: [
        { id: 'w1', wallIndex: 0, type: 'WINDOW', offset: 1.5, width: 1.4, height: 1.3, sillHeight: 0.8, swing: 'NONE' },
        { id: 'w2', wallIndex: 0, type: 'WINDOW', offset: 5, width: 1.4, height: 1.3, sillHeight: 0.8, swing: 'NONE' },
      ],
    });
    const s = store.getState();
    s.addProducts([curtain]);
    s.addCurtainRail('w1', 'CEILING');
    s.addCurtainRail('w2', 'WALL');
    const rails = store.getState().scene.curtainRails;
    store.getState().setCurtainRailHeight(rails[1].id, 2.4);
    store.getState().addItem(curtain, { x: 2.2, z: 0.3 });
    store.getState().addItem(curtain, { x: 5.7, z: 0.3 });
    store.getState().select(null);
  }, curtain);
  await page.waitForTimeout(4000);
  await setMode(page, 'SUN', { azimuth: 200, elevation: 40 });
  await camera(page, [4, 3.6, 5.5], [4, 1.6, 0]);
  await shoot(page, 'h6-orbit-kornis-and-rail');
  await camera(page, [2.2, 2.3, 1.6], [2.2, 2.55, 0]);
  await shoot(page, 'h6-orbit-kornis-close');
  await walk(page, 4, 4.5, 0, 0.12);
  await shoot(page, 'h6-walk-kornis-and-rail');
  await walk(page, 5.7, 1.8, 0, 0.35);
  await shoot(page, 'h6-walk-rail-close');
  const state = await page.evaluate(() => {
    const sc = (window as any).__store.getState().scene;
    return { rails: sc.curtainRails, curtains: sc.items.map((i: any) => i.position) };
  });
  writeFileSync(`${OUT}h6-kornis-rail.json`, JSON.stringify(state, null, 2));
});
