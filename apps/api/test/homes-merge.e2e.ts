import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-4d S2: POST /homes/:id/spaces/:spaceId/merge (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §3, §5, §9). */
describe('homes merge', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(): Promise<User> {
    const u = await registerUser(t);
    await t.http().post(`${api}/users/me/plan`).set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
  const door = (wallIndex: number, offset: number, extra: Record<string, unknown> = {}) => ({ type: 'DOOR', wallIndex, width: 0.8, height: 2.0, offset, ...extra });
  const body = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(), name: 'Oda', ceilingHeight: 2.6, floorPolygon: rect(4, 3), openings: [], capturedObjects: [],
    consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, ...extra,
  });
  type Saved = { homeId: string; spaceId: string; levelId: string; captureKey: string; room: { id: string; document: RoomDocument } };
  async function save(u: User, b: Record<string, unknown>): Promise<Saved> {
    const res = (await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send(b).expect(201)).body;
    return { ...res, captureKey: b.captureKey as string };
  }
  const home = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(bearer(u.accessToken)).expect(200)).body;
  const connect = async (u: User, homeId: string, b: Record<string, unknown>) =>
    t.http().post(`${api}/homes/${homeId}/connections`).set(bearer(u.accessToken)).send(b).expect(201);
  const merge = (u: User, homeId: string, spaceId: string, b: Record<string, unknown>) =>
    t.http().post(`${api}/homes/${homeId}/spaces/${spaceId}/merge`).set(bearer(u.accessToken)).send(b);

  const stairBox = { category: 'structure.stairs', rawCategory: 'stairs', width: 1, depth: 1.6, height: 2.4, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
  const sofa = { category: 'storage.sofa', width: 0.8, depth: 0.8, height: 0.8, position: { x: 0.5, y: 0, z: 0.5 }, rotationY: 0.5, visible: true, userCorrected: false };

  /**
   * Corridor A (6 x 5, door A1 on its right wall) with Stairs B (2 x 2) scanned inside it, its left wall on A's left wall: B at (0, 1).
   * B has a door on that shared wall (it moves to A), one on its interior wall to the Hall X (dropped, the connection goes stale) and
   * one to A (the connection goes). B holds a captured stair, a sofa and a column. Upstairs C is a level above, joined to B by a STAIR.
   */
  async function nested(u: User, o: { bFloor?: Vec2[]; bCeiling?: number; bObjects?: unknown[]; bKind?: string; bDoors?: unknown[]; bX?: number; bZ?: number; stair?: boolean; bStructures?: unknown[]; aOpenings?: unknown[]; aKind?: string; bStructureOpenings?: unknown[] } = {}) {
    const a = await save(u, body({ name: 'Corridor', kind: o.aKind ?? 'CORRIDOR', floorPolygon: rect(6, 5), openings: o.aOpenings ?? [door(1, 1.0)], homeName: 'Evim' }));
    const b = await save(u, body({
      homeId: a.homeId, name: 'Stairs', kind: o.bKind ?? 'STAIR_HALL', floorPolygon: o.bFloor ?? rect(2, 2), ceilingHeight: o.bCeiling ?? 4,
      openings: o.bDoors ?? [door(3, 0.4), door(1, 0.4), door(0, 0.5)], x: o.bX ?? 0, z: o.bZ ?? 1,
      capturedObjects: o.bObjects ?? [stairBox, sofa],
      structures: o.bStructures ?? [{ id: 's-0', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.3, depth: 0.3, rotationY: 0 }],
      ...(o.bStructureOpenings ? { structureOpenings: o.bStructureOpenings } : {}),
    }));
    const x = await save(u, body({ homeId: a.homeId, name: 'Hall', kind: 'ROOM', floorPolygon: rect(3, 3), openings: [door(0, 0.5), door(0, 1.8)], x: 10, z: 0 }));
    const c = await save(u, body({ homeId: a.homeId, name: 'Upstairs', levelElevation: 2.8, levelName: '1. kat', x: 0, z: 0 }));
    const op = (s: Saved, i: number) => s.room.document.openings[i]!.id;
    // B's door on the interior wall to X; B's door to A's door A1; B's shared-wall door (index 0) to nothing.
    const has = (i: number) => b.room.document.openings.length > i;
    if (has(0)) await connect(u, a.homeId, { kind: 'DOOR', spaceAId: b.spaceId, spaceBId: x.spaceId, openingAId: op(b, 0), openingBId: op(x, 0) });
    if (has(1)) await connect(u, a.homeId, { kind: 'DOOR', spaceAId: b.spaceId, spaceBId: x.spaceId, openingAId: op(b, 1), openingBId: op(x, 1) });
    if (has(2)) await connect(u, a.homeId, { kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: op(a, 0), openingBId: op(b, 2) });
    if (o.stair !== false) await connect(u, a.homeId, { kind: 'STAIR', spaceAId: b.spaceId, spaceBId: c.spaceId });
    return { a, b, x, c, homeId: a.homeId };
  }
  /** The merge of the fixture with the home's current updatedAt as the base; checks the status and answers the body. */
  const merged = async (u: User, f: Awaited<ReturnType<typeof nested>>, status: number, extra: Record<string, unknown> = {}) =>
    (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: (await home(u, f.homeId)).updatedAt, ...extra }).expect(status)).body;
  const roomDoc = async (roomId: string) => RoomDocumentSchema.parse((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document);
  const counts = async (f: { homeId: string; a: Saved; b: Saved }) => ({
    rooms: await t.prisma.room.count({ where: { id: { in: [f.a.room.id, f.b.room.id] }, deletedAt: null } }),
    spaces: await t.prisma.homeSpace.count({ where: { homeId: f.homeId } }),
    connections: await t.prisma.homeConnection.count({ where: { homeId: f.homeId } }),
    openings: await t.prisma.roomOpening.count({ where: { roomId: { in: [f.a.room.id, f.b.room.id] } } }),
    designs: await t.prisma.design.count({ where: { roomId: { in: [f.a.room.id, f.b.room.id] }, deletedAt: null } }),
    home: (await t.prisma.home.findUniqueOrThrow({ where: { id: f.homeId } })).updatedAt.getTime(),
    aUpdated: (await t.prisma.room.findUniqueOrThrow({ where: { id: f.a.room.id } })).updatedAt.getTime(),
  });
  const design = (userId: string, roomId: string, scene: unknown, itemCount = 0) =>
    t.prisma.design.create({ data: { userId, roomId, name: 'D', scene: scene as Prisma.InputJsonValue, itemCount } });
  const item = { id: 'i1', productId: 'p1', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('merges B into A: one zone, B gone, doors between them gone, the stair and the captured things moved, B’s rows kept as a tombstone', async () => {
    const u = await user();
    const f = await nested(u);
    const before = await home(u, f.homeId);
    const roomsBefore = await t.prisma.room.count({ where: { userId: u.id, deletedAt: null } });
    const bOpenings = await t.prisma.roomOpening.count({ where: { roomId: f.b.room.id } });
    const res = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: before.updatedAt }).expect(200)).body;

    expect(res.replay).toBeUndefined();
    expect(res.merge).toMatchObject({
      intoSpaceId: f.a.spaceId, removedSpaceId: f.b.spaceId, zone: { id: `zm_${f.b.spaceId}`, name: 'Stairs', area: 3.91 }, clippedArea: 0,
      floorDelta: 0, ceilingChange: { from: 4, to: 2.6 }, ceilingWarning: true,
      moved: { objects: 2, structures: 1, structureOpenings: 0, openings: 1 }, dropped: { openings: 2, structures: 0 }, mergedHasCapturedStair: true,
      connections: { removed: 1, repointed: 3, stale: 1 },
    });
    // The home read: B is gone, A has one zone, nothing else moved.
    expect(res.home.spaces.map((s: { id: string }) => s.id)).not.toContain(f.b.spaceId);
    expect(res.home.spaces).toHaveLength(3);
    const aRead = res.home.spaces.find((s: { id: string }) => s.id === f.a.spaceId);
    expect(aRead.room.zones).toHaveLength(1);
    expect(aRead.room.zones[0]).toMatchObject({ id: `zm_${f.b.spaceId}`, name: 'Stairs', source: 'USER', polygon: [[0, 1], [2, 1], [2, 3], [0, 3]] });
    expect(aRead.room.floorPolygon).toEqual(rect(6, 5));
    expect(Date.parse(res.home.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    expect(await t.prisma.room.count({ where: { userId: u.id, deletedAt: null } })).toBe(roomsBefore - 1);

    // A's stored document: B's things at their transformed place (B sits at (0, 1) in A's frame), A's walls untouched.
    const aDoc = await roomDoc(f.a.room.id);
    expect(aDoc.walls).toEqual(f.a.room.document.walls);
    expect(aDoc.ceilingHeight).toBe(2.6);
    expect(aDoc.structures).toEqual([expect.objectContaining({ id: (f.b.room.document.structures ?? [])[0]!.id, kind: 'COLUMN', x: 1, z: 2 })]);
    expect(aDoc.capturedObjects.map((o) => [o.category, o.position.x, o.position.z])).toEqual([['structure.stairs', 1, 2], ['storage.sofa', 0.5, 1.5]]);
    // The shared-wall door moved with a NEW id onto A's left wall; A's own door stays; the room_openings rows follow.
    expect(aDoc.openings).toHaveLength(2);
    const moved = aDoc.openings.find((o) => o.wallIndex === 3)!;
    expect(moved.id).not.toBe(f.b.room.document.openings[0]!.id);
    expect(moved).toMatchObject({ type: 'DOOR', width: 0.8, height: 2 });
    expect((await t.prisma.roomOpening.findMany({ where: { roomId: f.a.room.id } })).map((r) => r.id).sort()).toEqual(aDoc.openings.map((o) => o.id).sort());
    // PENDING when queued; CI runs the worker, which may already have checked it by now (the mirror saw VALIDATED).
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: f.a.room.id } })).captureStatus).not.toBeNull();

    // B: soft-deleted room, its space row and its room_openings stay.
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: f.b.room.id } })).deletedAt).not.toBeNull();
    expect(await t.prisma.homeSpace.count({ where: { id: f.b.spaceId } })).toBe(1);
    expect(await t.prisma.roomOpening.count({ where: { roomId: f.b.room.id } })).toBe(bOpenings);

    // Connections: the A to B door is gone; B's door to X moved with its opening, the other lost its opening (stale); the stair names A.
    const conns = res.home.connections as { kind: string; spaceAId: string; spaceBId: string | null; openingAId: string | null; stale: boolean; source: string }[];
    expect(conns).toHaveLength(3);
    expect(conns.some((c) => (c.spaceAId === f.a.spaceId && c.spaceBId === f.b.spaceId) || c.spaceBId === f.b.spaceId || c.spaceAId === f.b.spaceId)).toBe(false);
    const doors = conns.filter((c) => c.kind === 'DOOR');
    expect(doors).toHaveLength(2);
    expect(doors.every((c) => c.spaceAId === f.a.spaceId && c.spaceBId === f.x.spaceId && c.source === 'USER')).toBe(true);
    expect(doors.find((c) => !c.stale)!.openingAId).toBe(moved.id);
    expect(doors.find((c) => c.stale)!.openingAId).toBeNull();
    expect(conns.find((c) => c.kind === 'STAIR')).toMatchObject({ spaceAId: f.a.spaceId, spaceBId: f.c.spaceId, source: 'USER' });

    // The capture ledger: B's POST replay is gone (410), a layout naming B is 404.
    await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send(body({ captureKey: f.b.captureKey })).expect(410);
    const layout = { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [{ captureKey: f.b.captureKey, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 }], connections: [] };
    const named = await t.http().put(`${api}/homes/${f.homeId}/capture-layout`).set(bearer(u.accessToken)).send(layout).expect(404);
    expect(named.body.code).toBe('CAPTURE_SPACE_NOT_FOUND');
  });

  it('A1: a design copy of a merged room (copy-invite accept) hands the recipient no zones and no string naming the owner’s spaces or home', async () => {
    const owner = await user();
    const other = await user();
    const f = await nested(owner, { stair: false });
    const res = await merged(owner, f, 200);
    expect(res.merge.zone.id).toBe(`zm_${f.b.spaceId}`);
    const mine = (await t.http().post(`${api}/designs`).set(bearer(owner.accessToken)).send({ roomId: f.a.room.id, name: 'Paylaşılan' }).expect(201)).body;
    const invite = (await t.http().post(`${api}/designs/${mine.id}/copy-invites`).set(bearer(owner.accessToken)).expect(201)).body;
    const accepted = (await t.http().post(`${api}/copy-invites/${invite.code}/accept`).set(bearer(other.accessToken)).expect(201)).body;

    const copiedRoom = (await t.http().get(`${api}/rooms/${accepted.roomId}`).set(bearer(other.accessToken)).expect(200)).body;
    const copiedDesign = (await t.http().get(`${api}/designs/${accepted.designId}`).set(bearer(other.accessToken)).expect(200)).body;
    const copiedHome = await home(other, copiedRoom.homeId);
    const stored = await roomDoc(accepted.roomId);
    expect(copiedRoom.document.zones ?? []).toEqual([]);
    expect(stored.zones ?? []).toEqual([]);
    const readSpace = copiedHome.spaces.find((s: { room: { id: string } }) => s.room.id === accepted.roomId);
    expect(readSpace.room.zones ?? []).toEqual([]);
    // Nothing the recipient can read names a space or the home of the owner (the zone id was zm_<space id>).
    const owned = [f.a.spaceId, f.b.spaceId, f.x.spaceId, f.c.spaceId, f.homeId, f.a.room.id, f.b.room.id];
    for (const [label, doc] of [['room read', copiedRoom], ['home read', copiedHome], ['design read', copiedDesign], ['stored document', stored]] as const) {
      const text = JSON.stringify(doc);
      expect(text, label).not.toContain('zm_');
      for (const id of owned) expect(text, `${label} holds ${id}`).not.toContain(id);
    }
    // The owner keeps the zone (the copy never touched the original).
    expect((await roomDoc(f.a.room.id)).zones).toHaveLength(1);
  });

  it('dryRun answers the same summary without home, and writes nothing (row counts, updatedAt and the stale base are all unchanged)', async () => {
    const u = await user();
    const f = await nested(u);
    const before = await counts(f);
    const dry = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true }).expect(200)).body;
    expect(dry.home).toBeUndefined();
    expect(dry.replay).toBeUndefined();
    // A stale base is ignored by a dry run.
    await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true, baseUpdatedAt: '2020-01-01T00:00:00.000Z' }).expect(200);
    expect(await counts(f)).toEqual(before);
    expect((await home(u, f.homeId)).spaces).toHaveLength(4);
    const real = await merged(u, f, 200);
    expect(real.merge).toEqual(dry.merge);
    expect((await counts(f)).rooms).toBe(before.rooms - 1);
  });

  it('a design with an item on B is 409 ROOM_HAS_DESIGN naming the room, and nothing changes (also for a dry run)', async () => {
    const u = await user();
    const f = await nested(u);
    await design(u.id, f.b.room.id, emptyScene(f.b.room.id));
    await design(u.id, f.b.room.id, { ...emptyScene(f.b.room.id), items: [item] }, 1);
    const before = await counts(f);
    const res = await merged(u, f, 409);
    expect(res).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: f.b.room.id, name: 'Stairs', count: 1 } });
    expect((await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true }).expect(409)).body.code).toBe('ROOM_HAS_DESIGN');
    expect(await counts(f)).toEqual(before);
    expect(await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } })).toBe(1);
  });

  it('an empty design on B does not block and goes with the room; one that only has a wall finish blocks (owner answer 1: finishes are content)', async () => {
    const u = await user();
    const f = await nested(u, { bDoors: [], stair: false });
    const empty = await design(u.id, f.b.room.id, emptyScene(f.b.room.id));
    const aDesign = await design(u.id, f.a.room.id, { ...emptyScene(f.a.room.id), items: [item] }, 1);
    await merged(u, f, 200);
    for (const d of [empty]) expect((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).deletedAt).not.toBeNull();
    // A's own design (with an item) stays: no opening had to move onto A, so it does not block either.
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: aDesign.id } })).deletedAt).toBeNull();
    // A design that only paints a wall is content: it blocks.
    const g = await nested(u, { bDoors: [], stair: false });
    await design(u.id, g.b.room.id, { ...emptyScene(g.b.room.id), walls: [{ wallIndex: 0, material: { key: 'wall/paint-blue' } }] });
    expect((await merged(u, g, 409)).code).toBe('ROOM_HAS_DESIGN');
  });

  it('a design of A with an item blocks only when a door of B has to move onto A: 409 naming A, nothing changes', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    await design(u.id, f.a.room.id, { ...emptyScene(f.a.room.id), items: [item] }, 1);
    const before = await counts(f);
    const res = await merged(u, f, 409);
    expect(res).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: f.a.room.id, name: 'Corridor', count: 1 } });
    expect(await counts(f)).toEqual(before);
  });

  const win = (wallIndex: number, offset: number) => ({ type: 'WINDOW', wallIndex, width: 0.5, height: 1.2, sillHeight: 0.9, offset });
  /** 20 windows on A's walls, none on the span (u 2.3 to 3.3 of the left wall) where B's shared-wall door would land. */
  const twentyOpenings = () => [
    ...[0.1, 1.0, 1.9, 2.8, 3.7, 4.6].map((o) => win(0, o)),
    ...[0.1, 1.0, 1.9, 2.8, 3.7].map((o) => win(1, o)),
    ...[0.1, 1.0, 1.9, 2.8, 3.7].map((o) => win(2, o)),
    ...[0.2, 0.9, 1.6, 4.0].map((o) => win(3, o)),
  ];

  it('A4: a merge that would leave A with more than 20 wall openings is 422 MERGE_TOO_LARGE (dry run too), nothing is written, and A can still be edited', async () => {
    const u = await user();
    const f = await nested(u, { aOpenings: twentyOpenings(), bDoors: [door(3, 0.4)], stair: false });
    expect(f.a.room.document.openings).toHaveLength(20);
    const before = await counts(f);
    const dry = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true }).expect(422)).body;
    expect(dry.code).toBe('MERGE_TOO_LARGE');
    const res = await merged(u, f, 422);
    expect(res.code).toBe('MERGE_TOO_LARGE');
    // The counts are in the details whichever layer (this API guard or a newer engine) refused; the exact keys are pinned in merge.rules.spec.ts.
    expect(JSON.stringify(res.details)).toContain('21');
    expect(await counts(f)).toEqual(before);
    expect(await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } })).toBe(1);
    // A is untouched: it can still be PATCHed with its own 20 openings.
    const read = (await t.http().get(`${api}/rooms/${f.a.room.id}`).set(bearer(u.accessToken)).expect(200)).body;
    const own = read.document.openings.map(({ id: _id, ...o }: Record<string, unknown>) => o);
    await t.http().patch(`${api}/rooms/${f.a.room.id}`).set(bearer(u.accessToken)).send({ openings: own, baseUpdatedAt: read.updatedAt }).expect(200);
    // With one window fewer on A the same merge fits (the door moves, 20 in total).
    const g = await nested(u, { aOpenings: twentyOpenings().slice(0, 19), bDoors: [door(3, 0.4)], stair: false });
    const ok = await merged(u, g, 200);
    expect(ok.merge.moved.openings).toBe(1);
    expect((await roomDoc(g.a.room.id)).openings).toHaveLength(20);
  });

  it('item 5: a connection through an interior-wall opening of B that moved with its id stays on that opening and is not stale', async () => {
    const u = await user();
    // B's interior wall runs from B's left wall (= A's left wall) across B at z = 1 (A frame z = 2); its door is the connection's opening.
    const partition = { id: 'w-0', kind: 'WALL', shape: 'RECT', x: 1, z: 1, width: 2, depth: 0.1, rotationY: 0 };
    const partitionDoor = { id: 'so-0', structureId: 'w-0', type: 'DOOR', width: 0.8, height: 2, offset: 0.5 };
    const f = await nested(u, { bDoors: [], stair: false, bObjects: [], bStructures: [partition], bStructureOpenings: [partitionDoor] });
    const bDoc = await roomDoc(f.b.room.id);
    const soId = bDoc.structureOpenings![0]!.id;
    await connect(u, f.homeId, { kind: 'DOOR', spaceAId: f.b.spaceId, spaceBId: f.x.spaceId, openingAId: soId, openingBId: f.x.room.document.openings[0]!.id });
    const res = await merged(u, f, 200);
    expect(res.merge.moved.structureOpenings).toBe(1);
    expect(res.merge.connections).toMatchObject({ removed: 0, repointed: 1, stale: 0 });
    expect((await roomDoc(f.a.room.id)).structureOpenings!.map((o) => o.id)).toEqual([soId]);
    const conn = res.home.connections.find((c: { kind: string }) => c.kind === 'DOOR');
    expect(conn).toMatchObject({ spaceAId: f.a.spaceId, spaceBId: f.x.spaceId, openingAId: soId, stale: false, source: 'USER' });
  });

  it('a pair that is not nested is 422 with the engine code and its numbers', async () => {
    const u = await user();
    const f = await nested(u, { bX: 20, bZ: 20, stair: false });
    const res = await merged(u, f, 422);
    expect(res).toMatchObject({ code: 'MERGE_NOT_NESTED', details: { kind: 'APART', share: 0 } });
    expect(await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } })).toBe(1);
  });

  it('refuses a stair that starts in B when the merged room is no stair room (STAIR_ROOM_NOT_ELIGIBLE), nothing written', async () => {
    const u = await user();
    const f = await nested(u, { bObjects: [sofa] });
    const before = await counts(f);
    const res = await merged(u, f, 422);
    expect(res).toMatchObject({ code: 'STAIR_ROOM_NOT_ELIGIBLE', details: { spaceId: f.a.spaceId } });
    expect(await counts(f)).toEqual(before);
  });

  it('a moved opening taller than A’s ceiling rejects the whole merge (400 OPENING_ABOVE_CEILING), nothing written', async () => {
    const u = await user();
    const f = await nested(u, { bCeiling: 3.2, bDoors: [door(3, 0.4, { height: 2.9 })], stair: false });
    const before = await counts(f);
    const res = await merged(u, f, 400);
    expect(res.code).toBe('OPENING_ABOVE_CEILING');
    expect(await counts(f)).toEqual(before);
  });

  it('another user’s home is 404 (merge and dry run), a space outside the home is 404 naming it, a merge into itself is 400', async () => {
    const u = await user();
    const other = await user();
    const f = await nested(u, { stair: false });
    await merge(other, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: (await home(u, f.homeId)).updatedAt }).expect(404);
    await merge(other, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true }).expect(404);
    const unknown = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: randomUUID(), dryRun: true }).expect(404)).body;
    expect(unknown).toMatchObject({ code: 'NOT_FOUND', details: { spaceId: expect.any(String) } });
    await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.b.spaceId, dryRun: true }).expect(400);
    await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId }).expect(400); // no baseUpdatedAt without dryRun
    expect(await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } })).toBe(1);
  });

  it('a stale baseUpdatedAt is 409 HOME_CHANGED and nothing changes', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    const before = await counts(f);
    const stale = new Date(Date.parse((await home(u, f.homeId)).updatedAt) - 5000).toISOString();
    expect((await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: stale }).expect(409)).body.code).toBe('HOME_CHANGED');
    expect(await counts(f)).toEqual(before);
  });

  it('a retry after a lost response answers 200 replay: true before the base check, and writes nothing', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    const base = (await home(u, f.homeId)).updatedAt;
    const first = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).expect(200)).body;
    const after = await counts(f);
    // The very same request again (its base is stale now): the replay, with the current home.
    const again = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).expect(200)).body;
    expect(again.replay).toBe(true);
    expect(again.merge).toBeUndefined();
    expect(again.home.updatedAt).toBe(first.home.updatedAt);
    expect(again.home.spaces).toHaveLength(first.home.spaces.length);
    expect(await counts(f)).toEqual(after);
    // Another user cannot replay it.
    const other = await user();
    await merge(other, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).expect(404);
  });

  it('item 9: the replay marker cannot be hand-made: a zone id starting zm_ is refused on every write unless the stored document already holds it', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    const zone = (id: string, polygon = [[0, 0], [2, 0], [2, 2], [0, 2]]) => ({ id, name: 'Sahte', roomType: null, polygon, source: 'USER' });
    const east = [[3, 1], [5, 1], [5, 3], [3, 3]]; // clear of the merge's zone (x 0 to 2, z 1 to 3)
    const patchA = (body: Record<string, unknown>) => t.http().patch(`${api}/rooms/${f.a.room.id}`).set(bearer(u.accessToken)).send(body);
    // Forging the marker of a room that was deleted by hand: refused, so the retry is a plain 404, never a "replay".
    await t.http().delete(`${api}/rooms/${f.b.room.id}`).set(bearer(u.accessToken)).expect(204);
    const forged = await patchA({ zones: [zone(`zm_${f.b.spaceId}`)] }).expect(400);
    expect(forged.body).toMatchObject({ code: 'ZONES_INVALID' });
    expect((await roomDoc(f.a.room.id)).zones ?? []).toEqual([]);
    const retry = await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: (await home(u, f.homeId)).updatedAt }).expect(404);
    expect(retry.body.code).toBe('NOT_FOUND');
    // Every create path refuses it too.
    const poly = [[0, 0], [4, 0], [4, 4], [0, 4]];
    // The code is asserted, not just the status: a 400 VALIDATION_FAILED (an unknown field) would pass a bare .expect(400) without testing the guard.
    const refusedPolygon = await t.http().post(`${api}/rooms/polygon`).set(bearer(u.accessToken)).send({ name: 'Z', ceilingHeight: 2.6, floorPolygon: poly, zones: [zone('zm_whatever')] }).expect(400);
    expect(refusedPolygon.body.code).toBe('ZONES_INVALID');
    const refusedCapture = await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send(body({ zones: [zone('zm_whatever')] })).expect(400);
    expect(refusedCapture.body.code).toBe('ZONES_INVALID');
    // A merge's own zone is allowed to be re-sent unchanged (an editor sends stored ids back), and other ids stay free.
    const g = await nested(u, { stair: false });
    await merged(u, g, 200);
    const stored = (await roomDoc(g.a.room.id)).zones!;
    expect(stored.map((z) => z.id)).toEqual([`zm_${g.b.spaceId}`]);
    await t.http().patch(`${api}/rooms/${g.a.room.id}`).set(bearer(u.accessToken)).send({ zones: [...stored, zone('mutfak', east)] }).expect(200);
    await t.http().patch(`${api}/rooms/${g.a.room.id}`).set(bearer(u.accessToken)).send({ zones: [...stored, zone(`zm_${g.x.spaceId}`, east)] }).expect(400);
    // The real replay still works.
    const again = (await merge(u, g.homeId, g.b.spaceId, { intoSpaceId: g.a.spaceId, baseUpdatedAt: '2020-01-01T00:00:00.000Z' }).expect(200)).body;
    expect(again.replay).toBe(true);
  });

  it('item 7a: objects that move into a CAPTURE room that had no scan status and no objects (a copy) queue its capture check; a zone-only merge does not', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    // The state of a design copy / a pre-M8 scan: source CAPTURE, no status, nothing scanned in it.
    await t.prisma.$executeRaw`UPDATE rooms SET capture_status = NULL WHERE id = ${f.a.room.id}`;
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: f.a.room.id } })).captureStatus).toBeNull();
    await merged(u, f, 200);
    expect((await roomDoc(f.a.room.id)).capturedObjects).toHaveLength(2);
    // Queued: no longer null. PENDING without a worker; with CI's worker running it may already be checked (the mirror saw VALIDATED).
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: f.a.room.id } })).captureStatus).not.toBeNull();
    // Nothing moves (B scanned empty): the zone alone is invisible to the capture fingerprint, so the status stays as it was.
    const g = await nested(u, { stair: false, bDoors: [], bObjects: [], bStructures: [] });
    await t.prisma.$executeRaw`UPDATE rooms SET capture_status = NULL WHERE id = ${g.a.room.id}`;
    await merged(u, g, 200);
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: g.a.room.id } })).captureStatus).toBeNull();
  });

  it('item 7b (pinned, not a gap): objects that move into a hand-drawn room get no capture status: the worker only reads source CAPTURE rows', async () => {
    const u = await user();
    const hand = (await t.http().post(`${api}/rooms/polygon`).set(bearer(u.accessToken)).send({ name: 'El çizimi', ceilingHeight: 2.6, floorPolygon: rect(6, 5) }).expect(201)).body as { id: string; homeId: string; spaceId: string };
    const b = await save(u, body({ homeId: hand.homeId, name: 'Stairs', kind: 'STAIR_HALL', floorPolygon: rect(2, 2), x: 0, z: 1, capturedObjects: [sofa] }));
    const res = (await merge(u, hand.homeId, b.spaceId, { intoSpaceId: hand.spaceId, baseUpdatedAt: (await home(u, hand.homeId)).updatedAt }).expect(200)).body;
    expect(res.merge.moved.objects).toBe(1);
    const row = await t.prisma.room.findUniqueOrThrow({ where: { id: hand.id } });
    expect(row.source).toBe('CONFIGURATOR_POLYGON');
    expect(row.captureStatus).toBeNull(); // PENDING would never clear: apps/worker/src/room-capture.ts reads and writes `source = 'CAPTURE'` rows only
  });

  it('a merge that made no zone has no marker: the retry is 404 and the client reloads', async () => {
    const u = await user();
    const f = await nested(u, { bFloor: rect(0.8, 0.8), bDoors: [], bStructures: [], bObjects: [], stair: false });
    const res = await merged(u, f, 200);
    expect(res.merge).toMatchObject({ zone: null, zoneSkipped: 'TOO_SMALL' });
    const retry = await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: res.home.updatedAt }).expect(404);
    expect(retry.body).toMatchObject({ code: 'NOT_FOUND', details: { spaceId: f.b.spaceId } });
  });

  it('two concurrent merges of the same pair: exactly one merges, the other is a 409 or the replay, and the database holds one zone', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    const base = (await home(u, f.homeId)).updatedAt;
    const send = () => merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base });
    const results = await Promise.all([send(), send()]);
    const fresh = results.filter((r) => r.status === 200 && !r.body.replay);
    expect(fresh).toHaveLength(1);
    // The loser met the lock after the commit: its base is stale (409) or, if it started later, the replay check answers (200).
    const loser = results.find((r) => r !== fresh[0])!;
    expect([`${loser.status} ${loser.body.code}`, `${loser.status} ${loser.body.replay}`]).toContainEqual(expect.stringMatching(/^(409 HOME_CHANGED|200 true)$/));
    const doc = await roomDoc(f.a.room.id);
    expect(doc.zones).toHaveLength(1);
    expect(doc.capturedObjects).toHaveLength(2);
    expect(await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } })).toBe(0);
    expect(await t.prisma.homeConnection.count({ where: { homeId: f.homeId, OR: [{ spaceAId: f.b.spaceId }, { spaceBId: f.b.spaceId }] } })).toBe(0);
  });
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const createDesign = (u: User, roomId: string) => t.http().post(`${api}/designs`).set(bearer(u.accessToken)).send({ roomId, name: 'Yeni' });

  it('A3 (ordered): a design create that waits on the merge’s lock is 404 afterwards and leaves no live design on the deleted room', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    // The test holds B's space row, then lets the merge queue first and the design create second: the same order the review's probe hit.
    let release!: () => void;
    let held!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const hasLock = new Promise<void>((resolve) => (held = resolve));
    const holder = t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM home_spaces WHERE id = ${f.b.spaceId} FOR UPDATE`;
      held();
      await gate;
    }, { timeout: 30_000 });
    await hasLock;
    const base = (await home(u, f.homeId)).updatedAt;
    const mergeP = merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).then((r) => r);
    await sleep(300);
    const createP = createDesign(u, f.b.room.id).then((r) => r);
    await sleep(300);
    release();
    await holder;
    const [m, c] = await Promise.all([mergeP, createP]);
    expect(m.status).toBe(200);
    expect(c.status).toBe(404);
    expect(c.body.code).toBe('NOT_FOUND');
    expect(await t.prisma.design.count({ where: { roomId: f.b.room.id, deletedAt: null } })).toBe(0);
    expect(await t.prisma.design.count({ where: { roomId: f.b.room.id } })).toBe(0);
  });

  it('A3 (same root, DELETE /rooms/:id): a design create that waits behind a room delete is 404 afterwards too', async () => {
    const u = await user();
    const f = await nested(u, { stair: false });
    let release!: () => void;
    let held!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const hasLock = new Promise<void>((resolve) => (held = resolve));
    const holder = t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM home_spaces WHERE id = ${f.b.spaceId} FOR UPDATE`;
      held();
      await gate;
    }, { timeout: 30_000 });
    await hasLock;
    const removeP = t.http().delete(`${api}/rooms/${f.b.room.id}`).set(bearer(u.accessToken)).then((r) => r);
    await sleep(300);
    const createP = createDesign(u, f.b.room.id).then((r) => r);
    await sleep(300);
    release();
    await holder;
    const [rm, c] = await Promise.all([removeP, createP]);
    expect(rm.status).toBe(204);
    expect(c.status).toBe(404);
    expect(await t.prisma.design.count({ where: { roomId: f.b.room.id, deletedAt: null } })).toBe(0);
  });

  it('A3 (free-running, 12 iterations): a design created while a merge runs never ends up live on the deleted room, and nothing answers 500', async () => {
    for (let i = 0; i < 12; i++) {
      const u = await user(); // a fresh account per iteration: one account's room quota is smaller than 12 fixtures
      const f = await nested(u, { stair: false });
      const base = (await home(u, f.homeId)).updatedAt;
      const mergeP = merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).then((r) => r);
      await sleep((i % 4) * 5);
      const createP = createDesign(u, f.b.room.id).then((r) => r);
      const [m, c] = await Promise.all([mergeP, createP]);
      expect([m.status, c.status], `iteration ${i}`).not.toContain(500);
      expect(m.status, `iteration ${i}: merge`).toBe(200);
      expect([201, 404], `iteration ${i}: create`).toContain(c.status);
      expect(await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } }), `iteration ${i}`).toBe(0);
      expect(await t.prisma.design.count({ where: { roomId: f.b.room.id, deletedAt: null } }), `iteration ${i}: live designs on the deleted room`).toBe(0);
    }
  });

  it('S2 concurrency: a merge racing PATCH /rooms/:A ends consistent (one wins, the other is 409 or runs after) and never 500', async () => {
    for (let i = 0; i < 6; i++) {
      const u = await user();
      const f = await nested(u, { stair: false });
      const base = (await home(u, f.homeId)).updatedAt;
      const mergeP = merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).then((r) => r);
      await sleep(i * 3);
      const patchP = t.http().patch(`${api}/rooms/${f.a.room.id}`).set(bearer(u.accessToken)).send({ ceilingHeight: 2.9 }).then((r) => r);
      const [m, p] = await Promise.all([mergeP, patchP]);
      const label = `iteration ${i}: merge ${m.status} ${m.body.code ?? ''}, patch ${p.status} ${p.body.code ?? ''}`;
      expect([m.status, p.status], label).not.toContain(500);
      expect([200, 409], label).toContain(m.status);
      expect([200, 409], label).toContain(p.status);
      const doc = await roomDoc(f.a.room.id);
      const bAlive = await t.prisma.room.count({ where: { id: f.b.room.id, deletedAt: null } });
      if (m.status === 200) {
        expect(bAlive, label).toBe(0);
        expect(doc.zones, label).toHaveLength(1);
        expect(doc.capturedObjects, label).toHaveLength(2);
      } else {
        expect(m.body.code, label).toMatch(/^(HOME_CHANGED|ROOM_CHANGED)$/);
        expect(bAlive, label).toBe(1);
        expect(doc.zones ?? [], label).toHaveLength(0);
      }
      if (p.status === 200) expect(doc.ceilingHeight, label).toBe(2.9);
      // The opening rows still describe the stored document exactly.
      expect((await t.prisma.roomOpening.findMany({ where: { roomId: f.a.room.id } })).map((r) => r.id).sort(), label).toEqual(doc.openings.map((o) => o.id).sort());
    }
  });
});
