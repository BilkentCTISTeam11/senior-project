/* eslint-disable @typescript-eslint/no-explicit-any -- measurement probe: loose three.js/store access inside page.evaluate */
/**
 * CV2-20 P0: the pixel baseline of default ceiling spots, recorded BEFORE any optics change (spec
 * docs/tasks/catalog/CV2-20-spot-optics.md 14.4 and 14.15.2). Measurement only: it asserts nothing about brightness, it records.
 * Numbers go to docs/tasks/catalog/CV2-20-baseline-data/<project>-<room>.json and are summarised in CV2-20-baseline.md.
 *
 * Built on `default-spots.spec.ts` (fixture, user/room set-up, spot product answered from the committed seed GLB) and the canvas
 * pixel reader of `lighting.spec.ts:163-192` (Playwright's own screenshot decoded through an <img> + 2D canvas, never readPixels).
 * Projecting world points to the screen and the camera moves follow `evidence-57.spec.ts` (retired by S1-03a; in git history). The editor's overlay UI is hidden before the readings
 * (a canvas screenshot captures the buttons and hint cards laid over it; the first runs read the walkthrough hint card as wall pixels).
 *
 * Runs only through `apps/api/test/run-cv220-baseline.cjs` (scratch database, API 3101, web 5274, Redis DB 6), which sets
 * CV220_REVIEWED=1. Rooms (both with the 12 or 15 default spots the product places on creation, nothing else in the room):
 *   - template: the first room template, as `default-spots.spec.ts` picks it ("the default template room");
 *   - over-budget: a 6 x 5 m rectangle, no openings (more default spots than the 6 light slots: lit, merged and glow-only ids, 14.15.2).
 * Per room and per mode (night, day) the same points are read from fixed cameras: 9 floor points on a 3 x 3 grid at 1/6, 1/2, 5/6 of the
 * floor's bounding box plus the floor under the lit light nearest the room centre (R/B ratio), every wall at its middle at 0.6, 1.2 and
 * 2.0 m height (4 walls; the distance from the wall point to the nearest lit light is recorded so "near" and "far" walls are in the data),
 * and one ceiling point (the grid point farthest from every default spot). Each reading is the mean of a 5 x 5 pixel patch.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_SPOT_COLOR_TEMP,
  DEFAULT_SPOT_PRODUCT_ID,
  defaultSpotLayout,
  kelvinToHex,
  roomBounds,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

const model = (name: string) =>
  fileURLToPath(new URL(`../../../seed/assets/models/${name}`, import.meta.url));
// CV220_DATA_DIR sends a re-run (the 20b pixel-identity check) elsewhere, so the committed P0 numbers are never overwritten.
const DATA_DIR =
  process.env.CV220_DATA_DIR ??
  fileURLToPath(new URL('../../../docs/tasks/catalog/CV2-20-baseline-data/', import.meta.url));
const EVIDENCE_DIR = process.env.CV220_EVIDENCE_DIR;

/** The pinned colour factor of the default spot (spec 11.1 item 11): 3000 K shown through `kelvinToHex` (#ffb16e), no luminance factor yet. */
const PINNED = {
  defaultSpotColorTempName: 'DEFAULT_SPOT_COLOR_TEMP',
  defaultSpotColorTemp: DEFAULT_SPOT_COLOR_TEMP,
  lightColorHex: kelvinToHex(DEFAULT_SPOT_COLOR_TEMP),
};

test.beforeEach(({ page }) => {
  test.skip(
    process.env.CV220_REVIEWED !== '1',
    'Run only with the reviewed runner (apps/api/test/run-cv220-baseline.cjs)',
  );
  return page.route('**/cv216c2-assets/**', (route) =>
    route.fulfill({
      path: model(route.request().url().includes('spot') ? 'spot-recessed.glb' : 'nightstand.glb'),
      contentType: 'model/gltf-binary',
    }),
  );
});

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function freshUser(page: Page) {
  const email = `cv220-${stamp()}@test.local`;
  const response = await page.request.post('/api/v1/auth/register', {
    data: { name: 'CV220 Baseline', email, password: 'password123', privacyConsent: true },
  });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = (await response.json()) as { accessToken: string };
  // The default 250-entry resource-timing buffer can drop the module URLs looked up below.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem(
      'keyif.auth',
      JSON.stringify({ state: { accessToken: token }, version: 0 }),
    );
    localStorage.setItem('i18nextLng', 'tr');
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  return { Authorization: `Bearer ${accessToken}` };
}

