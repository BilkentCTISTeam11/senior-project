import { expect, test, type Page } from '@playwright/test';
import { premiumCustomer, seedTwoLevelHome, signIn, straightStair } from './homeSeed';
import { keepModuleEntries } from './moduleEntries';
import { openEditor, openHub, store, viewOffset, waitForR3f } from './storageEditor';

test.beforeEach(keepModuleEntries);

// Headless Chromium renders in software by default; `S8_GPU=1` (local, macOS) draws on the GPU for screenshots and a cooler run.
if (process.env.S8_GPU) test.use({ launchOptions: { args: ['--use-angle=metal'] } });

/**
 * CV3-11-8 (spec §9 S8, §7): the built-in lighting extras end to end on a real API with LIGHT_LINES_ENABLED, DESIGN_ZONES_ENABLED,
 * DESIGN_WALLS_ENABLED and WALL_TREATMENTS_ENABLED on (no catalogue seed needed). It writes users, homes and designs into that API's
 * database, so it runs only with E2E_BASE_URL naming a server you picked for it. The room is the stair hall of a two-level home (8 x 4 m, a straight stair), so the step
 * light is covered too; its ceiling frame with a lip is written through the room API (the cove needs it). Desktop and `iphone`.
 * `S8_SHOTS=<dir>` also writes screenshots for the validation doc; `S8_GPU=1` renders on the GPU.
 */

const SHOTS = process.env.S8_SHOTS;
const LIP = { width: 0.3, elevation: 0.12, profile: [{ run: 0, drop: 0.12 }, { run: 0.2, drop: 0.12 }, { run: 0.1, drop: 0.12, thickness: 0.03 }] };

interface Line { id: string; kind: string; type?: string; mode?: string; side?: string; host?: Record<string, unknown>; panel?: { style: string; led?: string }; recesses?: Record<string, unknown>[] }
interface Perf { zones: number; calls: number; triangles: number; textureBytes: number; byZone: Record<string, { calls: number; triangles: number; panel: number; lining: number; led: number }>; lightLines: { calls: number; tris: number } }

const zones = (page: Page) => store<Line[]>(page, 'return JSON.parse(JSON.stringify(s.getState().scene.designZones ?? []));');
const lines = async (page: Page) => (await zones(page)).filter((z) => z.kind === 'LIGHT_LINE' || z.kind === 'STAIR_LIGHT');
const ofType = async (page: Page, type: string) => (await lines(page)).filter((l) => l.type === type);
const stairLights = async (page: Page) => (await zones(page)).filter((z) => z.kind === 'STAIR_LIGHT');
const ledFlag = (page: Page) => store<boolean | null>(page, 'return s.getState().scene.lighting.builtInLedOn ?? null;');
const blocks = (page: Page) => store<string[]>(page, "return (s.getState().validation?.issues ?? []).filter((i) => i.severity === 'BLOCK').map((i) => i.code);");
const sheetOf = (page: Page, sheet: string | null) => store(page, 's.getState().openSheet(arg)', sheet);

const settle = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

async function wallPerf(page: Page): Promise<Perf> {
  await settle(page);
  return page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as { __wallPerf?: Perf }).__wallPerf ?? null)) as Perf);
}

/** The light meshes live in the scene (the stair ones are not in `__wallPerf`): triangles and the strip glow. */
const lightMeshes = (page: Page) =>
  page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { scene } = _roots.get(document.querySelector('canvas')).store.getState();
    const out: Record<string, { tris: number; shown: number; glow: number | null; visible: boolean }> = {};
    scene.traverse((o: { name: string; isMesh?: boolean; visible: boolean; geometry: { index: { count: number; array: ArrayLike<number> } | null; attributes: { position: { count: number } } }; material: { emissiveIntensity?: number } }) => {
      if (!o.isMesh || !/^(light-line|stair-light)-/.test(o.name)) return;
      const g = o.geometry;
      // `shown` leaves out the triangles blanked to zero area (a part on a faded wall).
      const index = g.index?.array;
      let shown = 0;
      if (index) for (let i = 0; i < index.length; i += 3) if (index[i] !== index[i + 1] || index[i + 1] !== index[i + 2]) shown++;
      const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
      out[o.name] = { tris, shown: index ? shown : tris, glow: o.material.emissiveIntensity ?? null, visible: o.visible };
    });
    return out;
  });

