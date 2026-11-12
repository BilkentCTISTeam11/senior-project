import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE, type ValidateRoomCaptureJob } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-2g interior-wall openings on the capture path (docs/tasks/mobile/P3-2g-interior-wall-openings.md §5, §9 API). */
describe('interior-wall openings from a capture', () => {
  let t: TestApp;
  let queue: Queue<ValidateRoomCaptureJob>;
  const users: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  type Structure = { id: string; kind: string; x: number; z: number; width: number; rotationY: number };
  type StructureOpening = { id: string; structureId: string; offset: number; width: number; kind?: string; captureConfidence?: string };
  type RoomBody = {
    id: string;
    homeId: string;
    spaceId: string;
    captureStatus: string | null;
    document: Record<string, unknown> & {
      openings: { id: string }[];
      structures?: Structure[];
      structureOpenings?: StructureOpening[];
    };
  };

  async function user(): Promise<User> {
    const u = await registerUser(t);
    await t.http().post(`${api}/users/me/plan`).set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  // A 4 x 3 room scanned at (10, 20). The host joins wall 0 (z = 20) to wall 2 (z = 23) at x = 12, its local −X end on
  // wall 0 (local X along +z: rotationY = −π/2).
  const polygon = [[10, 20], [14, 20], [14, 23], [10, 23]];
  const host = { id: 'w-0', kind: 'WALL', shape: 'RECT', x: 12, z: 21.5, width: 3, depth: 0.1, rotationY: -Math.PI / 2 };
  const hostDoor = { id: 'so-0', structureId: 'w-0', type: 'DOOR', width: 0.8, height: 2, offset: 0.5, kind: 'SLIDING_DOOR', captureConfidence: 'low' };
  const captureBody = (extra: Record<string, unknown> = {}) => ({
    name: 'Tarama',
    consent: true,
    consentVersion: 3,
    floorPolygon: polygon,
    ceilingHeight: 2.6,
    openings: [{ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
    capturedObjects: [],
    ...extra,
  });
  const homeBody = (extra: Record<string, unknown> = {}) => ({
    ...captureBody(),
    captureKey: randomUUID(),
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
  const post = (u: User, path: string, body: object) => t.http().post(`${api}${path}`).set(bearer(u.accessToken)).send(body);
  const patch = (u: User, id: string, body: object) => t.http().patch(`${api}/rooms/${id}`).set(bearer(u.accessToken)).send(body);
  const read = async (u: User, id: string) =>
    (await t.http().get(`${api}/rooms/${id}`).set(bearer(u.accessToken)).expect(200)).body as RoomBody;
  /** What the web editor re-sends (`toStructureOpeningInput`): no kind, no confidence. */
  const webStyle = ({ kind: _k, captureConfidence: _c, ...o }: StructureOpening) => o;

  beforeAll(async () => {
    t = await createTestApp();
    queue = t.app.get(getQueueToken(ROOM_CAPTURE_QUEUE));
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('round-trips a capture with remapped structure ids, kind and confidence', async () => {
    const u = await user();
    const created = (await post(u, '/rooms/capture', captureBody({ structures: [host], structureOpenings: [hostDoor] })).expect(201))
      .body as RoomBody;
    const [structure] = created.document.structures!;
    expect(structure).toEqual({ ...host, id: expect.stringMatching(/^[0-9a-f-]{36}$/), x: 2, z: 1.5 });
    expect(structure!.id).not.toBe('w-0');
    expect(created.document.structureOpenings).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        structureId: structure!.id,
        type: 'DOOR',
        width: 0.8,
        height: 2,
        sillHeight: 0,
        offset: 0.5,
        swing: 'NONE',
        kind: 'SLIDING_DOOR',
        captureConfidence: 'low',
      },
    ]);
    expect(created.document.structureOpenings![0]!.id).not.toBe('so-0');
    expect(created.document.structureOpenings![0]!.id).not.toBe(created.document.openings[0]!.id);
    expect((await read(u, created.id)).document).toEqual(created.document);
  });

  it('the home capture path takes them too (CaptureHomeRoomDto inherits the field)', async () => {
    const u = await user();
    const saved = (await post(u, '/homes/capture/rooms', homeBody({ homeName: 'Evim', structures: [host], structureOpenings: [hostDoor] }))
      .expect(201)).body as { room: RoomBody };
    expect(saved.room.document.structureOpenings).toEqual([
      expect.objectContaining({ structureId: saved.room.document.structures![0]!.id, kind: 'SLIDING_DOOR', captureConfidence: 'low' }),
    ]);
  });

  it('a duplicate local structure id is refused first with STRUCTURE_ID_DUPLICATE (P3-2g-f) and writes no room and no consent', async () => {
    const u = await user();
    const res = (await post(u, '/rooms/capture', captureBody({ structures: [host, { ...host, x: 13 }], structureOpenings: [{ ...hostDoor }] })).expect(400)).body;
    expect(res.code).toBe('STRUCTURE_ID_DUPLICATE');
    expect(res.details).toEqual({ ids: [host.id] });
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: u.id, type: 'CAPTURE' } })).toBe(0);
  });

  it.each([
    ['an unknown structureId', { structures: [host], structureOpenings: [{ ...hostDoor, structureId: 'w-9' }] }, 'STRUCTURE_OPENING_HOST'],
    [
      'a door in a junction',
      // A wall from x = 12 to the outer wall at x = 14 meets the host at 0.85–0.95 m along it, inside the door.
      {
        structures: [host, { ...host, id: 'w-1', x: 13, z: 20.9, width: 2, rotationY: 0 }],
        structureOpenings: [{ ...hostDoor }],
      },
      'STRUCTURE_OPENING_JUNCTION',
    ],
  ])('%s fails with STRUCTURE_OPENING_INVALID and writes no room and no consent', async (_label, extra, issue) => {
    const u = await user();
    const res = (await post(u, '/rooms/capture', captureBody(extra)).expect(400)).body;
    expect(res.code).toBe('STRUCTURE_OPENING_INVALID');
    expect(res.details).toEqual([expect.objectContaining({ code: issue })]);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: u.id, type: 'CAPTURE' } })).toBe(0);
  });

  it('null structureOpenings is a 400, not a 500, and writes nothing', async () => {
    const u = await user();
    const res = await post(u, '/rooms/capture', captureBody({ structures: [host], structureOpenings: null })).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: u.id, type: 'CAPTURE' } })).toBe(0);
    await post(u, '/homes/capture/rooms', homeBody({ homeName: 'Evim', structures: [host], structureOpenings: null })).expect(400);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(0);
  });

  it('a structure-opening kind that does not fit its type is OPENING_KIND_INVALID, atomically', async () => {
    const u = await user();
    const res = (await post(u, '/rooms/capture', captureBody({ structures: [host], structureOpenings: [{ ...hostDoor, kind: 'PASSAGE' }] }))
      .expect(400)).body;
    expect(res.code).toBe('OPENING_KIND_INVALID');
    expect(res.details).toEqual([{ list: 'structureOpenings', index: 0, kind: 'PASSAGE', type: 'DOOR' }]);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: u.id, type: 'CAPTURE' } })).toBe(0);
  });

  it('a capture without them stores the same document keys as before', async () => {
    const u = await user();
    const plain = (await post(u, '/rooms/capture', captureBody()).expect(201)).body as RoomBody;
    const emptyLists = (await post(u, '/rooms/capture', captureBody({ structures: [], structureOpenings: [] })).expect(201)).body as RoomBody;
    const hostOnly = (await post(u, '/rooms/capture', captureBody({ structures: [host] })).expect(201)).body as RoomBody;
    const keys = ['capturedObjects', 'ceilingAreas', 'ceilingHeight', 'floorPolygon', 'openings', 'originClass', 'raisedAreas', 'schemaVersion', 'source', 'walls'];
    expect(Object.keys(plain.document).sort()).toEqual(keys);
    expect(Object.keys(emptyLists.document).sort()).toEqual(keys);
    expect(Object.keys(hostOnly.document).sort()).toEqual([...keys, 'structures'].sort());
    const { openings: plainOpenings, walls: plainWalls, ...plainRest } = plain.document;
    const { openings: emptyOpenings, walls: emptyWalls, ...emptyRest } = emptyLists.document;
    expect(emptyRest).toEqual(plainRest);
    // Only the server-generated ids differ: the opening ids, and the wall ids (CV3-01a mints one per floor edge, per room).
    const wallIds = (walls: unknown) => (walls as { id: string }[]).map((w) => w.id);
    expect(wallIds(plainWalls)).toHaveLength(polygon.length);
    expect(wallIds(emptyWalls)).toHaveLength(polygon.length);
    expect(new Set([...wallIds(plainWalls), ...wallIds(emptyWalls)]).size).toBe(polygon.length * 2);
    expect(emptyOpenings.map(({ id: _id, ...o }) => o)).toEqual(plainOpenings.map(({ id: _id, ...o }) => o));
  });

  it('a web-style PATCH (no kind, no confidence) keeps both by id', async () => {
    const u = await user();
    const created = (await post(u, '/rooms/capture', captureBody({ structures: [host], structureOpenings: [hostDoor] })).expect(201))
      .body as RoomBody;
    const stored = created.document.structureOpenings![0]!;
    const saved = (await patch(u, created.id, { structureOpenings: [{ ...webStyle(stored), width: 0.9 }] }).expect(200)).body as RoomBody;
    expect(saved.document.structureOpenings).toEqual([
      expect.objectContaining({ id: stored.id, width: 0.9, kind: 'SLIDING_DOOR', captureConfidence: 'low' }),
    ]);
    // A PATCH cannot set confidence; a new opening there gets none.
    const added = (await patch(u, created.id, {
      structureOpenings: [webStyle(saved.document.structureOpenings![0]!), { ...webStyle(stored), id: undefined, offset: 1.8, captureConfidence: 'high' }],
    }).expect(200)).body as RoomBody;
    expect(added.document.structureOpenings![1]).not.toHaveProperty('captureConfidence');
    expect(added.document.structureOpenings![1]).not.toHaveProperty('kind');
  });

  it('a kind-only structure-opening PATCH keeps captureStatus and enqueues no check; a width change does', async () => {
    const u = await user();
    const created = (await post(u, '/rooms/capture', captureBody({ structures: [host], structureOpenings: [hostDoor] })).expect(201))
      .body as RoomBody;
    await t.prisma.room.update({ where: { id: created.id }, data: { captureStatus: 'VALIDATED' } });
    const add = vi.spyOn(queue, 'add');
    try {
      const stored = (await read(u, created.id)).document.structureOpenings![0]!;
      const kindOnly = (await patch(u, created.id, { structureOpenings: [{ ...webStyle(stored), kind: 'DOOR' }] }).expect(200)).body as RoomBody;
      expect(kindOnly.document.structureOpenings![0]).toMatchObject({ kind: 'DOOR', captureConfidence: 'low' });
      expect(kindOnly.captureStatus).toBe('VALIDATED');
      expect(add).not.toHaveBeenCalled();
      const wider = (await patch(u, created.id, { structureOpenings: [{ ...webStyle(stored), width: 1 }] }).expect(200)).body as RoomBody;
      expect(wider.captureStatus).toBe('PENDING');
      expect(add).toHaveBeenCalledTimes(1);
    } finally {
      add.mockRestore();
    }
  });

  it('a polygon PATCH (P3-2f5 resize) keeps the door of a wall attached at both ends where it was (§5.0)', async () => {
    const u = await user();
    // Built from wall 2 (z = 3) toward wall 0: local X along −z (rotationY = π/2). Wall 0 comes first in the polygon,
    // where this wall meets it with its +X end; before 2g-a0 a reanchor rebuilt it from there, mirrored.
    const fromWall2 = { ...host, x: 3, z: 1.5, rotationY: Math.PI / 2 };
    const created = (await post(u, '/rooms/capture', captureBody({
      floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
      structures: [fromWall2],
      structureOpenings: [{ ...hostDoor, offset: 0.3 }],
    })).expect(201)).body as RoomBody;
    const before = created.document.structures![0]!;
    const resized = (await patch(u, created.id, { floorPolygon: [[0, 0], [5, 0], [5, 3], [0, 3]] }).expect(200)).body as RoomBody;
    const after = resized.document.structures![0]!;
    expect(after.id).toBe(before.id);
    expect(after.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect(after.x).toBeCloseTo(3, 9);
    expect(after.z).toBeCloseTo(1.5, 9);
    expect(after.width).toBe(3);
    expect(resized.document.structureOpenings).toEqual([
      expect.objectContaining({ id: created.document.structureOpenings![0]!.id, structureId: before.id, offset: 0.3 }),
    ]);
  });

  it('a resize that moves the far wall stretches a wall attached at both ends; a door that no longer fits is a 400', async () => {
    const u = await user();
    const fromWall2 = { ...host, x: 3, z: 1.5, rotationY: Math.PI / 2 };
    const created = (await post(u, '/rooms/capture', captureBody({
      floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
      structures: [fromWall2],
      structureOpenings: [{ ...hostDoor, offset: 0.3 }, { ...hostDoor, id: 'so-1', offset: 2 }],
    })).expect(201)).body as RoomBody;
    // Deeper: wall 2 moves out to z = 3.5 and the wall grows with it, rebuilt from its −X end on wall 2.
    const deeper = (await patch(u, created.id, { floorPolygon: [[0, 0], [4, 0], [4, 3.5], [0, 3.5]] }).expect(200)).body as RoomBody;
    const grown = deeper.document.structures![0]!;
    expect(grown.width).toBeCloseTo(3.5, 9);
    expect(grown.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect(grown.z).toBeCloseTo(1.75, 9);
    expect(deeper.document.structureOpenings!.map((o) => o.offset)).toEqual([0.3, 2]);
    // Shallower to 2.4 m: the door at 2.0–2.8 m no longer fits the 2.4 m wall, so the PATCH is refused as before.
    const refused = (await patch(u, created.id, { floorPolygon: [[0, 0], [4, 0], [4, 2.4], [0, 2.4]] }).expect(400)).body;
    expect(refused.code).toBe('STRUCTURE_OPENING_INVALID');
    expect(refused.details).toEqual([expect.objectContaining({ code: 'STRUCTURE_OPENING_FIT' })]);
    expect((await read(u, created.id)).document.structures![0]!.width).toBeCloseTo(3.5, 9);
    // Without that door it shrinks and keeps the first door 0.3 m from wall 2.
    const kept = (await read(u, created.id)).document.structureOpenings![0]!;
    await patch(u, created.id, { structureOpenings: [webStyle(kept)] }).expect(200);
    const shallower = (await patch(u, created.id, { floorPolygon: [[0, 0], [4, 0], [4, 2.4], [0, 2.4]] }).expect(200)).body as RoomBody;
    expect(shallower.document.structures![0]!.width).toBeCloseTo(2.4, 9);
    expect(shallower.document.structureOpenings).toEqual([expect.objectContaining({ id: kept.id, offset: 0.3 })]);
  });

  it('home: a layout links an outer door to a structure opening, GET has structures, and a PATCH prunes the link', async () => {
    const u = await user();
    const ka = randomUUID();
    const kb = randomUUID();
    const a = (await post(u, '/homes/capture/rooms', homeBody({ captureKey: ka, homeName: 'Evim', structures: [host], structureOpenings: [hostDoor] }))
      .expect(201)).body as { homeId: string; spaceId: string; room: RoomBody };
    const b = (await post(u, '/homes/capture/rooms', homeBody({ captureKey: kb, name: 'Mutfak', homeId: a.homeId, x: 4, roomType: 'KITCHEN' }))
      .expect(201)).body as { homeId: string; spaceId: string; room: RoomBody };
    const inner = a.room.document.structureOpenings![0]!.id;
    const outerB = b.room.document.openings[0]!.id;
    const place = (captureKey: string, x: number) => ({ captureKey, levelElevation: 0, x, z: 0, rotationY: 0, elevation: 0 });
    const res = (await t.http().put(`${api}/homes/${a.homeId}/capture-layout`).set(bearer(u.accessToken)).send({
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka, 0), place(kb, 4)],
      connections: [{ kind: 'DOOR', a: { captureKey: ka, openingId: inner }, b: { captureKey: kb, openingId: outerB } }],
    }).expect(200)).body;
    expect(res.skipped).toEqual([]);
    expect(res.connections).toEqual([
      expect.objectContaining({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: inner, spaceBId: b.spaceId, openingBId: outerB, stale: false, source: 'CAPTURE' }),
    ]);

    const home = (await t.http().get(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).expect(200)).body;
    const roomOf = (spaceId: string) => home.spaces.find((s: { id: string }) => s.id === spaceId).room;
    expect(roomOf(a.spaceId).structures).toEqual(a.room.document.structures);
    expect(roomOf(a.spaceId).structureOpenings).toEqual(a.room.document.structureOpenings);
    expect(roomOf(b.spaceId).structures).toEqual([]);
    expect(roomOf(a.spaceId).invalid).toBe(false);

    await patch(u, a.room.id, { structureOpenings: [] }).expect(200);
    const after = (await t.http().get(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).expect(200)).body;
    expect(after.connections).toEqual([
      expect.objectContaining({ spaceAId: a.spaceId, openingAId: null, spaceBId: b.spaceId, openingBId: outerB, stale: true }),
    ]);
  });

  it('the public share view carries the structure openings with the structures', async () => {
    const u = await user();
    const created = (await post(u, '/rooms/capture', captureBody({ structures: [host], structureOpenings: [hostDoor] })).expect(201))
      .body as RoomBody;
    const design = (await post(u, '/designs', { roomId: created.id, name: 'Paylaşılan' }).expect(201)).body as { id: string };
    const share = (await post(u, `/designs/${design.id}/shares`, {}).expect(201)).body as { token: string };
    const view = (await t.http().get(`${api}/public/shares/${share.token}`).expect(200)).body;
    expect(view.room.document.structures).toEqual(created.document.structures);
    expect(view.room.document.structureOpenings).toEqual(created.document.structureOpenings);
  });
});
