import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Same rationale as openings.spec.ts: a WALL item's exact wall assignment cannot be driven through
// the canvas here (react-three-fiber drag does not register a synthetic Playwright pointer
// sequence in this environment). This drives the same two server endpoints the editor itself calls
// — POST /designs/:id/check and PUT /designs/:id — so the CURTAIN_NOT_ON_WINDOW rule (task 18) is
// proven server-side (and therefore also proven for what the editor's own warning pill renders,
// see apps/web/src/editor/issues.ts) rather than assumed from a UI probe.

async function setup(request: APIRequestContext) {
  const registration = await request.post('/api/v1/auth/register', {
    data: {
      name: 'Curtain Test',
      email: `curtain-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };

  // Room: 4.2 x 3.6 m. Window on wall 2 (z = 3.6, running toward −x from x = 4.2): offset 1.0 ->
  // x 3.2..2.0, sill 0.9 m. Wall 1 (x = 4.2, running +z) has no opening at all.
  const roomResponse = await request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Curtain room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.0 },
      ],
    },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };

  const designResponse = await request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Curtain design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId, version } = (await designResponse.json()) as {
    id: string;
    version: number;
  };

  const curtain = await request.get('/api/v1/products/blackout-perde');
  expect(curtain.ok()).toBeTruthy();
  const { id: curtainId } = (await curtain.json()) as { id: string }; // 1.6 x 0.12 x 2.3 m, WALL

  return { headers, roomId, designId, version, curtainId };
}

// 54-C: a curtain hangs only from a curtain rail. These task-18 cases are about the window
// warning, so each gives its curtain a rail on its wall.
const rail = (wallIndex: number, offset: number, length: number) => ({
  id: `rail-${wallIndex}`,
  wallIndex,
  offset,
  length,
  height: 2.4,
});

const wallItem = (id: string, productId: string, x: number, z: number, wallIndex: number) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0, z },
  rotationY: 0,
  anchor: 'WALL' as const,
  wallIndex,
  origin: 'MANUAL' as const,
});

test('a curtain over the window wall raises no warning and saves normally', async ({ request }) => {
  const { headers, roomId, designId, version, curtainId } = await setup(request);

  // Window spans x 3.2..2.0 (centre x = 2.6). The 1.6 m curtain, also centred at x = 2.6, fully
  // overlaps it along the wall.
  const onWindow = {
    schemaVersion: 1,
    roomId,
    items: [wallItem('curtain-on-window', curtainId, 2.6, 3.54, 2)],
    // Wall 2 runs from x = 4.2 toward −x: x = 2.6 is 1.6 m along it.
    curtainRails: [rail(2, 0.85, 1.5)],
  };
  const check = await request.post(`/api/v1/designs/${designId}/check`, {
    headers,
    data: { scene: onWindow },
  });
  expect(check.ok()).toBeTruthy();
  const result = (await check.json()) as {
    validation: { ok: boolean; issues: { code: string; severity: string }[] };
  };
  expect(result.validation.ok).toBe(true);
  expect(result.validation.issues.map((i) => i.code)).not.toContain('CURTAIN_NOT_ON_WINDOW');

  const save = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: { scene: onWindow, baseVersion: version },
  });
  expect(save.ok()).toBeTruthy();
});

test('a curtain moved to a wall with no window warns, but still saves (WARNING, not BLOCK)', async ({
  request,
}) => {
  const { headers, roomId, designId, version, curtainId } = await setup(request);

  // Wall 1 (x = 4.2, running +z) has no opening at all.
  const elsewhere = {
    schemaVersion: 1,
    roomId,
    items: [wallItem('curtain-elsewhere', curtainId, 4.14, 1.5, 1)],
    curtainRails: [rail(1, 0.5, 2)],
  };
  const check = await request.post(`/api/v1/designs/${designId}/check`, {
    headers,
    data: { scene: elsewhere },
  });
  expect(check.ok()).toBeTruthy();
  const result = (await check.json()) as {
    validation: { ok: boolean; issues: { code: string; severity: string }[] };
  };
  expect(result.validation.ok).toBe(true);
  expect(result.validation.issues).toContainEqual(
    expect.objectContaining({ code: 'CURTAIN_NOT_ON_WINDOW', severity: 'WARNING' }),
  );

  const save = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: { scene: elsewhere, baseVersion: version },
  });
  expect(save.ok()).toBeTruthy();
});

test('a curtain with no curtain rail under it is refused (54-C, BLOCK)', async ({ request }) => {
  const { headers, roomId, designId, version, curtainId } = await setup(request);
  const noRail = {
    schemaVersion: 1,
    roomId,
    items: [wallItem('curtain-no-rail', curtainId, 2.6, 3.54, 2)],
  };
  const check = await request.post(`/api/v1/designs/${designId}/check`, { headers, data: { scene: noRail } });
  const result = (await check.json()) as { validation: { ok: boolean; issues: { code: string; severity: string }[] } };
  expect(result.validation.ok).toBe(false);
  expect(result.validation.issues).toContainEqual(
    expect.objectContaining({ code: 'CURTAIN_NOT_ON_RAIL', severity: 'BLOCK' }),
  );
  const save = await request.put(`/api/v1/designs/${designId}`, { headers, data: { scene: noRail, baseVersion: version } });
  expect(save.status()).toBe(400);
});

test('a curtain standing on the floor is refused like one off every rail (57-D, BLOCK)', async ({ request }) => {
  const { headers, roomId, designId, curtainId } = await setup(request);
  const onFloor = {
    schemaVersion: 1,
    roomId,
    items: [{ ...wallItem('curtain-floor', curtainId, 2.6, 2, 2), anchor: 'FLOOR' as const, wallIndex: undefined }],
    curtainRails: [{ ...rail(2, 0.85, 1.5), mount: 'CEILING' as const, height: 2.66 }],
  };
  const check = await request.post(`/api/v1/designs/${designId}/check`, { headers, data: { scene: onFloor } });
  const result = (await check.json()) as { validation: { ok: boolean; issues: { code: string; severity: string }[] } };
  expect(result.validation.ok).toBe(false);
  expect(result.validation.issues).toContainEqual(
    expect.objectContaining({ code: 'CURTAIN_NOT_ON_RAIL', severity: 'BLOCK' }),
  );
});

// ---- 57-D: korniş (ceiling) and rail (wall), driven through the window card and the editor store.

/** The curtain room from `setup`, opened in the editor (desktop and phone). */
async function openEditor(page: Page) {
  const ids = await setup(page.request);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const token = ids.headers.Authorization.replace('Bearer ', '');
  await page.context().addInitScript((t) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 }));
  }, token);
  await page.goto(`/editor/${ids.designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => r3f(page)).toBe(true);
  return ids;
}

async function r3f(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const url = resources.find((n) => n.includes('/@react-three_fiber.js'));
    if (!url) return false;
    const { _roots } = await import(/* @vite-ignore */ url);
    return !!_roots.get(document.querySelector('canvas'))?.store.getState().scene;
  });
}

async function store(page: Page, fn: string, arg?: unknown) {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      return new Function('s', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  );
}

type Rail = { id: string; mount?: string; height: number };
type Item = { id: string; productId: string; position: { x: number; y: number; z: number } };

/** Rails and curtain items as the editor holds them now. */
async function editorState(page: Page) {
  return (await store(page, 'const sc = s.getState().scene; return { rails: sc.curtainRails ?? [], items: sc.items };')) as {
    rails: Rail[];
    items: Item[];
  };
}

/** Adds the 2.3 m blackout curtain through the store (the catalog path); returns the result. */
async function addCurtain(page: Page, curtainId: string) {
  return (await store(
    page,
    `return fetch('/api/v1/products/batch?ids=' + arg).then((r) => r.json()).then(([p]) => {
       s.getState().addProducts([p]);
       return s.getState().addItem(p);
     });`,
    curtainId,
  )) as { ok: boolean; value?: string; reason?: string };
}

async function windowPanel(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  return page.getByRole('dialog', { name: 'Kapı & pencere' });
}

async function saved(page: Page, designId: string, headers: Record<string, string>) {
  const body = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
    scene: { curtainRails?: Rail[]; items: Item[] };
  };
  return { rails: body.scene.curtainRails ?? [], items: body.scene.items };
}