async function shot(page: Page, name: string, project: string) {
  if (!SHOTS) return;
  await settle(page);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${SHOTS}/s8-${name}-${project}.jpg`, type: 'jpeg', quality: 80, scale: 'css' });
}

/** A still view from inside the room, in room coordinates relative to the floor's min corner. */
async function look(page: Page, pos: [number, number, number], target: [number, number, number], fov = 75) {
  await page.evaluate(
    async ({ pos, target, fov }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const polygon = useEditorStore.getState().room.floorPolygon as [number, number][];
      const x0 = Math.min(...polygon.map((p) => p[0])), z0 = Math.min(...polygon.map((p) => p[1]));
      const root = _roots.get(document.querySelector('canvas')).store.getState();
      if (root.controls) {
        root.controls.enabled = false;
        root.controls.minDistance = 0;
        root.controls.maxPolarAngle = Math.PI;
        root.controls.target.set(x0 + target[0], target[1], z0 + target[2]);
      }
      root.camera.fov = fov;
      root.camera.position.set(x0 + pos[0], pos[1], z0 + pos[2]);
      root.camera.lookAt(x0 + target[0], target[1], z0 + target[2]);
      root.camera.updateProjectionMatrix();
      root.controls?.update();
      root.invalidate();
    },
    { pos, target, fov },
  );
  await settle(page);
}

/** A tap on the slot's plan at a point given in metres from the floor's min corner. */
async function tapPlan(page: Page, x: number, z: number) {
  const svg = page.getByTestId('light-lines-slot-pick').getByTestId('kitchen-plan-picker');
  await svg.scrollIntoViewIfNeeded();
  const point = await svg.evaluate(
    async (el, { x, z }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const polygon = useEditorStore.getState().room.floorPolygon as [number, number][];
      const p = new DOMPoint(Math.min(...polygon.map((q) => q[0])) + x, Math.min(...polygon.map((q) => q[1])) + z).matrixTransform((el as SVGSVGElement).getScreenCTM()!);
      return { x: p.x, y: p.y };
    },
    { x, z },
  );
  await page.mouse.click(point.x, point.y);
}

async function drawSlot(page: Page, a: [number, number], b: [number, number], count: number) {
  await page.getByTestId('light-lines-slot-new').click();
  await tapPlan(page, ...a);
  await tapPlan(page, ...b);
  await expect.poll(async () => (await ofType(page, 'SLOT')).length).toBe(count);
}

async function pickWall(page: Page, card: 'gap' | 'washer', wall: number, edge?: 'Zemin') {
  await page.getByTestId(`light-lines-${card}-new`).click();
  const picker = page.getByTestId(card === 'gap' ? 'light-lines-pick' : 'light-lines-washer-pick');
  if (edge) await picker.getByRole('radio', { name: edge }).click();
  await picker.getByRole('button', { name: new RegExp(`^Duvar ${wall} ·`) }).click();
}

/** The section must not be wider than the sheet it sits in (phone width). */
async function noSideScroll(page: Page, testId: string) {
  const over = await page.getByTestId(testId).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const wide = [...el.querySelectorAll('button, p, span, li')]
      .map((c) => ({ text: (c.textContent ?? '').trim().slice(0, 40), r: c.getBoundingClientRect() }))
      .filter((c) => c.r.width > 1 && (c.r.right > box.right + 1 || c.r.left < box.left - 1))
      .map((c) => c.text);
    return { wide, right: box.right, view: window.innerWidth, page: document.documentElement.scrollWidth };
  });
  expect(over.wide, `${testId} children outside it`).toEqual([]);
  expect(over.right).toBeLessThanOrEqual(over.view + 0.5);
  expect(over.page).toBeLessThanOrEqual(over.view);
}

async function save(page: Page, designId: string) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`) && r.request().postDataJSON()?.autosave !== true);
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  const response = await saved;
  expect(response.ok(), `${response.status()} ${await response.text()}`).toBeTruthy();
}

