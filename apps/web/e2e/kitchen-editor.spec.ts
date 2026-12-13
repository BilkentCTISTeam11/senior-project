import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

/**
 * CV3-05a2 §9 Playwright (steps 1, 2, 7): the Mutfak tool on a real API with the Renoda line seeded and
 * CUSTOM_FURNITURE_ENABLED on. Room 4.0 × 3.2 m → Özelleştir › Mutfak → walls 1 and 4 (an L) → Solo 70 → Oluştur.
 * Then Ctrl+S (the request declares the scene capabilities) and a reload gives the same runs and members. With the
 * feature off (the design read says so) the tool is not offered.
 */
/**
 * Özelleştir › Özel tasarım reaches the kitchen sheet with either storage flag: with CUSTOM_STORAGE_ENABLED on, the entry opens
 * the CV3-09 hub first and its Mutfak card opens the kitchen sheet (so these specs run on a stack with both flags on too).
 */
async function openKitchenEntry(page: Page) {
  await page.getByRole('menuitem', { name: 'Özel tasarım', exact: true }).click();
  const hub = page.getByTestId('custom-design-hub');
  const sheet = page.getByTestId('kitchen-sheet');
  await expect(hub.or(sheet)).toBeVisible();
  if (await hub.isVisible()) await hub.getByTestId('hub-card-kitchen').click();
  await expect(sheet).toBeVisible();
}

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Kitchen editor', email: `kitchen-editor-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Mutfak', ceilingHeight: 2.6, width: 4, depth: 3.2 } });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Mutfak tasarımı' } });
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth')) localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  return { designId, headers };
}

async function store<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (fn) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    return new Function('s', fn)(useEditorStore);
  }, fn) as Promise<T>;
}

/** The runs and members as stored: kind, wall, fixed end, inset, corners, and per member its product, offset and config. */
const runsOf = (page: Page) =>
  store<string>(
    page,
    `const sc = s.getState().scene;
     return JSON.stringify({
       runs: (sc.kitchenRuns ?? []).map((r) => [r.id, r.kind, r.wall, r.fixedEnd, r.inset, r.corners ?? null, r.worktop ?? null, r.plinth ?? null]).sort(),
       members: sc.items.filter((i) => i.runId).map((i) => [i.id, i.runId, i.productId, i.runOffset, i.config]).sort(),
     });`,
  );

test('Mutfak: an L from the wall picker, created in one step, saved with Ctrl+S and reloaded unchanged', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await openKitchenEntry(page);
  const sheet = page.getByTestId('kitchen-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Mutfak' })).toBeVisible();
  // M9 / review m13: the sheet is non-modal: above the panel the point hits the 3D canvas, not a backdrop.
  await expect(sheet.getByTestId('kitchen-plan-picker')).toBeVisible();
  const panelTop = (await sheet.boundingBox())!.y;
  const hit = await page.evaluate((y) => document.elementFromPoint(window.innerWidth / 2, y)?.tagName, Math.max(80, panelTop - 40));
  expect(hit).toBe('CANVAS');
  // Review m3: on a phone the camera projection is offset by half the measured panel; on desktop not at all.
  const viewOffset = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const camera = _roots.get(document.querySelector('canvas'))?.store.getState().camera;
      return camera?.view?.enabled ? camera.view.offsetY : 0;
    });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  const panelHeight = (await sheet.boundingBox())!.height;
  if (phone) await expect.poll(viewOffset).toBeGreaterThan(Math.round(panelHeight / 2) - 40);
  else expect(await viewOffset()).toBe(0);
  // Q = wall 1 (starts at the origin), P = wall 4: an L.
  await sheet.getByRole('button', { name: /^Duvar 1,/ }).click();
  await sheet.getByRole('button', { name: /^Duvar 4,/ }).click();
  await expect(sheet.getByTestId('kitchen-shape')).toHaveText('L mutfak');
  await sheet.getByRole('button', { name: 'Devam' }).click();
  await expect(sheet.getByRole('group', { name: 'Buzdolabı' }).getByRole('radio', { name: 'Solo' })).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('kitchen-summary')).toContainText('4 dizi');
  // The live ghost: at most one mesh per run kind.
  const ghost = await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const scene = _roots.get(document.querySelector('canvas'))?.store.getState().scene;
    const group = scene?.getObjectByName('kitchen-ghost');
    return group ? group.children.length : -1;
  });
  expect(ghost).toBeGreaterThan(0);
  expect(ghost).toBeLessThanOrEqual(2);
  await sheet.getByTestId('kitchen-create').click();
  await expect(sheet.getByTestId('kitchen-done')).toBeVisible();
  const created = await store<{ base: number; wall: number; blocks: string[]; past: number }>(
    page,
    `const st = s.getState();
     return { base: st.scene.kitchenRuns.filter((r) => r.kind === 'BASE').length, wall: st.scene.kitchenRuns.filter((r) => r.kind === 'WALL').length,
       blocks: st.validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code), past: st.past.length };`,
  );
  expect(created).toEqual({ base: 2, wall: 2, blocks: [], past: 1 });
  const before = await runsOf(page);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  await expect.poll(viewOffset).toBe(0);
  // Ctrl+S, no idle wait: the write declares both scene capabilities.
  const saved = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`));
  const answered = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/v1/designs/${designId}`));
  await page.locator('[data-testid="editor"]').click({ position: { x: 5, y: 300 } }).catch(() => undefined);
  await page.keyboard.press('Control+s');
  const request = await saved;
  expect(request.headers()['x-scene-capabilities'] ?? '').toContain('custom-furniture-v1');
  expect(request.headers()['x-scene-capabilities'] ?? '').toContain('custom-furniture-v2');
  expect((await answered).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => runsOf(page), { timeout: 15_000 }).toEqual(before);
});

