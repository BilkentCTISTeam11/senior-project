import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createTestApp, pinPlanLimits, registerUser, type TestApp } from './helpers/app';

/** FR-ROOM-01/02/05/06/07, FR-SUB-10/14, FR-DSN-11/16/26 (server side). Uses the seeded catalog. */
describe('rooms and designs', () => {
  let t: TestApp;
  let token: string;
  let sofa: { id: string; width: number; depth: number };
  let lamp: { id: string } | null;
  let restorePlan = async (): Promise<void> => undefined;

  beforeAll(async () => {
    t = await createTestApp();
    // Written against a free plan of one room, one design, 50 placements (the former CI plan env, no total limit): pinned, restored after.
    restorePlan = await pinPlanLimits(t, 'user_free', { roomQuota: 1, designQuota: 1, placementQuota: 50, placementTotalQuota: null });
    const u = await registerUser(t);
    token = u.accessToken;
    // Excludes bundles (task 19): a bundle's own Product row carries the whole group's bounding
    // footprint (e.g. a rug+sofa+table+chair layout), never placed as a single item itself.
    const s = await t.prisma.product.findFirstOrThrow({
      // A sofa-like listing: the widest floor item that is still a single piece (a shared dev database can hold sets
      // several metres deep, which can never fit where the test places the sofa).
      where: { status: 'ACTIVE', anchorType: 'FLOOR', isBundle: false, vendor: { status: 'APPROVED' }, depth: { lte: 1.2 } },
      orderBy: { width: 'desc' },
    });
    if (s.width === null || s.depth === null) throw new Error('A FLOOR object always has dimensions (products_dims_positive_finite).');
    sofa = { id: s.id, width: s.width, depth: s.depth };
    lamp = await t.prisma.product.findFirst({ where: { status: 'ACTIVE', anchorType: 'CEILING' } });
  });

  afterAll(async () => {
    await restorePlan();
    await t.close();
  });

  it('lists templates publicly, including two bedrooms (FR-ROOM-05)', async () => {
    const res = await t.http().get('/api/v1/rooms/templates').expect(200);
    expect(res.body.length).toBeGreaterThanOrEqual(6);
    expect(
      res.body.filter((r: { templateKey: string }) => r.templateKey.startsWith('bedroom')).length,
    ).toBeGreaterThanOrEqual(2);
    expect(res.body[0].document.schemaVersion).toBe(1);
  });

  it('stores mobile capability classes on template copies and defaults web copies to C', async () => {
    for (const originClass of ['A', 'B', undefined]) {
      const user = await registerUser(t);
      const room = await t.http().post('/api/v1/rooms/from-template').set(bearer(user.accessToken))
        .send({ templateKey: 'bedroom-small', ...(originClass ? { originClass } : {}) }).expect(201);
      expect(room.body.originClass).toBe(originClass ?? 'C');
      expect(room.body.document.originClass).toBe(originClass ?? 'C');
    }
  });

  it('rejects a room wider than 1000 m on create and on a PATCH, and nothing is written (CV3-04b security)', async () => {
    // Its own user: the free plan holds one room, which the later cases count on.
    const own = (await registerUser(t)).accessToken;
    const huge = [[0, 0], [4e11, 0], [4e11, 4], [0, 4]];
    const created = await t.http().post('/api/v1/rooms/polygon').set(bearer(own)).send({ name: 'Huge', ceilingHeight: 2.6, floorPolygon: huge }).expect(400);
    expect(created.body).toMatchObject({ code: 'POLYGON_INVALID', details: [{ code: 'POLYGON_TOO_LARGE' }] });
    const room = await t.http().post('/api/v1/rooms/polygon').set(bearer(own)).send({ name: 'Ok', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]] }).expect(201);
    const patched = await t.http().patch(`/api/v1/rooms/${room.body.id}`).set(bearer(own)).send({ floorPolygon: [[0, 0], [1200, 0], [1200, 3], [0, 3]] }).expect(400);
    expect(patched.body.details[0].code).toBe('POLYGON_TOO_LARGE');
    const after = await t.http().get(`/api/v1/rooms/${room.body.id}`).set(bearer(own)).expect(200);
    expect(after.body.document.floorPolygon).toEqual([[0, 0], [4, 0], [4, 3], [0, 3]]);
  });

  it('rejects an open/self-intersecting polygon and an opening wider than its wall (FR-ROOM-02)', async () => {
    const bad = await t
      .http()
      .post('/api/v1/rooms/polygon')
      .set(bearer(token))
      .send({
        name: 'Bow tie',
        ceilingHeight: 2.6,
        floorPolygon: [
          [0, 0],
          [2, 2],
          [2, 0],
          [0, 2],
        ],
      })
      .expect(400);
    expect(bad.body.code).toBe('POLYGON_INVALID');
    const wide = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({
        name: 'X',
        ceilingHeight: 2.6,
        width: 3,
        depth: 3,
        openings: [{ wallIndex: 0, type: 'DOOR', width: 2, height: 2.1, offset: 2 }],
      })
      .expect(400);
    expect(wide.body.code).toBe('OPENING_TOO_WIDE');
    const invalidRaised = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({
        name: 'Bad step',
        ceilingHeight: 2.7,
        width: 4,
        depth: 3,
        raisedAreas: [{ id: 'step', x: 1, z: 1, width: 1, depth: 1, elevation: 1 }],
      })
      .expect(400);
    expect(invalidRaised.body.code).toBe('RAISED_AREA_INVALID');
    expect(invalidRaised.body.details).toContainEqual(
      expect.objectContaining({ code: 'RAISED_HEADROOM' }),
    );
    const invalidCeiling = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({
        name: 'Bad soffit',
        ceilingHeight: 2.7,
        width: 4,
        depth: 3,
        ceilingAreas: [{ id: 'soffit', x: 1, z: 1, width: 1, depth: 1, elevation: 1 }],
      })
      .expect(400);
    expect(invalidCeiling.body.code).toBe('CEILING_AREA_INVALID');
    expect(invalidCeiling.body.details).toContainEqual(
      expect.objectContaining({ code: 'CEILING_HEADROOM' }),
    );
    const invalidFrame = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({
        name: 'Bad frame',
        ceilingHeight: 2.7,
        width: 4,
        depth: 3,
        // A 2 m border on a 4 x 3 m room overshoots past the centre on both axes.
        ceilingFrame: { width: 2, elevation: 0.3 },
      })
      .expect(400);
    expect(invalidFrame.body.code).toBe('CEILING_AREA_INVALID');
    expect(invalidFrame.body.details).toContainEqual(
      expect.objectContaining({ code: 'CEILING_FRAME_TOO_WIDE' }),
    );
  });

  it('free tier allows exactly one room, then answers 403 QUOTA_EXCEEDED (FR-SUB-10/14)', async () => {
    const room = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({
        name: 'Salon',
        ceilingHeight: 2.7,
        width: 4,
        depth: 3,
        openings: [
          {
            wallIndex: 0,
            type: 'DOOR',
            width: 0.9,
            height: 2.1,
            offset: 0.5,
            swing: 'INWARD_LEFT',
          },
        ],
      })
      .expect(201);
    expect(room.body.area).toBe(12);
    expect(room.body.document.openings[0].swing).toBe('INWARD_LEFT');
    const second = await t
      .http()
      .post('/api/v1/rooms/from-template')
      .set(bearer(token))
      .send({ templateKey: 'bedroom-small' })
      .expect(403);
    expect(second.body.code).toBe('QUOTA_EXCEEDED');
    const list = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    expect(list.body).toHaveLength(1);
  });

  it('re-anchors a raised area with a non-origin polygon and reports structured geometry errors', async () => {
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    const roomId = rooms.body[0].id as string;
    const floorPolygon = [
      [10, 20],
      [14, 20],
      [14, 23],
      [10, 23],
    ];
    const raisedAreas = [{ id: 'step', x: 11, z: 21, width: 1, depth: 1, elevation: 0.4 }];
    // A dropped ceiling area (§15) goes through the exact same origin-shift path, at a spot that
    // doesn't overlap the raised step (11..12, 21..22), so no combined-headroom check kicks in here.
    const ceilingAreas = [{ id: 'soffit', x: 12.5, z: 21, width: 1, depth: 1, elevation: 0.4 }];
    // The whole-room ceiling frame (§15 follow-up) has no x/z of its own, so it needs no shift.
    const ceilingFrame = { width: 0.3, elevation: 0.2 };
    const updated = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ floorPolygon, raisedAreas, ceilingAreas, ceilingFrame })
      .expect(200);
    expect(updated.body.document.floorPolygon).toEqual([
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ]);
    expect(updated.body.document.raisedAreas).toEqual([{ ...raisedAreas[0], x: 1, z: 1 }]);
    expect(updated.body.document.ceilingAreas).toEqual([{ ...ceilingAreas[0], x: 2.5, z: 1 }]);
    expect(updated.body.document.ceilingFrame).toEqual(ceilingFrame);
    const reloaded = await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(token)).expect(200);
    expect(reloaded.body.document.raisedAreas).toEqual(updated.body.document.raisedAreas);
    expect(reloaded.body.document.ceilingAreas).toEqual(updated.body.document.ceilingAreas);
    expect(reloaded.body.document.ceilingFrame).toEqual(ceilingFrame);

    const bad = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ raisedAreas: [{ ...updated.body.document.raisedAreas[0], x: 3.5 }] })
      .expect(400);
    expect(bad.body.code).toBe('RAISED_AREA_INVALID');
    expect(bad.body.details).toContainEqual(
      expect.objectContaining({ code: 'RAISED_AREA_OUTSIDE', areaId: 'step' }),
    );
    const badCeiling = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ ceilingAreas: [{ ...updated.body.document.ceilingAreas[0], x: 3.5 }] })
      .expect(400);
    expect(badCeiling.body.code).toBe('CEILING_AREA_INVALID');
    expect(badCeiling.body.details).toContainEqual(
      expect.objectContaining({ code: 'CEILING_AREA_OUTSIDE', areaId: 'soffit' }),
    );
    const malformed = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ raisedAreas: [{ ...updated.body.document.raisedAreas[0], width: -1 }] })
      .expect(400);
    expect(malformed.body.code).toBe('RAISED_AREA_INVALID');
    expect(malformed.body.details).toContainEqual(
      expect.objectContaining({ code: 'RAISED_AREA_SCHEMA' }),
    );
    const malformedCeiling = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ ceilingAreas: [{ ...updated.body.document.ceilingAreas[0], width: -1 }] })
      .expect(400);
    expect(malformedCeiling.body.code).toBe('CEILING_AREA_INVALID');
    expect(malformedCeiling.body.details).toContainEqual(
      expect.objectContaining({ code: 'CEILING_AREA_SCHEMA' }),
    );

    const shiftedAgain = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({
        floorPolygon: [
          [30, 40],
          [34, 40],
          [34, 43],
          [30, 43],
        ],
      })
      .expect(200);
    expect(shiftedAgain.body.document.raisedAreas).toEqual([{ ...raisedAreas[0], x: 1, z: 1 }]);
    expect(shiftedAgain.body.document.ceilingAreas).toEqual([{ ...ceilingAreas[0], x: 2.5, z: 1 }]);
    // Unchanged by the new polygon's shift, since it has no x/z of its own.
    expect(shiftedAgain.body.document.ceilingFrame).toEqual(ceilingFrame);
    // Restore the unraised, flat-ceiling room at its original origin-anchored polygon for the
    // existing design-placement test below (it was left shifted to [30,40]..[34,43] above).
    await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({
        floorPolygon: [
          [0, 0],
          [4, 0],
          [4, 3],
          [0, 3],
        ],
        raisedAreas: [],
        ceilingAreas: [],
        ceilingFrame: null,
      })
      .expect(200);
  });

  it('LV-5c: derives a diagonal ceiling step on the server, shifts it, re-derives it on wall edits and guards stale clients', async () => {
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    const roomId = rooms.body[0].id as string;
    const patch = (body: Record<string, unknown>) =>
      t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(token)).send(body);
    const rect = (w: number, d: number, ox = 0, oz = 0) => [
      [ox, oz],
      [ox + w, oz],
      [ox + w, oz + d],
      [ox, oz + d],
    ];
    const area = (poly: number[][]) =>
      Math.abs(poly.reduce((sum, [x1, z1], i) => {
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        return sum + x1! * z2! - x2! * z1!;
      }, 0)) / 2;

    // A client polygon and bounding rectangle are replaced by the derived ones (room sent at a non-origin offset).
    const created = await patch({
      floorPolygon: rect(4, 3, 10, 20),
      raisedAreas: [],
      ceilingAreas: [
        {
          id: 'step',
          x: 0,
          z: 0,
          width: 1,
          depth: 1,
          elevation: 0.3,
          polygon: [[0, 0], [1, 0], [0, 1]],
          split: { a: [10, 20], b: [14, 23], side: 1 },
        },
      ],
    }).expect(200);
    const step = created.body.document.ceilingAreas[0];
    expect(step.split).toEqual({ a: [0, 0], b: [4, 3], side: 1 });
    expect(area(step.polygon)).toBeCloseTo(6, 6);
    expect([step.x, step.z, step.width, step.depth]).toEqual([0, 0, 4, 3]);

    // An invalid split is a 400 with a stable code.
    const invalid = await patch({
      ceilingAreas: [{ ...step, split: { a: [30, 30], b: [31, 31], side: 1 } }],
    }).expect(400);
    expect(invalid.body.code).toBe('CEILING_AREA_INVALID');
    expect(invalid.body.details).toContainEqual(
      expect.objectContaining({ code: 'CEILING_SPLIT_INVALID', areaId: 'step' }),
    );

    // Re-anchoring the polygon moves nothing relative to the room.
    const shifted = await patch({ floorPolygon: rect(4, 3, 30, 40) }).expect(200);
    expect(shifted.body.document.ceilingAreas[0].split).toEqual(step.split);
    expect(shifted.body.document.ceilingAreas[0].polygon).toEqual(step.polygon);

    // A wall edit re-derives the region; the line stays where it was.
    const narrower = await patch({ floorPolygon: rect(3, 3) }).expect(200);
    const resized = narrower.body.document.ceilingAreas[0];
    expect(resized.split).toEqual({ a: [0, 0], b: [4, 3], side: 1 });
    expect(area(resized.polygon)).toBeCloseTo(5.625, 6);
    expect([resized.x, resized.z, resized.width, resized.depth]).toEqual([0, 0, 3, 3]);

    // A resize that leaves the line outside the room is rejected.
    const gone = await patch({ floorPolygon: rect(1, 0.2), openings: [] }).expect(400);
    expect(gone.body.code).toBe('CEILING_AREA_INVALID');
    expect(gone.body.details).toContainEqual(expect.objectContaining({ code: 'CEILING_SPLIT_INVALID' }));

    // Stale client: same id and rectangle (within 1 mm) but no split/polygon keeps the stored step.
    const stale = await patch({
      ceilingAreas: [{ id: 'step', x: 0.0004, z: 0, width: 3, depth: 3, elevation: 0.25 }],
    }).expect(200);
    expect(stale.body.document.ceilingAreas[0].split).toEqual(resized.split);
    expect(stale.body.document.ceilingAreas[0].polygon).toEqual(resized.polygon);
    expect(stale.body.document.ceilingAreas[0].elevation).toBe(0.25);

    // A room with millimetre sides: the stale client re-sends the bounding rectangle rounded to centimetres.
    await patch({ floorPolygon: rect(4.237, 3.512), raisedAreas: [], ceilingAreas: [] }).expect(200);
    const mmStep = await patch({
      ceilingAreas: [{ id: 'mm', x: 0, z: 0, width: 4.237, depth: 3.512, elevation: 0.3, split: { a: [0, 0], b: [4.237, 3.512], side: 1 } }],
    }).expect(200);
    const mmSaved = mmStep.body.document.ceilingAreas[0];
    const mmStale = await patch({ ceilingAreas: [{ id: 'mm', x: 0, z: 0, width: 4.24, depth: 3.51, elevation: 0.3 }] }).expect(200);
    expect(mmStale.body.document.ceilingAreas[0].split).toEqual(mmSaved.split);
    expect(mmStale.body.document.ceilingAreas[0].polygon).toEqual(mmSaved.polygon);
    // A whole-centimetre change from the rounded value is a user edit.
    const mmEdited = await patch({ ceilingAreas: [{ id: 'mm', x: 0, z: 0, width: 3.24, depth: 3.51, elevation: 0.3 }] }).expect(200);
    expect(mmEdited.body.document.ceilingAreas[0].split).toBeUndefined();
    await patch({ floorPolygon: rect(3, 3), ceilingAreas: [{ ...resized, x: 0, z: 0 }] }).expect(200);

    // Any other rectangle is a user edit and wins.
    const edited = await patch({
      ceilingAreas: [{ id: 'step', x: 0, z: 0, width: 2, depth: 3, elevation: 0.25 }],
    }).expect(200);
    expect(edited.body.document.ceilingAreas[0].split).toBeUndefined();
    expect(edited.body.document.ceilingAreas[0].polygon).toBeUndefined();

    // An explicit empty list still removes a stored step.
    await patch({ ceilingAreas: [{ ...resized, x: 0, z: 0 }] }).expect(200);
    const cleared = await patch({ ceilingAreas: [] }).expect(200);
    expect(cleared.body.document.ceilingAreas).toEqual([]);

    // Restore the original room for the tests below.
    await patch({ floorPolygon: rect(4, 3), raisedAreas: [], ceilingAreas: [], ceilingFrame: null }).expect(200);
  });

  it('LV-4m-2: raised side — derived on the server in the room frame, re-derived on wall edits, stale guard, split null, rotated room', async () => {
    const rect = (w: number, d: number, ox = 0, oz = 0) => [[ox, oz], [ox + w, oz], [ox + w, oz + d], [ox, oz + d]];
    const area = (poly: number[][]) =>
      Math.abs(poly.reduce((sum, [x1, z1], i) => {
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        return sum + x1! * z2! - x2! * z1!;
      }, 0)) / 2;
    // The free plan allows one room per user, so every create uses a fresh user.
    const create = async (floorPolygon: number[][], raisedAreas: unknown) => {
      const owner = bearer((await registerUser(t)).accessToken);
      const res = await t.http().post('/api/v1/rooms/polygon').set(owner).send({ name: 'LV-4m-2', ceilingHeight: 2.6, floorPolygon, raisedAreas });
      return { res, owner, patch: (body: Record<string, unknown>) => t.http().patch(`/api/v1/rooms/${res.body.id}`).set(owner).send(body) };
    };

    // Create at a non-zero origin: the line and polygon come back in the room's frame, client polygon replaced.
    const { res, patch } = await create(rect(4, 3, 10, 20), [
      { id: 'up', x: 0, z: 0, width: 1, depth: 1, elevation: 0.3, polygon: [[0, 0], [1, 0], [0, 1]], split: { a: [10, 20], b: [14, 23], side: 1 } },
    ]);
    expect(res.status).toBe(201);
    const up = res.body.document.raisedAreas[0];
    expect(up.split).toEqual({ a: [0, 0], b: [4, 3], side: 1 });
    expect(area(up.polygon)).toBeCloseTo(6, 6);
    expect([up.x, up.z, up.width, up.depth]).toEqual([0, 0, 4, 3]);

    // A PATCH with only floorPolygon moves the line with the frame and re-derives the region.
    const moved = await patch({ floorPolygon: rect(4, 3, 30, 40) }).expect(200);
    expect(moved.body.document.raisedAreas[0].split).toEqual(up.split);
    expect(moved.body.document.raisedAreas[0].polygon).toEqual(up.polygon);
    const narrower = await patch({ floorPolygon: rect(3, 3) }).expect(200);
    const resized = narrower.body.document.raisedAreas[0];
    expect(resized.split).toEqual({ a: [0, 0], b: [4, 3], side: 1 });
    expect(area(resized.polygon)).toBeCloseTo(5.625, 6);
    expect([resized.x, resized.z, resized.width, resized.depth]).toEqual([0, 0, 3, 3]);

    // A resize that leaves the line outside the room is a 400 with the raised-area shape.
    const gone = await patch({ floorPolygon: rect(1, 0.2) }).expect(400);
    expect(gone.body.code).toBe('RAISED_AREA_INVALID');
    expect(gone.body.details).toContainEqual(expect.objectContaining({ code: 'RAISED_SPLIT_INVALID' }));

    // An invalid line is a 400.
    const invalid = await patch({ raisedAreas: [{ ...resized, split: { a: [30, 30], b: [31, 31], side: 1 } }] }).expect(400);
    expect(invalid.body.details).toContainEqual(expect.objectContaining({ code: 'RAISED_SPLIT_INVALID' }));

    // Stale client: the same id and rectangle without split/polygon keeps the split; a real edit does not.
    const stale = await patch({ raisedAreas: [{ id: 'up', x: 0.0004, z: 0, width: 3, depth: 3, elevation: 0.25 }] }).expect(200);
    expect(stale.body.document.raisedAreas[0].split).toEqual(resized.split);
    expect(stale.body.document.raisedAreas[0].polygon).toEqual(resized.polygon);
    expect(stale.body.document.raisedAreas[0].elevation).toBe(0.25);

    // Millimetre room: the stale client re-sends the rectangle rounded to centimetres.
    await patch({ floorPolygon: rect(4.237, 3.512), raisedAreas: [] }).expect(200);
    const mm = await patch({
      raisedAreas: [{ id: 'mm', x: 0, z: 0, width: 4.237, depth: 3.512, elevation: 0.3, split: { a: [0, 0], b: [4.237, 3.512], side: 1 } }],
    }).expect(200);
    const mmStale = await patch({ raisedAreas: [{ id: 'mm', x: 0, z: 0, width: 4.24, depth: 3.51, elevation: 0.3 }] }).expect(200);
    expect(mmStale.body.document.raisedAreas[0].split).toEqual(mm.body.document.raisedAreas[0].split);
    expect(mmStale.body.document.raisedAreas[0].polygon).toEqual(mm.body.document.raisedAreas[0].polygon);

    // `split: null` makes the area a plain rectangle even with the same bounding box.
    const cleared = await patch({ raisedAreas: [{ id: 'mm', x: 0, z: 0, width: 4.237, depth: 3.512, elevation: 0.3, split: null }] }).expect(200);
    expect(cleared.body.document.raisedAreas[0]).not.toHaveProperty('split');
    expect(cleared.body.document.raisedAreas[0]).not.toHaveProperty('polygon');

    // A rotated room at a non-zero minimum corner saves and reloads with zero issues.
    const rotated = await create([[0, 0], [6, 1], [5, 5], [-1, 4]], [
      { id: 'r', x: 0, z: 0, width: 1, depth: 1, elevation: 0.3, split: { a: [1, 1], b: [4, 3], side: 1 } },
    ]);
    expect(rotated.res.status).toBe(201);
    expect(rotated.res.body.document.raisedAreas[0].split).toEqual({ a: [2, 1], b: [5, 3], side: 1 });
    const reloaded = await t.http().get(`/api/v1/rooms/${rotated.res.body.id}`).set(rotated.owner).expect(200);
    expect(reloaded.body.document.raisedAreas).toEqual(rotated.res.body.document.raisedAreas);
    // Re-saving the reloaded document unchanged is accepted (no issues).
    await rotated.patch({ raisedAreas: reloaded.body.document.raisedAreas }).expect(200);
  });

  it('LV-5e: stores a ceiling transition, keeps it for old-client payloads, clears it with null and rejects bad ones', async () => {
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    const roomId = rooms.body[0].id as string;
    const patch = (body: Record<string, unknown>) =>
      t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(token)).send(body);
    const doc = async () => (await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(token)).expect(200)).body.document;
    const chamfer = { kind: 'CHAMFER', run: 0.5 };
    const rectArea = { id: 'drop', x: 1, z: 0.5, width: 2, depth: 2, elevation: 0.3 };

    // Saved and returned.
    const saved = await patch({ raisedAreas: [], ceilingFrame: null, ceilingAreas: [{ ...rectArea, transition: chamfer }] }).expect(200);
    expect(saved.body.document.ceilingAreas[0].transition).toEqual(chamfer);
    expect((await doc()).ceilingAreas[0].transition).toEqual(chamfer);

    // Old client, rectangle payload without the key (box within 1 mm): kept, incoming elevation wins.
    const keptRect = await patch({ ceilingAreas: [{ ...rectArea, x: 1.0004, elevation: 0.25 }] }).expect(200);
    expect(keptRect.body.document.ceilingAreas[0].transition).toEqual(chamfer);
    expect(keptRect.body.document.ceilingAreas[0].elevation).toBe(0.25);

    // An old client that changes the elevation so the angle fails: 400, the stored slope is not silently dropped.
    const broken = await patch({ ceilingAreas: [{ ...rectArea, elevation: 0.04 }] }).expect(400);
    expect(broken.body.code).toBe('CEILING_AREA_INVALID');
    expect(broken.body.details).toContainEqual(expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID', areaId: 'drop' }));
    expect((await doc()).ceilingAreas[0].transition).toEqual(chamfer);

    // An invalid run is a 400.
    const badRun = await patch({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0 } }] }).expect(400);
    expect(badRun.body.code).toBe('CEILING_AREA_INVALID');

    // null clears it and the stored document has no key.
    const cleared = await patch({ ceilingAreas: [{ ...rectArea, transition: null }] }).expect(200);
    expect(cleared.body.document.ceilingAreas[0]).not.toHaveProperty('transition');
    expect((await doc()).ceilingAreas[0]).not.toHaveProperty('transition');

    // Old client, LV-5c payload (split + polygon) without the key keeps the transition of a split area.
    const split = { id: 'step', x: 0, z: 0, width: 4, depth: 3, elevation: 0.3, split: { a: [0, 0], b: [4, 3], side: 1 } };
    const savedSplit = await patch({ ceilingAreas: [{ ...split, transition: chamfer }] }).expect(200);
    const stepArea = savedSplit.body.document.ceilingAreas[0];
    expect(stepArea.transition).toEqual(chamfer);
    const keptSplit = await patch({ ceilingAreas: [{ ...stepArea, transition: undefined }] }).expect(200);
    expect(keptSplit.body.document.ceilingAreas[0].transition).toEqual(chamfer);
    expect(keptSplit.body.document.ceilingAreas[0].split).toEqual(stepArea.split);

    // Frame: a payload without the key keeps it; transition: null keeps the frame with a vertical riser; ceilingFrame: null removes it.
    await patch({ ceilingAreas: [], ceilingFrame: { width: 0.5, elevation: 0.2, transition: { kind: 'FULL' } } }).expect(200);
    const keptFrame = await patch({ ceilingFrame: { width: 0.5, elevation: 0.2 } }).expect(200);
    expect(keptFrame.body.document.ceilingFrame.transition).toEqual({ kind: 'FULL' });
    const riser = await patch({ ceilingFrame: { width: 0.5, elevation: 0.2, transition: null } }).expect(200);
    expect(riser.body.document.ceilingFrame).toEqual({ width: 0.5, elevation: 0.2 });
    expect((await doc()).ceilingFrame).not.toHaveProperty('transition');
    await patch({ ceilingFrame: { width: 0.5, elevation: 0.2, transition: { kind: 'FULL' } } }).expect(200);
    const removed = await patch({ ceilingFrame: null }).expect(200);
    expect(removed.body.document.ceilingFrame ?? null).toBeNull();

    // Restore the room for the tests below.
    await patch({ ceilingAreas: [], ceilingFrame: null }).expect(200);
  });

  it('LV-5e: guard edge cases (re-anchor, mismatch, FULL on a rectangle) and create with a transition', async () => {
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    const roomId = rooms.body[0].id as string;
    const patch = (body: Record<string, unknown>) =>
      t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(token)).send(body);
    const rect = (w: number, d: number, ox = 0, oz = 0) => [[ox, oz], [ox + w, oz], [ox + w, oz + d], [ox, oz + d]];
    const chamfer = { kind: 'CHAMFER', run: 0.5 };
    const rectArea = { id: 'drop', x: 1, z: 0.5, width: 2, depth: 2, elevation: 0.3 };
    await patch({ raisedAreas: [], ceilingFrame: null, ceilingAreas: [{ ...rectArea, transition: chamfer }] }).expect(200);

    // An id mismatch drops the transition; the same id keeps it whatever the rectangle (validation decides).
    const otherId = await patch({ ceilingAreas: [{ ...rectArea, id: 'other' }] }).expect(200);
    expect(otherId.body.document.ceilingAreas[0]).not.toHaveProperty('transition');
    await patch({ ceilingAreas: [{ ...rectArea, transition: chamfer }] }).expect(200);
    const moved = await patch({ ceilingAreas: [{ ...rectArea, x: 1.01 }] }).expect(200);
    expect(moved.body.document.ceilingAreas[0].transition).toEqual(chamfer);
    await patch({ ceilingAreas: [{ ...rectArea, transition: chamfer }] }).expect(200);

    // Millimetre-precise rectangle re-sent rounded to centimetres (what the web draft does) keeps the transition.
    const mmArea = { id: 'drop', x: 0.237, z: 0.512, width: 1.003, depth: 0.998, elevation: 0.3 };
    await patch({ ceilingAreas: [{ ...mmArea, transition: { kind: 'CHAMFER', run: 0.2 } }] }).expect(200);
    const roundedArea = await patch({ ceilingAreas: [{ id: 'drop', x: 0.24, z: 0.51, width: 1, depth: 1, elevation: 0.3 }] }).expect(200);
    expect(roundedArea.body.document.ceilingAreas[0].transition).toEqual({ kind: 'CHAMFER', run: 0.2 });
    await patch({ ceilingAreas: [{ ...rectArea, transition: chamfer }] }).expect(200);

    // Frame stored in millimetres, re-sent in centimetres without the key keeps the transition; a different width keeps it
    // too; a kept CHAMFER that no longer fits the narrower frame is a 400.
    await patch({ ceilingAreas: [], ceilingFrame: { width: 0.304, elevation: 0.151, transition: { kind: 'FULL' } } }).expect(200);
    const keptMmFrame = await patch({ ceilingFrame: { width: 0.3, elevation: 0.15 } }).expect(200);
    expect(keptMmFrame.body.document.ceilingFrame).toEqual({ width: 0.3, elevation: 0.15, transition: { kind: 'FULL' } });
    const widerFrame = await patch({ ceilingFrame: { width: 0.5, elevation: 0.15 } }).expect(200);
    expect(widerFrame.body.document.ceilingFrame.transition).toEqual({ kind: 'FULL' });
    await patch({ ceilingFrame: { width: 0.6, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.5 } } }).expect(200);
    const narrowFrame = await patch({ ceilingFrame: { width: 0.4, elevation: 0.2 } }).expect(400);
    expect(narrowFrame.body.details).toContainEqual(expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' }));
    await patch({ ceilingFrame: null, ceilingAreas: [{ ...rectArea, transition: chamfer }] }).expect(200);

    // A floorPolygon change in the same PATCH: the stale area (sent in the new frame) keeps its transition, stored shifted.
    const reanchored = await patch({
      floorPolygon: rect(4, 3, 10, 20),
      ceilingAreas: [{ ...rectArea, x: 11, z: 20.5 }],
    }).expect(200);
    expect(reanchored.body.document.ceilingAreas[0]).toMatchObject({ x: 1, z: 0.5, transition: chamfer });

    // FULL on a rectangle area is rejected.
    const full = await patch({ ceilingAreas: [{ ...rectArea, transition: { kind: 'FULL' } }] }).expect(400);
    expect(full.body.details).toContainEqual(expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' }));
    await patch({ ceilingAreas: [], floorPolygon: rect(4, 3) }).expect(200);

    // Create with a transition saves it; with null stores no key.
    // The free plan allows one room per user, so every create uses a fresh user.
    const create = async (areaTransition: unknown) =>
      t.http().post('/api/v1/rooms/rect').set(bearer((await registerUser(t)).accessToken)).send({
        name: 'LV-5e', width: 4, depth: 3, ceilingHeight: 2.6,
        ceilingAreas: [{ ...rectArea, transition: areaTransition }],
      });
    const created = await create(chamfer);
    expect(created.status).toBe(201);
    expect(created.body.document.ceilingAreas[0].transition).toEqual(chamfer);
    const createdNull = await create(null);
    expect(createdNull.status).toBe(201);
    expect(createdNull.body.document.ceilingAreas[0]).not.toHaveProperty('transition');

    // A frame transition in a room with a corner sharper than about 60 degrees fails (the exact inset is not valid).
    const sharp = await t.http().post('/api/v1/rooms/polygon').set(bearer((await registerUser(t)).accessToken)).send({
      name: 'sharp', ceilingHeight: 2.6, floorPolygon: [[0, 0], [6, 0], [6, 2.2], [5.5, 2.2]],
      ceilingFrame: { width: 0.4, elevation: 0.2, transition: { kind: 'FULL' } },
    }).expect(400);
    expect(sharp.body.details).toContainEqual(expect.objectContaining({ code: 'CEILING_TRANSITION_INVALID' }));
  });

  it('stores columns and interior walls, keeps them through a polygon re-anchor and rejects bad ones (task 40)', async () => {
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    const roomId = rooms.body[0].id as string;
    // The 4 × 3 m room with its inward door on wall 0 (x 0.5..1.4). Wall 1 runs along x = 4.
    const column = { id: 'col', kind: 'COLUMN', shape: 'ROUND', x: 2, z: 1.5, width: 0.4, depth: 0.4 };
    // 1.2 m long, 10 cm thick, from wall 1 at z = 2 into the room (towards −x).
    const wall = { id: 'wall', kind: 'WALL', x: 3.4, z: 2, width: 1.2, depth: 0.1, rotationY: Math.PI };
    const saved = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ structures: [column, wall] })
      .expect(200);
    // Structure ids are server-owned (CV3-01a §3.3 rule 9); later edits re-send the ones the room got.
    expect(saved.body.document.structures).toEqual([
      { ...column, id: expect.any(String), rotationY: 0 },
      { ...wall, id: expect.any(String), shape: 'RECT' },
    ]);
    [column.id, wall.id] = saved.body.document.structures.map((s: { id: string }) => s.id);

    // Re-sending the polygon at another origin moves them with the room, not with the world.
    const shifted = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ floorPolygon: [[10, 20], [14, 20], [14, 23], [10, 23]] })
      .expect(200);
    expect(shifted.body.document.structures[0]).toMatchObject({ x: 2, z: 1.5 });
    expect(shifted.body.document.structures[1].x).toBeCloseTo(3.4, 9);

    // Widening the room by 1 m: the wall attached to wall 1 (x = 4 → 5) moves with it, the column stays.
    const widened = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ floorPolygon: [[0, 0], [5, 0], [5, 3], [0, 3]] })
      .expect(200);
    expect(widened.body.document.structures[0]).toMatchObject({ x: 2, z: 1.5 });
    expect(widened.body.document.structures[1].x).toBeCloseTo(4.4, 9);
    expect(widened.body.document.structures[1].z).toBeCloseTo(2, 9);
    await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]] })
      .expect(200);

    const outside = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ structures: [{ ...column, x: 3.9 }] })
      .expect(400);
    expect(outside.body.code).toBe('STRUCTURE_INVALID');
    expect(outside.body.details).toContainEqual(
      expect.objectContaining({ code: 'STRUCTURE_OUTSIDE', structureId: column.id }),
    );
    const inDoorway = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ structures: [{ ...column, x: 1, z: 0.4 }] })
      .expect(400);
    expect(inDoorway.body.details.map((d: { code: string }) => d.code)).toContain('STRUCTURE_DOOR_SWING');
    const malformed = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ structures: [{ ...column, kind: 'BEAM' }] })
      .expect(400);
    expect(malformed.body.code).toBe('STRUCTURE_INVALID');
    expect(malformed.body.details).toContainEqual(expect.objectContaining({ code: 'STRUCTURE_SCHEMA' }));

    // An empty list removes them all, leaving the document as it was before task 40.
    const cleared = await t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ structures: [] })
      .expect(200);
    expect(cleared.body.document).not.toHaveProperty('structures');
  });

  it('saves a design with versioning, validation and cost; blocks bad placements; conflicts on stale version (FR-DSN-11/16/26)', async () => {
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    const roomId = rooms.body[0].id as string;
    const created = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(token))
      .send({ roomId, name: 'Deneme' })
      .expect(201);
    expect(created.body.version).toBe(1);
    const base = created.body.scene;

    const item = (id: string, productId: string, x: number, z: number, anchor = 'FLOOR') => ({
      id,
      productId,
      variantId: null,
      assetVersion: 1,
      position: { x, y: 0, z },
      rotationY: 0,
      anchor,
      origin: 'MANUAL',
    });

    // Outside the room → PLACEMENT_BLOCKED with the engine's issue list.
    const blocked = await t
      .http()
      .put(`/api/v1/designs/${created.body.id}`)
      .set(bearer(token))
      .send({ scene: { ...base, items: [item('a', sofa.id, 10, 10)] }, baseVersion: 1 })
      .expect(400);
    expect(blocked.body.code).toBe('PLACEMENT_BLOCKED');
    expect(blocked.body.details.issues[0].code).toBe('ROOM_BOUNDARY');

    // Valid placement: sofa centred in the back half, away from the door swing.
    const ok = await t
      .http()
      .put(`/api/v1/designs/${created.body.id}`)
      .set(bearer(token))
      .send({
        scene: { ...base, items: [item('a', sofa.id, 2, 3 - sofa.depth / 2 - 0.1)] },
        baseVersion: 1,
      })
      .expect(200);
    expect(ok.body.version).toBe(2);
    expect(ok.body.itemCount).toBe(1);
    expect(ok.body.validation.ok).toBe(true);
    expect(ok.body.cost.total).toBeGreaterThan(0);
    expect(ok.body.cost.vendors).toHaveLength(1);
    expect(ok.body.cost.lines[0].itemId).toBe('a');

    // FR-REC-06: the placement was logged.
    const events = await t.prisma.interactionEvent.count({
      where: { productId: sofa.id, type: 'PLACE' },
    });
    expect(events).toBeGreaterThanOrEqual(1);

    // Stale version → 409.
    const stale = await t
      .http()
      .put(`/api/v1/designs/${created.body.id}`)
      .set(bearer(token))
      .send({ scene: ok.body.scene, baseVersion: 1 })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    // Anchor mismatch: a ceiling fixture declared as FLOOR is blocked.
    if (lamp) {
      const wrong = await t
        .http()
        .post(`/api/v1/designs/${created.body.id}/check`)
        .set(bearer(token))
        .send({ scene: { ...base, items: [item('l', lamp.id, 2, 1.5, 'FLOOR')] } })
        .expect(201);
      expect(wrong.body.validation.issues.map((i: { code: string }) => i.code)).toContain(
        'ANCHOR_SURFACE',
      );
    }

    // Reload round-trip (FR-ROOM-07 / FR-DSN-11): identical scene comes back with validation + cost.
    const reloaded = await t
      .http()
      .get(`/api/v1/designs/${created.body.id}`)
      .set(bearer(token))
      .expect(200);
    expect(reloaded.body.scene).toEqual(ok.body.scene);
    expect(reloaded.body.version).toBe(2);

    // Second design on the free tier is refused.
    const again = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(token))
      .send({ roomId, name: 'İkinci' })
      .expect(403);
    expect(again.body.code).toBe('QUOTA_EXCEEDED');
  });

  it('other users cannot see my rooms or designs', async () => {
    const other = await registerUser(t);
    const rooms = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    await t
      .http()
      .get(`/api/v1/rooms/${rooms.body[0].id}`)
      .set(bearer(other.accessToken))
      .expect(404);
    const designs = await t.http().get('/api/v1/designs').set(bearer(token)).expect(200);
    await t
      .http()
      .get(`/api/v1/designs/${designs.body[0].id}`)
      .set(bearer(other.accessToken))
      .expect(404);
  });

  it('P3-0: a new room answers with its one-room home and space; its design and list rows carry the same home', async () => {
    const user = await registerUser(t);
    const room = await t.http().post('/api/v1/rooms/rect').set(bearer(user.accessToken))
      .send({ name: 'Home room', width: 3, depth: 3, ceilingHeight: 2.6 }).expect(201);
    expect(room.body).toMatchObject({ homeId: expect.any(String), spaceId: expect.any(String) });
    const listed = await t.http().get('/api/v1/rooms').set(bearer(user.accessToken)).expect(200);
    expect(listed.body[0]).toMatchObject({ id: room.body.id, homeId: room.body.homeId, spaceId: room.body.spaceId });
    const design = await t.http().post('/api/v1/designs').set(bearer(user.accessToken))
      .send({ roomId: room.body.id, name: 'D' }).expect(201);
    expect(design.body.homeId).toBe(room.body.homeId);
    const designs = await t.http().get('/api/v1/designs').set(bearer(user.accessToken)).expect(200);
    expect(designs.body[0].homeId).toBe(room.body.homeId);
  });
});