async function patchRoom(page: Page, roomId: string, headers: Record<string, string>, data: Record<string, unknown>) {
  const current = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as { updatedAt: string };
  const response = await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: { baseUpdatedAt: current.updatedAt, shapes: 5, ...data } });
  expect(response.ok(), `${response.status()} ${await response.text()}`).toBeTruthy();
}

/** The stair hall of a fresh two-level home, with the lipped ceiling frame and one design, the browser signed in. */
async function seedHall(page: Page) {
  const customer = await premiumCustomer(page.request, 'e2e-light-lines');
  const home = await seedTwoLevelHome(page.request, customer);
  const read = (await (await page.request.get(`/api/v1/homes/${home.homeId}`, { headers: customer.headers })).json()) as { spaces: { id: string; room: { id: string } }[] };
  const roomId = read.spaces.find((s) => s.id === home.hallId)!.room.id;
  await patchRoom(page, roomId, customer.headers, { ceilingFrame: LIP });
  const design = await page.request.post('/api/v1/designs', { headers: customer.headers, data: { roomId, name: 'Işık tasarımı' } });
  expect(design.ok(), await design.text()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  await signIn(page, customer);
  return { customer, home, roomId, designId };
}

async function openLights(page: Page) {
  await sheetOf(page, 'lighting');
  const section = page.getByTestId('light-lines');
  await expect(section).toBeVisible();
  // The step light card appears once the home's stairs are read.
  await expect(page.getByTestId('light-lines-stair')).toBeVisible({ timeout: 30_000 });
  return section;
}

// eslint-disable-next-line no-empty-pattern -- Playwright needs the destructured fixtures argument
test.beforeAll(({}, info) => {
  test.skip(!process.env.E2E_BASE_URL, 'writes into the API database behind the web server: set E2E_BASE_URL to a server meant for e2e');
  test.skip(info.project.name === 'mobile', 'the phone path runs on the iphone project');
});

test('cove, shadow gap, 2 slots, washer over a lambri, a niche with all extras, step light: §7 budget, Gizli LED, cost, save + reload', async ({ page }, info) => {
  test.setTimeout(240_000);
  const project = info.project.name;
  const { designId } = await seedHall(page);
  await openEditor(page, designId, '?perf=1');

  // Lambri (full height, SLAT) on wall 3, then a niche with 2 shelves and the top strip.
  const hub = await openHub(page);
  await hub.getByTestId('hub-card-wainscot').click();
  const tool = page.getByTestId('wall-tool-sheet');
  await expect(tool).toBeVisible();
  await tool.getByRole('button', { name: /^Duvar 3 ·/ }).click();
  await expect.poll(async () => (await zones(page)).filter((z) => z.panel).length).toBe(1);
  await tool.getByTestId('wall-recess-add').click();
  const niche = async () => (await zones(page)).find((z) => z.panel)!.recesses?.[0];
  await expect.poll(async () => !!(await niche())).toBe(true);
  const shelves = tool.getByTestId('wall-recess-shelves');
  await shelves.getByRole('button').nth(1).click();
  await shelves.getByRole('button').nth(1).click();
  await tool.getByTestId('wall-recess-led').click();
  await expect.poll(async () => (await niche())?.led).toBe(true);
  const lambriId = (await zones(page)).find((z) => z.panel)!.id;
  await expect.poll(async () => (await wallPerf(page))?.byZone[lambriId]?.led ?? 0).toBeGreaterThan(0);
  const wallTextureBytes = (await wallPerf(page)).textureBytes;
  const plainNiche = (await wallPerf(page)).byZone[lambriId]!;
  for (const id of ['wall-recess-led-sides', 'wall-recess-led-shelves', 'wall-recess-back-glow']) await tool.getByTestId(id).click();
  await expect.poll(async () => niche()).toMatchObject({ shelves: 2, led: true, ledSides: true, ledShelves: true, backGlow: true });
  await expect.poll(async () => (await wallPerf(page)).byZone[lambriId]!.triangles).toBeGreaterThan(plainNiche.triangles);
  const fullNiche = (await wallPerf(page)).byZone[lambriId]!;
  console.log(`[s8 ${project}] niche zone plain ${JSON.stringify(plainNiche)} all extras ${JSON.stringify(fullNiche)}`);
  expect(fullNiche.calls - plainNiche.calls, 'recess extras add no draw calls').toBeLessThanOrEqual(0);
  expect(fullNiche.triangles - plainNiche.triangles, 'recess extras tris per zone').toBeLessThanOrEqual(300);
  await expect(tool.getByTestId('wall-tool-notice')).toHaveCount(0);
  await noSideScroll(page, 'wall-tool-sheet');
  await tool.getByTestId('wall-recess-back-glow').scrollIntoViewIfNeeded();
  await shot(page, 'niche-sheet', project);
  await tool.getByTestId('wall-tool-done').click();
  await expect(tool).toBeHidden();
  await expect.poll(() => viewOffset(page)).toBe(0);

  // The lights sheet: cove, floor shadow gap (a ceiling gap is refused under a frame), 2 slots, washer, step light.
  const section = await openLights(page);
  await section.getByTestId('light-lines-cove-switch').click();
  await expect.poll(async () => (await ofType(page, 'COVE')).length).toBe(1);
  await pickWall(page, 'gap', 1, 'Zemin');
  await expect.poll(async () => (await ofType(page, 'SHADOW_GAP')).length).toBe(1);
  // The seed door sits 0.5-1.4 m along wall 1: the gap takes the longer stretch, from the jamb to the corner.
  expect((await ofType(page, 'SHADOW_GAP'))[0]!.host).toMatchObject({ from: 1.4, to: 8 });
  await shot(page, 'lines-cove-gap', project);
  await drawSlot(page, [5, 0.8], [7, 0.8], 1);
  await drawSlot(page, [5, 3.2], [7, 3.2], 2);
  await section.getByTestId('light-lines-slot-new').click();
  await tapPlan(page, 5, 2);
  await expect(page.getByTestId('light-lines-slot-readout')).toContainText('cm');
  await shot(page, 'slot-draw', project);
  await page.getByTestId('light-lines-slot-pick').getByRole('button', { name: 'Vazgeç' }).click();
  await pickWall(page, 'washer', 3);
  await expect.poll(async () => (await ofType(page, 'WASHER')).length).toBe(1);
  const stairSwitch = section.getByTestId('light-lines-stair').getByRole('switch');
  await stairSwitch.scrollIntoViewIfNeeded();
  await stairSwitch.click();
  await expect.poll(async () => (await stairLights(page)).length).toBe(1);
  expect((await stairLights(page))[0]).toMatchObject({ mode: 'NOSING', every: 1 });
  await expect(section.getByTestId('light-lines-notice')).toHaveCount(0);
  expect(await blocks(page)).toEqual([]);
  await noSideScroll(page, 'light-lines');
  await shot(page, 'lines-stair', project);
  // 5 light lines + 1 step light + the niche's top, 2 sides, 2 shelves and back glow.
  await expect(page.getByTestId('built-in-led')).toContainText(/(?<!\d)12 şerit\b/);

  // §7 budget with everything on.
  await expect.poll(async () => Object.keys(await lightMeshes(page)).includes('stair-light-strips')).toBe(true);
  const on = await wallPerf(page);
  const meshesOn = await lightMeshes(page);
  const stair = Object.entries(meshesOn).filter(([name]) => name.startsWith('stair-light'));
  const stairTris = stair.reduce((n, [, m]) => n + m.tris, 0);
  console.log(`[s8 ${project}] wall-perf on ${JSON.stringify(on)}`);
  console.log(`[s8 ${project}] meshes on ${JSON.stringify(meshesOn)}`);
  console.log(`[s8 ${project}] lines ${JSON.stringify(on.lightLines)} stair calls ${stair.length} tris ${stairTris}`);
  expect(on.lightLines.calls, 'light line calls (strips + profiles 2, wash 1, faces 1)').toBeLessThanOrEqual(4);
  expect(meshesOn['light-line-strips']!.tris + meshesOn['light-line-profile']!.tris, 'strips + profiles').toBeLessThanOrEqual(2000);
  for (const name of ['light-line-strips', 'light-line-faces', 'stair-light-strips']) expect(meshesOn[name]!.glow, `${name} lit`).toBeCloseTo(2.2);
  expect(meshesOn['light-line-wash']!.tris).toBeLessThanOrEqual(400);
  expect(meshesOn['light-line-faces']!.tris).toBeLessThanOrEqual(200);
  expect(stair.length).toBeLessThanOrEqual(2);
  expect(stairTris).toBeLessThanOrEqual(1000);
  expect(on.lightLines.calls + stair.length, 'room cap, calls').toBeLessThanOrEqual(6);
  expect(on.lightLines.tris + stairTris + (fullNiche.triangles - plainNiche.triangles), 'room cap, tris').toBeLessThanOrEqual(4000);
  // `textureBytes` counts the wall zones' textures only (not the light lines' 1 x 64 gradient): the lines must not change it.
  expect(on.textureBytes, 'wall-zone textures unchanged by the lines').toBe(wallTextureBytes);

  // 3D views, night, LED on.
  await sheetOf(page, null);
  await expect.poll(() => viewOffset(page)).toBe(0);
  const views = async (state: string) => {
    await look(page, [7.7, 1.5, 0.3], [2.5, 1.2, 4], 80);
    await shot(page, `3d-lambri-washer-${state}`, project);
    await look(page, [7.6, 1.5, 3.4], [2, 1.1, 1], 80);
    await shot(page, `3d-stair-${state}`, project);
    await look(page, [0.5, 0.8, 3.6], [7, 2.5, 0.5], 80);
    await shot(page, `3d-ceiling-${state}`, project);
  };
  await views('day-led-on');
  await store(page, "s.getState().setExteriorLight({ mode: 'MOON' });");
  await store(page, "const st = s.getState(); s.setState({ scene: { ...st.scene, lighting: { ...st.scene.lighting, preset: 'DIM' } } });");
  await views('night-led-on');
  // Up at the slot at z = 0.8, and at the washer beside the slot at z = 3.2.
  await look(page, [4.4, 1.4, 1.9], [6, 2.6, 0.8], 55);
  await shot(page, '3d-slot-closeup', project);
  await look(page, [4.4, 1.4, 2.2], [6, 2.6, 3.5], 55);
  await shot(page, '3d-slot-washer-closeup', project);

  // "Gizli LED" off: flag stored, washes gone, every strip dark; on again removes the key.
  await sheetOf(page, 'lighting');
  const toggle = page.getByRole('switch', { name: "Gizli LED'i aç/kapat" });
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await expect.poll(() => ledFlag(page)).toBe(false);
  await expect.poll(async () => Object.keys(await lightMeshes(page)).filter((n) => n.endsWith('-wash'))).toEqual([]);
  const meshesOff = await lightMeshes(page);
  console.log(`[s8 ${project}] meshes off ${JSON.stringify(meshesOff)}`);
  for (const name of ['light-line-strips', 'light-line-faces', 'stair-light-strips']) expect(meshesOff[name]!.glow, `${name} dark`).toBe(0);
  const off = await wallPerf(page);
  console.log(`[s8 ${project}] wall-perf off ${JSON.stringify({ calls: off.calls, triangles: off.triangles, lightLines: off.lightLines })}`);
  expect(off.lightLines.calls).toBeLessThan(on.lightLines.calls);
  await sheetOf(page, null);
  await expect.poll(() => viewOffset(page)).toBe(0);
  await look(page, [7.6, 1.5, 3.4], [2, 1.1, 1], 80);
  await shot(page, '3d-stair-night-led-off', project);
  await look(page, [7.7, 1.5, 0.3], [2.5, 1.2, 4], 80);
  await shot(page, '3d-lambri-washer-night-led-off', project);
  await sheetOf(page, 'lighting');
  await toggle.click();
  await expect.poll(() => ledFlag(page)).toBe(null);
  await expect.poll(async () => (await wallPerf(page)).lightLines).toEqual(on.lightLines);
  await expect.poll(async () => (await lightMeshes(page))['stair-light-strips']!.glow).toBeGreaterThan(0);

  // Step light as wall spots.
  const card = page.getByTestId('light-lines-stair');
  await card.getByRole('button', { name: 'Duvar spotu' }).scrollIntoViewIfNeeded();
  await card.getByRole('button', { name: 'Duvar spotu' }).click();
  // The hall's stair stands free: refused, the stored light stays as it was.
  await expect(card.getByTestId('light-lines-notice')).toHaveAttribute('data-code', 'STAIR_LIGHT_NO_WALL');
  expect((await stairLights(page))[0]).toMatchObject({ mode: 'NOSING' });
  await shot(page, 'stair-wall-spot-refused', project);

  // The cost summary: the lighting group with a step light row.
  await sheetOf(page, 'cost');
  const cost = page.getByTestId('cost-estimate-lighting');
  await expect(cost).toBeVisible();
  await cost.scrollIntoViewIfNeeded();
  await expect(cost.getByTestId('cost-estimate-wall-line').filter({ hasText: 'Basamak ışığı' })).toHaveCount(1);
  console.log(`[s8 ${project}] cost ${(await cost.innerText()).replace(/\n+/g, ' | ')}`);
  await noSideScroll(page, 'cost-estimate-lighting');
  await shot(page, 'cost', project);

  // Saved with the LED off, so the reload proves the flag too. The prices stay as they were with it on.
  const lit = await cost.innerText();
  await store(page, 's.getState().setBuiltInLedOn(false);');
  await expect.poll(() => ledFlag(page)).toBe(false);
  await expect.poll(() => cost.innerText()).toBe(lit);
  await sheetOf(page, null);
  const saved = await zones(page);
  await save(page, designId);
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
  await expect.poll(async () => (await zones(page)).length, { timeout: 30_000 }).toBe(saved.length);
  expect(await zones(page)).toEqual(saved);
  expect(await ledFlag(page)).toBe(false);
  expect(await blocks(page)).toEqual([]);
  await expect.poll(async () => Object.keys(await lightMeshes(page)).includes('stair-light-strips'), { timeout: 30_000 }).toBe(true);
  const meshesBack = await lightMeshes(page);
  for (const name of ['light-line-strips', 'light-line-faces', 'stair-light-strips']) expect(meshesBack[name]!.glow, `${name} still dark after the reload`).toBe(0);
  await expect.poll(async () => (await wallPerf(page)).lightLines).toEqual(off.lightLines);
  const back = await wallPerf(page);
  console.log(`[s8 ${project}] wall-perf reload (LED off) ${JSON.stringify({ calls: back.calls, lightLines: back.lightLines })}`);
});

test('remove lines, the stair editor note, an orphaned step light and cove', async ({ page }, info) => {
  test.setTimeout(240_000);
  const project = info.project.name;
  const { customer, home, roomId, designId } = await seedHall(page);
  await openEditor(page, designId, '?perf=1');

  let section = await openLights(page);
  await section.getByTestId('light-lines-cove-switch').click();
  await pickWall(page, 'gap', 1, 'Zemin');
  await drawSlot(page, [5, 0.8], [7, 0.8], 1);
  await pickWall(page, 'washer', 3);
  await section.getByTestId('light-lines-stair').getByRole('switch').click();
  await expect.poll(async () => (await lines(page)).length).toBe(5);

  // Remove: gap, washer and slot through their own "Kaldır".
  await section.getByTestId('light-lines-washer-remove').click();
  await expect.poll(async () => (await ofType(page, 'WASHER')).length).toBe(0);
  const gapChip = section.getByTestId('light-lines-gap-1');
  if ((await gapChip.getAttribute('aria-pressed')) !== 'true') await gapChip.click();
  await section.getByTestId('light-lines-remove').click();
  await expect.poll(async () => (await ofType(page, 'SHADOW_GAP')).length).toBe(0);
  const slotChip = section.getByTestId('light-lines-slot-1');
  if ((await slotChip.getAttribute('aria-pressed')) !== 'true') await slotChip.click();
  await section.getByTestId('light-lines-slot-remove').click();
  await expect.poll(async () => (await ofType(page, 'SLOT')).length).toBe(0);
  expect((await lines(page)).length).toBe(2);
  await sheetOf(page, null);
  await save(page, designId);

  // The stair editor points back to the design (same SPA session as the editor).
  await page.evaluate((path) => {
    history.pushState({}, '', path);
    dispatchEvent(new PopStateEvent('popstate'));
  }, `/homes/${home.homeId}`);
  await page.getByRole('tab', { name: 'Plan' }).click();
  await page.getByTestId(`stair-edit-${home.stairId}`).click();
  const note = page.getByTestId('stair-light-note');
  await expect(note).toHaveText('Merdiven ışığı tasarımda ayarlanır');
  await note.scrollIntoViewIfNeeded();
  await shot(page, 'stair-editor-note', project);

  // The stair moved against wall 3: now a wall spot has its wall.
  const moved = await page.request.patch(`/api/v1/homes/${home.homeId}/connections/${home.stairId}`, { headers: customer.headers, data: { params: straightStair([1, 3.5]) } });
  expect(moved.ok(), `${moved.status()} ${await moved.text()}`).toBeTruthy();
  await openEditor(page, designId, '?perf=1');
  section = await openLights(page);
  const card = section.getByTestId('light-lines-stair');
  await card.getByRole('button', { name: 'Duvar spotu' }).click();
  await expect.poll(async () => (await stairLights(page))[0]?.mode).toBe('WALL_SPOT');
  await expect(card.getByTestId('light-lines-notice')).toHaveCount(0);
  console.log(`[s8 ${project}] wall spot ${JSON.stringify((await stairLights(page))[0])} meshes ${JSON.stringify(await lightMeshes(page))}`);
  await card.getByRole('group').scrollIntoViewIfNeeded();
  await noSideScroll(page, 'light-lines');
  await shot(page, 'stair-wall-spot-card', project);
  await sheetOf(page, 'cost');
  const row = page.getByTestId('cost-estimate-lighting').getByTestId('cost-estimate-wall-line').filter({ hasText: 'Basamak ışığı' });
  await expect(row).toContainText('adet');
  console.log(`[s8 ${project}] wall spot cost ${(await row.innerText()).replace(/\n+/g, ' | ')}`);
  await sheetOf(page, null);
  await expect.poll(() => viewOffset(page)).toBe(0);
  await look(page, [3, 1.5, 0.6], [2.6, 1.2, 4], 75);
  await shot(page, '3d-stair-wall-spot', project);
  const spots = async () => (await lightMeshes(page))['stair-light-strips']!;
  await expect.poll(async () => (await spots()).shown).toBe((await spots()).tris);
  // From outside, through the spots' wall: it fades in the dollhouse view and its spots go with it.
  await look(page, [3, 3.4, 9], [3, 0.8, 2], 60);
  await expect.poll(async () => (await spots()).shown).toBe(0);
  await shot(page, '3d-stair-wall-spot-faded', project);

  // The stair and the frame go away underneath the stored lights.
  const removed = await page.request.delete(`/api/v1/homes/${home.homeId}/connections/${home.stairId}`, { headers: customer.headers });
  expect(removed.ok(), `${removed.status()} ${await removed.text()}`).toBeTruthy();
  await patchRoom(page, roomId, customer.headers, { ceilingFrame: null });
  await openEditor(page, designId, '?perf=1');
  await sheetOf(page, 'lighting');
  section = page.getByTestId('light-lines');
  const orphan = section.getByTestId('light-lines-stair-orphan');
  await expect(orphan).toBeVisible({ timeout: 30_000 });
  const cove = section.getByTestId('light-lines-cove');
  console.log(`[s8 ${project}] orphan stair "${(await orphan.innerText()).replace(/\n+/g, ' | ')}"`);
  console.log(`[s8 ${project}] orphan cove "${(await cove.innerText()).replace(/\n+/g, ' | ')}" blocks ${JSON.stringify(await blocks(page))}`);
  await noSideScroll(page, 'light-lines');
  await orphan.scrollIntoViewIfNeeded();
  await shot(page, 'orphan', project);
  expect(Object.keys(await lightMeshes(page)), 'nothing drawn for an orphan').toEqual([]);

  await section.getByTestId('light-lines-orphan').getByRole('button', { name: 'Kaldır' }).click();
  await expect.poll(async () => (await ofType(page, 'COVE')).length).toBe(0);
  await orphan.getByRole('button', { name: 'Kaldır' }).click();
  await expect.poll(async () => (await lines(page)).length).toBe(0);
  await expect(section.getByTestId('light-lines-stair')).toHaveCount(0);
  await sheetOf(page, null);
  await save(page, designId);
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await waitForR3f(page);
  expect(await lines(page)).toEqual([]);
});
