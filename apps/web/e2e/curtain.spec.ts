import { expect, test, type APIRequestContext } from '@playwright/test';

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
