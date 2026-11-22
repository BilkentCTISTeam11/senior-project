import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type Vec2 } from '@keyif/scene-schema';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-4d S4: POST /homes/:id/spaces/:spaceId/merge on a PARTIAL pair = UNION (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §3.5, §5). */
describe('homes merge, UNION (partly overlapping rooms)', () => {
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
  const door = (wallIndex: number, offset: number) => ({ type: 'DOOR', wallIndex, width: 0.8, height: 2.0, offset });
  const body = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(), name: 'Oda', ceilingHeight: 2.6, floorPolygon: rect(4, 3), openings: [], capturedObjects: [],
    consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, ...extra,
  });
  type Saved = { homeId: string; spaceId: string; room: { id: string; document: { openings: { id: string }[]; walls?: { id: string }[] } } };
  async function save(u: User, b: Record<string, unknown>): Promise<Saved> {
    return (await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send(b).expect(201)).body;
  }
  const home = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(bearer(u.accessToken)).expect(200)).body;
  const merge = (u: User, homeId: string, spaceId: string, b: Record<string, unknown>) =>
    t.http().post(`${api}/homes/${homeId}/spaces/${spaceId}/merge`).set(bearer(u.accessToken)).send(b);
  const roomDoc = async (roomId: string) => RoomDocumentSchema.parse((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document);
  const sofa = { category: 'storage.sofa', width: 0.8, depth: 0.8, height: 0.8, position: { x: 0.5, y: 0, z: 0.5 }, rotationY: 0, visible: true, userCorrected: false };
  const near = (p: readonly number[], q: readonly number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!) < 1e-6;
  const edgeOf = (ring: readonly Vec2[], a: Vec2, b: Vec2) => ring.findIndex((p, i) => near(p, a) && near(ring[(i + 1) % ring.length]!, b));

  /**
   * A: 6 x 5 at the home origin with doors on the bottom wall (1.5), the right wall (1.0 and 3.5) and the left wall (1.0), coloured floor and
   * walls 0, 1 and 3. B: 4 x 3 at (bx, bz) with a sofa and three doors (east wall, top wall outside A, top wall inside A).
   * At (4, 3) they overlap by 2 x 2 (share 1/3: PARTIAL).
   */
  async function pair(u: User, o: { bx?: number; bz?: number; bw?: number; bd?: number; aFloor?: Vec2[]; bDoors?: unknown[]; aOpenings?: unknown[] } = {}) {
    const a = await save(u, body({
      name: 'Salon', floorPolygon: o.aFloor ?? rect(6, 5), homeName: 'Evim',
      openings: o.aOpenings ?? [door(0, 1.5), door(1, 1.0), door(1, 3.5), door(3, 1.0)],
      surfaceColors: { floor: '#aabbcc', walls: [{ wallIndex: 0, colorHex: '#000001' }, { wallIndex: 1, colorHex: '#000002' }, { wallIndex: 3, colorHex: '#000003' }] },
    }));
    const b = await save(u, body({
      homeId: a.homeId, name: 'Ek oda', floorPolygon: rect(o.bw ?? 4, o.bd ?? 3), x: o.bx ?? 4, z: o.bz ?? 3,
      openings: o.bDoors ?? [door(1, 1.0), door(0, 2.5), door(0, 0.2)], capturedObjects: [sofa],
    }));
    return { a, b, homeId: a.homeId };
  }
  const merged = async (u: User, f: Awaited<ReturnType<typeof pair>>, status: number, extra: Record<string, unknown> = {}) =>
    (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: (await home(u, f.homeId)).updatedAt, ...extra }).expect(status)).body;
  const counts = async (f: { homeId: string; a: Saved; b: Saved }) => ({
    rooms: await t.prisma.room.count({ where: { id: { in: [f.a.room.id, f.b.room.id] }, deletedAt: null } }),
    openings: await t.prisma.roomOpening.count({ where: { roomId: { in: [f.a.room.id, f.b.room.id] } } }),
    home: (await t.prisma.home.findUniqueOrThrow({ where: { id: f.homeId } })).updatedAt.getTime(),
    a: JSON.stringify((await t.prisma.room.findUniqueOrThrow({ where: { id: f.a.room.id } })).document),
  });

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('dry run reports the UNION (mode, new area, edges changed, openings re-attached or dropped, colours lost), writes nothing; the real merge matches it', async () => {
    const u = await user();
    const f = await pair(u);
    const before = await counts(f);
    const dry = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true }).expect(200)).body;
    expect(dry.home).toBeUndefined();
    expect(dry.merge).toMatchObject({
      mode: 'UNION', newArea: 38, edgesChanged: 2, openingsReattached: 1, openingsDropped: 1, coloursLost: 1, clippedArea: 0,
      zone: { id: `zm_${f.b.spaceId}`, name: 'Ek oda', area: 12 }, moved: { objects: 1, openings: 2 }, dropped: { openings: 1 },
    });
    expect(await counts(f)).toEqual(before);

    const real = await merged(u, f, 200);
    expect(real.merge).toEqual(dry.merge);
    expect(real.replay).toBeUndefined();
    expect(real.home.spaces.map((s: { id: string }) => s.id)).not.toContain(f.b.spaceId);

    // A's stored document: the union ring, ids of the two untouched edges, colours re-keyed, doors followed, B's things in.
    const doc = await roomDoc(f.a.room.id);
    const ring = doc.floorPolygon;
    expect(ring).toHaveLength(8);
    const aWalls = f.a.room.document.walls!;
    const bottom = edgeOf(ring, [0, 0], [6, 0]);
    const left = edgeOf(ring, [0, 5], [0, 0]);
    expect(bottom).toBeGreaterThanOrEqual(0);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(doc.walls).toHaveLength(8);
    expect(doc.walls![bottom]!.id).toBe(aWalls[0]!.id);
    expect(doc.walls![left]!.id).toBe(aWalls[3]!.id);
    expect(doc.walls!.filter((w) => [aWalls[1]!.id, aWalls[2]!.id].includes(w.id))).toEqual([]);
    expect(new Set(doc.walls!.map((w) => w.id)).size).toBe(8);
    expect(doc.surfaceColors!.floor).toBe('#aabbcc');
    expect([...doc.surfaceColors!.walls!].sort((x, y) => x.wallIndex - y.wallIndex)).toEqual(
      [{ wallIndex: bottom, colorHex: '#000001' }, { wallIndex: left, colorHex: '#000003' }].sort((x, y) => x.wallIndex - y.wallIndex),
    );
    // 4 own doors: bottom and left follow their wall, the right wall's first door goes to (6,0)-(6,3), the second is swallowed; + 2 of B's (5 in all)
    expect(doc.openings).toHaveLength(2 + 1 + 2);
    const rightEdge = edgeOf(ring, [6, 0], [6, 3]);
    expect(doc.openings.filter((o) => o.wallIndex === rightEdge).map((o) => o.offset)).toEqual([1.0]);
    expect(doc.openings.some((o) => o.wallIndex === edgeOf(ring, [8, 3], [8, 6]))).toBe(true);
    expect(doc.openings.some((o) => o.wallIndex === edgeOf(ring, [6, 3], [8, 3]))).toBe(true);
    expect(doc.zones).toHaveLength(1);
    expect(doc.zones![0]).toMatchObject({ id: `zm_${f.b.spaceId}`, name: 'Ek oda', source: 'USER' });
    expect(doc.capturedObjects).toHaveLength(1);
    expect(doc.capturedObjects[0]!.position.x).toBeCloseTo(4.5, 6);
    expect(doc.capturedObjects[0]!.position.z).toBeCloseTo(3.5, 6);
    // room_openings rows follow the stored document; B's stay as a tombstone
    expect((await t.prisma.roomOpening.findMany({ where: { roomId: f.a.room.id } })).map((r) => r.id).sort()).toEqual(doc.openings.map((o) => o.id).sort());
    expect((await t.prisma.room.findUniqueOrThrow({ where: { id: f.b.room.id } })).deletedAt).not.toBeNull();
    // the home read shows the union floor
    const aRead = real.home.spaces.find((s: { id: string }) => s.id === f.a.spaceId);
    expect(aRead.room.floorPolygon).toHaveLength(8);
    expect(aRead.room.zones).toHaveLength(1);
  });

  it('replay: a retry after a lost response answers 200 replay: true and writes nothing', async () => {
    const u = await user();
    const f = await pair(u);
    const base = (await home(u, f.homeId)).updatedAt;
    await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).expect(200);
    const after = await counts(f);
    const again = (await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, baseUpdatedAt: base }).expect(200)).body;
    expect(again.replay).toBe(true);
    expect(await counts(f)).toEqual(after);
    // a stale base on a fresh pair is still HOME_CHANGED
    const g = await pair(u);
    const stale = new Date(Date.parse((await home(u, g.homeId)).updatedAt) - 5000).toISOString();
    expect((await merge(u, g.homeId, g.b.spaceId, { intoSpaceId: g.a.spaceId, baseUpdatedAt: stale }).expect(409)).body.code).toBe('HOME_CHANGED');
  });

  it('a union that reaches negative coordinates re-anchors A (B4): the room stays where it was in the home, its space moves, the contents follow', async () => {
    const u = await user();
    // B 4 x 4 at (-2, -1): overlaps A by 2 x 3 of its 16 m2 (share 0.375)
    const f = await pair(u, { bx: -2, bz: -1, bw: 4, bd: 4, bDoors: [] });
    const spaceBefore = await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: f.a.spaceId } });
    expect([spaceBefore.x, spaceBefore.z]).toEqual([0, 0]);
    const res = await merged(u, f, 200);
    expect(res.merge).toMatchObject({ mode: 'UNION', newArea: 40 });
    const doc = await roomDoc(f.a.room.id);
    // stored frame again starts at (0,0)
    expect(Math.min(...doc.floorPolygon.map((p) => p[0]))).toBe(0);
    expect(Math.min(...doc.floorPolygon.map((p) => p[1]))).toBe(0);
    expect(doc.zones![0]!.polygon.some((p) => near(p, [0, 0]))).toBe(true);
    const spaceAfter = await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: f.a.spaceId } });
    expect(spaceAfter.x).toBeCloseTo(-2, 6);
    expect(spaceAfter.z).toBeCloseTo(-1, 6);
    // the sofa was at B-local (0.5, 0.5) = home (-1.5, -0.5): stored (0.5, 0.5) in the new frame with the space at (-2, -1)
    expect(doc.capturedObjects[0]!.position.x).toBeCloseTo(0.5, 6);
    expect(doc.capturedObjects[0]!.position.z).toBeCloseTo(0.5, 6);
    // A's old bottom-right edge (6,0)-(6,5) in A's old frame is (8,1)-(8,6) now; its door survives on it
    expect(doc.openings.length).toBeGreaterThan(0);
    for (const o of doc.openings) expect(o.wallIndex).toBeLessThan(doc.floorPolygon.length);
  });

  it('refusals: a hole is 422 MERGE_NOT_ONE_PIECE, an apart pair is MERGE_NOT_NESTED, A with an item design is 409 ROOM_HAS_DESIGN; nothing changes', async () => {
    const u = await user();
    // A is a C (mouth open to the left); B is a bar closing the mouth: the union has a hole
    const C: Vec2[] = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 6], [6, 6], [6, 2], [0, 2]];
    const holed = await pair(u, { aFloor: C, aOpenings: [], bx: -1, bz: 0.5, bw: 4, bd: 7, bDoors: [] });
    const before = await counts(holed);
    expect((await merge(u, holed.homeId, holed.b.spaceId, { intoSpaceId: holed.a.spaceId, dryRun: true }).expect(422)).body).toMatchObject({ code: 'MERGE_NOT_ONE_PIECE', details: { holes: 1 } });
    expect(await merged(u, holed, 422)).toMatchObject({ code: 'MERGE_NOT_ONE_PIECE' });
    expect(await counts(holed)).toEqual(before);
    expect(await t.prisma.room.count({ where: { id: holed.b.room.id, deletedAt: null } })).toBe(1);

    const apart = await pair(u, { bx: 20, bz: 20 });
    expect(await merged(u, apart, 422)).toMatchObject({ code: 'MERGE_NOT_NESTED', details: { kind: 'APART' } });

    const designed = await pair(u);
    await t.prisma.design.create({
      data: { userId: u.id, roomId: designed.a.room.id, name: 'D', itemCount: 1, scene: { ...emptyScene(designed.a.room.id), items: [{ id: 'i1', productId: 'p1', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' }] } as unknown as Prisma.InputJsonValue },
    });
    const b2 = await counts(designed);
    expect(await merged(u, designed, 409)).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: designed.a.room.id, name: 'Salon' } });
    expect(await counts(designed)).toEqual(b2);
  });

  it('review 1+2: A\'s split raised area, ceiling area and split zone keep their outline in a UNION (no growth into B, no "Zones overlap")', async () => {
    const u = await user();
    const f = await pair(u);
    const split = { a: [0, 2.5], b: [6, 2.5], side: 1 };
    await t.http().patch(`${api}/rooms/${f.a.room.id}`).set(bearer(u.accessToken)).send({
      raisedAreas: [{ id: 'ra1', x: 0, z: 2.5, width: 6, depth: 2.5, elevation: 0.15, split }],
      ceilingAreas: [{ id: 'ca1', x: 0, z: 2.5, width: 6, depth: 2.5, elevation: 0.2, split }],
      zones: [{ id: 'zback', name: 'Arka', roomType: null, source: 'GEOMETRY', polygon: [[0, 2.5], [6, 2.5], [6, 5], [0, 5]], split }],
    }).expect(200);
    const before = await roomDoc(f.a.room.id);
    const pts = (ring: readonly (readonly number[])[] | undefined) => (ring ?? []).map((p) => `${p[0]},${p[1]}`).sort();
    const low = pts([[0, 2.5], [6, 2.5], [6, 5], [0, 5]]);
    expect(pts(before.raisedAreas[0]!.polygon)).toEqual(low);
    await merge(u, f.homeId, f.b.spaceId, { intoSpaceId: f.a.spaceId, dryRun: true }).expect(200);
    await merged(u, f, 200);
    const doc = await roomDoc(f.a.room.id);
    for (const area of [doc.raisedAreas[0]!, doc.ceilingAreas[0]!]) {
      expect(area.split).toBeUndefined();
      expect(pts(area.polygon)).toEqual(low);
      expect([area.x, area.z, area.width, area.depth]).toEqual([0, 2.5, 6, 2.5]);
    }
    const zback = doc.zones!.find((z) => z.id === 'zback')!;
    expect(zback.split).toBeUndefined();
    expect(pts(zback.polygon)).toEqual(low);
    expect(doc.zones!.some((z) => z.id === `zm_${f.b.spaceId}`)).toBe(true);
  });

  it('review 5: after a UNION the room_openings rows equal the stored openings (id, wallIndex, offset); a dropped door has no row', async () => {
    const u = await user();
    const f = await pair(u);
    await merged(u, f, 200);
    const doc = await roomDoc(f.a.room.id);
    const rows = await t.prisma.roomOpening.findMany({ where: { roomId: f.a.room.id } });
    const key = (o: { id: string; wallIndex: number; offset: number }) => `${o.id}:${o.wallIndex}:${o.offset}`;
    expect(rows.map(key).sort()).toEqual(doc.openings.map(key).sort());
    // a stale row would have kept the old wall index of the re-attached right-wall door (1)
    expect(rows.filter((r) => r.wallIndex === 1 && r.offset === 1.0)).toHaveLength(doc.openings.filter((o) => o.wallIndex === 1 && o.offset === 1.0).length);
  });

  it('review 5: a union that moves or drops A\'s openings but adds none still rewrites the rows', async () => {
    const u = await user();
    // B only meets the right wall high up: A's doors at the bottom and left stay, the door at 3.5 on the right wall is swallowed; B has no doors
    const f = await pair(u, { bDoors: [] });
    await merged(u, f, 200);
    const doc = await roomDoc(f.a.room.id);
    const rows = await t.prisma.roomOpening.findMany({ where: { roomId: f.a.room.id } });
    expect(rows.map((r) => `${r.id}:${r.wallIndex}:${r.offset}`).sort()).toEqual(doc.openings.map((o) => `${o.id}:${o.wallIndex}:${o.offset}`).sort());
    expect(doc.openings).toHaveLength(3);
  });

  it('review 6: a design of A holding a design zone (WALL_ZONE) blocks the UNION with ROOM_HAS_DESIGN', async () => {
    const u = await user();
    const f = await pair(u);
    const wallId = f.a.room.document.walls![0]!.id;
    await t.prisma.design.create({
      data: { userId: u.id, roomId: f.a.room.id, name: 'D', itemCount: 0, scene: { ...emptyScene(f.a.room.id), designZones: [{ id: 'dz1', kind: 'WALL_ZONE', wallId, from: 0, to: 1, finish: { key: 'wall/paint-blue' } }] } as unknown as Prisma.InputJsonValue },
    });
    const b = await counts(f);
    expect(await merged(u, f, 409)).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: f.a.room.id, name: 'Salon' } });
    expect(await counts(f)).toEqual(b);
  });

  it('a garden is never merged, partial or not', async () => {
    const u = await user();
    const f = await pair(u);
    await t.prisma.homeSpace.update({ where: { id: f.b.spaceId }, data: { roomType: 'GARDEN' } });
    expect(await merged(u, f, 422)).toMatchObject({ code: 'MERGE_KIND_MISMATCH' });
  });
});
