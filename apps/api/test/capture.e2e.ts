import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoomDocumentSchema, toCaptureKey } from '@keyif/scene-schema';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../src/users/consent';
import {
  adminToken,
  bearer,
  createTestApp,
  registerUser,
  registerVendor,
  type TestApp,
} from './helpers/app';

const input = () => ({
  name: 'Scanned room',
  ceilingHeight: 2.7,
  floorPolygon: [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ],
  openings: [{ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
  capturedObjects: [
    {
      category: 'sofa',
      width: 2,
      depth: 0.8,
      height: 0.9,
      position: { x: 2, y: 0, z: 3 },
      rotationY: 0.2,
      visible: true,
      userCorrected: true,
    },
  ],
});
describe('normalized room capture', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  async function premium() {
    const user = await registerUser(t);
    await t
      .http()
      .post('/api/v1/users/me/plan')
      .set(bearer(user.accessToken))
      .send({ planCode: 'user_premium_monthly' })
      .expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
    return { ...user, id: row.id };
  }
  const capture = (token: string, body: object) =>
    t.http().post('/api/v1/rooms/capture').set(bearer(token)).send(body);
  it('round-trips a wall-attached platform with a server id and the common origin shift', async () => {
    const user = await premium();
    const body = { ...input(), consent: true, openings: [],
      floorPolygon: [[10, 20], [15, 20], [15, 24], [10, 24]],
      raisedAreas: [{ id: 'r-0', x: 11, z: 20, width: 2, depth: 1, elevation: 0.4 }],
      capturedObjects: [{ ...input().capturedObjects[0]!, position: { x: 12, y: 0.4, z: 20.5 } }],
    };
    const created = await capture(user.accessToken, body).expect(201);
    const area = created.body.document.raisedAreas[0];
    expect(area).toEqual({ ...body.raisedAreas[0], id: expect.any(String), x: 1, z: 0 });
    expect(area.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(area.id).not.toBe('r-0');
    expect(created.body.document.capturedObjects[0].position).toEqual({ x: 2, y: 0.4, z: 0.5 });
    const fetched = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(fetched.body.document).toEqual(created.body.document);
  });
  it('rounds the scan frame to mm while keeping a cm platform inside an L concavity', async () => {
    const user = await premium();
    // The wall starts at 10.001 m after server rounding, not at a whole cm.
    // Mobile rounds its near corner up and far edge down before submitting.
    const body = { ...input(), consent: true, openings: [], capturedObjects: [],
      floorPolygon: [[10.0014, 20.0014], [16.0004, 20.0014], [16.0004, 22.0094],
        [12.0094, 22.0094], [12.0094, 26.0004], [10.0014, 26.0004]],
      raisedAreas: [{ id: 'r-0', x: 10.01, z: 20.01, width: 1.99, depth: 3.99, elevation: 0.4 }],
    };
    const created = await capture(user.accessToken, body).expect(201);
    expect(created.body.document.floorPolygon).toEqual([[0, 0], [5.999, 0], [5.999, 2.008], [2.008, 2.008], [2.008, 5.999], [0, 5.999]]);
    expect(created.body.document.raisedAreas[0]).toEqual({ ...body.raisedAreas[0], id: expect.any(String), x: 0.009, z: 0.009 });
    const fetched = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(fetched.body.document).toEqual(created.body.document);
    const rejected = await capture(user.accessToken, { ...body, raisedAreas: [{ ...body.raisedAreas[0], x: 10.03 }] }).expect(400);
    expect(rejected.body.code).toBe('RAISED_AREA_INVALID');
    expect(rejected.body.details).toContainEqual(expect.objectContaining({ code: 'RAISED_AREA_OUTSIDE' }));
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(1);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(1);
  });
  it('LV-3 Rev 3: a free-polygon raised area with a vertex on a non-orthogonal wall is stored as sent (1 mm, after the phone\'s inward nudge); the un-nudged vertex is refused', async () => {
    const user = await premium();
    const room = [[0, 0], [5, 0], [5, 3], [2.1, 4.237], [0, 4]];
    const origin = { source: 'SCAN', confidence: 'MEDIUM', scanElevation: 0.29, analysis: 'lv2-1' };
    // What the phone sends: validated by the same engine validator against the 1 mm room; the vertex that rounded outside the diagonal wall moved 1 mm inward.
    const sent = { id: 'r-0', x: 1, z: 1, width: 3, depth: 2.5, elevation: 0.3, origin, polygon: [[1, 1], [4, 1], [4, 3.2], [3.981, 3.434], [1, 3.5]] };
    const body = { ...input(), consent: true, openings: [], capturedObjects: [], floorPolygon: room, raisedAreas: [sent] };
    const created = await capture(user.accessToken, body).expect(201);
    expect(created.body.document.raisedAreas[0]).toEqual({ ...sent, id: expect.any(String) });
    const fetched = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(fetched.body.document.raisedAreas[0].polygon).toEqual(sent.polygon);
    const outside = { ...sent, depth: 2.5, polygon: [[1, 1], [4, 1], [4, 3.2], [3.981, 3.435], [1, 3.5]] };
    const rejected = await capture(user.accessToken, { ...body, raisedAreas: [outside] }).expect(400);
    expect(rejected.body.code).toBe('RAISED_AREA_INVALID');
    expect(rejected.body.details).toContainEqual(expect.objectContaining({ code: 'RAISED_AREA_OUTSIDE' }));
  });
  it('accepts a 1 m platform with at least 1.8 m headroom', async () => {
    const user = await premium();
    const result = await capture(user.accessToken, { ...input(), ceilingHeight: 2.8, consent: true,
      raisedAreas: [{ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 1 }],
    }).expect(201);
    expect(result.body.document.raisedAreas[0].elevation).toBe(1);
  });
  it.each([
    [2.7, [{ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 1 }]],
    [2.5, [{ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 0.8 }]],
    [2.7, [{ id: 'r-0', x: 4.5, z: 0, width: 2, depth: 1, elevation: 0.4 }]],
    [2.7, [{ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 1.01 }]],
    [2.7, null],
  ])('rejects invalid platform atomically under %s m ceiling: %j', async (ceilingHeight, raisedAreas) => {
    const user = await premium();
    const rejected = await capture(user.accessToken, { ...input(), ceilingHeight, raisedAreas, consent: true }).expect(400);
    expect(rejected.body.code).toBe('RAISED_AREA_INVALID');
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(0);
  });
  it('round-trips scan structures and dropped ceilings with server ids and a common origin shift', async () => {
    const user = await premium();
    const body = { ...input(), consent: true, openings: [],
      floorPolygon: [[10, 20], [15, 20], [15, 24], [10, 24]],
      structures: [{ id: 's-0', kind: 'COLUMN', shape: 'RECT', x: 12, z: 22, width: 0.4, depth: 0.5, rotationY: 0.3 }],
      ceilingAreas: [{ id: 'c-0', x: 11, z: 21, width: 2, depth: 1, elevation: 0.3 }],
      capturedObjects: [{ ...input().capturedObjects[0]!, position: { x: 13, y: 0, z: 23 } }],
    };
    const created = await capture(user.accessToken, body).expect(201);
    const document = created.body.document;
    expect(document.structures[0]).toEqual({ ...body.structures[0], id: expect.any(String), x: 2, z: 2 });
    expect(document.ceilingAreas[0]).toEqual({ ...body.ceilingAreas[0], id: expect.any(String), x: 1, z: 1 });
    expect(document.capturedObjects[0].position).toEqual({ x: 3, y: 0, z: 3 });
    for (const item of [...document.structures, ...document.ceilingAreas]) expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(document.structures[0].id).not.toBe('s-0');
    expect(document.ceilingAreas[0].id).not.toBe('c-0');
    const fetched = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(fetched.body.document).toEqual(document);
  });
  it('E22g: stores a measured elevated aperture and vertically stacked openings; refuses a partial 2-D overlap', async () => {
    const user = await premium();
    const base = { ...input(), consent: true, ceilingHeight: 4, capturedObjects: [] };
    const door = { type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5 };
    const high = { type: 'OPENING', wallIndex: 0, width: 0.9, height: 0.6, sillHeight: 3.2, offset: 0.5 };
    const res = await capture(user.accessToken, { ...base, openings: [door, high] }).expect(201);
    const stored = res.body.document.openings as { type: string; sillHeight: number; height: number }[];
    expect(stored.find((o) => o.type === 'OPENING')).toMatchObject({ sillHeight: 3.2, height: 0.6 });
    expect(stored.find((o) => o.type === 'DOOR')).toMatchObject({ sillHeight: 0, height: 2.1 });
    const partial = await capture(user.accessToken, { ...base, openings: [door, { ...high, sillHeight: 1.5, offset: 1 }] }).expect(400);
    expect(partial.body.code).toBe('OPENING_OVERLAP');
  });
  it('round-trips a rotated captured WALL without changing its centre or yaw', async () => {
    const user = await premium();
    const wall = { id: 's-0', kind: 'WALL', shape: 'RECT', x: 3, z: 2, width: 1.2, depth: 0.1, rotationY: Math.PI / 2 + 0.3 };
    const created = await capture(user.accessToken, { ...input(), consent: true, structures: [wall] }).expect(201);
    expect(created.body.document.structures[0]).toEqual({ ...wall, id: expect.any(String) });
    const fetched = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(fetched.body.document.structures).toEqual(created.body.document.structures);
  });
  it('accepts a structure with clearance near a door swing after mm rounding and rejects an intersecting one atomically', async () => {
    const user = await premium();
    const tangent = Math.SQRT1_2 + 0.003 / Math.SQRT2;
    const structure = { id: 's-0', kind: 'COLUMN', shape: 'RECT', x: 0.5 + tangent + 0.2, z: tangent + 0.2, width: 0.4, depth: 0.4, rotationY: 0 };
    const body = { ...input(), consent: true, floorPolygon: [[-0.0004, -0.0004], [5.0004, -0.0004], [5.0004, 4.0004], [-0.0004, 4.0004]],
      openings: [{ ...input().openings[0]!, width: 1, swing: 'INWARD_LEFT' }], structures: [structure] };
    const created = await capture(user.accessToken, body).expect(201);
    expect(created.body.document.floorPolygon[0]).toEqual([0, 0]);
    expect(created.body.document.structures[0]).toMatchObject({ x: structure.x, z: structure.z });
    const rejected = await capture(user.accessToken, { ...body, structures: [{ ...structure, x: structure.x - 0.005, z: structure.z - 0.005 }] }).expect(400);
    expect(rejected.body.code).toBe('STRUCTURE_INVALID');
    expect(rejected.body.details.some((issue: { code: string }) => issue.code === 'STRUCTURE_DOOR_SWING')).toBe(true);
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(1);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(1);
  });
  it.each([
    ['structures', [{ id: 's-0', kind: 'COLUMN', x: 2, z: 2, width: 4, depth: 0.4 }], 'STRUCTURE_INVALID'],
    ['structures', [{ id: 's-0', kind: 'WALL', x: 1, z: 0.1, width: 2, depth: 0.1 }], 'STRUCTURE_INVALID'],
    ['structures', null, 'STRUCTURE_INVALID'],
    ['ceilingAreas', [{ id: 'c-0', x: 1, z: 1, width: 1, depth: 1, elevation: 1.1 }], 'CEILING_AREA_INVALID'],
    ['ceilingAreas', [{ id: 'c-0', x: 4.9, z: 1, width: 1, depth: 1, elevation: 0.3 }], 'CEILING_AREA_INVALID'],
    ['ceilingAreas', null, 'CEILING_AREA_INVALID'],
  ])('invalid %s is atomic (%j)', async (key, value, code) => {
    const user = await premium();
    const result = await capture(user.accessToken, { ...input(), consent: true, [key]: value }).expect(400);
    expect(result.body.code).toBe(code);
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(0);
  });
  it('stores consent, provenance, server ids and corrected furniture; reuse, withdrawal and regrant', async () => {
    const user = await premium();
    const first = await capture(user.accessToken, { ...input(), consent: true }).expect(201);
    expect(first.body.source).toBe('CAPTURE');
    expect(first.body.originClass).toBe('A');
    expect(first.body.document.capturedObjects[0]).toEqual({ ...input().capturedObjects[0]!, id: expect.any(String) });
    for (const item of [...first.body.document.capturedObjects, ...first.body.document.openings])
      expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(RoomDocumentSchema.safeParse(first.body.document).success).toBe(true);
    const stored = await t.prisma.room.findUniqueOrThrow({ where: { id: first.body.id } });
    expect(stored.source).toBe('CAPTURE');
    expect(stored.originClass).toBe('A');
    expect(stored.document).toEqual(first.body.document);
    expect(
      await t.prisma.userConsent.count({
        where: { userId: user.id, type: 'CAPTURE', withdrawnAt: null },
      }),
    ).toBe(1);
    expect(await t.prisma.userConsent.findFirst({ where: { userId: user.id, type: 'CAPTURE' } })).toMatchObject({ textVersion: 2 });
    const second = await capture(user.accessToken, input()).expect(201);
    expect(second.body.document.capturedObjects[0].id).not.toBe(
      first.body.document.capturedObjects[0].id,
    );
    expect(second.body.document.openings[0].id).not.toBe(first.body.document.openings[0].id);
    for (let i = 0; i < 2; i++)
      await t
        .http()
        .post('/api/v1/users/me/consents/capture/withdraw')
        .set(bearer(user.accessToken))
        .expect(204);
    expect((await capture(user.accessToken, input()).expect(400)).body.code).toBe(
      'CAPTURE_CONSENT_REQUIRED',
    );
    await t.http().get(`/api/v1/rooms/${first.body.id}`).set(bearer(user.accessToken)).expect(200);
    await capture(user.accessToken, { ...input(), consent: true }).expect(201);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(
      2,
    );
    const me = await t.http().get('/api/v1/users/me').set(bearer(user.accessToken)).expect(200);
    expect(
      me.body.consents.filter(
        (c: { type: string; withdrawnAt: string | null }) => c.type === 'CAPTURE' && !c.withdrawnAt,
      ),
    ).toHaveLength(1);
  });
  it('round-trips taxonomy fields through capture, read and polygon/name updates', async () => {
    const user = await premium();
    const body = { ...input(), consent: true, capturedObjects: [{ ...input().capturedObjects[0]!, category: 'seating.corner_sofa', rawCategory: 'sofa', anchor: 'FLOOR', source: 'ROOMPLAN' }] };
    const created = await capture(user.accessToken, body).expect(201);
    const original = created.body.document.capturedObjects[0];
    expect(original).toEqual({ ...body.capturedObjects[0], id: expect.any(String) });
    const updated = await t.http().patch(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).send({
      name: 'Shifted capture', floorPolygon: [[1, 1], [6, 1], [6, 5], [1, 5]],
    }).expect(200);
    expect(updated.body.name).toBe('Shifted capture');
    const shifted = { ...original, position: { ...original.position, x: original.position.x - 1, z: original.position.z - 1 } };
    expect(updated.body.document.capturedObjects[0]).toEqual(shifted);
    const read = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(read.body.document.capturedObjects[0]).toEqual(shifted);
    const stored = await t.prisma.room.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.document).toEqual(read.body.document);
  });
  it('accepts well-formed future roots and normalizes new keys without deriving anchors', async () => {
    const user = await premium();
    for (const category of ['storage.future_kind', 'unknown', 'hob', ' SEATING.SOFA ', 'foo.bar', 'garbage', 'sofa', 'a'.repeat(40)]) {
      const object = { ...input().capturedObjects[0]!, category, rawCategory: 'storage', source: 'ROOMPLAN' };
      const created = await capture(user.accessToken, { ...input(), consent: true, capturedObjects: [object] }).expect(201);
      const expected = { ...object, category: category.trim().toLowerCase(), id: expect.any(String) };
      expect(created.body.document.capturedObjects[0]).toEqual(expected);
      const read = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
      expect(read.body.document.capturedObjects[0]).toEqual(expected);
      if (category === 'foo.bar') expect(toCaptureKey(read.body.document.capturedObjects[0].category, undefined, object.rawCategory)).toBe('unknown');
    }
  });
  it('stores a 1 cm manual rug without rawCategory and keeps width/depth minimums at 5 cm', async () => {
    const user = await premium();
    const rug = { ...input().capturedObjects[0]!, category: 'textiles.rug', source: 'MANUAL', anchor: 'FLOOR',
      width: 2, depth: 1.4, height: 0.01, position: { x: 2, y: 0, z: 2 }, rotationY: 0, userCorrected: false };
    const created = await capture(user.accessToken, { ...input(), consent: true, capturedObjects: [rug] }).expect(201);
    const stored = created.body.document.capturedObjects[0];
    expect(stored).toEqual({ ...rug, id: expect.any(String) });
    expect(stored).not.toHaveProperty('rawCategory');
    expect(RoomDocumentSchema.safeParse(created.body.document).success).toBe(true);
    const read = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(read.body.document.capturedObjects[0]).toEqual(stored);
    for (const patch of [{ height: 0.009 }, { width: 0.049 }, { depth: 0.049 }]) {
      const invalid = await capture(user.accessToken, { ...input(), capturedObjects: [{ ...rug, ...patch }] }).expect(400);
      expect(invalid.body.code).toBe('VALIDATION_FAILED');
    }
  });
  it.each(['MANUAL', 'DETECTOR'])('validates and lowercases %s keys without rawCategory', async (source) => {
    const user = await premium();
    await t.prisma.userConsent.create({ data: { userId: user.id, type: 'DETECTOR', textVersion: 1 } }); // M9-3b tripwire
    const object = { ...input().capturedObjects[0]!, category: ' Lighting.Chandelier ', source, anchor: 'CEILING' };
    const result = await capture(user.accessToken, { ...input(), consent: true, capturedObjects: [object] }).expect(201);
    expect(result.body.document.capturedObjects[0]).toMatchObject({ category: 'lighting.chandelier', source, anchor: 'CEILING' });
    expect(result.body.document.capturedObjects[0]).not.toHaveProperty('rawCategory');
    for (const category of ['Foo Bar!', 'a..b', 'a.b.c.d']) {
      const invalid = await capture(user.accessToken, { ...input(), capturedObjects: [{ ...object, category }] }).expect(400);
      expect(invalid.body.code).toBe('VALIDATION_FAILED');
    }
  });
  it('preserves the exact category of legacy bodies without rawCategory', async () => {
    const user = await premium();
    const object = { ...input().capturedObjects[0]!, category: ' Sofa Label! ' };
    const created = await capture(user.accessToken, { ...input(), consent: true, capturedObjects: [object] }).expect(201);
    expect(created.body.document.capturedObjects[0]).toEqual({ ...object, id: expect.any(String) });
  });
  it('rejects invalid taxonomy fields and attributes with the usual validation shape', async () => {
    const user = await premium();
    for (const extra of [
      ...['Foo Bar!', 'a..b', 'a.b.c.d', 'a'.repeat(41)].map((category) => ({ category, rawCategory: 'sofa' })),
      { rawCategory: 123 }, { rawCategory: '' }, { rawCategory: 'a'.repeat(41) }, { rawCategory: null },
      { anchor: 'TABLE' }, { anchor: null }, { source: 'CAMERA' }, { source: null },
      { attributes: { sofaType: 'lShaped' } }, { attributes: {} },
    ]) {
      const response = await capture(user.accessToken, { ...input(), consent: true, capturedObjects: [{ ...input().capturedObjects[0]!, category: 'seating.sofa', ...extra }] }).expect(400);
      expect(response.body).toMatchObject({ code: 'VALIDATION_FAILED', details: expect.any(Array) });
    }
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
  });
  it('stores the latest consent version above the required version without reducing it', async () => {
    const user = await premium();
    await capture(user.accessToken, { ...input(), consent: true, consentVersion: 3 }).expect(201);
    expect(await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } }))
      .toEqual([expect.objectContaining({ textVersion: 3, withdrawnAt: null })]);
  });
  it('checks DTO then entitlement then consent, before quota and geometry', async () => {
    // user_free includes capture since the 2026-10-29 plan change, so the entitlement case uses its own plan.
    const free = await registerUser(t);
    const freeId = (await t.prisma.user.findUniqueOrThrow({ where: { email: free.email } })).id;
    const noCapture = await t.prisma.planDefinition.create({
      data: {
        code: `no-capture-${freeId}`,
        name: 'No capture',
        audience: 'END_USER',
        period: 'MONTHLY',
        price: 1,
        captureEnabled: false,
      },
    });
    await t.prisma.userSubscription.updateMany({
      where: { userId: freeId },
      data: { planId: noCapture.id },
    });
    expect(
      (await capture(free.accessToken, { ...input(), ceilingHeight: 7 }).expect(400)).body.code,
    ).toBe('VALIDATION_FAILED');
    expect((await capture(free.accessToken, input()).expect(403)).body.code).toBe(
      'FEATURE_NOT_IN_PLAN',
    );
    const user = await premium();
    expect(
      (
        await capture(user.accessToken, {
          ...input(),
          floorPolygon: [
            [0, 0],
            [2, 2],
            [2, 0],
            [0, 2],
          ],
        }).expect(400)
      ).body.code,
    ).toBe('CAPTURE_CONSENT_REQUIRED');
  });
  it('rejects geometry with the existing codes and atomically writes neither room nor consent', async () => {
    const user = await premium();
    for (const [body, code] of [
      [
        {
          ...input(),
          floorPolygon: [
            [0, 0],
            [2, 2],
            [2, 0],
            [0, 2],
          ],
        },
        'POLYGON_INVALID',
      ],
      [{ ...input(), openings: [{ ...input().openings[0], wallIndex: 9 }] }, 'OPENING_WALL'],
      [{ ...input(), openings: [{ ...input().openings[0], offset: 4.5 }] }, 'OPENING_TOO_WIDE'],
    ] as const) {
      expect(
        (await capture(user.accessToken, { ...body, consent: true }).expect(400)).body.code,
      ).toBe(code);
      expect(
        await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } }),
      ).toBe(0);
      expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
    }
    await capture(user.accessToken, {
      ...input(),
      consent: true,
      floorPolygon: [
        [10, 20],
        [15, 20],
        [15, 24],
        [10, 24],
      ],
      capturedObjects: [{ ...input().capturedObjects[0], position: { x: 12, y: 0, z: 23 } }],
    })
      .expect(201)
      .then((r) =>
        expect(r.body.document.capturedObjects[0].position).toEqual({ x: 2, y: 0, z: 3 }),
      );
  });
  it('validates all bounded arrays, object sizes, finite coordinates and forbidden client fields', async () => {
    const user = await premium();
    const body = input(),
      object = body.capturedObjects[0]!;
    const invalid = [
      { ceilingHeight: 1.9 },
      { ceilingHeight: 6.1 },
      {
        floorPolygon: [
          [0, 0],
          [1, 1],
        ],
      },
      { floorPolygon: Array.from({ length: 41 }, (_, i) => [i, i]) },
      {
        floorPolygon: [
          [0, 0],
          [5, 0],
          [5, null],
          [0, 4],
        ],
      },
      {
        floorPolygon: [
          [0, 0, 1],
          [5, 0],
          [5, 4],
          [0, 4],
        ],
      },
      { openings: Array(21).fill(body.openings[0]) },
      { capturedObjects: Array(151).fill(object) },
      ...[
        { width: 0.04 },
        { depth: 10.01 },
        { height: 0 },
        { category: 'x'.repeat(41) },
        { position: { x: null, y: 0, z: 0 } },
        { position: undefined },
        { rotationY: null },
        { id: 'client' },
        { textureUrl: 'https://example.org/image' },
      ].map((o) => ({ capturedObjects: [{ ...object, ...o }] })),
      ...[
        { width: 0.2 },
        { height: 6.1 },
        { sillHeight: -0.1 },
        { offset: -1 },
      ].map((o) => ({ openings: [{ ...body.openings[0], ...o }] })),
      { source: 'CAPTURE' },
      { originClass: 'B' },
      { images: [] },
      { capturedObjects: [{ ...object, visible: 'true' }] },
      { capturedObjects: [{ ...object, userCorrected: 'false' }] },
    ];
    expect(
      (await capture(user.accessToken, { ...body, consent: 'false' }).expect(400)).body.code,
    ).toBe('VALIDATION_FAILED');
    for (const bad of invalid)
      expect(
        (await capture(user.accessToken, { ...body, ...bad, consent: true }).expect(400)).body.code,
      ).toBe('VALIDATION_FAILED');
    // Since PR #19 an opening may carry an id (to keep scene overrides on update); a new capture
    // room never adopts it: the server generates every id.
    const withClientId = await capture(user.accessToken, {
      ...body,
      openings: [{ ...body.openings[0], id: 'client' }],
      consent: true,
    }).expect(201);
    expect(withClientId.body.document.openings.map((o: { id: string }) => o.id)).not.toContain('client');
    // Neither the document nor the opening rows ever keep it.
    const stored = await t.prisma.roomOpening.findMany({ where: { roomId: withClientId.body.id } });
    expect(stored.map((o) => o.id)).not.toContain('client');
    expect(stored).toHaveLength(1);
  });
  it('never adopts the id of an existing opening, not even one of the same user', async () => {
    const user = await premium();
    const first = await capture(user.accessToken, { ...input(), consent: true }).expect(201);
    const existingId: string = first.body.document.openings[0].id;
    const second = await capture(user.accessToken, {
      ...input(),
      openings: [{ ...input().openings[0], id: existingId }],
    }).expect(201);
    const newId: string = second.body.document.openings[0].id;
    expect(newId).not.toBe(existingId);
    expect((await t.prisma.roomOpening.findMany({ where: { roomId: second.body.id } })).map((o) => o.id)).toEqual([newId]);
    // The first room still owns its opening.
    expect((await t.prisma.roomOpening.findUniqueOrThrow({ where: { id: existingId } })).roomId).toBe(first.body.id);
  });
  it('retains the quota error and rolls back consent on a quota failure', async () => {
    const user = await premium();
    const plan = await t.prisma.planDefinition.create({
      data: {
        code: `capture-quota-${user.id}`,
        name: 'Capture quota',
        audience: 'END_USER',
        period: 'MONTHLY',
        price: 1,
        captureEnabled: true,
        roomQuota: 0,
      },
    });
    await t.prisma.userSubscription.updateMany({
      where: { userId: user.id },
      data: { planId: plan.id },
    });
    const response = await capture(user.accessToken, {
      ...input(),
      consent: true,
      floorPolygon: [
        [0, 0],
        [2, 2],
        [2, 0],
        [0, 2],
      ],
    }).expect(403);
    expect(response.body.code).toBe('QUOTA_EXCEEDED');
    expect(response.body.details.action).toBe('room.create');
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(
      0,
    );
  });
  const coloredInput = () => ({ ...input(),
    surfaceColors: { floor: '#AABBCC', ceiling: '#F1F2F3', walls: [{ wallIndex: 0, colorHex: '#1122AA' }] },
    capturedObjects: [{ ...input().capturedObjects[0]!, colorHex: '#AB1234' }],
  });
  it.each([null, 2, 'no rows'] as const)('rejects colours with v%s atomically before geometry; keeps older scans working', async (textVersion) => {
    const user = await premium();
    const old = textVersion === 'no rows' ? undefined : await t.prisma.userConsent.create({ data: { userId: user.id, type: 'CAPTURE', textVersion } });
    for (const extra of [coloredInput(), { ...input(), surfaceColors: {} },
      { ...input(), capturedObjects: coloredInput().capturedObjects }]) {
      const response = await capture(user.accessToken, { ...extra, ...(old ? {} : { consent: true, consentVersion: 2 }), floorPolygon: [[0, 0], [2, 2], [2, 0], [0, 2]] }).expect(400);
      expect(response.body).toMatchObject({ code: 'CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 3 } });
      expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
      expect(await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } })).toEqual(old ? [old] : []);
    }
    await capture(user.accessToken, { ...input(), ...(old ? {} : { consent: true, consentVersion: 2 }) }).expect(201);
  });
  it.each([true, false])('upgrades v2 to v3 with colours=%s and avoids duplicate grants', async (colors) => {
    const user = await premium();
    await t.prisma.userConsent.create({ data: { userId: user.id, type: 'CAPTURE', textVersion: 2 } });
    const body = colors ? coloredInput() : input();
    const created = await capture(user.accessToken, { ...body, consent: true, consentVersion: 3 }).expect(201);
    await capture(user.accessToken, { ...body, consent: true, consentVersion: 3 }).expect(201);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(2);
    await capture(user.accessToken, coloredInput()).expect(201); // current v3, no grant needed
    const read = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    if (colors) {
      expect(read.body.document.surfaceColors).toEqual({ floor: '#aabbcc', ceiling: '#f1f2f3', walls: [{ wallIndex: 0, colorHex: '#1122aa' }] });
      expect(read.body.document.capturedObjects[0].colorHex).toBe('#ab1234');
      const renamed = await t.http().patch(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).send({ name: 'Renamed colours' }).expect(200);
      expect(renamed.body.document.surfaceColors).toEqual(read.body.document.surfaceColors);
      const changed = await t.http().patch(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).send({ floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] }).expect(200);
      expect(changed.body.document.surfaceColors).toEqual({ floor: '#aabbcc', ceiling: '#f1f2f3' });
      expect(changed.body.document.capturedObjects[0].colorHex).toBe('#ab1234');
    } else expect(read.body.document).not.toHaveProperty('surfaceColors');
  });
  it('validates hex and unique bounded edge indices without writing room or upgraded consent', async () => {
    const user = await premium();
    const old = await t.prisma.userConsent.create({ data: { userId: user.id, type: 'CAPTURE', textVersion: 2 } });
    for (const extra of [
      { surfaceColors: null }, { surfaceColors: { floor: 123 } }, { surfaceColors: { floor: null } },
      ...['#fff', '#ffffff00', 'aabbcc', 'bad'].map((colorHex) => ({ capturedObjects: [{ ...input().capturedObjects[0]!, colorHex }] })),
      { surfaceColors: { walls: [{ wallIndex: 0, colorHex: '#112233' }, { wallIndex: 0, colorHex: '#112233' }] } },
      { surfaceColors: { walls: [{ wallIndex: 4, colorHex: '#112233' }] } },
      { surfaceColors: { walls: Array(41).fill({ wallIndex: 0, colorHex: '#112233' }) } },
    ]) {
      expect((await capture(user.accessToken, { ...input(), ...extra, consent: true, consentVersion: 3 }).expect(400)).body.code).toBe('VALIDATION_FAILED');
      expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
      expect(await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } })).toEqual([old]);
    }
  });

  it('refuses consent versions above the latest even when not granting; no rows or rooms', async () => {
    const user = await premium();
    for (const consent of [true, false]) {
      const result = await capture(user.accessToken, { ...input(), consent, consentVersion: 5 }).expect(400);
      expect(result.body.code).toBe('VALIDATION_FAILED');
      expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
      expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(0);
    }
  });
  it('omits surfaceColors after a polygon patch when only wall colours existed', async () => {
    const user = await premium();
    const created = await capture(user.accessToken, { ...input(), consent: true, consentVersion: 3,
      surfaceColors: { walls: [{ wallIndex: 0, colorHex: '#123456' }] },
    }).expect(201);
    const changed = await t.http().patch(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken))
      .send({ floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] }).expect(200);
    expect(changed.body.document).not.toHaveProperty('surfaceColors');
    const read = await t.http().get(`/api/v1/rooms/${created.body.id}`).set(bearer(user.accessToken)).expect(200);
    expect(read.body.document).not.toHaveProperty('surfaceColors');
  });

  it('denies vendor and admin before DTO validation', async () => {
    const vendor = await registerVendor(t),
      admin = await adminToken(t);
    for (const token of [vendor.accessToken, admin]) {
      await capture(token, {}).expect(403);
      await t
        .http()
        .post('/api/v1/users/me/consents/capture/withdraw')
        .set(bearer(token))
        .expect(403);
    }
  });

  it('accepts a legacy null row at requirement 2, including alongside an outdated row', async () => {
    const user = await premium();
    await t.prisma.userConsent.createMany({ data: [
      { userId: user.id, type: 'CAPTURE', textVersion: 1 },
      { userId: user.id, type: 'CAPTURE', textVersion: null },
    ] });
    await capture(user.accessToken, input()).expect(201);
    // consentVersion is irrelevant when current consent already exists.
    await capture(user.accessToken, { ...input(), consent: true, consentVersion: 1 }).expect(201);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(2);
    const me = await t.http().get('/api/v1/users/me').set(bearer(user.accessToken)).expect(200);
    expect(me.body.consentRequirements).toMatchObject({ CAPTURE: 2 });
    expect(me.body.consents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'CAPTURE', textVersion: null, withdrawnAt: null }),
      expect.objectContaining({ type: 'CAPTURE', textVersion: 1, withdrawnAt: null }),
    ]));
  });

  it('requires re-consent for v1, retains old rows, exposes versions and withdraws every active row', async () => {
    const user = await premium();
    const old = await t.prisma.userConsent.create({ data: { userId: user.id, type: 'CAPTURE', textVersion: 1, grantedAt: new Date('2026-01-01') } });
    for (const extra of [{}, { consent: false, consentVersion: 2 }]) {
      const response = await capture(user.accessToken, { ...input(), ...extra }).expect(400);
      expect(response.body).toMatchObject({ code: 'CAPTURE_CONSENT_REQUIRED', details: { requiredVersion: 2 } });
      expect(await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } })).toEqual([old]);
      expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
    }
    await capture(user.accessToken, { ...input(), consent: true, consentVersion: 2 }).expect(201);
    expect(await t.prisma.userConsent.findUnique({ where: { id: old.id } })).toEqual(old);
    const me = await t.http().get('/api/v1/users/me').set(bearer(user.accessToken)).expect(200);
    expect(me.body.consentRequirements).toMatchObject({ CAPTURE: 2 });
    const consents = me.body.consents.filter((row: { type: string }) => row.type === 'CAPTURE');
    expect(consents.map((row: { textVersion: number }) => row.textVersion)).toEqual([2, 1]);
    expect(consents.every((row: { withdrawnAt: string | null }) => row.withdrawnAt === null)).toBe(true);
    await t.http().post('/api/v1/users/me/consents/capture/withdraw').set(bearer(user.accessToken)).expect(204);
    const rows = await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.withdrawnAt !== null)).toBe(true);
    expect((await capture(user.accessToken, input()).expect(400)).body.details).toEqual({ requiredVersion: 2 });
  });

  it('outdated requests and geometry failure during re-consent add no rows and leave v1 untouched', async () => {
    const user = await premium();
    const old = await t.prisma.userConsent.create({ data: { userId: user.id, type: 'CAPTURE', textVersion: 1 } });
    const outdated = await capture(user.accessToken, { ...input(), consent: true, consentVersion: 1 }).expect(400);
    expect(outdated.body).toMatchObject({ code: 'CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 2 } });
    expect(await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } })).toEqual([old]);
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
    const geometry = await capture(user.accessToken, { ...input(), consent: true, consentVersion: 2,
      floorPolygon: [[0, 0], [2, 2], [2, 0], [0, 2]],
    }).expect(400);
    expect(geometry.body.code).toBe('POLYGON_INVALID');
    expect(await t.prisma.userConsent.findMany({ where: { userId: user.id, type: 'CAPTURE' } })).toEqual([old]);
    expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
  });

  it.each(['2', 0, 1001, 2.5, true])('rejects non-integer or out-of-range consentVersion %s', async (consentVersion) => {
    const user = await premium();
    const response = await capture(user.accessToken, { ...input(), consent: true, consentVersion }).expect(400);
    expect(response.body.code).toBe('VALIDATION_FAILED');
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(0);
  });
});

