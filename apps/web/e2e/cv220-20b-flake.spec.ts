/* eslint-disable @typescript-eslint/no-explicit-any -- diagnostic probe: loose three.js/store access inside page.evaluate */
/**
 * CV2-20 20b: the iPhone-profile WebKit "bare background" state of the evidence phase (spec 14.16.9, open item). Reproduces the phase on its own
 * and, when the viewport draws nothing but the background, dumps the render loop, the lights and the GL state and tries the recovery
 * (every shadow map flagged for update + invalidate). Variants: FLAKE_SKIP_SHEET=1 (never open the Lighting sheet), FLAKE_SKIP_LAMPS_OFF=1.
 * Runs only through the reviewed runner with CV220_SPEC=cv220-20b-flake.spec.ts.
 *
 * S7-07d check: lighting shows only in a bake, and this phase applies none, so the switched-on spot's flush disc keeps `colorWrite: false`
 * (and draws no halo) here. The bare test does not depend on it: the sampled pixel is the floor beside the spot, seen from above the
 * ceiling, where the downward-facing disc is never drawn. The result records the disc's `colorWrite` so a run shows the gate state.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const model = (name: string) => fileURLToPath(new URL(`../../../seed/assets/models/${name}`, import.meta.url));
const EVIDENCE_DIR = process.env.CV220_EVIDENCE_DIR ?? '/tmp';

test.beforeEach(({ page }) => {
  test.skip(process.env.CV220_REVIEWED !== '1', 'Run only with the reviewed runner');
  return page.route('**/cv216c2-assets/**', (route) =>
    route.fulfill({
      path: model(route.request().url().includes('spot') ? 'spot-recessed.glb' : 'nightstand.glb'),
      contentType: 'model/gltf-binary',
    }),
  );
});

async function freshUser(page: Page) {
  const email = `cv220f-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@test.local`;
  const response = await page.request.post('/api/v1/auth/register', { data: { name: 'CV220 flake', email, password: 'password123', privacyConsent: true } });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = (await response.json()) as { accessToken: string };
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    localStorage.setItem('i18nextLng', 'tr');
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  return { Authorization: `Bearer ${accessToken}` };
}

const frame = (page: Page) => page.evaluate(() => (window as any).__root().gl.info.render.frame as number);

async function orbitCamera(page: Page, pos: number[], target: number[]) {
  await page.evaluate(() => {
    const s = (window as any).__store.getState();
    s.exitWalkthrough?.();
    s.setCameraMode('ORBIT');
  });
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
  await page.waitForTimeout(1500);
}

/** The pixel at the canvas centre (the floor under the lit spot, or the bare background when nothing is drawn). */
async function centre(page: Page) {
  const buffer = await page.locator('canvas').first().screenshot();
  return page.evaluate(async (data) => {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('image'));
      img.src = `data:image/png;base64,${data}`;
    });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(Math.floor(c.width / 2) + 40, Math.floor(c.height / 2) + 40, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!];
  }, buffer.toString('base64'));
}
/** The night background is #bfc0c0: all three channels about equal and bright. */
const isBare = ([r, g, b]: number[]) => Math.abs(r! - g!) < 6 && Math.abs(g! - b!) < 6 && r! > 170;

