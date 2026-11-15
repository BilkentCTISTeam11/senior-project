import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RoomDocument } from '@keyif/scene-schema';
import { RoomsService } from '../src/rooms/rooms.service';
import { ConsentStateService } from '../src/users/consent-state.service';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { ALL_PHOTO_CONSENTS, grantConsents } from './helpers/consents';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  // The suite exercises the enforced tripwire; the environment default (unset = false outside production) must not decide that.
  process.env.DETECTOR_CONSENT_ENFORCED = 'true';
});

/**
 * M9-2 A1 (spec §7): what a home room with on-device DETECTOR objects does on the API. No API code changed for the phone's detector: a home body is the
 * room body (`CaptureHomeRoomDto extends CaptureRoomDto`), the home route runs the single-room write (`createCaptureInTx`, with the DETECTOR tripwire) and
 * enqueues the matcher after the commit. These tests pin that for the phone's detection body: the objects of a detected mark (no id, no rawCategory,
 * visible) with and without the DETECTOR consent, the replay, and the absence of a stored detection summary.
 * Local M9 DB and buckets only: `node test/run-e2e-m9.cjs test/homes-capture-detector.e2e.ts`.
 */
let t: TestApp;
const users: string[] = [];
const api = '/api/v1';
const ME = `${api}/users/me`;

interface Account { id: string; token: string }
/** A flagged (ROOM_DETECTOR) premium account, the test-account shape of the round. */
async function account(consents = true): Promise<Account> {
  const u = await registerUser(t);
  const row = await t.prisma.user.update({ where: { email: u.email }, data: { features: ['ROOM_DETECTOR'] } });
  users.push(row.id);
  await t.http().post(`${ME}/plan`).set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
  if (consents) await grantConsents(t, u.accessToken, ALL_PHOTO_CONSENTS);
  return { id: row.id, token: u.accessToken };
}

