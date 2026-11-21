import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compensateOriginShift, StairParamsSchema } from '@keyif/scene-schema';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/**
 * P3-5 5b S2 (docs/tasks/mobile/P3-5-resume-later.md Rev 2 D1-D8): the session pose of an unplaced capture room and
 * `PUT /homes/:id/capture-blocks/:sessionKey/placement`. A "resumed session" is a second scan of a home that already
 * has placed rooms; its rooms are posted `placed: false` and laid out with `sessionPose`, level and elevation.
 */
describe('homes capture blocks', () => {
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
  const door = (offset = 0.5) => ({ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset });
  const body = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [door()], capturedObjects: [],
    consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, ...extra,
  });
  type Saved = { homeId: string; levelId: string; spaceId: string; room: { id: string; document: { openings: { id: string }[] } } };
  const save = async (u: User, b: Record<string, unknown>): Promise<Saved> =>
    (await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send(b).expect(201)).body as Saved;
  const layout = (u: User, homeId: string, b: Record<string, unknown>) => t.http().put(`${api}/homes/${homeId}/capture-layout`).set(bearer(u.accessToken)).send(b);
  const home = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(bearer(u.accessToken)).expect(200)).body;
  const placeBlock = (u: User, homeId: string, sessionKey: string, b: Record<string, unknown>) =>
    t.http().put(`${api}/homes/${homeId}/capture-blocks/${sessionKey}/placement`).set(bearer(u.accessToken)).send(b);
  const row = (id: string) => t.prisma.homeSpace.findUniqueOrThrow({ where: { id } });
  type SpaceView = { id: string; placed: boolean; captureManaged: boolean; levelId: string; x: number; z: number; sessionPose: unknown; elevation: number };

  /**
   * The home of an earlier session (two placed rooms with a door between them, "Salon" and "Mutfak") plus a resumed session of
   * three unplaced rooms: a stair hall `hall` (ground), a `kitchen` (ground) and an `upper` room that was posted on the wrong
   * level (ground) and whose layout fit puts it on 2.8 m. Poses are in the session frame.
   */
  async function resumed(u: User) {
    const ka = randomUUID();
    const kb = randomUUID();
    const a = await save(u, body({ captureKey: ka, name: 'Salon', homeName: 'Evim' }));
    const b = await save(u, body({ captureKey: kb, name: 'Mutfak', homeId: a.homeId, x: 4, roomType: 'KITCHEN' }));
    const homeId = a.homeId;
    const oa = a.room.document.openings[0]!.id;
    const ob = b.room.document.openings[0]!.id;
    const old = (await layout(u, homeId, {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [{ captureKey: ka, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 }, { captureKey: kb, levelElevation: 0, x: 4, z: 0, rotationY: 0, elevation: 0 }],
      connections: [{ kind: 'DOOR', a: { captureKey: ka, openingId: oa }, b: { captureKey: kb, openingId: ob } }],
    }).expect(200)).body;
    const oldDoorId = old.connections[0].id as string;

    const session = randomUUID();
    const unplaced = { placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined };
    const kh = randomUUID();
    const kk = randomUUID();
    const ku = randomUUID();
    const hall = await save(u, body({ ...unplaced, captureKey: kh, homeId, name: 'Hol', kind: 'STAIR_HALL', roomType: null, floorPolygon: [[0, 0], [2.4, 0], [2.4, 4], [0, 4]] }));
    const kitchen = await save(u, body({ ...unplaced, captureKey: kk, homeId, name: 'Mutfak 2', roomType: 'KITCHEN' }));
    const upper = await save(u, body({ ...unplaced, captureKey: ku, homeId, name: 'Üst', kind: 'STAIR_HALL', roomType: null, floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]] }));
    const sp = (x: number, z: number, rotationY = 0) => ({ key: session, x, z, rotationY });
    const desired = {
      levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 2.8, name: '1. kat' }],
      spaces: [
        { captureKey: kh, placed: false, levelElevation: 0, elevation: 0, sessionPose: sp(0, 0) },
        { captureKey: kk, placed: false, levelElevation: 0, elevation: 0, sessionPose: sp(10, 0) },
        { captureKey: ku, placed: false, levelElevation: 2.8, elevation: 0, sessionPose: sp(-2, -2) },
      ],
      connections: [
        { kind: 'DOOR', a: { captureKey: kh, openingId: hall.room.document.openings[0]!.id }, b: { captureKey: kk, openingId: kitchen.room.document.openings[0]!.id } },
        { kind: 'STAIR', a: { captureKey: ku }, b: { captureKey: kh } },
      ],
    };
    return { homeId, session, a, b, hall, kitchen, upper, oldDoorId, desired, ids: [hall.spaceId, kitchen.spaceId, upper.spaceId] };
  }
  const poses = (ids: string[], dx = 20, dz = 5) => ids.map((id, i) => ({ id, x: dx + (i === 2 ? -2 : i * 10), z: dz + (i === 2 ? -2 : 0), rotationY: 0 }));

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('the layout PUT stores the session poses, corrects a level, stores the doors and the stair between the new rooms, and keeps the earlier session’s door', async () => {
    const u = await user();
    const r = await resumed(u);
    // Before the layout all three sit on the ground level at the origin (the phone posts before the layout fit lands).
    expect(await row(r.upper.spaceId)).toMatchObject({ placed: false, levelId: r.hall.levelId, sessionPose: null });
    const res = (await layout(u, r.homeId, r.desired).expect(200)).body;
    expect(res.skipped).toEqual([]);
    const byId = new Map<string, SpaceView>(res.spaces.map((s: SpaceView) => [s.id, s]));
    const upperLevel = res.levels.find((l: { elevation: number }) => l.elevation === 2.8);
    expect(upperLevel).toBeTruthy();
    expect(byId.get(r.upper.spaceId)).toMatchObject({ placed: false, levelId: upperLevel.id, x: 0, z: 0, captureManaged: true, sessionPose: { key: r.session, x: -2, z: -2, rotationY: 0 } });
    expect(byId.get(r.hall.spaceId)).toMatchObject({ placed: false, levelId: r.hall.levelId, x: 0, z: 0, sessionPose: { key: r.session, x: 0, z: 0, rotationY: 0 } });
    expect(byId.get(r.kitchen.spaceId)).toMatchObject({ placed: false, x: 0, z: 0, sessionPose: { key: r.session, x: 10, z: 0, rotationY: 0 } });
    // The earlier session's rooms carry no session pose; the home read says the same.
    expect(byId.get(r.a.spaceId)).toMatchObject({ placed: true, sessionPose: null });
    expect(byId.get(r.b.spaceId)).toMatchObject({ placed: true, sessionPose: null });
    expect((await home(u, r.homeId)).spaces.find((s: SpaceView) => s.id === r.upper.spaceId).sessionPose).toEqual({ key: r.session, x: -2, z: -2, rotationY: 0 });
    // Connections: the earlier door survives (same id), the new door and the (still unseeded) stair exist before any placement.
    const kinds = res.connections.map((c: { kind: string; source: string }) => `${c.kind}/${c.source}`).sort();
    expect(kinds).toEqual(['DOOR/CAPTURE', 'DOOR/CAPTURE', 'STAIR/CAPTURE']);
    expect(res.connections.some((c: { id: string }) => c.id === r.oldDoorId)).toBe(true);
    const stair = res.connections.find((c: { kind: string }) => c.kind === 'STAIR');
    expect(stair.params).toBeNull();
    // x, z and placed were never written: the DB rows still sit at the origin.
    for (const id of r.ids) expect(await row(id)).toMatchObject({ x: 0, z: 0, rotationY: 0, placed: false });
    // A repeat writes no new connection rows and keeps the poses.
    const again = (await layout(u, r.homeId, r.desired).expect(200)).body;
    expect(again.connections.map((c: { id: string }) => c.id).sort()).toEqual(res.connections.map((c: { id: string }) => c.id).sort());
    expect(again.levels).toHaveLength(2);
  });

  it('a later layout of another session names only its own rooms and keeps this block’s doors; a plain placed:false item changes nothing', async () => {
    const u = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    const before = (await home(u, r.homeId)).connections.map((c: { id: string }) => c.id).sort();
    // A third session's room (no connections) leaves every earlier link, the old one and the block's.
    const k9 = randomUUID();
    await save(u, body({ captureKey: k9, homeId: r.homeId, placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    const res = (await layout(u, r.homeId, { levels: [], spaces: [{ captureKey: k9, placed: false }], connections: [] }).expect(200)).body;
    expect(res.connections.map((c: { id: string }) => c.id).sort()).toEqual(before);
    // The block's rooms named with a bare placed:false item keep level, elevation and pose (nothing to write).
    const spaces = r.desired.spaces.map((s) => ({ captureKey: s.captureKey, placed: false }));
    await layout(u, r.homeId, { levels: [], spaces, connections: r.desired.connections }).expect(200);
    const kept = (await home(u, r.homeId)).spaces.filter((s: SpaceView) => r.ids.includes(s.id)) as SpaceView[];
    expect(kept).toHaveLength(3);
    for (const s of kept) expect(s.sessionPose).toMatchObject({ key: r.session });
    expect(kept.find((s) => s.id === r.upper.spaceId)!.levelId).not.toBe(r.hall.levelId);
  });

  it('places the block with the given poses in one step: clears the session poses, seeds the stair, bumps updatedAt; a later hand move keeps the pose cleared', async () => {
    const u = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    const base = (await home(u, r.homeId)).updatedAt as string;
    const given = poses(r.ids);
    const res = (await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: base, spaces: given }).expect(200)).body;
    expect(new Date(res.updatedAt).getTime()).toBeGreaterThan(new Date(base).getTime());
    for (const p of given) {
      expect(res.spaces.find((s: SpaceView) => s.id === p.id)).toMatchObject({ placed: true, captureManaged: false, x: p.x, z: p.z, sessionPose: null });
      expect(await row(p.id)).toMatchObject({ x: p.x, z: p.z, rotationY: 0, placed: true, captureManaged: false, sessionPose: null, scanPose: null });
    }
    // The upper room kept the level the layout gave it; the older rooms did not move.
    expect(res.spaces.find((s: SpaceView) => s.id === r.upper.spaceId).levelId).not.toBe(r.hall.levelId);
    expect(res.spaces.find((s: SpaceView) => s.id === r.a.spaceId)).toMatchObject({ placed: true, x: 0, z: 0, captureManaged: true });
    // The stair between two members is seeded by the placement (it could not be while a room was unplaced).
    const stair = res.connections.find((c: { kind: string }) => c.kind === 'STAIR');
    expect(stair.params).not.toBeNull();
    expect(StairParamsSchema.safeParse(stair.params).success).toBe(true);
    // Doors are untouched.
    expect(res.connections.filter((c: { kind: string }) => c.kind === 'DOOR')).toHaveLength(2);
    // A later hand move of one member keeps the pose cleared; a repeat of the layout does not unplace or re-pose anything.
    const moved = (await t.http().put(`${api}/homes/${r.homeId}/placements`).set(bearer(u.accessToken))
      .send({ baseUpdatedAt: res.updatedAt, spaces: [{ id: r.kitchen.spaceId, x: 31, z: 6, rotationY: 0.1 }] }).expect(200)).body;
    expect(moved.spaces.find((s: SpaceView) => s.id === r.kitchen.spaceId)).toMatchObject({ x: 31, placed: true, sessionPose: null });
    const relayout = (await layout(u, r.homeId, r.desired).expect(200)).body;
    for (const p of given) expect(relayout.spaces.find((s: SpaceView) => s.id === p.id)).toMatchObject({ placed: true, sessionPose: null });
    expect(relayout.spaces.find((s: SpaceView) => s.id === r.kitchen.spaceId)).toMatchObject({ x: 31 });
    expect(relayout.spaces.find((s: SpaceView) => s.id === r.hall.spaceId)).toMatchObject({ x: given[0]!.x, z: given[0]!.z });
  });

  it('a member placed by hand leaves the block: the full set is then refused, the remaining members place', async () => {
    const u = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    let h = await home(u, r.homeId);
    h = (await t.http().put(`${api}/homes/${r.homeId}/placements`).set(bearer(u.accessToken))
      .send({ baseUpdatedAt: h.updatedAt, spaces: [{ id: r.kitchen.spaceId, x: 14, z: 0, rotationY: 0 }] }).expect(200)).body;
    expect(h.spaces.find((s: SpaceView) => s.id === r.kitchen.spaceId)).toMatchObject({ placed: true, sessionPose: null });
    const refused = await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: h.updatedAt, spaces: poses(r.ids) }).expect(409);
    expect(refused.body).toMatchObject({ code: 'BLOCK_CHANGED', details: { missing: [], unexpected: [r.kitchen.spaceId] } });
    const rest = [r.hall.spaceId, r.upper.spaceId].map((id, i) => ({ id, x: 40 - (i === 1 ? 2 : 0), z: 3 - (i === 1 ? 2 : 0), rotationY: 0 }));
    await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: h.updatedAt, spaces: rest }).expect(200);
  });

  it('refuses a partial set, a foreign, placed or other-session space, a stale base and another user, writing nothing', async () => {
    const u = await user();
    const other = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    const base = (await home(u, r.homeId)).updatedAt as string;
    const snapshot = async () => ({
      updatedAt: (await t.prisma.home.findUniqueOrThrow({ where: { id: r.homeId } })).updatedAt.getTime(),
      rows: (await Promise.all(r.ids.map((id) => row(id)))).map((x) => [x.placed, x.x, x.z, JSON.stringify(x.sessionPose)]),
    });
    const before = await snapshot();
    const refuse = async (b: Record<string, unknown>, status: number, code: string, key = r.session) => {
      const res = await placeBlock(u, r.homeId, key, b).expect(status);
      expect(res.body.code).toBe(code);
      expect(await snapshot()).toEqual(before);
      return res.body;
    };
    const all = poses(r.ids);
    // partial
    expect(await refuse({ baseUpdatedAt: base, spaces: all.slice(0, 2) }, 409, 'BLOCK_CHANGED')).toMatchObject({ details: { missing: [r.upper.spaceId], unexpected: [] } });
    // a placed space of the earlier session
    expect(await refuse({ baseUpdatedAt: base, spaces: [...all, { id: r.a.spaceId, x: 0, z: 0, rotationY: 0 }] }, 409, 'BLOCK_CHANGED')).toMatchObject({ details: { unexpected: [r.a.spaceId] } });
    // another user's space
    const foreign = await save(other, body({ placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    expect(await refuse({ baseUpdatedAt: base, spaces: [...all, { id: foreign.spaceId, x: 0, z: 0, rotationY: 0 }] }, 409, 'BLOCK_CHANGED')).toMatchObject({ details: { unexpected: [foreign.spaceId] } });
    // another session's block (it has its own key)
    const k9 = randomUUID();
    const s9 = await save(u, body({ captureKey: k9, homeId: r.homeId, placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    await layout(u, r.homeId, { levels: [], spaces: [{ captureKey: k9, placed: false, sessionPose: { key: randomUUID(), x: 1, z: 1, rotationY: 0 } }], connections: [] }).expect(200);
    const base2 = (await home(u, r.homeId)).updatedAt as string;
    const before2 = await snapshot();
    const res = await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: base2, spaces: [...all, { id: s9.spaceId, x: 0, z: 0, rotationY: 0 }] }).expect(409);
    expect(res.body).toMatchObject({ code: 'BLOCK_CHANGED', details: { unexpected: [s9.spaceId] } });
    expect(await snapshot()).toEqual(before2);
    // an unknown session key has no member
    const none = await placeBlock(u, r.homeId, randomUUID(), { baseUpdatedAt: base2, spaces: all }).expect(409);
    expect(none.body.code).toBe('BLOCK_CHANGED');
    // a stale base
    const stale = await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: base, spaces: all }).expect(409);
    expect(stale.body.code).toBe('HOME_CHANGED');
    expect(await snapshot()).toEqual(before2);
    // another user's home is not found; so is an unknown home
    expect((await placeBlock(other, r.homeId, r.session, { baseUpdatedAt: base2, spaces: all }).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    expect((await placeBlock(u, randomUUID(), r.session, { baseUpdatedAt: base2, spaces: all }).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    // malformed requests
    await placeBlock(u, r.homeId, 'not-a-uuid', { baseUpdatedAt: base2, spaces: all }).expect(400);
    expect((await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: base2, spaces: [...all, all[0]] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: base2, spaces: [] }).expect(400);
    await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: 'x', spaces: all }).expect(400);
    await t.http().put(`${api}/homes/${r.homeId}/capture-blocks/${r.session}/placement`).send({ baseUpdatedAt: base2, spaces: all }).expect(401);
    expect(await snapshot()).toEqual(before2);
  });

  it('poses outside the valid range of the home frame are 400 and nothing is placed', async () => {
    const u = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    const base = (await home(u, r.homeId)).updatedAt as string;
    // Beyond HOME_MAX_OFFSET: the DTO refuses them before any write.
    const res = await placeBlock(u, r.homeId, r.session, { baseUpdatedAt: base, spaces: poses(r.ids, 1e9) }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    for (const id of r.ids) expect(await row(id)).toMatchObject({ placed: false });
  });

  it('a room edit that re-anchors the polygon shifts the session pose with its own rotation, keeping its key', async () => {
    const u = await user();
    const r = await resumed(u);
    const rot = 0.4;
    const d = { ...r.desired, spaces: r.desired.spaces.map((s, i) => (i === 1 ? { ...s, sessionPose: { ...s.sessionPose, rotationY: rot } } : s)) };
    await layout(u, r.homeId, d).expect(200);
    const kitchenView = (await home(u, r.homeId)).spaces.find((s: SpaceView) => s.id === r.kitchen.spaceId);
    expect(kitchenView.sessionPose).toMatchObject({ key: r.session, rotationY: rot });
    // The polygon's minimum corner moves from (0, 0) to (-1, 0): the origin shift is (-1, 0).
    await t.http().patch(`${api}/rooms/${r.kitchen.room.id}`).set(bearer(u.accessToken)).send({ floorPolygon: [[-1, 0], [4, 0], [4, 3], [-1, 3]] }).expect(200);
    const after = (await home(u, r.homeId)).spaces.find((s: SpaceView) => s.id === r.kitchen.spaceId);
    const want = compensateOriginShift({ x: 10, z: 0, rotationY: rot }, [0, 0], [-1, 0]);
    expect(after.sessionPose).toEqual({ key: r.session, x: expect.closeTo(want.x, 9), z: expect.closeTo(want.z, 9), rotationY: rot });
    // (As documented on `placed`, the unplaced origin itself drifts with the shift; the pose is what a block uses.)
    expect(after).toMatchObject({ placed: false, x: expect.closeTo(-1, 9) });
    // The hall was not edited: its pose is untouched.
    expect((await home(u, r.homeId)).spaces.find((s: SpaceView) => s.id === r.hall.spaceId).sessionPose).toEqual({ key: r.session, x: 0, z: 0, rotationY: 0 });
  });

  it('PATCH of a space with a pose places it and clears its session pose; a PATCH of the level alone keeps it', async () => {
    const u = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    const h = await home(u, r.homeId);
    await t.http().patch(`${api}/homes/${r.homeId}/spaces/${r.kitchen.spaceId}`).set(bearer(u.accessToken)).send({ elevation: 0.05, baseUpdatedAt: h.updatedAt }).expect(200);
    expect(await row(r.kitchen.spaceId)).toMatchObject({ placed: false, sessionPose: { key: r.session, x: 10, z: 0, rotationY: 0 } });
    await t.http().patch(`${api}/homes/${r.homeId}/spaces/${r.kitchen.spaceId}`).set(bearer(u.accessToken)).send({ x: 12 }).expect(200);
    expect(await row(r.kitchen.spaceId)).toMatchObject({ placed: true, x: 12, sessionPose: null });
  });

  it('placing the layout (placed:true) of a row with a session pose clears the pose', async () => {
    const u = await user();
    const r = await resumed(u);
    await layout(u, r.homeId, r.desired).expect(200);
    const placed = { ...r.desired, spaces: r.desired.spaces.map((s, i) => (i === 1 ? { captureKey: s.captureKey, levelElevation: 0, x: 15, z: 0, rotationY: 0, elevation: 0 } : s)) };
    const res = (await layout(u, r.homeId, placed).expect(200)).body;
    expect(res.spaces.find((s: SpaceView) => s.id === r.kitchen.spaceId)).toMatchObject({ placed: true, x: 15, sessionPose: null });
    expect(res.spaces.find((s: SpaceView) => s.id === r.hall.spaceId)).toMatchObject({ placed: false, sessionPose: { key: r.session } });
  });
});