test('20b flake: the evidence phase on its own', async ({ page }, info) => {
  test.setTimeout(240_000);
  const headers = await freshUser(page);
  const room = (await (await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'CV220 flake', width: 6, depth: 5, ceilingHeight: 2.7 } })).json()) as { id: string };
  const design = (await (await page.request.post('/api/v1/designs', { headers, data: { roomId: room.id, name: 'CV220 flake' } })).json()) as { id: string };
  await page.goto(`/editor/${design.id}?newRoom=1`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const resources = performance.getEntriesByType('resource').map((e) => e.name);
          const fiber = resources.find((n) => n.includes('/@react-three_fiber.js'));
          const storePath = resources.find((n) => n.includes('/src/editor/editor.store.ts'));
          if (!fiber || !storePath) return false;
          const { _roots } = await import(/* @vite-ignore */ fiber);
          const { useEditorStore } = await import(/* @vite-ignore */ storePath);
          const w = window as any;
          w.__store = useEditorStore;
          w.__root = () => _roots.get(document.querySelector('canvas'))?.store.getState();
          const canvas = document.querySelector('canvas')!;
          w.__events = [];
          canvas.addEventListener('webglcontextlost', () => w.__events.push('lost'));
          canvas.addEventListener('webglcontextrestored', () => w.__events.push('restored'));
          return !!w.__root()?.scene && useEditorStore.getState().scene.items.length > 5;
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
  await page.waitForTimeout(2500);

  if (!process.env.FLAKE_SKIP_SHEET) {
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
    await expect(panel).toBeVisible();
    await page.waitForTimeout(3000);
    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  }
  const first = await page.evaluate(() => (window as any).__store.getState().scene.items.map((i: any) => ({ id: i.id, x: i.position.x, z: i.position.z })));
  const spot = first.slice().sort((a: any, b: any) => Math.hypot(a.x - 3, a.z - 2.5) - Math.hypot(b.x - 3, b.z - 2.5))[0]!;
  await page.evaluate(() => (window as any).__store.getState().select(null));
  await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  await page.evaluate(() => (window as any).__store.getState().setExteriorLight({ mode: 'MOON', intensity: 0.1, colorTemp: 6500 }, { transient: false }));
  await page.waitForTimeout(800);
  if (!process.env.FLAKE_SKIP_LAMPS_OFF) await page.evaluate(() => (window as any).__store.getState().setAllFixturesOn(false));
  await page.evaluate(({ id }) => {
    const st = (window as any).__store.getState();
    st.setFixtureLight(id, { on: true, beam: 60, optic: 'OVAL' });
    st.rotateItem(id, Math.PI / 4);
  }, spot);
  await orbitCamera(page, [spot.x, 6.2, spot.z + 0.01], [spot.x, 0, spot.z]);
  await page.waitForTimeout(1500);

  const before = await frame(page);
  await page.waitForTimeout(500);
  const after = await frame(page);
  const pixel = await centre(page);
  const bare = isBare(pixel);
  const result: Record<string, unknown> = { project: info.project.name, bare, pixel, frameAdvance: after - before, variant: { skipSheet: !!process.env.FLAKE_SKIP_SHEET, skipLampsOff: !!process.env.FLAKE_SKIP_LAMPS_OFF } };
  // S7-07d: no bake is applied in this phase, so every flush disc is off (colorWrite false), the switched-on spot's too.
  result.discColorWrite = await page.evaluate(() => {
    const out: boolean[] = [];
    (window as any).__root().scene.traverse((o: any) => {
      if (o.isMesh && o.name === 'fixture-disc') out.push(o.material.colorWrite);
    });
    return out;
  });
  if (bare) {
    result.diagnostic = await page.evaluate(() => {
      const w = window as any;
      const r = w.__root();
      const gl = r.gl.getContext() as WebGL2RenderingContext;
      const lights: any[] = [];
      r.scene.traverse((o: any) => {
        if (o.isSpotLight || o.isPointLight)
          lights.push({ t: o.type[0], cast: !!o.castShadow, auto: o.shadow?.autoUpdate, upd: !!o.shadow?.needsUpdate, map: !!o.shadow?.map, cookie: !!o.map, i: +o.intensity.toFixed(2) });
      });
      gl.getError();
      const calls0 = r.gl.info.render.calls;
      r.gl.render(r.scene, r.camera);
      const manual = { calls: r.gl.info.render.calls, error: gl.getError() };
      return { events: w.__events, calls0, manual, lights, programs: r.gl.info.programs.length, frameloop: r.frameloop, lost: gl.isContextLost() };
    });
    result.shell = await page.evaluate(() => {
      const r = (window as any).__root();
      const out: any[] = [];
      r.scene.traverse((o: any) => {
        if (o.isMesh && String(o.name).startsWith('shell')) {
          const m = Array.isArray(o.material) ? o.material[0] : o.material;
          out.push({ name: o.name, visible: o.visible, opacity: m?.opacity, transparent: m?.transparent, side: m?.side, colorWrite: m?.colorWrite, depthWrite: m?.depthWrite, layers: o.layers.mask, rendered: !!(r.gl.properties.get(m)?.currentProgram) });
        }
      });
      return { out, camLayers: r.camera.layers.mask, near: r.camera.near, far: r.camera.far, pos: r.camera.position.toArray() };
    });
    // Which draw raises the GL error: each mesh rendered alone.
    result.culprits = await page.evaluate(() => {
      const r = (window as any).__root();
      const gl = r.gl.getContext() as WebGL2RenderingContext;
      const meshes: any[] = [];
      r.scene.traverse((o: any) => { if (o.isMesh) meshes.push(o); });
      const saved = meshes.map((m) => m.visible);
      const out: Record<string, number> = {};
      const seen = new Set<string>();
      for (const mesh of meshes) {
        const key = `${mesh.name || mesh.geometry?.type}|${mesh.material?.type}|${mesh.material?.name ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        meshes.forEach((m) => (m.visible = false));
        mesh.visible = true;
        gl.getError();
        r.gl.render(r.scene, r.camera);
        const error = gl.getError();
        if (error) out[key] = error;
      }
      meshes.forEach((m, i) => (m.visible = saved[i]));
      return out;
    });
    // Which light setting makes the draw invalid: undo them one at a time.
    result.experiments = await page.evaluate(() => {
      const r = (window as any).__root();
      const gl = r.gl.getContext() as WebGL2RenderingContext;
      const spots: any[] = [];
      r.scene.traverse((o: any) => { if (o.isSpotLight) spots.push(o); });
      const caster = spots.find((l) => l.castShadow);
      const mapped = spots.filter((l) => l.map);
      const probe = () => { gl.getError(); r.gl.render(r.scene, r.camera); return gl.getError(); };
      const out: Record<string, number> = { baseline: probe() };
      if (caster) { caster.castShadow = false; out.noCaster = probe(); caster.castShadow = true; }
      if (caster) {
        const pose = { p: caster.position.toArray(), t: caster.target.position.toArray() };
        out.casterPose = pose as never;
        caster.target.position.set(pose.p[0]!, pose.p[1]! - 1, pose.p[2]!);
        caster.target.updateMatrixWorld();
        out.casterTargetBelow = probe();
        caster.target.position.set(...(pose.t as [number, number, number]));
        caster.target.updateMatrixWorld();
      }
      if (caster) {
        const i0 = caster.intensity;
        caster.intensity = 1; out.casterLit = probe(); caster.intensity = i0;
        const pad = mapped.find((l) => l.map.image.width === 1)?.map;
        caster.map = pad ?? null; out.casterWithPadMap = probe(); caster.map = null;
        const pos = caster.position.toArray();
        caster.position.set(1, 2.4, 1); caster.target.position.set(1, 1.4, 1); caster.target.updateMatrixWorld(); out.casterMovedInRoom = probe();
        caster.position.set(pos[0], pos[1], pos[2]);
      }
      const maps = mapped.map((l) => l.map);
      mapped.forEach((l) => (l.map = null)); out.noMaps = probe();
      if (caster) { caster.castShadow = false; out.noCasterNoMaps = probe(); caster.castShadow = true; }
      mapped.forEach((l, i) => (l.map = maps[i]));
      out.restored = probe();
      return out;
    });
    // More recoveries, each followed by real frames and a pixel read.
    const tryRecovery = async (name: string, fn: () => void) => {
      await page.evaluate(fn);
      await page.waitForTimeout(1000);
      (result.recoveries as Record<string, unknown>)[name] = !isBare(await centre(page));
    };
    result.recoveries = {};
    await tryRecovery('materialsNeedUpdate', () => {
      (window as any).__root().scene.traverse((o: any) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: any) => (m.needsUpdate = true)); });
    });
    await tryRecovery('casterShadowMapRecreated', () => {
      (window as any).__root().scene.traverse((o: any) => {
        if (o.isSpotLight && o.castShadow && o.shadow.map) { o.shadow.map.dispose(); o.shadow.map = null; o.shadow.needsUpdate = true; }
      });
    });
    await tryRecovery('casterCastShadowOffOn', () => {
      (window as any).__root().scene.traverse((o: any) => { if (o.isSpotLight && o.castShadow) { o.castShadow = false; setTimeout(() => (o.castShadow = true), 300); } });
    });
    // The decisive recovery: every shadow map flagged for update, then a frame.
    await page.evaluate(() => {
      const r = (window as any).__root();
      r.scene.traverse((o: any) => { if (o.shadow) o.shadow.needsUpdate = true; });
      r.invalidate();
    });
    await page.waitForTimeout(1200);
    const recovered = await centre(page);
    result.recoveredPixel = recovered;
    result.recovered = !isBare(recovered);
    await page.screenshot({ path: join(EVIDENCE_DIR, `flake-${info.project.name}-bare.png`) });
  }
  console.log('FLAKE', JSON.stringify(result));
  writeFileSync(join(EVIDENCE_DIR, `flake-${info.project.name}.json`), `${JSON.stringify(result, null, 2)}\n`);
  // After the evidence is written: the S7-07d gate is closed in this phase.
  expect(result.discColorWrite as boolean[]).not.toContain(true);
});