/** One object as the phone's uploader posts it: a detected mark has `source: DETECTOR`, no id, no rawCategory, `visible: true`. */
const object = (source: 'ROOMPLAN' | 'MANUAL' | 'DETECTOR', category: string, anchor: 'FLOOR' | 'WALL', x: number) => ({
  category,
  ...(source === 'ROOMPLAN' ? { rawCategory: 'chair' } : {}),
  source,
  anchor,
  width: 0.6,
  depth: 0.6,
  height: 0.9,
  position: { x, y: anchor === 'WALL' ? 0.5 : 0, z: anchor === 'WALL' ? 0.05 : 2 },
  rotationY: 0,
  visible: true,
  userCorrected: false,
});
const detections = () => [object('DETECTOR', 'decor.plant', 'FLOOR', 1), object('DETECTOR', 'climate.radiator', 'WALL', 2)];
const body = (capturedObjects: unknown[], extra: Record<string, unknown> = {}) => ({
  captureKey: randomUUID(),
  name: 'Salon',
  homeName: 'Evim',
  ceilingHeight: 2.6,
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [],
  capturedObjects,
  consent: true,
  consentVersion: 4,
  levelElevation: 0,
  levelName: 'Zemin kat',
  kind: 'ROOM',
  roomType: 'LIVING',
  x: 0,
  z: 0,
  rotationY: 0,
  elevation: 0,
  ...extra,
});
const post = (a: Account, b: Record<string, unknown>) => t.http().post(`${api}/homes/capture/rooms`).set(bearer(a.token)).send(b);
const stored = async (roomId: string) => ((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as unknown as RoomDocument).capturedObjects;
const stripped = () => t.app.get(ConsentStateService).counts()['detector_boxes_stripped:DETECTOR'] ?? 0;

let enqueueMatch: ReturnType<typeof vi.spyOn>;
beforeAll(async () => {
  t = await createTestApp();
  // Call-through: the real enqueue runs (a no-op unless the matcher is on for the account); the spy only records.
  enqueueMatch = vi.spyOn(t.app.get(RoomsService), 'enqueueMatch');
});
afterEach(() => enqueueMatch.mockClear());
afterAll(async () => {
  if (t) {
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  }
});

describe('POST /homes/capture/rooms with DETECTOR objects', () => {
  it('with a current DETECTOR consent the objects are stored visible, with server ids, after the RoomPlan ones; the matcher is enqueued; no detection summary is stored', async () => {
    const a = await account();
    const res = await post(a, body([object('ROOMPLAN', 'seating.armchair', 'FLOOR', 4), object('MANUAL', 'textiles.curtain', 'WALL', 3), ...detections()])).expect(201);
    const saved = await stored(res.body.room.id);
    expect(saved.map((o) => o.source)).toEqual(['ROOMPLAN', 'MANUAL', 'DETECTOR', 'DETECTOR']);
    const detected = saved.filter((o) => o.source === 'DETECTOR');
    expect(detected.map((o) => o.category)).toEqual(['decor.plant', 'climate.radiator']);
    expect(detected.every((o) => o.visible === true && o.rawCategory === undefined)).toBe(true);
    for (const o of saved) expect(o.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(saved.map((o) => o.id)).size).toBe(saved.length);
    // The response shows the same objects.
    expect((res.body.room.document.capturedObjects as { source: string }[]).filter((o) => o.source === 'DETECTOR')).toHaveLength(2);
    // The matcher pass (SIZE over these objects) is enqueued once, after the commit, for this room.
    expect(enqueueMatch).toHaveBeenCalledTimes(1);
    expect(enqueueMatch).toHaveBeenCalledWith(res.body.room.id);
    // A body without detectionSummary stores none (home rooms get theirs in a later phase).
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: res.body.room.id } })).detectionSummary).toBeNull();
  });

  it('without the DETECTOR consent the tripwire strips the objects and counts them; the room is saved (201) with the others and the matcher still runs', async () => {
    const a = await account(false);
    const before = stripped();
    const res = await post(a, body([object('MANUAL', 'textiles.curtain', 'WALL', 3), ...detections()])).expect(201);
    expect((await stored(res.body.room.id)).map((o) => o.source)).toEqual(['MANUAL']);
    expect(stripped()).toBe(before + 2);
    expect(enqueueMatch).toHaveBeenCalledWith(res.body.room.id);
    // A body with only detections is still a saved room.
    const only = await post(a, body(detections(), { homeId: res.body.homeId, captureKey: randomUUID() })).expect(201);
    expect(await stored(only.body.room.id)).toEqual([]);
    expect(stripped()).toBe(before + 4);
  });

  it('after a DETECTOR withdrawal the objects of the next room are stripped again; objects already stored stay (owner decision L7)', async () => {
    const a = await account();
    const kept = await post(a, body(detections())).expect(201);
    await t.http().post(`${ME}/consents/DETECTOR/withdraw`).set(bearer(a.token)).expect(202);
    const before = stripped();
    const next = await post(a, body(detections(), { homeId: kept.body.homeId, captureKey: randomUUID() })).expect(201);
    expect(await stored(next.body.room.id)).toEqual([]);
    expect(stripped()).toBe(before + 2);
    expect((await stored(kept.body.room.id)).map((o) => o.source)).toEqual(['DETECTOR', 'DETECTOR']);
  });

  it('a replay of the captureKey with another body returns the stored room unchanged: nothing is stripped, stored or enqueued again', async () => {
    const a = await account();
    const first = body(detections());
    const created = await post(a, first).expect(201);
    const ids = (await stored(created.body.room.id)).map((o) => o.id);
    enqueueMatch.mockClear();
    const before = stripped();
    const replay = await post(a, { ...first, name: 'Başka', capturedObjects: [...detections(), object('DETECTOR', 'decor.mirror', 'WALL', 3)] }).expect(200);
    expect(replay.body.room.id).toBe(created.body.room.id);
    expect(replay.body.spaceId).toBe(created.body.spaceId);
    expect((await stored(created.body.room.id)).map((o) => o.id)).toEqual(ids);
    expect(replay.body.room.document.capturedObjects).toHaveLength(2);
    expect(stripped()).toBe(before);
    expect(enqueueMatch).not.toHaveBeenCalled();
  });

  it('accepts the most the phone sends: 150 objects, the detections last', async () => {
    const a = await account();
    const objects = [
      ...Array.from({ length: 30 }, (_, i) => object('ROOMPLAN', 'seating.armchair', 'FLOOR', 0.2 + (i % 20) * 0.2)),
      ...Array.from({ length: 120 }, (_, i) => object('DETECTOR', 'decor.plant', 'FLOOR', 0.1 + (i % 40) * 0.1)),
    ];
    const res = await post(a, body(objects)).expect(201);
    const saved = await stored(res.body.room.id);
    expect(saved).toHaveLength(150);
    expect(saved.slice(30).every((o) => o.source === 'DETECTOR')).toBe(true);
    // One more is refused (the DTO cap), nothing stored.
    await post(a, body([...objects, object('DETECTOR', 'decor.plant', 'FLOOR', 1)])).expect(400);
  });
});
