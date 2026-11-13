import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** Run only via the task's guarded isolated wrapper; uses existing catalogue fixtures, no seed. */
describe('per-design captured edits', () => {
  let t: TestApp;
  let token: string;
  let roomId: string;
  let capturedId: string;
  let designId: string;
  let base: Record<string, unknown>;
  let item: Record<string, unknown>;
  beforeAll(async () => {
    t = await createTestApp();
    const user = await registerUser(t);
    token = user.accessToken;
    await t
      .http()
      .post('/api/v1/users/me/plan')
      .set(bearer(token))
      .send({ planCode: 'user_premium_monthly' })
      .expect(201);
    const product = await t.prisma.product.findFirstOrThrow({
      where: {
        kind: 'OBJECT',
        status: 'ACTIVE',
        anchorType: 'FLOOR',
        isBundle: false,
        vendor: { status: 'APPROVED' },
        width: { lte: 2 },
        depth: { lte: 1.2 },
        height: { lte: 2 },
      },
      // Deterministic pick: heap order changes when other suites update products.
      orderBy: { id: 'asc' },
    });
    const room = await t
      .http()
      .post('/api/v1/rooms/capture')
      .set(bearer(token))
      .send({
        name: 'M8-12 capture',
        consent: true,
        consentVersion: 3,
        ceilingHeight: 3,
        floorPolygon: [
          [0, 0],
          [8, 0],
          [8, 8],
          [0, 8],
        ],
        openings: [],
        capturedObjects: [
          {
            category: 'appliances.refrigerator',
            rawCategory: 'refrigerator',
            anchor: 'FLOOR',
            width: 1,
            depth: 1,
            height: 1.8,
            position: { x: 2, y: 0, z: 2 },
            rotationY: 0,
            visible: true,
            userCorrected: false,
            colorHex: '#eeeeee',
          },
        ],
      })
      .expect(201);
    roomId = room.body.id;
    capturedId = room.body.document.capturedObjects[0].id;
    const design = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(token))
      .send({ roomId, name: 'Captured edits' })
      .expect(201);
    designId = design.body.id;
    base = design.body.scene;
    item = {
      id: 'replacement',
      productId: product.id,
      assetVersion: 1,
      variantId: null,
      position: { x: 4, y: 0, z: 2 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    };
  });
  afterAll(async () => {
    await t?.close();
  });
  const overlaps = (result: { body: { validation: { issues: { code: string }[] } } }) =>
    result.body.validation.issues.filter((issue) => issue.code === 'CAPTURED_OVERLAP');
  const check = (scene: object) =>
    t
      .http()
      .post(`/api/v1/designs/${designId}/check`)
      .set(bearer(token))
      .send({ scene })
      .expect(201);

  it('checks obstacles at their edited pose, excluding hidden and live replacements; unknown ids do nothing', async () => {
    const scene = { ...base, items: [item] };
    expect(overlaps(await check(scene))).toHaveLength(0);
    const move = { dx: 2, dz: 0, dRotationY: 0 };
    expect(overlaps(await check({ ...scene, capturedEdits: [{ capturedId, move }] }))).toHaveLength(
      1,
    );
    expect(
      overlaps(await check({ ...scene, capturedEdits: [{ capturedId, move, hidden: true }] })),
    ).toHaveLength(0);
    expect(
      overlaps(
        await check({ ...scene, capturedEdits: [{ capturedId, move, replacedByItemId: item.id }] }),
      ),
    ).toHaveLength(0);
    expect(
      overlaps(await check({ ...scene, capturedEdits: [{ capturedId: 'unknown', move }] })),
    ).toHaveLength(0);
    const onScan = { ...item, position: { x: 2, y: 0, z: 2 } };
    expect(
      overlaps(
        await check({
          ...base,
          items: [onScan],
          capturedEdits: [{ capturedId, replacedByItemId: 'missing' }],
        }),
      ),
    ).toHaveLength(1);
  });
  it('round-trips hidden, colour and move edits through save and read while room and second design stay unchanged', async () => {
    const edits = [
      { capturedId, hidden: true, colorHex: '#123456', move: { dx: 2, dz: 0, dRotationY: 0.3 } },
      { capturedId: 'unknown', hidden: true },
    ];
    const saved = await t
      .http()
      .put(`/api/v1/designs/${designId}`)
      .set(bearer(token))
      .send({ baseVersion: 1, scene: { ...base, capturedEdits: edits } })
      .expect(200);
    expect(saved.body.scene.capturedEdits).toEqual(edits);
    const read = await t.http().get(`/api/v1/designs/${designId}`).set(bearer(token)).expect(200);
    expect(read.body.scene).toEqual(saved.body.scene);
    const room = await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(token)).expect(200);
    expect(room.body.document.capturedObjects[0]).toMatchObject({
      visible: true,
      colorHex: '#eeeeee',
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
    });
    const second = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(token))
      .send({ roomId, name: 'Unedited design' })
      .expect(201);
    expect(second.body.scene).not.toHaveProperty('capturedEdits');
    const legacy = await t
      .http()
      .put(`/api/v1/designs/${second.body.id}`)
      .set(bearer(token))
      .send({ baseVersion: 1, scene: second.body.scene })
      .expect(200);
    expect(legacy.body.scene).toEqual(second.body.scene);
  });
  it('keeps replacement links and item identities when duplicating a saved design', async () => {
    const edits = [{ capturedId, replacedByItemId: item.id }];
    const saved = await t
      .http()
      .put(`/api/v1/designs/${designId}`)
      .set(bearer(token))
      .send({ baseVersion: 2, scene: { ...base, items: [item], capturedEdits: edits } })
      .expect(200);
    const duplicate = await t
      .http()
      .post(`/api/v1/designs/${designId}/duplicate`)
      .set(bearer(token))
      .expect(201);
    expect(duplicate.body.scene).toEqual(saved.body.scene);
    expect(duplicate.body.scene.items[0].id).toBe(item.id);
    const read = await t
      .http()
      .get(`/api/v1/designs/${duplicate.body.id}`)
      .set(bearer(token))
      .expect(200);
    expect(read.body.scene.capturedEdits).toEqual(edits);
    expect(overlaps(read)).toHaveLength(0);
  });
});
