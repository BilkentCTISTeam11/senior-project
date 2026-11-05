import { expect, test, type Page } from '@playwright/test';

/**
 * Task 58-C: doors, windows, walls, the floor and (addendum D) the ceiling are selected by a click (not a drag), each with a small floating
 * toolbar; a click on nothing, Esc or the toolbar X lets go. Canvas clicks use fixed views (a wall elevation for walls
 * and openings, the 3D top view for the floor) and the screen point of a fixed room coordinate, projected through the
 * live camera once it has settled. r3f hover is not synthesised by Playwright (see hover-cursor.spec.ts): hover is
 * covered by unit tests and a manual check.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/58-evidence/${name}`;
type Vec3 = [number, number, number];

/** Runs `fn` with the editor store (and the r3f root state when the canvas is up) inside the page. */
async function inPage<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      // The r3f canvas (the plan view remounts it; other canvases, e.g. swatch previews, have no root).
      const root = [...document.querySelectorAll('canvas')]
        .map((canvas) => _roots.get(canvas)?.store.getState())
        .find((state) => state?.scene);
      return new Function('store', 'root', 'arg', fn)(useEditorStore, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

const shellState = (page: Page) =>
  inPage<{ shell: unknown; selectedId: string | null; sheet: string | null; wallTarget: unknown }>(
    page,
    `const s = store.getState();
     return { shell: s.selectedShell, selectedId: s.selectedId, sheet: s.sheet, wallTarget: s.wallTarget };`,
  );

/** The viewport pixel of a room point, through the live camera. */
const screenOf = (page: Page, point: Vec3) =>
  inPage<{ x: number; y: number } | null>(
    page,
    `if (!root) return null;
     const v = root.camera.position.clone().set(arg[0], arg[1], arg[2]).project(root.camera);
     const rect = root.gl.domElement.getBoundingClientRect();
     return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };`,
    point,
  );

/** Waits until the camera has stopped moving (a mode change animates), then returns the point's pixel. */
async function settledScreenOf(page: Page, point: Vec3) {
  let last = { x: NaN, y: NaN };
  await expect
    .poll(
      async () => {
        const next = await screenOf(page, point);
        if (!next) return false;
        const still = Math.hypot(next.x - last.x, next.y - last.y) < 0.5;
        last = next;
        return still;
      },
      { timeout: 15_000, intervals: [250] },
    )
    .toBe(true);
  return last;
}

async function view(page: Page, mode: string, wall = 0) {
  await inPage(page, `const s = store.getState(); s.setCameraMode(arg.mode); s.setElevationWall(arg.wall);`, { mode, wall });
  // The plan view remounts its (orthographic) canvas; a phone emulation can take a while to bring it up.
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene)'), { timeout: 30_000 }).toBe(true);
}

const hasArc = (page: Page, doorId: string) =>
  inPage<boolean>(page, 'return Boolean(root.scene.getObjectByName("door-arc-" + arg));', doorId);

/** A drag that starts at `from`: mouse on desktop, one finger on the phone. */
async function drag(page: Page, from: { x: number; y: number }, isMobile: boolean) {
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
    for (let step = 1; step <= 6; step++)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: from.x + step * 12, y: from.y + step * 5, id: 1 }],
      });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 70, from.y + 30, { steps: 6 });
    await page.mouse.up();
  }
}

/** A 4.2 × 3.6 m room: a door on wall 0, a window on wall 2, one chair; signed in and open in the editor. */
async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Shell', email: `shell-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Shell room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
      ],
    },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const roomBody = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
    document: { openings: { id: string; type: string }[] };
  };
  const doorId = roomBody.document.openings.find((o) => o.type === 'DOOR')!.id;
  const windowId = roomBody.document.openings.find((o) => o.type === 'WINDOW')!.id;
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Shell design' } });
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
            position: { x: 1, y: 0, z: 1.2 },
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
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene && store.getState().scene)'), { timeout: 20_000 })
    .toBe(true);
  return { roomId, doorId, windowId, headers };
}

// Room points: wall 0 runs along z = 0 (door centre at x = 1.95), wall 2 along z = 3.6 (window centre at x = 2.1).
const DOOR: Vec3 = [1.95, 1.05, 0.02];
const WALL0: Vec3 = [3.5, 1.6, 0.01];
const WINDOW: Vec3 = [2.1, 1.5, 3.58];
const FLOOR: Vec3 = [3.1, 0, 2.6];
const CHAIR: Vec3 = [1, 0.45, 1.2];