test('with custom furniture off the Mutfak tool is not offered', async ({ page }) => {
  const { designId } = await setup(page);
  await page.route(`**/api/v1/designs/${designId}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { features?: Record<string, boolean> };
    await route.fulfill({ response, json: { ...body, features: { ...body.features, customFurniture: false } } });
  });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await expect(page.getByRole('menuitem', { name: 'Zemin' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Özel tasarım', exact: true })).toHaveCount(0);
});

/** The screen point of a member's front centre, and the screen direction of its run's +t (CSS px of the page). */
const screenOf = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    const canvas = document.querySelector('canvas')!;
    const { camera } = _roots.get(canvas).store.getState();
    const st = useEditorStore.getState();
    const item = st.scene.items.find((i: { id: string }) => i.id === id);
    const rect = canvas.getBoundingClientRect();
    const V = camera.position.constructor;
    const toScreen = (x: number, y: number, z: number) => {
      const v = new V(x, y, z).project(camera);
      return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
    };
    const fx = Math.sin(item.rotationY), fz = Math.cos(item.rotationY);
    const c = { x: item.position.x + (fx * item.config.depth) / 2, y: item.position.y + item.config.height / 2, z: item.position.z + (fz * item.config.depth) / 2 };
    // +t along the run: the member's local +x (the wall's dir for a START-fixed run).
    const ax = Math.cos(item.rotationY), az = -Math.sin(item.rotationY);
    const run = st.scene.kitchenRuns.find((r: { id: string }) => r.id === item.runId);
    const sign = run.fixedEnd === 'END' ? -1 : 1;
    const a = toScreen(c.x, c.y, c.z);
    const b = toScreen(c.x + ax * 0.3 * sign, c.y, c.z + az * 0.3 * sign);
    return { x: a.x, y: a.y, dx: (b.x - a.x) / 0.3, dy: (b.y - a.y) / 0.3 };
  }, id);

async function createL(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await openKitchenEntry(page);
  const sheet = page.getByTestId('kitchen-sheet');
  await sheet.getByRole('button', { name: /^Duvar 1,/ }).click();
  await sheet.getByRole('button', { name: /^Duvar 4,/ }).click();
  await sheet.getByRole('button', { name: 'Devam' }).click();
  await sheet.getByTestId('kitchen-create').click();
  await expect(sheet.getByTestId('kitchen-done')).toBeVisible();
  return sheet;
}

/** The Q base run's members (wall 1) as `kind@u` in wall metres. */
const qBase = (page: Page) =>
  store<{ id: string; type: string; u: number; w: number }[]>(
    page,
    `const st = s.getState();
     const wallId = st.room.walls[0].id;
     const run = st.scene.kitchenRuns.find((r) => r.kind === 'BASE' && r.wall.wallId === wallId);
     return st.scene.items.filter((i) => i.runId === run.id).map((i) => ({ id: i.id, type: st.templates.get(i.productId)?.moduleType, u: Math.round((run.inset + i.runOffset) * 1000) / 1000, w: i.config.width })).sort((a, b) => a.u - b.u);`,
  );

test('module editing: delete with close-up, drag along the run, stepper width with undo, insert from a target chip', async ({ page }, info) => {
  test.setTimeout(150_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}?perf=1`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const sheet = await createL(page);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  // Q (wall 1, 4.00 m): L90 | … | sink 80 | … | panel. Delete the sink from its toolbar: the chain after it closes up.
  let q = await qBase(page);
  const sink = q.findIndex((m) => m.type === 'BASE_SINK');
  expect(sink).toBeGreaterThan(0);
  const sinkW = q[sink]!.w;
  await store(page, `s.getState().select(${JSON.stringify(q[sink]!.id)});`);
  await page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Kaldır' }).click();
  const closed = await qBase(page);
  expect(closed.map((m) => m.u)).toEqual([...q.slice(0, sink).map((m) => m.u), ...q.slice(sink + 1).map((m) => Math.round((m.u - sinkW) * 1000) / 1000)]);
  q = closed;
  // The end panel goes too, so the last module has room to move along the run.
  await store(page, `s.getState().removeModule(${JSON.stringify(q[q.length - 1]!.id)});`);
  q = await qBase(page);
  const fifty = q[q.length - 1]!.id;
  const startU = q[q.length - 1]!.u;
  // Drag the last module along the run (mouse on desktop, a finger on the phone): select, then drag after the slop.
  const before = await store<number>(page, 'return s.getState().past.length');
  const p = await screenOf(page, fifty);
  const travel = 0.45; // metres along +t
  if (info.project.name === 'mobile') {
    await page.touchscreen.tap(p.x, p.y);
    await expect.poll(() => store(page, 'return s.getState().selectedId')).toBe(fifty);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
    for (let k = 1; k <= 15; k++)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + (p.dx * travel * k) / 15, y: p.y + (p.dy * travel * k) / 15, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => store(page, 'return s.getState().selectedId')).toBe(fifty);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    for (let k = 1; k <= 15; k++) await page.mouse.move(p.x + (p.dx * travel * k) / 15, p.y + (p.dy * travel * k) / 15);
    await page.mouse.up();
  }
  await expect.poll(async () => (await qBase(page)).find((m) => m.id === fifty)!.u).toBeGreaterThan(startU + 0.2);
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(before + 1);
  expect(await store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)")).toEqual([]);
  const perf = await page.evaluate(() => (window as unknown as { __kitchenDragPerf?: { count: number; p50: number; p95: number; max: number } }).__kitchenDragPerf);
  console.log(`[${info.project.name}] kitchen drag per offset change: ${JSON.stringify(perf)}`);
  expect(perf?.count).toBeGreaterThan(0);
  // Width stepper in the module sheet: two presses are one undo step; Ctrl+Z restores.
  await store(page, `s.getState().select(${JSON.stringify(fifty)});`);
  await page.getByTestId('kitchen-member-toolbar').getByRole('button', { name: 'Ayarla' }).click();
  const module = page.getByTestId('kitchen-module-sheet');
  await expect(module).toBeVisible();
  const stepper = module.getByTestId('kitchen-width-stepper');
  const w0 = (await qBase(page)).find((m) => m.id === fifty)!.w;
  const steps = await store<number>(page, 'return s.getState().past.length');
  // Two presses 100 ms apart (a person tapping; Playwright's own click waits can exceed the 600 ms window).
  const plus = stepper.getByRole('button', { name: /\+1 cm$/ });
  await plus.evaluate(async (el) => {
    (el as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 100));
    (el as HTMLButtonElement).click();
  });
  await expect.poll(async () => (await qBase(page)).find((m) => m.id === fifty)!.w).toBe(Math.round((w0 + 0.02) * 100) / 100);
  await page.keyboard.press('Escape');
  await expect(module).toBeHidden();
  await expect.poll(() => store<number>(page, 'return s.getState().past.length')).toBe(steps + 1);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await qBase(page)).find((m) => m.id === fifty)!.w).toBe(Math.round(w0 * 100) / 100);
  // Insert from a target chip: palette (Mutfak › Modüller), nothing selected → "Hedef seçin" → a "+" chip.
  await store(page, 's.getState().select(null);');
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await openKitchenEntry(page);
  const base = await store<string>(page, "return [...s.getState().templates.entries()].find(([, e]) => e.moduleType === 'BASE' && 'shelves' in e.revisions.get(e.currentRev).options)[0]");
  const count = (await qBase(page)).length;
  // CV3-05a5c: "Modül ekle" opens the module picker (catalogue-like cards); a card starts "Hedef seçin".
  await page.getByTestId('kitchen-add-module').click();
  const picker = page.getByTestId('kitchen-module-picker-sheet');
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('tab', { name: 'Alt' })).toHaveAttribute('aria-selected', 'true');
  const card = picker.getByTestId(`kitchen-module-card-${base}`);
  await expect(card).toBeVisible();
  await expect(card.locator('svg[data-glyph="module"]')).toBeVisible();
  await expect(card).toContainText(/~₺[\d.]+/);
  await expect(card).toContainText('KDV dahil');
  // Esc closes the picker first and leaves the kitchen sheet (and no insert) behind.
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(page.getByTestId('kitchen-sheet')).toBeVisible();
  expect(await store(page, 'return s.getState().kitchenInsert')).toBeNull();
  await page.getByTestId('kitchen-add-module').click();
  await picker.getByTestId(`kitchen-module-card-${base}`).click();
  await expect(picker).toBeHidden();
  await expect(page.getByTestId('kitchen-target-hint')).toBeVisible();
  // A chip that is not under the panel (on desktop the floating sheet covers the right side of the view).
  await expect(page.locator('[data-testid="kitchen-target-far"], [data-testid="kitchen-target-gap"], [data-testid="kitchen-target-fixed"]').first()).toBeVisible();
  const chip = await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid="kitchen-target-far"], [data-testid="kitchen-target-gap"], [data-testid="kitchen-target-fixed"]')) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (el.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return null;
  });
  expect(chip).not.toBeNull();
  await page.mouse.click(chip!.x, chip!.y);
  await expect.poll(async () => (await qBase(page)).length).toBe(count + 1);
  expect(await store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)")).toEqual([]);
  // CV3-05a6: the member toolbar has "Değiştir" (no "+") and the X; "Değiştir" opens the module picker in replace mode; Esc closes it.
  const toolbar = page.getByTestId('kitchen-member-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Yanına eklenecek modülü seç' })).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: 'Seçimi bırak' })).toBeVisible();
  await toolbar.getByRole('button', { name: 'Değiştir', exact: true }).click();
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('tablist')).toBeVisible();
  await expect(picker.getByTestId('kitchen-module-done')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  // Replace: pick another available base card; the member keeps its place, one undo step restores it.
  const memberId = await store<string>(page, 'return s.getState().selectedId');
  const replacedFrom = await store<string>(page, `return s.getState().scene.items.find((i) => i.id === ${JSON.stringify(memberId)}).productId`);
  const steps2 = await store<number>(page, 'return s.getState().past.length');
  await toolbar.getByRole('button', { name: 'Değiştir', exact: true }).click();
  await expect(picker.locator(`[data-testid="kitchen-module-card-${replacedFrom}"]`)).toHaveAttribute('aria-current', 'true');
  await picker.getByTestId('kitchen-module-grid').locator('button:not([aria-disabled="true"]):not([aria-current="true"])').first().click();
  await expect(picker).toBeHidden();
  const after = await store<string>(page, `return s.getState().scene.items.find((i) => i.id === ${JSON.stringify(memberId)}).productId`);
  expect(after).not.toBe(replacedFrom);
  expect(await store(page, 'return s.getState().selectedId')).toBe(memberId);
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(steps2 + 1);
  expect(await store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)")).toEqual([]);
  await page.keyboard.press('Control+z');
  await expect.poll(() => store<string>(page, `return s.getState().scene.items.find((i) => i.id === ${JSON.stringify(memberId)}).productId`)).toBe(replacedFrom);
  // The X deselects.
  await toolbar.getByRole('button', { name: 'Seçimi bırak' }).click();
  await expect.poll(() => store(page, 'return s.getState().selectedId')).toBeNull();
});