describe('higher capture consent requirement via DI override', () => {
  let t: TestApp;
  beforeAll(async () => { t = await createTestApp([{ token: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 }]); });
  afterAll(async () => { await t.close(); });

  it('treats missing version as 2, refuses legacy regrant at required 3 and accepts v3 without altering history', async () => {
    const user = await registerUser(t);
    await t.http().post('/api/v1/users/me/plan').set(bearer(user.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    const account = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
    const old = await t.prisma.userConsent.create({ data: { userId: account.id, type: 'CAPTURE' } });
    const capture = (extra: object) => t.http().post('/api/v1/rooms/capture').set(bearer(user.accessToken)).send({ ...input(), ...extra });
    expect((await capture({}).expect(400)).body).toMatchObject({ code: 'CAPTURE_CONSENT_REQUIRED', details: { requiredVersion: 3 } });
    for (const extra of [{ consent: true }, { consent: true, consentVersion: 2 }]) {
      expect((await capture(extra).expect(400)).body).toMatchObject({ code: 'CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 3 } });
      expect(await t.prisma.userConsent.findMany({ where: { userId: account.id, type: 'CAPTURE' } })).toEqual([old]);
      expect(await t.prisma.room.count({ where: { userId: account.id } })).toBe(0);
    }
    await capture({ consent: true, consentVersion: 3 }).expect(201);
    await capture({}).expect(201);
    expect(await t.prisma.userConsent.count({ where: { userId: account.id, type: 'CAPTURE' } })).toBe(2);
    expect(await t.prisma.userConsent.findUnique({ where: { id: old.id } })).toEqual(old);
    expect((await t.http().get('/api/v1/users/me').set(bearer(user.accessToken)).expect(200)).body.consentRequirements).toMatchObject({ CAPTURE: 3 });
  });
});