const designIdOf = (page: Page) => new URL(page.url()).pathname.split('/').at(-1)!;
async function roomOf(page: Page, headers: Record<string, string>, designId: string) {
  const design = (await (
    await page.request.get(`/api/v1/designs/${designId}`, { headers })
  ).json()) as { roomId: string };
  const room = (await (
    await page.request.get(`/api/v1/rooms/${design.roomId}`, { headers })
  ).json()) as { document: RoomDocument };
  return room.document;
}

async function templateRoom(page: Page) {
  const headers = await freshUser(page);
  await page.goto('/rooms/new/templates');
  await page
    .locator('main button')
    .filter({ has: page.locator('h2') })
    .first()
    .click();
  await page.getByLabel('Oda adı').fill('CV220 Şablon');
  await page.getByRole('button', { name: 'Şablonu kullan' }).click();
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+$/);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { room: await roomOf(page, headers, designIdOf(page)) };
}

async function overBudgetRoom(page: Page) {
  const headers = await freshUser(page);
  const room = (await (
    await page.request.post('/api/v1/rooms/rect', {
      headers,
      data: { name: 'CV220 6x5', width: 6, depth: 5, ceilingHeight: 2.7 },
    })
  ).json()) as { id: string; document: RoomDocument };
  const design = (await (
    await page.request.post('/api/v1/designs', {
      headers,
      data: { roomId: room.id, name: 'CV220' },
    })
  ).json()) as { id: string };
  await page.goto(`/editor/${design.id}?newRoom=1`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { room: room.document };
}

/** Stashes the live store and the R3F root on window (the module URLs come from the resource timing, as in evidence-57). */
async function hookEditor(page: Page, expectedSpots: number) {
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const resources = performance.getEntriesByType('resource').map((e) => e.name);
          const fiber = resources.find((n) => n.includes('/@react-three_fiber.js'));
          const storePath = resources.find((n) => n.includes('/src/editor/editor.store.ts'));
          const lightsPath = resources.find((n) =>
            n.includes('/src/editor/three/fixtureLights.ts'),
          );
          if (!fiber || !storePath || !lightsPath) return false;
          const { _roots } = await import(/* @vite-ignore */ fiber);
          const { useEditorStore } = await import(/* @vite-ignore */ storePath);
          const lights = await import(/* @vite-ignore */ lightsPath);
          const w = window as any;
          w.__store = useEditorStore;
          w.__lights = lights;
          w.__root = () => _roots.get(document.querySelector('canvas'))?.store.getState();
          return !!w.__root()?.scene && !!useEditorStore.getState().scene;
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => (window as any).__store.getState().scene.items.length), {
      timeout: 30_000,
    })
    .toBe(expectedSpots);
  // The editor's own buttons, cards and hints sit over the canvas and a canvas screenshot captures them: hide everything but the canvas.
  await page.addStyleTag({
    content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }',
  });
  await page.waitForTimeout(2500);
}

async function setMode(page: Page, mode: 'night' | 'day') {
  await page.evaluate((mode) => {
    const store = (window as any).__store.getState();
    // `NIGHT_PRESET` / `DAY_PRESET` of scene-engine (the Gündüz/Gece segmented control writes the same values).
    store.setExteriorLight(
      mode === 'night'
        ? { mode: 'MOON', intensity: 0.1, colorTemp: 6500 }
        : { mode: 'SUN', intensity: 1, colorTemp: null },
      { transient: false },
    );
  }, mode);
  await page.waitForTimeout(1200);
}