test('doors, windows, walls and the floor select with a click and show their toolbar', async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { doorId } = await setup(page);
  const toolbarLabel = page.getByTestId('shell-selection-label');
  const deselect = page.getByRole('button', { name: 'Seçimi bırak' });

  // Door: its toolbar with the swing controls, and its swing arc.
  await view(page, 'ELEVATION', 0);
  expect(await hasArc(page, doorId)).toBe(false);
  let at = await settledScreenOf(page, DOOR);
  await page.mouse.click(at.x, at.y);
  await expect(toolbarLabel).toHaveText('Kapı 1');
  expect((await shellState(page)).shell).toEqual({ kind: 'opening', id: doorId });
  await expect(page.getByRole('button', { name: 'İçe açılır' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Dışa açılır' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Açılmaz' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kapıyı aç' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ürünle değiştir' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Kapı 1 seçildi' })).toHaveCount(1);
  await expect.poll(() => hasArc(page, doorId)).toBe(true);
  await page.screenshot({ path: evidence(isMobile ? 'shell-door-toolbar-mobile.png' : 'shell-door-toolbar.png') });

  // The X lets go, and the arc goes with it.
  await deselect.click();
  await expect(toolbarLabel).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Seçim bırakıldı' })).toHaveCount(1);
  expect((await shellState(page)).shell).toBeNull();
  await expect.poll(() => hasArc(page, doorId)).toBe(false);

  // Wall: "Malzeme" opens the wall sheet on that wall.
  at = await settledScreenOf(page, WALL0);
  await page.mouse.click(at.x, at.y);
  await expect(toolbarLabel).toHaveText('Duvar 1');
  if (!isMobile) await page.screenshot({ path: evidence('shell-wall-toolbar.png') });
  await page.getByRole('button', { name: 'Malzeme' }).click();
  const wallSheet = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(wallSheet).toBeVisible();
  await expect(wallSheet.getByRole('button', { name: 'Duvar 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await shellState(page)).toMatchObject({ sheet: 'wall', wallTarget: 0, shell: { kind: 'wall', index: 0 } });
  await page.keyboard.press('Escape');
  await expect(wallSheet).toHaveCount(0);
  // Still selected once the sheet closes; Esc then lets go.
  await expect(toolbarLabel).toHaveText('Duvar 1');
  await page.keyboard.press('Escape');
  await expect(toolbarLabel).toHaveCount(0);

  // A press-and-drag that starts on the wall turns the camera and selects nothing.
  at = await settledScreenOf(page, WALL0);
  await drag(page, at, isMobile);
  await page.waitForTimeout(300);
  expect((await shellState(page)).shell).toBeNull();

  // Window.
  await view(page, 'ELEVATION', 2);
  at = await settledScreenOf(page, WINDOW);
  await page.mouse.click(at.x, at.y);
  await expect(toolbarLabel).toHaveText('Pencere 1');
  await expect(page.getByRole('button', { name: 'İçe açılır' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ayarlar' })).toBeVisible();

  // Floor, from the 3D top view (the flat TOP_DOWN remounts its canvas, which the loaded phone emulation was slow to
  // bring back): a floor click selects the floor even with the chair selected; the chair still selects.
  await view(page, 'TOP_3D');
  await inPage(page, 'store.getState().select("chair-1")');
  at = await settledScreenOf(page, FLOOR);
  await page.mouse.click(at.x, at.y);
  await expect(toolbarLabel).toHaveText('Zemin');
  expect(await shellState(page)).toMatchObject({ shell: { kind: 'floor' }, selectedId: null });
  await page.getByRole('button', { name: 'Malzeme' }).click();
  await expect(page.getByRole('dialog', { name: 'Zemin' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The chair in front of the floor wins.
  at = await settledScreenOf(page, CHAIR);
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await shellState(page)).selectedId).toBe('chair-1');
  expect((await shellState(page)).shell).toBeNull();
  await expect(toolbarLabel).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Çoğalt' })).toBeVisible();

  // A drag from the floor selects nothing; a click outside the room (nothing there) lets go of everything.
  await inPage(page, 'store.getState().select(null)');
  at = await settledScreenOf(page, FLOOR);
  await drag(page, at, isMobile);
  await page.waitForTimeout(300);
  expect(await shellState(page)).toMatchObject({ shell: null, selectedId: null });

  // The drag turned the camera: frame the room again.
  await inPage(page, 'store.getState().requestCamera("reset")');
  at = await settledScreenOf(page, FLOOR);
  await page.mouse.click(at.x, at.y);
  await expect(toolbarLabel).toHaveText('Zemin');
  const canvas = (await page.locator('canvas').first().boundingBox())!;
  let outside: { x: number; y: number } | null = null;
  // Left/right of the room on a wide screen; above it on the phone, whose plan view the room fills edge to edge.
  for (const point of [[-1.2, 0, 1.8], [5.4, 0, 1.8], [2.1, 0, -0.5]] as Vec3[]) {
    const p = (await screenOf(page, point))!;
    if (p.x > canvas.x + 20 && p.x < canvas.x + canvas.width - 90 && p.y > canvas.y + canvas.height * 0.1 && p.y < canvas.y + canvas.height * 0.78) {
      outside = p;
      break;
    }
  }
  expect(outside).not.toBeNull();
  await page.mouse.click(outside!.x, outside!.y);
  await expect(toolbarLabel).toHaveCount(0);
  expect(await shellState(page)).toMatchObject({ shell: null, selectedId: null });
});

test('Delete on a selected door removes it through the card’s path; the toolbar adds a window on a wall', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard path; the toolbar flow is covered on mobile by the first test');
  test.setTimeout(90_000);
  const { roomId, doorId, headers } = await setup(page);
  await view(page, 'ELEVATION', 0);
  const at = await settledScreenOf(page, DOOR);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('shell-selection-label')).toHaveText('Kapı 1');
  await page.keyboard.press('Delete');
  // The same confirmation as removing an item; nothing is saved before it.
  const confirm = page.getByRole('dialog', { name: 'Kapı 1 silinsin mi?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Sil' }).click();
  await expect
    .poll(async () => {
      const body = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
        document: { openings: { id: string }[] };
      };
      return body.document.openings.map((o) => o.id);
    })
    .not.toContain(doorId);
  await expect(page.getByTestId('shell-selection-label')).toHaveCount(0);
  expect((await shellState(page)).shell).toBeNull();
  await expect(page.getByRole('status').filter({ hasText: 'Kapı 1 silindi' })).toHaveCount(1);

  // A wall's "Pencere ekle" starts a draft on that wall and opens its card.
  const wallAt = await settledScreenOf(page, WALL0);
  await page.mouse.click(wallAt.x, wallAt.y);
  await expect(page.getByTestId('shell-selection-label')).toHaveText('Duvar 1');
  await page.getByRole('button', { name: 'Pencere ekle' }).click();
  const sheet = page.getByRole('dialog', { name: 'Kapı & pencere' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('opening-card').first()).toContainText('Pencere');
  expect(await inPage<string | null>(page, 'return store.getState().draftOpeningId')).not.toBeNull();
});

/**
 * Addendum D: the ceiling is selected like a wall, but only where it is shown. The wall elevation is an eye-level
 * camera inside the room, so the ceiling above the far wall is visible there; from the 3D top view the ceiling is
 * faded out and the same room point falls through to the floor.
 */
test('the ceiling selects with a click where it is visible, and never through a faded ceiling', async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  await setup(page);
  const toolbarLabel = page.getByTestId('shell-selection-label');
  const ceilingShown = () =>
    inPage<boolean>(page, 'const c = root.scene.getObjectByName("shell-ceiling"); return Boolean(c && c.visible);');

  await view(page, 'ELEVATION', 0);
  await expect.poll(ceilingShown).toBe(true);
  // A ceiling point between the camera and wall 0 that lands on the bare canvas (no chrome over it).
  let at: { x: number; y: number } | null = null;
  for (const z of [0.4, 0.7, 1, 1.3]) {
    const p = await settledScreenOf(page, [3.2, 2.7, z]);
    const onCanvas = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'CANVAS' && y > 40,
      p,
    );
    if (onCanvas) {
      at = p;
      break;
    }
  }
  expect(at).not.toBeNull();
  await page.mouse.click(at!.x, at!.y);
  await expect(toolbarLabel).toHaveText('Tavan');
  expect((await shellState(page)).shell).toEqual({ kind: 'ceiling' });
  await expect(page.getByRole('status').filter({ hasText: 'Tavan seçildi' })).toHaveCount(1);
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root.scene.getObjectByName("ceiling-outline"))')).toBe(true);
  if (!isMobile) await page.screenshot({ path: evidence('shell-ceiling-toolbar.png') });

  if (!isMobile) {
    // Delete never removes the ceiling; a short notice says so.
    await page.keyboard.press('Delete');
    await expect(page.getByText('Tavan silinemez.')).toBeVisible();
    expect((await shellState(page)).shell).toEqual({ kind: 'ceiling' });
  }

  // 60-F: "Malzeme" opens "Duvar ve tavan" on its Tavan chip; the ceiling stays selected.
  await page.getByRole('button', { name: 'Malzeme' }).click();
  const ceilingSheet = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(ceilingSheet).toBeVisible();
  await expect(ceilingSheet.getByRole('button', { name: 'Tavan', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await shellState(page)).toMatchObject({ sheet: 'wall', wallTarget: 'ceiling', shell: { kind: 'ceiling' } });
  await page.keyboard.press('Escape');
  await expect(toolbarLabel).toHaveText('Tavan');
  await page.getByRole('button', { name: 'Seçimi bırak' }).click();
  await expect(toolbarLabel).toHaveCount(0);

  // From above, the ceiling is faded out: a click on a ceiling point reaches the floor under it.
  await view(page, 'TOP_3D');
  await expect.poll(ceilingShown).toBe(false);
  const through = await settledScreenOf(page, [3.1, 2.7, 2.6]);
  await page.mouse.click(through.x, through.y);
  await expect(toolbarLabel).toHaveText('Zemin');
  expect((await shellState(page)).shell).toEqual({ kind: 'floor' });
});