test('a second finger cancels a module drag and the module returns (mobile)', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'multi-touch');
  test.setTimeout(120_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const sheet = await createL(page);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  let q = await qBase(page);
  // The end panel goes, so the last module is free to move.
  await store(page, `s.getState().removeModule(${JSON.stringify(q[q.length - 1]!.id)});`);
  q = await qBase(page);
  const fifty = q[q.length - 1]!.id;
  const startU = q[q.length - 1]!.u;
  const p = await screenOf(page, fifty);
  await page.touchscreen.tap(p.x, p.y);
  await expect.poll(() => store(page, 'return s.getState().selectedId')).toBe(fifty);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + p.dx * 0.03 * k, y: p.y + p.dy * 0.03 * k, id: 1 }] });
  await expect.poll(() => store(page, 'return !!s.getState().runDrag')).toBe(true);
  const distance = () => cameraDistance(page);
  const zoom0 = await distance();
  const a = { x: p.x + p.dx * 0.24, y: p.y + p.dy * 0.24 };
  // The second finger must land on the 3D view itself (not on the member toolbar or another control): try a few places.
  const b = await page.evaluate(
    ({ ax, ay }) => {
      for (const [dx, dy] of [[0, -170], [0, 170], [-120, -140], [120, -140], [-150, 0], [150, 0]] as const) {
        const x = ax + dx, y = ay + dy;
        if (document.elementFromPoint(x, y)?.tagName === 'CANVAS') return { x, y };
      }
      return null;
    },
    { ax: a.x, ay: a.y },
  );
  expect(b).not.toBeNull();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...a, id: 1 }, { ...b!, id: 2 }] });
  await expect.poll(() => store(page, 'return !!s.getState().runDrag')).toBe(false);
  expect((await qBase(page)).find((m) => m.id === fifty)!.u).toBe(startU);
  // The point of the cancel (M2, review mn11): the two fingers then pinch, and the camera zooms: spreading them moves it in.
  const ux = Math.sign(b!.x - a.x), uy = Math.sign(b!.y - a.y);
  for (let k = 1; k <= 10; k++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: a.x - ux * k * 6, y: a.y - uy * k * 6, id: 1 }, { x: b!.x + ux * k * 6, y: b!.y + uy * k * 6, id: 2 }],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(distance).toBeLessThan(zoom0 - 0.05);
  // …and no drag leaked: the module is where it was, and no undo step was taken.
  expect((await qBase(page)).find((m) => m.id === fifty)!.u).toBe(startU);
});

