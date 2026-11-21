import { afterAll, beforeAll, expect, it } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import type { Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/**
 * Each test captures its own room, so any one of them runs alone (`-t`).
 * M9-1a: detected boxes arrive as DETECTOR captured objects without ids (the server mints them, as for every captured
 * object), keep their ids on later saves, and follow the MANUAL anchor rule on retype. Legacy objects without `source`
 * keep the scan rule.
 */
let t: TestApp;
let token: string;

const object = (source: 'ROOMPLAN' | 'DETECTOR', category: string, x: number) => ({
  category,
  ...(source === 'ROOMPLAN' ? { rawCategory: 'chair' } : {}),
  source,
  anchor: 'FLOOR',
  width: 0.8,
  depth: 0.8,
  height: 0.9,
  position: { x, y: 0, z: 2 },
  rotationY: 0,
  visible: true,
});
const capture = (capturedObjects: unknown[]) => ({
  name: 'M9-1a detected',
  consent: true,
  consentVersion: 3,
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects,
});
const patch = (roomId: string, id: string, category: string) =>
  t.http().patch(`/api/v1/rooms/${roomId}/captured-objects/${id}`).set(bearer(token)).send({ category });
const objects = async (roomId: string) =>
  ((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as unknown as RoomDocument).capturedObjects;
/** Three detected armchairs and one RoomPlan armchair, all on the floor. */
const captureRoom = async (): Promise<string> =>
  (
    await t
      .http()
      .post('/api/v1/rooms/capture')
      .set(bearer(token))
      .send(
        capture([
          object('DETECTOR', 'seating.armchair', 1),
          object('DETECTOR', 'seating.armchair', 2),
          object('DETECTOR', 'seating.armchair', 3),
          object('ROOMPLAN', 'seating.armchair', 4),
        ]),
      )
      .expect(201)
  ).body.id;

beforeAll(async () => {
  t = await createTestApp();
  const user = await registerUser(t);
  token = user.accessToken;
  // M9-3b tripwire: createCapture refuses DETECTOR boxes without the DETECTOR consent.
  const row = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
  await t.prisma.userConsent.create({ data: { userId: row.id, type: 'DETECTOR', textVersion: 1 } });
  await t.http().post('/api/v1/users/me/plan').set(bearer(token)).send({ planCode: 'user_premium_monthly' }).expect(201);
});
afterAll(async () => {
  await t?.close();
});

it('mints distinct server ids for DETECTOR objects sent without ids, stable on a later save', async () => {
  const roomId = await captureRoom();
  const saved = await objects(roomId);
  expect(saved.map((o) => o.source)).toEqual(['DETECTOR', 'DETECTOR', 'DETECTOR', 'ROOMPLAN']);
  const ids = saved.map((o) => o.id);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(new Set(ids).size).toBe(ids.length);
  expect(saved.filter((o) => o.source === 'DETECTOR').every((o) => o.rawCategory === undefined)).toBe(true);

  const updated = await t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(token)).send({ ceilingHeight: 2.8 }).expect(200);
  expect(updated.body.document.ceilingHeight).toBe(2.8);
  expect(updated.body.document.capturedObjects.map((o: { id: string }) => o.id)).toEqual(ids);
  expect((await objects(roomId)).map((o) => o.id)).toEqual(ids);
});

it('refuses a client-sent captured object id: ids are minted by the server only', async () => {
  const res = await t
    .http()
    .post('/api/v1/rooms/capture')
    .set(bearer(token))
    .send(capture([{ ...object('DETECTOR', 'seating.armchair', 1), id: '0190a1b2-0000-7000-8000-000000000001' }]))
    .expect(400);
  expect(res.body.code).toBe('VALIDATION_FAILED');
});

it('retypes a DETECTOR object keeping its anchor, and refuses an incompatible anchor like MANUAL', async () => {
  const roomId = await captureRoom();
  const [detected] = await objects(roomId);
  const ok = await patch(roomId, detected!.id, 'seating.sofa').expect(200);
  expect(ok.body.document.capturedObjects[0]).toMatchObject({ id: detected!.id, source: 'DETECTOR', category: 'seating.sofa', anchor: 'FLOOR', userCorrected: true });

  const before = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  expect((await patch(roomId, detected!.id, 'structure.bulkhead').expect(400)).body.code).toBe('RETYPE_ANCHOR');
  expect((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document).toEqual(before.document);
});

it('keeps the scan rule for a legacy object without source: retype clears the incompatible anchor', async () => {
  const roomId = await captureRoom();
  const row = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
  const doc = row.document as unknown as RoomDocument;
  const legacyId = doc.capturedObjects[3]!.id;
  await t.prisma.room.update({
    where: { id: roomId },
    data: {
      document: {
        ...doc,
        capturedObjects: doc.capturedObjects.map((o) => {
          if (o.id !== legacyId) return o;
          const { source: _source, ...legacy } = o;
          return legacy;
        }),
        // LV-8a: `preset.params` is an open record in the schema type, which Prisma's JSON input type refuses.
      } as unknown as Prisma.InputJsonValue,
    },
  });
  const res = await patch(roomId, legacyId, 'structure.bulkhead').expect(200);
  const legacy = res.body.document.capturedObjects[3];
  expect(legacy).toMatchObject({ id: legacyId, category: 'structure.bulkhead', userCorrected: true });
  expect(legacy.source).toBeUndefined();
  expect(legacy.anchor).toBeUndefined();
});
