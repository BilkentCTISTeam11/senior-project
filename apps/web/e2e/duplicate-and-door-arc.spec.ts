import { expect, test, type Page } from '@playwright/test';

/**
 * Task 58 A + B: "Çoğalt" on the selection toolbar (and Ctrl/Cmd+D) copies the selected item next to itself; a door's
 * swing arc is drawn only while the door is relevant (here: its card in "Kapı & pencere" is active).
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/58-evidence/${name}`;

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

/** Item ids in the store and the selected one. */
async function storeItems(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
    );
    const s = useEditorStore.getState();
    return { ids: s.scene.items.map((i: { id: string }) => i.id) as string[], selectedId: s.selectedId as string | null };
  });
}

async function select(page: Page, id: string) {
  await page.evaluate(async (id) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
    );
    useEditorStore.getState().select(id);
  }, id);
}

/** Whether the scene graph holds the swing-arc mesh of `doorId`. */
async function hasArc(page: Page, doorId: string) {
  return page.evaluate(async (doorId) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(
      /* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!
    );
    const root = _roots.get(document.querySelector('canvas')).store.getState();
    return Boolean(root.scene.getObjectByName(`door-arc-${doorId}`));
  }, doorId);
}

async function waitForEditor(page: Page) {
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect.poll(() => runtime(page), { timeout: 20_000 }).toEqual({ ready: true, loaded: true });
}

/** A 4.2 × 3.6 m room with a door on wall 0 and one chair, saved through the API; the browser signed in. */
async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Duplicate', email: `duplicate-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Duplicate room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [{ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' }],
    },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const roomBody = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
    document: { openings: { id: string; type: string }[] };
  };
  const doorId = roomBody.document.openings.find((o) => o.type === 'DOOR')!.id;
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Duplicate design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  const chair = await page.request.get('/api/v1/products/ince-ahsap-sandalye');
  expect(chair.ok()).toBeTruthy();
  const { id: chairId } = (await chair.json()) as { id: string };
  const save = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1,
        roomId,
        items: [
          {
            id: 'chair-1',
            productId: chairId,
            variantId: null,
            assetVersion: 1,
            position: { x: 2.1, y: 0, z: 2.2 },
            rotationY: 0,
            anchor: 'FLOOR',
            origin: 'MANUAL',
          },
        ],
      },
    },
  });
  expect(save.ok()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await waitForEditor(page);
  return { designId, doorId, headers };
}

test('Çoğalt copies the selected item, undo removes it, save and reload keep both, Ctrl+D copies again', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await expect.poll(() => storeItems(page)).toMatchObject({ ids: ['chair-1'] });
  await select(page, 'chair-1');

  const duplicate = page.getByRole('button', { name: 'Çoğalt' });
  await expect(duplicate).toBeVisible();
  if (test.info().project.name === 'mobile') {
    // Touch targets: 44 × 44 px buttons, and the (wrapping) toolbar stays inside the Pixel 7 viewport.
    const box = (await duplicate.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    const width = page.viewportSize()!.width;
    const toolbar = (await duplicate.locator('xpath=..').boundingBox())!;
    expect(toolbar.x).toBeGreaterThanOrEqual(0);
    expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: evidence('duplicate-toolbar-mobile.png') });
  }
  await duplicate.click();
  let state = await storeItems(page);
  expect(state.ids).toHaveLength(2);
  const copyId = state.ids.find((id) => id !== 'chair-1')!;
  // The copy is the new selection, with the toolbar still on screen for it.
  expect(state.selectedId).toBe(copyId);
  await expect(duplicate).toBeVisible();
  // Keyboard focus moves to the new toolbar's Çoğalt button.
  await expect(duplicate).toBeFocused();
  if (test.info().project.name === 'desktop') await page.screenshot({ path: evidence('duplicate-toolbar.png') });

  // One undo step takes the copy away again; duplicating once more brings a copy back.
  await page.getByRole('button', { name: 'Geri al', exact: true }).click();
  await expect.poll(async () => (await storeItems(page)).ids).toEqual(['chair-1']);
  await select(page, 'chair-1');
  await duplicate.click();
  await expect.poll(async () => (await storeItems(page)).ids).toHaveLength(2);

  const saveButton = page.getByRole('button', { name: 'Kaydet' });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(((await saved.json()) as { scene: { items: unknown[] } }).scene.items).toHaveLength(2);
  await page.reload();
  await waitForEditor(page);
  await expect.poll(async () => (await storeItems(page)).ids).toHaveLength(2);

  if (test.info().project.name !== 'desktop') return;
  // Ctrl+D on the selected item, then Ctrl+Z.
  await select(page, 'chair-1');
  await page.keyboard.press('Control+d');
  await expect.poll(async () => (await storeItems(page)).ids).toHaveLength(3);
  state = await storeItems(page);
  expect(state.selectedId).not.toBe('chair-1');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await storeItems(page)).ids).toHaveLength(2);
});

test('a door shows its swing arc only while its card is active', async ({ page }) => {
  test.setTimeout(60_000);
  const { doorId } = await setup(page);
  // Nothing selected or active: no arc on the floor.
  await page.waitForTimeout(500);
  expect(await hasArc(page, doorId)).toBe(false);
  if (test.info().project.name === 'desktop') await page.screenshot({ path: evidence('door-arc-hidden.png') });

  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  const sheet = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await expect(sheet).toBeVisible();
  const card = sheet.getByTestId('opening-card').first();
  await card.locator('p').first().click();
  await expect(card).toHaveAttribute('aria-current', 'true');
  await expect.poll(() => hasArc(page, doorId)).toBe(true);
  if (test.info().project.name === 'desktop') await page.screenshot({ path: evidence('door-arc-active-card.png') });

  // Closing the sheet lets go of the card. Since 61-G the card also selected the door in 3D, so the arc stays with
  // the selection; letting go of that (Esc again) takes the arc away.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => hasArc(page, doorId)).toBe(true);
  await page.keyboard.press('Escape');
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const { useEditorStore } = await import(
          /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
        );
        return useEditorStore.getState().selectedShell as unknown;
      }),
    )
    .toBeNull();
  await expect.poll(() => hasArc(page, doorId)).toBe(false);
});