/** The orbit camera's distance to its target and its azimuth. */
const cameraDistance = (page: Page) => cameraState(page).then((c) => c.distance);
const cameraState = (page: Page) =>
  page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const { camera, controls } = _roots.get(document.querySelector('canvas')).store.getState();
    return { distance: camera.position.distanceTo(controls.target), azimuth: controls.getAzimuthalAngle() as number };
  });

test('a finger swiping from an unselected module turns the camera (real OrbitControls, mobile)', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'touch');
  test.setTimeout(120_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const sheet = await createL(page);
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  const q = await qBase(page);
  const target = q[Math.floor(q.length / 2)]!.id;
  await store(page, 's.getState().select(null);');
  const p = await screenOf(page, target);
  const before = await cameraState(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  for (let k = 1; k <= 14; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + k * 9, y: p.y + k * 2, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => Math.abs((await cameraState(page)).azimuth - before.azimuth)).toBeGreaterThan(0.1);
  // The module was neither selected nor dragged.
  expect(await store(page, 'return s.getState().selectedId')).toBeNull();
  expect(await store(page, 'return s.getState().past.length')).toBe(1);
});

test('the member toolbar is reachable beside the phone kitchen sheet; the module list works without the canvas', async ({ page }, info) => {
  test.setTimeout(120_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const sheet = await createL(page);
  // B1: "Dizideki modüller": select a module from the list (no canvas tap), then open its sheet with that row's Ayarla.
  const list = sheet.getByTestId('kitchen-module-list');
  await expect(list).toBeVisible();
  const rows = list.locator('[data-module-row]');
  const row = rows.nth(2);
  await row.getByRole('button').first().click();
  await expect(row.getByRole('button').first()).toHaveAttribute('aria-current', 'true');
  // MJ5: with the sheet open, the toolbar's buttons are hit-testable (not under the panel) on the phone and the desktop.
  const toolbar = page.getByTestId('kitchen-member-toolbar');
  await expect(toolbar).toBeVisible();
  const covered = await toolbar.getByRole('button', { name: 'Ayarla' }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !(hit === el || el.contains(hit));
  });
  expect(covered).toBe(false);
  if (info.project.name === 'mobile') {
    const box = (await toolbar.getByRole('button', { name: 'Ayarla' }).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  } else await toolbar.getByRole('button', { name: 'Ayarla' }).click();
  const module = page.getByTestId('kitchen-module-sheet');
  await expect(module).toBeVisible();
  // M5: the kitchen sheet beneath is inert while the module sheet is open; Esc closes it and focus returns.
  expect(await sheet.evaluate((el) => !!el.closest('[role="dialog"]')?.hasAttribute('inert'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(module).toBeHidden();
  expect(await sheet.evaluate((el) => !!el.closest('[role="dialog"]')?.hasAttribute('inert'))).toBe(false);
});

/** CV3-05a5b: the option picker from the kitchen sheet's look rows: the shown delta is the real change of the price. */
test('option picker: Kapak for the whole kitchen moves the price by exactly the shown delta; Esc and the close X', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const sheet = await createL(page);
  const midKurus = () =>
    page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const { priceOfScene } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/kitchenPrice.ts'))!);
      const st = useEditorStore.getState();
      return priceOfScene(st, st.scene).mid as number;
    });
  await sheet.getByTestId('picker-row-frontFinish').click();
  const picker = page.getByTestId('kitchen-picker-sheet');
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('kitchen-picker-total')).toContainText('KDV dahil');
  const before = await midKurus();
  const pastBefore = await store<number>(page, 'return s.getState().past.length');
  const card = picker.locator('[data-card="lake-green-deep"]');
  const shown = (await card.locator('[data-delta="visible"]').textContent())!;
  await card.click();
  const after = await midKurus();
  expect(after).toBeGreaterThan(before);
  const lira = Math.round(((after - before) * 1.2) / 100 / 50) * 50;
  expect(shown.replace(/[^\d]/g, '')).toBe(String(lira));
  expect(await store<number>(page, 'return s.getState().past.length')).toBe(pastBefore + 1);
  // Esc closes the picker first, the kitchen sheet stays.
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(sheet).toBeVisible();
  // Close X.
  await sheet.getByTestId('picker-row-handle').click();
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  await expect(picker).toBeHidden();
});