/** The lit / merged / glow-only split and the resolved lights exactly as the editor resolves them (the same module the app uses). */
async function lightInventory(page: Page) {
  return page.evaluate((spotProductId) => {
    const w = window as any;
    const state = w.__store.getState();
    const tier = window.matchMedia('(hover: none), (pointer: coarse)').matches
      ? 'touch'
      : 'desktop';
    const { resolved, litIds } = w.__lights.resolveLights(
      state.room,
      state.scene,
      state.products,
      tier,
    );
    const fixtures: { itemId: string; on: boolean }[] = state.scene.lighting.fixtures ?? [];
    const spotIds: string[] = state.scene.items
      .filter((i: any) => i.productId === spotProductId)
      .map((i: any) => i.id);
    const on = (id: string) =>
      state.scene.lighting.defaultSpotsOn !== false &&
      (fixtures.find((f) => f.itemId === id)?.on ?? true);
    const round = (n: number) => Math.round(n * 1000) / 1000;
    return {
      tier,
      spotCount: spotIds.length,
      onIds: spotIds.filter(on),
      litIds: spotIds.filter((id) => litIds.has(id)),
      mergedIds: resolved.flatMap((l: any) => (l.members && l.members.length > 1 ? l.members : [])),
      glowOnlyIds: spotIds.filter((id) => on(id) && !litIds.has(id)),
      resolvedLights: resolved.map((l: any) => ({
        itemId: l.itemId,
        slot: l.slot,
        fixtureType: l.fixtureType,
        position: l.position.map(round),
        color: l.color,
        intensity: round(l.intensity),
        distance: l.distance,
        decay: l.decay,
        castShadow: l.castShadow,
        angleDeg: l.angle === undefined ? null : round((l.angle * 180) / Math.PI),
        penumbra: l.penumbra ?? null,
        members: l.members ?? null,
      })),
      defaultSpotFixtureEntry: state.scene.lighting.fixtures?.[0] ?? null,
      itemY: round(state.scene.items[0]?.position.y ?? 0),
      items: state.scene.items.map((i: any) => ({
        id: i.id,
        x: round(i.position.x),
        y: round(i.position.y),
        z: round(i.position.z),
      })),
    };
  }, DEFAULT_SPOT_PRODUCT_ID);
}

/** The three.js lights and the shell materials as rendered right now (pins the base fill and the real floor / wall / ceiling finishes). */
async function sceneInventory(page: Page) {
  return page.evaluate(() => {
    const root = (window as any).__root();
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const lights: Record<string, unknown>[] = [];
    const materials: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    root.scene.traverse((o: any) => {
      if (o.isLight)
        lights.push({
          type: o.type,
          intensity: round(o.intensity),
          color: `#${o.color.getHexString()}`,
          groundColor: o.groundColor ? `#${o.groundColor.getHexString()}` : undefined,
          castShadow: !!o.castShadow,
          distance: o.distance,
          angleDeg: o.angle === undefined ? undefined : round((o.angle * 180) / Math.PI),
          position: o.position.toArray().map(round),
        });
      if (o.isMesh && o.receiveShadow && o.material?.isMeshStandardMaterial && !o.castShadow) {
        const material = Array.isArray(o.material) ? o.material[0] : o.material;
        const key = `${material.color?.getHexString?.()}|${material.roughness}|${!!material.map}|${material.name}`;
        if (seen.has(key)) return;
        seen.add(key);
        materials.push({
          mesh: o.name || '(unnamed)',
          material: material.name,
          type: material.type,
          color: `#${material.color?.getHexString?.()}`,
          roughness: material.roughness,
          metalness: material.metalness,
          map: !!material.map,
          opacity: material.opacity,
        });
      }
    });
    return {
      lights,
      materials,
      toneMapping: root.gl.toneMapping,
      exposure: root.gl.toneMappingExposure,
      environment: !!root.scene.environment,
      exterior: (window as any).__store.getState().scene.lighting.exterior ?? null,
      pixelRatio: root.gl.getPixelRatio(),
      canvas: [root.gl.domElement.width, root.gl.domElement.height],
    };
  });
}

type Vec3 = [number, number, number];
interface Reading {
  r: number;
  g: number;
  b: number;
  luma: number;
  rb: number;
}

/** Canvas-fraction positions (x right, y down; the width fraction is used for both) of world points under the current camera. */
async function projectAll(page: Page, world: { at: Vec3 }[]) {
  return page.evaluate((world) => {
    const root = (window as any).__root();
    root.camera.updateMatrixWorld();
    const el = root.gl.domElement as HTMLCanvasElement;
    return world.map(({ at }) => {
      const p = root.camera.position.clone().set(at[0], at[1], at[2]).project(root.camera);
      return {
        x: (p.x + 1) / 2,
        y: ((1 - p.y) / 2) * (el.height / el.width),
        visible: p.z > -1 && p.z < 1,
      };
    });
  }, world);
}

