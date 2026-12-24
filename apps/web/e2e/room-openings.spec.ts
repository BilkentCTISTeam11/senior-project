import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Adding/removing openings happens through PATCH /rooms/:id, not the editor's canvas — the same
// limitation documented in openings.spec.ts (r3f raycasting drag doesn't register a synthetic
// Playwright pointer sequence here) applies to dragging a freshly added opening along its wall.
// This drives the exact endpoint the panel's "Ekle"/"Onayla"/"Kaldır" actions call.

async function setup(request: APIRequestContext) {
  const registration = await request.post('/api/v1/auth/register', {
    data: {
      name: 'Openings CRUD Test',
      email: `room-openings-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };

  // 4.2 x 3.6 m room, a single door on wall 0 (4.2 m long).
  const roomResponse = await request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Openings CRUD room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5 },
      ],
    },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const room = (await roomResponse.json()) as {
    id: string;
    document: { openings: { id: string; wallIndex: number; offset: number; width: number }[] };
  };
  return { headers, roomId: room.id, doorId: room.document.openings[0]!.id };
}

test("adding a window preserves the existing door's id, so its style stays attached", async ({
  request,
}) => {
  const { headers, roomId, doorId } = await setup(request);

  const patched = await request.patch(`/api/v1/rooms/${roomId}`, {
    headers,
    data: {
      openings: [
        // The door sent back unchanged, its id included — must survive the round trip.
        {
          id: doorId,
          wallIndex: 0,
          type: 'DOOR',
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          offset: 0.5,
        },
        // A new window, far enough along the wall not to overlap: no id — the server assigns one.
        { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 2.5 },
      ],
    },
  });
  expect(patched.ok()).toBeTruthy();
  const body = (await patched.json()) as {
    document: { openings: { id: string; type: string; offset: number }[] };
  };
  expect(body.document.openings).toHaveLength(2);
  const door = body.document.openings.find((o) => o.type === 'DOOR');
  const window = body.document.openings.find((o) => o.type === 'WINDOW');
  expect(door?.id).toBe(doorId); // unchanged — the earlier bug regenerated every id on every PATCH
  expect(window?.id).toBeTruthy();
  expect(window?.id).not.toBe(doorId);
});

test("removing an opening leaves the remaining one's id untouched", async ({ request }) => {
  const { headers, roomId, doorId } = await setup(request);
  const withWindow = await request.patch(`/api/v1/rooms/${roomId}`, {
    headers,
    data: {
      openings: [
        {
          id: doorId,
          wallIndex: 0,
          type: 'DOOR',
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          offset: 0.5,
        },
        { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 2.5 },
      ],
    },
  });
  expect(withWindow.ok()).toBeTruthy();

  // Remove the window: door sent back alone, with its id.
  const removed = await request.patch(`/api/v1/rooms/${roomId}`, {
    headers,
    data: {
      openings: [
        {
          id: doorId,
          wallIndex: 0,
          type: 'DOOR',
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          offset: 0.5,
        },
      ],
    },
  });
  expect(removed.ok()).toBeTruthy();
  const body = (await removed.json()) as { document: { openings: { id: string }[] } };
  expect(body.document.openings).toHaveLength(1);
  expect(body.document.openings[0]!.id).toBe(doorId);
});

test('two openings on the same wall may not overlap', async ({ request }) => {
  const { headers, roomId, doorId } = await setup(request);

  // A window offset to sit squarely on top of the door (0.5..1.4).
  const overlapping = await request.patch(`/api/v1/rooms/${roomId}`, {
    headers,
    data: {
      openings: [
        {
          id: doorId,
          wallIndex: 0,
          type: 'DOOR',
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          offset: 0.5,
        },
        { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.0 },
      ],
    },
  });
  expect(overlapping.status()).toBe(400);
  const body = (await overlapping.json()) as { code?: string };
  expect(body.code).toBe('OPENING_OVERLAP');

  // Openings that only touch edge-to-edge are fine (not an overlap).
  const touching = await request.patch(`/api/v1/rooms/${roomId}`, {
    headers,
    data: {
      openings: [
        {
          id: doorId,
          wallIndex: 0,
          type: 'DOOR',
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          offset: 0.5,
        },
        { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4 },
      ],
    },
  });
  expect(touching.ok()).toBeTruthy();
});

/**
 * Width/height/sillHeight editing is a plain number input + blur, unlike add/drag — so unlike the
 * API-level tests above, this drives the real "Kapı & pencere" panel in the browser.
 */
async function setupEditor(page: Page) {
  const email = `room-opening-size-${stamp()}@test.local`;
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Opening Size Test', email, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };

  // 4.2 x 3.6 m room, one window on wall 0 (4.2 m long) with room to grow.
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Opening Size room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.5 },
      ],
    },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const roomId = ((await roomResponse.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Opening Size design' },
  });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;

  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  return { roomId, page };
}

test("a window's width is editable and the new size survives a reload (§09)", async ({ page }) => {
  await setupEditor(page);
  const width = page.getByLabel('Genişlik (cm)');
  await expect(width).toHaveValue('120');
  await width.fill('150');
  // Task 39: a size is saved with the card's button (or Enter), no longer when the field loses the focus.
  await page.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(page.getByText('Ölçüler kaydedildi.')).toBeVisible();
  // The field settles back to the server's own value once the PATCH lands.
  await expect(width).toHaveValue('150');

  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  await expect(page.getByLabel('Genişlik (cm)')).toHaveValue('150');
});

test('a width that no longer fits the wall is rejected with a readable message (§09)', async ({
  page,
}) => {
  await setupEditor(page);
  const width = page.getByLabel('Genişlik (cm)');
  // Wall is 4.2 m; offset 0.5 m + 5 m is well past the far end.
  await width.fill('500');
  await page.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(page.getByText('Bu genişlik duvara sığmıyor.')).toBeVisible();
  // Rejected client-side, before any request: the typed value stays so the user can fix it.
  await expect(width).toHaveValue('500');

  // Reloading confirms nothing was actually sent to the server.
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  await expect(page.getByLabel('Genişlik (cm)')).toHaveValue('120');
});
