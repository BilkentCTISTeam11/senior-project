import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

/**
 * CV3-05a2 §9 Playwright (steps 1, 2, 7): the Mutfak tool on a real API with the Renoda line seeded and
 * CUSTOM_FURNITURE_ENABLED on. Room 4.0 × 3.2 m → Özelleştir › Mutfak → walls 1 and 4 (an L) → Solo 70 → Oluştur.
 * Then Ctrl+S (the request declares the scene capabilities) and a reload gives the same runs and members. With the
 * feature off (the design read says so) the tool is not offered.
 */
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
  await page.getByRole('menuitem', { name: 'Mutfak', exact: true }).click();
  const sheet = page.getByTestId('kitchen-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Mutfak' })).toBeVisible();
  // M9 / review m13: the sheet is non-modal: above the panel the point hits the 3D canvas, not a backdrop.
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
  await sheet.getByRole('button', { name: /^Duvar 1 ·/ }).click();
  await sheet.getByRole('button', { name: /^Duvar 4 ·/ }).click();
  await expect(sheet.getByTestId('kitchen-shape')).toHaveText('L mutfak');
  await sheet.getByRole('button', { name: 'Devam' }).click();
  await expect(sheet.getByRole('radiogroup', { name: 'Buzdolabı' }).getByRole('radio', { name: 'Solo' })).toHaveAttribute('aria-checked', 'true');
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
  await sheet.getByRole('button', { name: 'Kapat' }).click();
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
  await expect(page.getByRole('menuitem', { name: 'Mutfak', exact: true })).toHaveCount(0);
});