const CURTAIN_HEIGHT = 2.3;

test('no curtain goes on a window without a korniş or rail (57-D)', async ({ page }) => {
  test.setTimeout(90_000);
  const { curtainId } = await openEditor(page);
  const result = await addCurtain(page, curtainId);
  expect(result).toEqual({ ok: false, reason: 'editor.curtainRail.needRail' });
  expect((await editorState(page)).items).toHaveLength(0);
  await expect(page.getByText('Perde yalnızca korniş ya da raile takılabilir.', { exact: false }).first()).toBeVisible();
  // The window card offers both, and nothing else.
  const panel = await windowPanel(page);
  await expect(panel.getByRole('button', { name: 'Korniş ekle (tavan)' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Rail ekle (duvar)' })).toBeVisible();
});

test('a curtain on a ceiling korniş hangs from the ceiling, and it survives save and reload (57-D)', async ({ page }) => {
  test.setTimeout(120_000);
  const { curtainId, designId, headers } = await openEditor(page);
  const panel = await windowPanel(page);
  await panel.getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
  await expect(panel.getByTestId('curtain-rail-controls')).toHaveAttribute('data-mount', 'CEILING');
  await expect(panel.getByLabel('Korniş uzunluğu (cm)')).toHaveValue('150');
  await expect(panel.getByLabel('Rail yüksekliği (cm)')).toHaveCount(0);
  // A second one over the same window is refused: the card now offers the toggle instead.
  await expect(panel.getByRole('button', { name: 'Korniş ekle (tavan)' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  const placed = await addCurtain(page, curtainId);
  expect(placed.ok).toBe(true);
  const now = await editorState(page);
  expect(now.rails).toHaveLength(1);
  expect(now.rails[0]).toMatchObject({ mount: 'CEILING' });
  expect(now.rails[0]!.height).toBeCloseTo(2.66, 3);
  // Its top at the korniş rod, 4 cm under the 2.7 m ceiling.
  expect(now.items[0]!.position.y + CURTAIN_HEIGHT).toBeCloseTo(2.66, 3);
  // The track is drawn flush under the ceiling.
  const trackTop = await page.evaluate(async (id) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    const scene = _roots.get(document.querySelector('canvas')).store.getState().scene;
    const rail = scene.getObjectByName(`curtain-rail-${id}`);
    const track = rail?.getObjectByName('kornis-track');
    if (!track) return null;
    track.updateWorldMatrix(true, false);
    track.geometry.computeBoundingBox();
    const box = track.geometry.boundingBox.clone().applyMatrix4(track.matrixWorld);
    return box.max.y;
  }, now.rails[0]!.id);
  expect(trackTop).not.toBeNull();
  expect(trackTop!).toBeGreaterThan(2.68);
  expect(trackTop!).toBeLessThanOrEqual(2.7);
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect.poll(async () => (await saved(page, designId, headers)).items.length).toBe(1);
  const stored = await saved(page, designId, headers);
  expect(stored.rails[0]).toMatchObject({ mount: 'CEILING' });
  expect(stored.rails[0]!.height).toBeCloseTo(2.66, 3);
  await page.reload();
  await expect.poll(() => r3f(page)).toBe(true);
  const reloaded = await editorState(page);
  expect(reloaded.rails[0]).toMatchObject({ mount: 'CEILING' });
  expect(reloaded.items[0]!.position.y + CURTAIN_HEIGHT).toBeCloseTo(2.66, 3);
});

test('a wall rail height moves its curtain, and the mount toggles in place (57-D)', async ({ page }) => {
  test.setTimeout(120_000);
  const { curtainId, designId, headers } = await openEditor(page);
  let panel = await windowPanel(page);
  await panel.getByRole('button', { name: 'Rail ekle (duvar)' }).click();
  await expect(panel.getByTestId('curtain-rail-controls')).toHaveAttribute('data-mount', 'WALL');
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  expect((await addCurtain(page, curtainId)).ok).toBe(true);
  panel = await windowPanel(page);
  const height = panel.getByLabel('Rail yüksekliği (cm)');
  // The rail starts at 225 cm; hanging the 230 cm curtain raised it, so the rod does not cut through the fabric.
  await expect(height).toHaveValue('230');
  await height.fill('260');
  await height.press('Enter');
  await expect.poll(async () => (await editorState(page)).rails[0]!.height).toBeCloseTo(2.6, 3);
  expect((await editorState(page)).items[0]!.position.y).toBeCloseTo(2.6 - CURTAIN_HEIGHT, 3);
  // It stops at the curtain's own height (2.30 m); above the ceiling, 5 cm under it.
  await height.fill('120');
  await height.press('Enter');
  await expect(height).toHaveValue('230');
  await height.fill('300');
  await height.press('Enter');
  await expect(height).toHaveValue('265');
  expect((await editorState(page)).items[0]!.position.y).toBeCloseTo(2.65 - CURTAIN_HEIGHT, 3);
  // Toggle to a ceiling korniş: the curtain follows the ceiling rule; the height field goes.
  await panel.getByRole('button', { name: 'Korniş (tavan)' }).click();
  await expect(panel.getByTestId('curtain-rail-controls')).toHaveAttribute('data-mount', 'CEILING');
  await expect(height).toHaveCount(0);
  await expect.poll(async () => (await editorState(page)).items[0]!.position.y).toBeCloseTo(2.66 - CURTAIN_HEIGHT, 3);
  // And back to a wall rail.
  await panel.getByRole('button', { name: 'Rail (duvar)' }).click();
  await expect(panel.getByLabel('Rail yüksekliği (cm)')).toHaveValue('265');
  await panel.getByLabel('Rail yüksekliği (cm)').fill('250');
  await panel.getByLabel('Rail yüksekliği (cm)').press('Enter');
  await expect.poll(async () => (await editorState(page)).rails[0]!.height).toBeCloseTo(2.5, 3);
  // 57-D review: Escape drops a typed draft and leaves the field; a later click never commits it.
  await panel.getByLabel('Rail yüksekliği (cm)').fill('230');
  await panel.getByLabel('Rail yüksekliği (cm)').press('Escape');
  await expect(panel.getByLabel('Rail yüksekliği (cm)')).toHaveValue('250');
  await expect(panel.getByLabel('Rail yüksekliği (cm)')).not.toBeFocused();
  await panel.getByLabel('Rail uzunluğu (cm)').click();
  expect((await editorState(page)).rails[0]!.height).toBeCloseTo(2.5, 3);
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect.poll(async () => (await saved(page, designId, headers)).rails[0]?.height).toBeCloseTo(2.5, 3);
  const stored = await saved(page, designId, headers);
  expect(stored.rails[0]).toMatchObject({ mount: 'WALL' });
  expect(stored.items[0]!.position.y).toBeCloseTo(2.5 - CURTAIN_HEIGHT, 3);
  await page.reload();
  await expect.poll(() => r3f(page)).toBe(true);
  const reloaded = await editorState(page);
  expect(reloaded.rails[0]).toMatchObject({ mount: 'WALL' });
  expect(reloaded.rails[0]!.height).toBeCloseTo(2.5, 3);
  expect(reloaded.items[0]!.position.y).toBeCloseTo(2.5 - CURTAIN_HEIGHT, 3);
});

test('removing a korniş with a curtain asks first, removes both, and undo restores both (57-D)', async ({ page }) => {
  test.setTimeout(120_000);
  const { curtainId } = await openEditor(page);
  let panel = await windowPanel(page);
  await panel.getByRole('button', { name: 'Korniş ekle (tavan)' }).click();
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  expect((await addCurtain(page, curtainId)).ok).toBe(true);
  panel = await windowPanel(page);
  await panel.getByRole('button', { name: 'Kornişi kaldır' }).click();
  // Nothing is gone yet: the card asks first.
  await expect(panel.getByText('Üzerindeki perde de kaldırılacak.')).toBeVisible();
  expect((await editorState(page)).rails).toHaveLength(1);
  const confirm = panel.getByRole('group', { name: 'Kornişi kaldır' });
  // 57-D review: "Kaldır" and "Vazgeç" stay on one line, phone width included.
  const removeBox = (await confirm.getByRole('button', { name: 'Kaldır', exact: true }).boundingBox())!;
  const cancelBox = (await confirm.getByRole('button', { name: 'Vazgeç' }).boundingBox())!;
  expect(Math.abs(removeBox.y - cancelBox.y)).toBeLessThan(2);
  expect(cancelBox.x).toBeGreaterThan(removeBox.x);
  await confirm.getByRole('button', { name: 'Vazgeç' }).click();
  await expect(panel.getByText('Üzerindeki perde de kaldırılacak.')).toHaveCount(0);
  expect((await editorState(page)).items).toHaveLength(1);
  await panel.getByRole('button', { name: 'Kornişi kaldır' }).click();
  await confirm.getByRole('button', { name: 'Kaldır', exact: true }).click();
  await expect.poll(async () => await editorState(page)).toEqual({ rails: [], items: [] });
  await expect(panel.getByRole('button', { name: 'Korniş ekle (tavan)' })).toBeVisible();
  await store(page, 's.getState().undo()');
  const restored = await editorState(page);
  expect(restored.rails).toHaveLength(1);
  expect(restored.items).toHaveLength(1);
  // A rail without curtains goes at once.
  await store(page, 's.getState().removeItem(s.getState().scene.items[0].id)');
  await expect(panel.getByRole('button', { name: 'Kornişi kaldır' })).toBeVisible();
  await panel.getByRole('button', { name: 'Kornişi kaldır' }).click();
  await expect.poll(async () => (await editorState(page)).rails).toEqual([]);
});
