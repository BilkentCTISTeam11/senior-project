import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CAPTURE_REGISTRY, type RoomDocument } from '@keyif/scene-schema';
import type { Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Validation is asynchronous; these retype assertions protect all room truth, including updatedAt.
// Capture validation state itself is covered in room-capture-validation.e2e.ts.
function roomTruth<T extends { captureStatus: unknown; captureReport: unknown }>(row: T) {
  const { captureStatus: _status, captureReport: _report, ...truth } = row;
  return truth;
}
let t: TestApp;
let token: string;
let otherToken: string;
let roomId: string;
let objectId: string;
let manualId: string;
let doorId: string;
let designId: string;
const patch = (category: unknown, id = objectId, auth = token) =>
  t
    .http()
    .patch(`/api/v1/rooms/${roomId}/captured-objects/${id}`)
    .set(bearer(auth))
    .send({ category });
beforeAll(async () => {
  t = await createTestApp();
  token = (await registerUser(t)).accessToken;
  otherToken = (await registerUser(t)).accessToken;
  await t
    .http()
    .post('/api/v1/users/me/plan')
    .set(bearer(token))
    .send({ planCode: 'user_premium_monthly' })
    .expect(201);
  const room = await t
    .http()
    .post('/api/v1/rooms/capture')
    .set(bearer(token))
    .send({
      name: 'M8-12b',
      consent: true,
      consentVersion: 3,
      floorPolygon: [
        [0, 0],
        [8, 0],
        [8, 8],
        [0, 8],
      ],
      ceilingHeight: 3,
      openings: [],
      structures: [
        { kind: 'COLUMN', shape: 'RECT', x: 7, z: 7, width: 0.3, depth: 0.3, rotationY: 0.2 },
      ],
      raisedAreas: [{ x: 5, z: 5, width: 1, depth: 1, elevation: 0.1 }],
      ceilingAreas: [{ x: 1, z: 1, width: 2, depth: 1, elevation: 0.2 }],
      surfaceColors: {
        floor: '#123456',
        ceiling: '#eeeeee',
        walls: [{ wallIndex: 1, colorHex: '#abcdef' }],
      },
      capturedObjects: ['ROOMPLAN', 'MANUAL', 'ROOMPLAN'].map((source, index) => ({
        category: index === 2 ? 'openings.door' : 'seating.sofa',
        rawCategory: 'sofa',
        source,
        anchor: 'FLOOR',
        width: 1,
        depth: 1,
        height: 1,
        position: { x: 2, y: 0, z: 2 },
        rotationY: 0.2,
        visible: true,
        colorHex: '#aabbcc',
      })),
    })
    .expect(201);
  roomId = room.body.id;
  [objectId, manualId, doorId] = room.body.document.capturedObjects.map(
    (o: { id: string }) => o.id,
  );
  await t
    .http()
    .patch(`/api/v1/rooms/${roomId}`)
    .set(bearer(token))
    .send({ ceilingFrame: { width: 0.3, elevation: 0.15 } })
    .expect(200);
  const design = await t
    .http()
    .post('/api/v1/designs')
    .set(bearer(token))
    .send({ roomId, name: 'Unchanged' })
    .expect(201);
  designId = design.body.id;
});
afterAll(async () => {
  await t?.close();
});

it('round-trips room truth, clears a scanned incompatible anchor, preserves all other JSON and designs', async () => {
  const before = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  const designs = await t.prisma.design.findMany({ where: { roomId } });
  const doc = before.document as unknown as RoomDocument;
  const result = await patch('structure.bulkhead').expect(200);
  const original = doc.capturedObjects[0]!;
  const { anchor: _anchor, ...preserved } = original;
  expect(result.body.document).toEqual({
    ...doc,
    capturedObjects: [
      { ...preserved, category: 'structure.bulkhead', userCorrected: true },
      ...doc.capturedObjects.slice(1),
    ],
  });
  expect(result.body.designCount).toBe(1);
  const read = await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(token)).expect(200);
  expect(read.body.document).toEqual(result.body.document);
  const after = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  expect(doc.ceilingAreas).toHaveLength(1);
  expect(doc.ceilingFrame).toEqual({ width: 0.3, elevation: 0.15 });
  for (const key of [
    'structures',
    'raisedAreas',
    'ceilingAreas',
    'ceilingFrame',
    'surfaceColors',
  ] as const)
    expect(JSON.stringify((after.document as unknown as RoomDocument)[key])).toBe(
      JSON.stringify(doc[key]),
    );
  expect(await t.prisma.design.findMany({ where: { roomId } })).toEqual(designs);
  expect(
    (await t.http().get(`/api/v1/designs/${designId}`).set(bearer(token)).expect(200)).body.scene,
  ).toEqual(designs[0]?.scene);
});
it('unchanged is a true no-write including updatedAt', async () => {
  const before = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  await patch('structure.bulkhead').expect(200);
  expect(roomTruth(await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } }))).toEqual(roomTruth(before));
});
it('rejects incompatible MANUAL anchor without changing the room', async () => {
  const before = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  expect((await patch('structure.bulkhead', manualId).expect(400)).body.code).toBe('RETYPE_ANCHOR');
  expect(roomTruth(await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } }))).toEqual(roomTruth(before));
});
it('rejects aliases, deprecated, unknown, non-canonical, opening/surface and invalid DTO values', async () => {
  const deprecated = CAPTURE_REGISTRY.filter((d) => d.deprecated).map((d) => d.key);
  const before = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  for (const key of [
    'tv_unit',
    'unknown',
    'seating.sofa ',
    'SEATING.SOFA',
    'openings.door',
    'surfaces.wall',
    'bad.key',
    ...deprecated,
  ]) {
    expect((await patch(key).expect(400)).body.code).toBe('RETYPE_KEY_INVALID');
  }
  await patch('x'.repeat(81)).expect(400);
  await patch(null).expect(400);
  expect(roomTruth(await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } }))).toEqual(roomTruth(before));
});
it('returns 404 for other owners and missing objects; parses both UUID parameters', async () => {
  await patch('seating.sofa', objectId, otherToken).expect(404);
  expect((await patch('seating.sofa', randomUUID()).expect(404)).body.code).toBe(
    'CAPTURED_NOT_FOUND',
  );
  await patch('seating.sofa', 'bad').expect(400);
  await t
    .http()
    .patch(`/api/v1/rooms/bad/captured-objects/${objectId}`)
    .set(bearer(token))
    .send({ category: 'seating.sofa' })
    .expect(400);
});
it('canonicalizes a stored legacy label and bypasses current geometry business checks', async () => {
  const row = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  const doc = row.document as unknown as RoomDocument;
  const legacy = {
    ...doc,
    ceilingHeight: 1.9,
    capturedObjects: doc.capturedObjects.map((o) =>
      o.id === objectId ? { ...o, category: 'sofa', userCorrected: false } : o,
    ),
  };
  await t.prisma.room.update({ where: { id: roomId }, data: { document: legacy as unknown as Prisma.InputJsonValue } });
  const result = await patch('seating.sofa').expect(200);
  expect(result.body.document.capturedObjects[0].category).toBe('seating.sofa');
  expect(result.body.document.capturedObjects[0].userCorrected).toBe(true);
  expect(result.body.document.ceilingHeight).toBe(1.9);
});
it('returns ROOM_CHANGED for a stale updatedAt and preserves the concurrent write', async () => {
  const stale = await t.prisma.room.findUniqueOrThrow({
    where: { id: roomId },
    include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
  });
  const concurrent = await t.prisma.room.update({
    where: { id: roomId },
    data: { name: 'Concurrent writer', updatedAt: new Date(stale.updatedAt.getTime() + 1000) },
  });
  // Deterministic interleaving: ownership read completes, a concurrent writer wins, then CAS runs.
  const read = vi.spyOn(t.prisma.room, 'findFirst').mockResolvedValueOnce(stale);
  try {
    expect((await patch('seating.armchair').expect(409)).body.code).toBe('ROOM_CHANGED');
  } finally {
    read.mockRestore();
  }
  expect(roomTruth(await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } }))).toEqual(roomTruth(concurrent));
});

it('rejects retyping a captured door without changing the room', async () => {
  const before = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  expect((await patch('seating.sofa', doorId).expect(400)).body.code).toBe('RETYPE_KEY_INVALID');
  expect(roomTruth(await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } }))).toEqual(roomTruth(before));
});