/** Projects the points with the current camera, screenshots the canvas once and reads a 5 x 5 patch around every visible point. */
async function readPoints(page: Page, label: string, world: { name: string; at: Vec3 }[]) {
  const points = await page.evaluate((world) => {
    const root = (window as any).__root();
    root.camera.updateMatrixWorld();
    return world.map(({ at }) => {
      const p = root.camera.position.clone().set(at[0], at[1], at[2]).project(root.camera);
      return { x: (p.x + 1) / 2, y: (1 - p.y) / 2, visible: p.z > -1 && p.z < 1 };
    });
  }, world);
  const buffer = await page
    .locator('canvas')
    .first()
    .screenshot({
      ...(EVIDENCE_DIR ? { path: `${EVIDENCE_DIR}/${label}.png` } : {}),
    });
  const patches = await page.evaluate(
    async ({ data, points }) => {
      const img = new Image();
      const loaded = new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('readPoints: image failed to load'));
      });
      img.src = `data:image/png;base64,${data}`;
      await loaded;
      const snapshot = document.createElement('canvas');
      snapshot.width = img.naturalWidth;
      snapshot.height = img.naturalHeight;
      const ctx = snapshot.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const half = Math.max(2, Math.round(img.naturalWidth / 640)); // 5 x 5 at 1x, wider on high-DPR screens
      const read = points.map((p) => {
        const px = Math.round(p.x * img.naturalWidth);
        const py = Math.round(p.y * img.naturalHeight);
        if (
          !p.visible ||
          px - half < 0 ||
          py - half < 0 ||
          px + half >= img.naturalWidth ||
          py + half >= img.naturalHeight
        )
          return null;
        const size = half * 2 + 1;
        const { data } = ctx.getImageData(px - half, py - half, size, size);
        const sum = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4)
          for (let c = 0; c < 3; c++) sum[c]! += data[i + c]!;
        const n = data.length / 4;
        return { r: sum[0]! / n, g: sum[1]! / n, b: sum[2]! / n, px, py };
      });
      // A marked copy (never used for the numbers): a box around every patch, for the human check of what was read.
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ff00ff';
      ctx.fillStyle = '#ff00ff';
      ctx.font = '14px sans-serif';
      read.forEach((p, index) => {
        if (!p) return;
        ctx.strokeRect(p.px - 7, p.py - 7, 14, 14);
        ctx.fillText(String(index), p.px + 9, p.py - 9);
      });
      return { read, marked: snapshot.toDataURL('image/png').split(',')[1]! };
    },
    { data: buffer.toString('base64'), points },
  );
  if (EVIDENCE_DIR)
    writeFileSync(`${EVIDENCE_DIR}/${label}-marked.png`, Buffer.from(patches.marked, 'base64'));
  const out: Record<string, (Reading & { px: number; py: number }) | null> = {};
  world.forEach(({ name }, index) => {
    const p = patches.read[index];
    out[name] = p
      ? {
          r: round1(p.r),
          g: round1(p.g),
          b: round1(p.b),
          luma: round1(0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b),
          rb: Math.round((p.r / Math.max(p.b, 0.5)) * 100) / 100,
          px: p.px,
          py: p.py,
        }
      : null;
  });
  return out;
}
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Orbit camera moved by hand with the controls off (evidence-57); `orbitLimits` opens the polar range for a side/top view. */
async function orbitCamera(page: Page, pos: Vec3, target: Vec3) {
  await page.evaluate(() => {
    const state = (window as any).__store.getState();
    state.exitWalkthrough?.();
    state.setCameraMode('ORBIT');
  });
  // The orbit controls replace the walkthrough's pointer-lock controls a frame or two later.
  await page.waitForFunction(() => !!(window as any).__root()?.controls?.target);
  await page.evaluate(
    ({ pos, target }) => {
      const root = (window as any).__root();
      const c = root.controls;
      c.enabled = false;
      c.minPolarAngle = 0;
      c.maxPolarAngle = Math.PI;
      c.target.set(...target);
      root.camera.position.set(...pos);
      c.update();
      root.camera.lookAt(...target);
      root.camera.updateMatrixWorld();
    },
    { pos, target },
  );
  await page.waitForTimeout(1200);
  // Something in the editor can still move the camera after the first placement (the day pass of two runs read the floor from another place, with
  // the same code): re-apply it until it stays where it was put (CV2-20 20b review L4).
  for (let attempt = 0; attempt < 8; attempt++) {
    const off = await page.evaluate(
      ({ pos }) => {
        const p = (window as any).__root().camera.position;
        return Math.hypot(p.x - pos[0], p.y - pos[1], p.z - pos[2]);
      },
      { pos },
    );
    if (off < 1e-3) break;
    await page.evaluate(
      ({ pos, target }) => {
        const root = (window as any).__root();
        root.controls.target.set(...target);
        root.camera.position.set(...pos);
        root.controls.update();
        root.camera.lookAt(...target);
        root.camera.updateMatrixWorld();
      },
      { pos, target },
    );
    await page.waitForTimeout(400);
  }
}

