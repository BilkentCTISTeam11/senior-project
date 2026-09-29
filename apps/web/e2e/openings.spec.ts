import { expect, test, type APIRequestContext } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// This scene-level collision (OPENING_FRAME_COLLISION) cannot be exercised by dragging an item on
// the canvas here: react-three-fiber's raycasting-based item drag was not observed to register a
// synthetic Playwright pointer sequence in this environment, the same limitation documented in
// hover-cursor.spec.ts for hover. Instead this drives the exact two server endpoints the editor
// itself calls for this — POST /designs/:id/check (the editor's live "would this be blocked?" dry
// run) and PUT /designs/:id (the real save, which the API refuses with PLACEMENT_BLOCKED when any
// issue is a BLOCK) — so the behaviour is proven server-side rather than assumed from a UI probe.

async function setup(request: APIRequestContext) {
  const registration = await request.post('/api/v1/auth/register', {
    data: {
      name: 'Openings Test',
      email: `openings-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };

  // Room: 4.2 x 3.6 m. Door on wall 0 (z = 0, x 1.5..2.4). Window on wall 2 (z = 3.6, running
  // toward -x from x = 4.2): offset 1.0 -> x 3.2..2.0, sill 0.9 m, so it spans y 0.9..2.1 m.
  const roomResponse = await request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Openings room',
      ceilingHeight: 2.7,
      width: 4.2,
      depth: 3.6,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5 },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.0 },
      ],
    },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };

  const designResponse = await request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Openings design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId, version } = (await designResponse.json()) as {
    id: string;
    version: number;
  };

  const bookshelf = await request.get('/api/v1/products/rota-acik-kitaplik');
  expect(bookshelf.ok()).toBeTruthy();
  const { id: bookshelfId } = (await bookshelf.json()) as { id: string }; // 0.92 x 0.32 x 1.85 m

  const chair = await request.get('/api/v1/products/ince-ahsap-sandalye');
  expect(chair.ok()).toBeTruthy();
  const { id: chairId } = (await chair.json()) as { id: string }; // 0.46 x 0.5 x 0.82 m, under the sill

  return { headers, roomId, designId, version, bookshelfId, chairId };
}

const placedItem = (id: string, productId: string, x: number, z: number, y = 0) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: 'FLOOR' as const,
  origin: 'MANUAL' as const,
});

test('a floor item pushed into a window or door frame is blocked, and cannot be saved', async ({
  request,
}) => {
  const { headers, roomId, designId, version, bookshelfId } = await setup(request);

  // Tall bookshelf (1.85 m) pushed against the window: its footprint and the 0.9..2.1 m band
  // both land inside the frame's 6 cm protrusion into the room.
  const atWindow = {
    schemaVersion: 1,
    roomId,
    items: [placedItem('shelf-window', bookshelfId, 2.6, 3.42)],
  };
  const windowCheck = await request.post(`/api/v1/designs/${designId}/check`, {
    headers,
    data: { scene: atWindow },
  });
  expect(windowCheck.ok()).toBeTruthy();
  const windowResult = (await windowCheck.json()) as {
    validation: { ok: boolean; issues: { code: string; severity: string }[] };
  };
  expect(windowResult.validation.ok).toBe(false);
  expect(windowResult.validation.issues).toContainEqual(
    expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', severity: 'BLOCK' }),
  );

  // The same layout is refused on an actual save, not just flagged by the dry run.
  const save = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: { scene: atWindow, baseVersion: version },
  });
  expect(save.status()).toBe(400);
  const saveBody = (await save.json()) as { code?: string };
  expect(saveBody.code).toBe('PLACEMENT_BLOCKED');

  // Same bookshelf, pushed against the door frame instead: also blocked.
  const atDoor = {
    schemaVersion: 1,
    roomId,
    items: [placedItem('shelf-door', bookshelfId, 1.9, 0.2)],
  };
  const doorCheck = await request.post(`/api/v1/designs/${designId}/check`, {
    headers,
    data: { scene: atDoor },
  });
  expect(doorCheck.ok()).toBeTruthy();
  const doorResult = (await doorCheck.json()) as {
    validation: { issues: { code: string; severity: string }[] };
  };
  expect(doorResult.validation.issues).toContainEqual(
    expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', severity: 'BLOCK' }),
  );
});

test('seeded bed foot fits under a window while a bookcase still blocks its frame', async ({ request }) => {
  const registration = await request.post('/api/v1/auth/register', {
    data: { name: 'Height Map Test', email: `height-map-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = await registration.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Height map room', width: 4, depth: 4, ceilingHeight: 2.7,
      openings: [{ wallIndex: 3, type: 'WINDOW', width: 1.6, height: 1.3, sillHeight: 0.9, offset: 1 }],
    },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = await roomResponse.json() as { id: string };
  const designResponse = await request.post('/api/v1/designs', { headers, data: { roomId, name: 'Height map design' } });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId, version } = await designResponse.json() as { id: string; version: number };
  const [bedResponse, bookcaseResponse] = await Promise.all([
    request.get('/api/v1/products/yalin-cift-kisilik-yatak'),
    request.get('/api/v1/products/rota-acik-kitaplik'),
  ]);
  expect(bedResponse.ok()).toBeTruthy();
  expect(bookcaseResponse.ok()).toBeTruthy();
  const { id: bedId } = await bedResponse.json() as { id: string };
  const { id: bookcaseId } = await bookcaseResponse.json() as { id: string };
  const bedScene = { schemaVersion: 1, roomId, items: [
    { ...placedItem('bed-foot', bedId, 0.86, 1.07), rotationY: Math.PI },
  ] };
  const bedCheck = await request.post(`/api/v1/designs/${designId}/check`, { headers, data: { scene: bedScene } });
  expect(bedCheck.ok()).toBeTruthy();
  const bedResult = await bedCheck.json() as { validation: { issues: { code: string }[] } };
  expect(bedResult.validation.issues.map((issue) => issue.code)).not.toContain('OPENING_FRAME_COLLISION');
  const save = await request.put(`/api/v1/designs/${designId}`, { headers, data: { scene: bedScene, baseVersion: version } });
  expect(save.ok()).toBeTruthy();
  const saved = await save.json() as { scene: { items: { id: string }[] } };
  expect(saved.scene.items[0]?.id).toBe('bed-foot');

  const bookcaseScene = { schemaVersion: 1, roomId, items: [
    { ...placedItem('bookcase-frame', bookcaseId, 0.16, 2), rotationY: Math.PI / 2 },
  ] };
  const bookcaseCheck = await request.post(`/api/v1/designs/${designId}/check`, { headers, data: { scene: bookcaseScene } });
  expect(bookcaseCheck.ok()).toBeTruthy();
  const bookcaseResult = await bookcaseCheck.json() as { validation: { issues: { code: string; severity: string }[] } };
  expect(bookcaseResult.validation.issues).toContainEqual(expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', severity: 'BLOCK' }));
});

test('items clear of the frame are not flagged: below the sill, or far along the same wall', async ({
  request,
}) => {
  const { headers, roomId, designId, version, bookshelfId, chairId } = await setup(request);

  // The chair (0.82 m) stands directly under the window (sill at 0.9 m): footprint overlaps, but
  // never reaches the frame's vertical band, so it is not a collision.
  const underSill = {
    schemaVersion: 1,
    roomId,
    items: [placedItem('chair-under-sill', chairId, 2.6, 3.32)],
  };
  const underSillCheck = await request.post(`/api/v1/designs/${designId}/check`, {
    headers,
    data: { scene: underSill },
  });
  expect(underSillCheck.ok()).toBeTruthy();
  const underSillResult = (await underSillCheck.json()) as {
    validation: { issues: { code: string }[] };
  };
  expect(underSillResult.validation.issues.map((i) => i.code)).not.toContain(
    'OPENING_FRAME_COLLISION',
  );

  // The same tall bookshelf as the blocked case, but far along the window's own wall: no
  // horizontal overlap with the frame at all.
  const farAlongWall = {
    schemaVersion: 1,
    roomId,
    items: [placedItem('shelf-far', bookshelfId, 0.6, 3.42)],
  };
  const farCheck = await request.post(`/api/v1/designs/${designId}/check`, {
    headers,
    data: { scene: farAlongWall },
  });
  expect(farCheck.ok()).toBeTruthy();
  const farResult = (await farCheck.json()) as {
    validation: { ok: boolean; issues: { code: string }[] };
  };
  expect(farResult.validation.ok).toBe(true);
  expect(farResult.validation.issues.map((i) => i.code)).not.toContain('OPENING_FRAME_COLLISION');

  // A clean layout still saves normally.
  const save = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: { scene: farAlongWall, baseVersion: version },
  });
  expect(save.ok()).toBeTruthy();
});