test('05a5d estimate: the chip sits beside the vendor total and moves with Kapak; the cost sheet has the "Mutfak (tahmini)" group and the disclaimer', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  // No kitchen yet: no chip. The vendor total is there as before.
  await expect(page.getByTestId('running-total')).toBeVisible();
  await expect(page.getByTestId('running-total-kitchen')).toHaveCount(0);
  const sheet = await createL(page);
  const chip = page.getByTestId('running-total-kitchen');
  await expect(chip).toBeVisible();
  await expect(chip).toBeInViewport({ ratio: 1 });
  await expect(chip).toContainText(/^\+ Mutfak ~₺[\d.]+–[\d.]+ tahmini\s*KDV dahil$/);
  const vendorTotal = await page.getByTestId('running-total').textContent();
  const before = (await chip.textContent())!;
  // The wrapper around the pill and the chip lets pointer events through: Kaydet, the menu and the pill's Özet still work.
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeEnabled();
  await sheet.getByTestId('picker-row-frontFinish').click();
  const picker = page.getByTestId('kitchen-picker-sheet');
  await picker.locator('[data-card="lake-green-deep"]').click();
  await picker.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  await expect(picker).toBeHidden();
  await expect(chip).not.toHaveText(before);
  // The estimate never enters the vendor total.
  await expect(page.getByTestId('running-total')).toHaveText(vendorTotal!);
  // The accessible name has spoken amounts, "X ile Y arası" and no dash.
  const name = (await chip.getAttribute('aria-label'))!;
  expect(name).toMatch(/^Mutfak tahmini, KDV dahil, yaklaşık [\d.]+ ile [\d.]+ lira arası/);
  expect(name).not.toMatch(/[–−]/);
  await chip.click();
  const group = page.getByTestId('cost-estimate');
  await expect(group).toBeVisible();
  await expect(group.getByTestId('cost-estimate-line').first()).toBeVisible();
  await expect(group.getByTestId('cost-estimate-range')).toContainText('KDV dahil');
  await expect(group.getByTestId('cost-estimate-disclaimer')).toHaveText('Fiyatlar Renoda referans oranlarıyla hesaplanan tahminlerdir, bağlayıcı değildir.');
  // The pill's own "Özet" still opens the sheet after the wrapper change.
  await page.keyboard.press('Escape');
  await expect(group).toBeHidden();
  await page.getByRole('button', { name: 'Özet', exact: true }).click();
  await expect(group).toBeVisible();
  // …and the menu opens (last: Esc closes the open sheets too).
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Menü', exact: true }).click();
  await expect(page.locator('[data-editor-menu-open]')).toBeVisible();
});