/** Walkthrough camera at an arbitrary eye position (rotation YXZ), for the views from inside the room. */
async function walkCamera(page: Page, pos: Vec3, target: Vec3) {
  const yaw = Math.atan2(-(target[0] - pos[0]), -(target[2] - pos[2]));
  const flat = Math.hypot(target[0] - pos[0], target[2] - pos[2]);
  const pitch = Math.atan2(target[1] - pos[1], flat);
  await page.evaluate(() => {
    const state = (window as any).__store.getState();
    if (state.cameraMode !== 'WALKTHROUGH') state.enterWalkthrough();
  });
  await page.waitForTimeout(1500);
  await page.evaluate(
    ({ pos, yaw, pitch }) => {
      const cam = (window as any).__root().camera;
      cam.position.set(...pos);
      cam.rotation.order = 'YXZ';
      cam.rotation.set(pitch, yaw, 0);
      cam.updateMatrixWorld();
    },
    { pos, yaw, pitch },
  );
  await page.waitForTimeout(1200);
}

/** Two consecutive identical frames (the lights and the first-use compilation have settled) before the readings. */
async function settle(page: Page) {
  const canvas = page.locator('canvas').first();
  let previous = '';
  await expect
    .poll(
      async () => {
        const frame = (await canvas.screenshot()).toString('base64');
        const same = frame === previous;
        previous = frame;
        return same;
      },
      { intervals: [400], timeout: 30_000 },
    )
    .toBe(true);
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

type Pt = [number, number];
/** Even-odd point-in-polygon on the floor polygon (x, z). */
function inside(polygon: readonly Pt[], x: number, z: number): boolean {
  let in_ = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i]!;
    const [xj, zj] = polygon[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) in_ = !in_;
  }
  return in_;
}
/** Distance from a point to the polygon's edges. */
function edgeDistance(polygon: readonly Pt[], x: number, z: number): number {
  let best = Infinity;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - (a[0] + t * dx), z - (a[1] + t * dz)));
  });
  return best;
}
/** How far a ray from (x, z) along (dx, dz) runs inside the polygon before it leaves it (0.01 m steps). */
function rayInside(polygon: readonly Pt[], x: number, z: number, dx: number, dz: number): number {
  let d = 0.05;
  while (d < 30 && inside(polygon, x + dx * d, z + dz * d)) d += 0.01;
  return d - 0.01;
}

/** True when the ray from the camera to the point crosses a wall below its top from the wall's room side (that face is drawn and opaque). */
function wallBlocks(polygon: readonly Pt[], wallHeight: number, cam: Vec3, point: Vec3): boolean {
  const dx = point[0] - cam[0];
  const dz = point[2] - cam[2];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const denom = dx * ez - dz * ex;
    if (Math.abs(denom) < 1e-9) continue;
    const t = ((a[0] - cam[0]) * ez - (a[1] - cam[2]) * ex) / denom;
    const u = ((a[0] - cam[0]) * dz - (a[1] - cam[2]) * dx) / denom;
    if (t <= 0 || t >= 1 || u < 0 || u > 1) continue;
    const len = Math.hypot(ex, ez);
    let nx = ez / len;
    let nz = -ex / len;
    const mx = (a[0] + b[0]) / 2;
    const mz = (a[1] + b[1]) / 2;
    if (!inside(polygon, mx + nx * 0.1, mz + nz * 0.1)) [nx, nz] = [-nx, -nz];
    const height = cam[1] + t * (point[1] - cam[1]);
    if (dx * nx + dz * nz < 0 && height < wallHeight) return true;
  }
  return false;
}

async function measureRoom(page: Page, room: RoomDocument, roomKey: string, project: string) {
  const bounds = roomBounds(room);
  const polygon = room.floorPolygon as Pt[];
  const width = bounds.maxX - bounds.minX;
  const depth = bounds.maxZ - bounds.minZ;
  const expected = defaultSpotLayout(room).points;
  await hookEditor(page, expected.length);

  const result: Record<string, unknown> = {
    project,
    room: roomKey,
    pinned: PINNED,
    roomDoc: {
      floorPolygon: room.floorPolygon,
      ceilingHeight: room.ceilingHeight,
      openings: room.openings,
      surfaceColors: room.surfaceColors ?? null,
    },
    bounds: { ...bounds, width: r3(width), depth: r3(depth) },
    finishes: await page.evaluate(() => {
      const { scene } = (window as any).__store.getState();
      return JSON.parse(JSON.stringify({ ...scene, items: undefined, lighting: undefined }));
    }),
    viewport: page.viewportSize(),
  };
  const inventory = await lightInventory(page);
  result.inventory = inventory;
  const items = inventory.items as { id: string; x: number; z: number }[];
  const lit = inventory.resolvedLights as {
    position: Vec3;
    itemId: string;
    members: string[] | null;
  }[];

  // Floor: a 3 x 3 grid at 1/6, 1/2, 5/6 of the bounding box (rows by z: N = small z; columns by x: W = small x). A grid point outside the
  // floor polygon or within 0.25 m of a wall (a non-rectangular template) is pulled toward the room centre until it is clear of both.
  const frac = [1 / 6, 1 / 2, 5 / 6];
  const rows = ['N', 'M', 'S'];
  const cols = ['W', 'C', 'E'];
  const centre: Pt = [bounds.cx, bounds.cz];
  const floor: { name: string; at: Vec3 }[] = [];
  const moved: string[] = [];
  rows.forEach((row, ri) =>
    cols.forEach((col, ci) => {
      let x = bounds.minX + frac[ci]! * width;
      let z = bounds.minZ + frac[ri]! * depth;
      const wanted = [x, z];
      for (
        let k = 0;
        k < 200 && (!inside(polygon, x, z) || edgeDistance(polygon, x, z) < 0.25);
        k++
      ) {
        x += (centre[0] - x) * 0.02;
        z += (centre[1] - z) * 0.02;
      }
      if (Math.hypot(x - wanted[0]!, z - wanted[1]!) > 0.02) moved.push(`${row}${col}`);
      floor.push({ name: `F-${row}${col}`, at: [r3(x), 0.01, r3(z)] });
    }),
  );
  result.floorGridMovedInward = moved;
  // R/B probe: the floor straight under the default spot (item) nearest the room centre; and the floor under the lit LIGHT nearest the
  // centre (a merged light stands at its members' centroid, which is not under any item).
  const byCentre = (a: { x: number; z: number }, b: { x: number; z: number }) =>
    Math.hypot(a.x - centre[0], a.z - centre[1]) - Math.hypot(b.x - centre[0], b.z - centre[1]);
  const underItem = [...items].sort(byCentre)[0]!;
  const underLight = [...lit]
    .map((l) => ({ ...l, x: l.position[0], z: l.position[2] }))
    .sort(byCentre)[0]!;
  floor.push({ name: 'F-underSpot', at: [underItem.x, 0.01, underItem.z] });
  floor.push({ name: 'F-underLight', at: [underLight.x, 0.01, underLight.z] });
  result.floorPoints = floor;
  const memberOf = lit.find((l) => l.members?.includes(underItem.id));
  result.underSpot = {
    itemId: underItem.id,
    inMergedLight: memberOf ? { light: memberOf.itemId, members: memberOf.members } : null,
    underLight: {
      itemId: underLight.itemId,
      members: underLight.members,
      at: [underLight.x, underLight.z],
    },
  };

  // Walls: per polygon edge, at the middle of its longest opening-free stretch (0.15 m clear of the corners), at 0.6, 1.2 and 2.0 m, 3 cm
  // inside the room. The camera stands inside on the line along the inward normal, 0.35 m short of where that line leaves the room.
  const heights = [0.6, 1.2, 2.0];
  const walls = polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / len;
    const uz = (b[1] - a[1]) / len;
    let normal: Pt = [uz, -ux];
    const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (!inside(polygon, mid[0] + normal[0] * 0.1, mid[1] + normal[1] * 0.1)) normal = [-uz, ux];
    const blocked = room.openings
      .filter((o) => o.wallIndex === i)
      .map((o) => [o.offset, o.offset + o.width] as const)
      .sort((p, q) => p[0] - q[0]);
    let cursor = 0.15;
    const free: { from: number; to: number }[] = [];
    for (const [from, to] of blocked) {
      if (from - cursor > 0.01) free.push({ from: cursor, to: from });
      cursor = Math.max(cursor, to);
    }
    free.push({ from: cursor, to: len - 0.15 });
    const best = free.sort((p, q) => q.to - q.from - (p.to - p.from))[0]!;
    const along = (best.from + best.to) / 2;
    const p: Pt = [a[0] + ux * along, a[1] + uz * along];
    const exit = rayInside(polygon, p[0], p[1], normal[0], normal[1]);
    const nearestLit = Math.min(
      ...lit.map((l) => Math.hypot(l.position[0] - p[0], l.position[2] - p[1])),
    );
    const nearestItem = Math.min(...items.map((it) => Math.hypot(it.x - p[0], it.z - p[1])));
    return {
      index: i,
      p,
      normal,
      exit,
      along: r3(along),
      len: r3(len),
      nearestLit: r3(nearestLit),
      nearestItem: r3(nearestItem),
    };
  });
  result.walls = walls.map((w) => ({
    wall: `W${w.index}`,
    lengthM: w.len,
    pointAlongEdgeM: w.along,
    point: w.p.map(r3),
    inwardNormal: w.normal.map(r3),
    crossingRoomM: r3(w.exit),
    nearestSpotItemXZ: w.nearestItem,
    nearestLitLightXZ: w.nearestLit,
  }));

  // Ceiling point: the 0.25 m grid point inside the room, at least 0.5 m from a wall, farthest from every default spot.
  let best = { d: -1, x: bounds.cx, z: bounds.cz };
  for (let x = bounds.minX; x <= bounds.maxX; x += 0.25)
    for (let z = bounds.minZ; z <= bounds.maxZ; z += 0.25) {
      if (!inside(polygon, x, z) || edgeDistance(polygon, x, z) < 0.5) continue;
      const d = Math.min(...items.map((it) => Math.hypot(it.x - x, it.z - z)));
      if (d > best.d) best = { d, x, z };
    }
  const ceilingPoint: Vec3 = [r3(best.x), r3(room.ceilingHeight - 0.005), r3(best.z)];
  result.ceilingPoint = { at: ceilingPoint, distToNearestSpotItem: r3(best.d) };

  // The floor camera: the default (centred, over the near wall) unless a default spot's body would sit in front of a floor reading
  // (a ceiling spot between the camera and the floor point projects onto it, or the wall of a non-rectangular room); then the first candidate offset that keeps every body
  // more than 2 % of the canvas width away from every reading and no wall's room-side face between the camera and a reading. The chosen camera is recorded; later slices reuse the same algorithm.
  const baseCam = {
    pos: [bounds.cx, Math.max(width, depth) * 1.5, bounds.maxZ + depth * 0.5] as Vec3,
    target: [bounds.cx, 0, bounds.cz] as Vec3,
  };
  const candidates: [number, number][] = [];
  for (const dz of [0, 0.6, 1.2])
    for (const dx of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2]) candidates.push([dx, dz]);
  const bodies = inventory.items.map((it: { x: number; y: number; z: number }) => ({
    name: 'body',
    at: [it.x, it.y, it.z] as Vec3,
  }));
  let floorCamera = { ...baseCam, offset: [0, 0] as [number, number], conflicts: -1 };
  for (const [dx, dz] of candidates) {
    const pos: Vec3 = [r3(baseCam.pos[0] + dx), baseCam.pos[1], r3(baseCam.pos[2] + dz)];
    await orbitCamera(page, pos, baseCam.target);
    const readings = await projectAll(page, floor);
    const solids = await projectAll(page, bodies);
    let conflicts = 0;
    for (const f of readings)
      for (const b of solids) if (b.visible && Math.hypot(f.x - b.x, f.y - b.y) < 0.02) conflicts++;
    for (const f of floor) if (wallBlocks(polygon, room.ceilingHeight, pos, f.at)) conflicts++;
    if (floorCamera.conflicts < 0 || conflicts < floorCamera.conflicts)
      floorCamera = { pos, target: baseCam.target, offset: [dx, dz], conflicts };
    if (conflicts === 0) break;
  }
  result.floorCamera = floorCamera;

  const scene: Record<string, unknown> = {};
  result.scene = scene;
  for (const mode of ['night', 'day'] as const) {
    await setMode(page, mode);
    const tag = `${project}-${roomKey}-${mode}`;
    const perMode: Record<string, unknown> = {};
    perMode.sceneInventory = await sceneInventory(page);

    // Floor: a fixed orbit camera above the room, outside over the near wall, looking at the middle of the floor.
    await orbitCamera(page, floorCamera.pos, floorCamera.target);
    await settle(page);
    perMode.floor = await readPoints(page, `${tag}-floor`, floor);

    const wallReadings: Record<string, unknown> = {};
    for (const w of walls) {
      const back = Math.max(0.3, w.exit - 0.35);
      const camPos: Vec3 = [r3(w.p[0] + w.normal[0] * back), 1.6, r3(w.p[1] + w.normal[1] * back)];
      await walkCamera(page, camPos, [w.p[0], 1.2, w.p[1]]);
      await settle(page);
      wallReadings[`W${w.index}`] = await readPoints(
        page,
        `${tag}-wall${w.index}`,
        heights.map((h) => ({
          name: `h${h}`,
          at: [r3(w.p[0] + w.normal[0] * 0.03), h, r3(w.p[1] + w.normal[1] * 0.03)] as Vec3,
        })),
      );
    }
    perMode.walls = wallReadings;

    // Ceiling: camera inside at 1.4 m, up to 1.8 m beside the point toward the room centre, looking up at it.
    const toCentre: Pt = [bounds.cx - ceilingPoint[0], bounds.cz - ceilingPoint[2]];
    const norm = Math.hypot(toCentre[0], toCentre[1]) || 1;
    let side = 1.8;
    const camFor = (s: number): Pt => [
      ceilingPoint[0] + (toCentre[0] / norm) * s,
      ceilingPoint[2] + (toCentre[1] / norm) * s,
    ];
    while (
      side > 0.5 &&
      (!inside(polygon, ...camFor(side)) || edgeDistance(polygon, ...camFor(side)) < 0.3)
    )
      side -= 0.1;
    const camAt = camFor(side);
    await walkCamera(page, [r3(camAt[0]), 1.4, r3(camAt[1])], ceilingPoint);
    await settle(page);
    perMode.ceiling = await readPoints(page, `${tag}-ceiling`, [
      { name: 'C-point', at: ceilingPoint },
    ]);
    scene[mode] = perMode;
  }

  // Colour reference (not a baseline of anything shipped): every default spot at 6500 K (kelvinToHex = near white), night, same floor camera.
  // The floor itself is orange oak, so its R/B under a neutral lamp is the lowest R/B any spot colour change can reach on this floor.
  await page.evaluate(
    (ids) => {
      const state = (window as any).__store.getState();
      for (const id of ids) state.setFixtureLight(id, { colorTemp: 6500 }, { transient: false });
    },
    items.map((it) => it.id),
  );
  await setMode(page, 'night');
  await orbitCamera(page, floorCamera.pos, floorCamera.target);
  await settle(page);
  result.neutralReference6500K = {
    lightColorHex: kelvinToHex(6500),
    night: {
      floor: await readPoints(page, `${project}-${roomKey}-night-neutral6500-floor`, floor),
    },
  };

  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(`${DATA_DIR}${project}-${roomKey}.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`CV220 ${project} ${roomKey}: ${JSON.stringify(summary(result))}`);
  return result;
}

function summary(result: any) {
  const inv = result.inventory;
  return {
    tier: inv.tier,
    spots: inv.spotCount,
    lit: inv.litIds.length,
    merged: inv.mergedIds.length,
    glowOnly: inv.glowOnlyIds.length,
    underSpot: {
      night: result.scene.night.floor['F-underSpot'],
      day: result.scene.day.floor['F-underSpot'],
    },
  };
}

test.describe('CV2-20 P0 pixel baseline', () => {
  // CV220_ROOMS=over-budget (comma list) re-runs only those rooms, for the A/B checks of 20b.
  const wanted = (key: string) => !process.env.CV220_ROOMS || process.env.CV220_ROOMS.split(',').includes(key);
  test('the template room', async ({ page }, testInfo) => {
    test.skip(!wanted('template'));
    const { room } = await templateRoom(page);
    await measureRoom(page, room, 'template', testInfo.project.name);
  });

  test('the over-budget 6 x 5 m room', async ({ page }, testInfo) => {
    test.skip(!wanted('over-budget'));
    const { room } = await overBudgetRoom(page);
    await measureRoom(page, room, 'over-budget', testInfo.project.name);
  });
});

export type { SceneDocument };
