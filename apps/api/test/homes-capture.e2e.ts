import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compensateOriginShift, spaceToHome, StairParamsSchema, type Vec2 } from '@keyif/scene-schema';
import { bearer, createTestApp, registerUser, type TestApp, assignPlan } from './helpers/app';

/** P3-2a multi-room capture API (docs/tasks/mobile/P3-2-multi-room-capture.md §5, §8.2). */
const stairParamsOk = (p: unknown) => StairParamsSchema.safeParse(p).success;

describe('homes capture', () => {
  let t: TestApp;
  const users: string[] = [];
  const plans: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(planCode: string | null = 'user_plus_monthly'): Promise<User> {
    const u = await registerUser(t);
    if (planCode) await assignPlan(t, u.accessToken, planCode);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const door = (offset = 0.5, wallIndex = 0) => ({ type: 'DOOR', wallIndex, width: 0.9, height: 2.1, offset });
  const body = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(),
    name: 'Salon',
    ceilingHeight: 2.6,
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    openings: [door()],
    capturedObjects: [],
    consent: true,
    consentVersion: 3,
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
  type Saved = {
    homeId: string; levelId: string; spaceId: string; home: { updatedAt: string };
    room: { id: string; homeId: string; spaceId: string; document: { openings: { id: string }[]; floorPolygon: Vec2[] } };
  };
  const post = (u: User, b: Record<string, unknown>) => t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send(b);
  async function save(u: User, b: Record<string, unknown>): Promise<Saved> {
    return (await post(u, b).expect(201)).body as Saved;
  }
  const layout = (u: User, homeId: string, b: Record<string, unknown>) =>
    t.http().put(`${api}/homes/${homeId}/capture-layout`).set(bearer(u.accessToken)).send(b);
  const home = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(bearer(u.accessToken)).expect(200)).body;
  const place = (captureKey: string, extra: Record<string, unknown> = {}) => ({ captureKey, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0, ...extra });
  const doorLink = (a: { key: string; opening: string }, b: { key: string; opening: string }, kind = 'DOOR') =>
    ({ kind, a: { captureKey: a.key, openingId: a.opening }, b: { captureKey: b.key, openingId: b.opening } });

  /** A two-room capture home: rooms A and B with one door each, both on the ground level. */
  async function twoRooms(u: User) {
    const ka = randomUUID();
    const kb = randomUUID();
    const a = await save(u, body({ captureKey: ka, name: 'Salon', homeName: 'Evim' }));
    const b = await save(u, body({ captureKey: kb, name: 'Mutfak', homeId: a.homeId, x: 4, roomType: 'KITCHEN' }));
    return {
      homeId: a.homeId, a, b, ka, kb,
      oa: { key: ka, opening: a.room.document.openings[0]!.id },
      ob: { key: kb, opening: b.room.document.openings[0]!.id },
    };
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.prisma.planDefinition.deleteMany({ where: { id: { in: plans } } });
      await t.close();
    }
  });

  // ───────────────────────── creation ─────────────────────────

  it('creates home + level + space + room for the first room (no design), adds rooms and levels, reuses levels within ±0.5 m', async () => {
    const u = await user();
    const k1 = randomUUID();
    const first = await save(u, body({ captureKey: k1, homeName: 'Evim' }));
    expect(first.room).toMatchObject({ homeId: first.homeId, spaceId: first.spaceId, source: 'CAPTURE', captureStatus: 'PENDING' });
    expect(first.home.updatedAt).toEqual(expect.any(String));
    expect(await t.prisma.design.count({ where: { userId: u.id } })).toBe(0);
    const space = await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: first.spaceId }, include: { level: true, home: true } });
    expect(space).toMatchObject({ captureKey: k1, captureManaged: true, kind: 'ROOM', roomType: 'LIVING', roomId: first.room.id });
    expect(space.level).toMatchObject({ name: 'Zemin kat', elevation: 0, sortOrder: 0, captureManaged: true });
    expect(space.home).toMatchObject({ name: 'Evim', userId: u.id });

    const upstairs = await save(u, body({ homeId: first.homeId, levelElevation: 2.9, levelName: '1. kat', name: 'Yatak odası', roomType: 'BEDROOM' }));
    expect(upstairs.homeId).toBe(first.homeId);
    expect(upstairs.levelId).not.toBe(first.levelId);
    // Within ±0.5 m: the ground level is reused, its name kept; homeName is ignored with homeId.
    const reused = await save(u, body({ homeId: first.homeId, levelElevation: 0.3, levelName: 'Başka', homeName: 'Yok sayılır', kind: 'CORRIDOR', roomType: 'HALLWAY' }));
    expect(reused.levelId).toBe(first.levelId);
    // A basement scanned later is ranked below, without renaming or moving anything.
    const basement = await save(u, body({ homeId: first.homeId, levelElevation: -2.7, levelName: 'Bodrum kat', kind: 'OTHER', roomType: null }));
    const h = await home(u, first.homeId);
    expect(h.customName).toBe('Evim');
    expect(h.levels.map((l: { id: string; name: string; sortOrder: number; elevation: number }) => [l.id, l.name, l.sortOrder, l.elevation])).toEqual([
      [basement.levelId, 'Bodrum kat', 0, -2.7],
      [first.levelId, 'Zemin kat', 1, 0],
      [upstairs.levelId, '1. kat', 2, 2.9],
    ]);
    expect(h.spaces).toHaveLength(4);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(1);
  });

  it('compensates the origin shift: the home-frame corners are where the client placed the submitted polygon', async () => {
    const u = await user();
    const submitted: Vec2[] = [[10, 20], [14, 20], [14, 23], [10, 23]];
    const client = { x: 1.5, z: -2, rotationY: 0.6, elevation: 0.2 };
    const key = randomUUID();
    const saved = await save(u, body({ captureKey: key, floorPolygon: submitted, ...client }));
    expect(saved.room.document.floorPolygon[0]).toEqual([0, 0]);
    const h = await home(u, saved.homeId);
    const s = h.spaces[0];
    expect(s.elevation).toBe(0.2);
    const stored: Vec2[] = s.room.floorPolygon;
    for (const corner of submitted) {
      const want = spaceToHome(client, 0, corner);
      const got = stored.map((p) => spaceToHome(s, 0, p));
      expect(got.some((g) => Math.abs(g.x - want.x) < 1e-6 && Math.abs(g.z - want.z) < 1e-6)).toBe(true);
    }
    // The same placement through the layout (anchored the same way) writes nothing new.
    const again = (await layout(u, saved.homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(key, client)], connections: [] }).expect(200)).body;
    expect(again.spaces[0]).toMatchObject({ x: s.x, z: s.z, rotationY: s.rotationY, elevation: 0.2 });
    // A room edit re-anchors the polygon (B4 moves the space); the anchor follows, so a late layout with the
    // originally submitted frame still lands the room on the same home-frame corners.
    await t.http().patch(`${api}/rooms/${saved.room.id}`).set(bearer(u.accessToken))
      .send({ floorPolygon: [[-1, 0], [4, 0], [4, 3], [-1, 3]] }).expect(200);
    const edited = (await home(u, saved.homeId)).spaces[0];
    const late = (await layout(u, saved.homeId, { levels: [], spaces: [place(key, client)], connections: [] }).expect(200)).body.spaces[0];
    expect(late.x).toBeCloseTo(edited.x, 9);
    expect(late.z).toBeCloseTo(edited.z, 9);
    const corner = spaceToHome(late, 0, [1, 0]); // the old origin is at (1, 0) in the edited frame
    expect(corner.x).toBeCloseTo(spaceToHome(client, 0, submitted[0]!).x, 6);
    expect(corner.z).toBeCloseTo(spaceToHome(client, 0, submitted[0]!).z, 6);
  });

  it('stores placed:false at the home origin on the level of levelElevation', async () => {
    const u = await user();
    const first = await save(u, body());
    const unplaced = await save(u, body({ homeId: first.homeId, placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined, floorPolygon: [[3, 3], [6, 3], [6, 6], [3, 6]] }));
    const s = await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: unplaced.spaceId } });
    expect(s).toMatchObject({ levelId: first.levelId, x: 0, z: 0, rotationY: 0, elevation: 0, captureAnchorX: 3, captureAnchorZ: 3 });
    // Placement fields are required otherwise.
    expect((await post(u, body({ homeId: first.homeId, x: undefined })).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await post(u, body({ captureKey: 'not-a-uuid' })).expect(400)).body.code).toBe('VALIDATION_FAILED');
  });

  it('P3-3 placed flag: GET /homes/:id reads placed:false until a layout PUT or a space PATCH places the space', async () => {
    const u = await user();
    const k1 = randomUUID();
    const k2 = randomUUID();
    const first = await save(u, body({ captureKey: k1 }));
    const unplaced = await save(u, body({ captureKey: k2, homeId: first.homeId, placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    const flags = async () => Object.fromEntries((await home(u, first.homeId)).spaces.map((s: { id: string; placed: boolean }) => [s.id, s.placed]));
    expect(await flags()).toEqual({ [first.spaceId]: true, [unplaced.spaceId]: false });
    // A layout that keeps it unplaced changes nothing; one that places it at the very origin still flips the flag.
    await layout(u, first.homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(k1), { captureKey: k2, placed: false }], connections: [] }).expect(200);
    expect((await flags())[unplaced.spaceId]).toBe(false);
    await layout(u, first.homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(k1), place(k2)], connections: [] }).expect(200);
    expect((await flags())[unplaced.spaceId]).toBe(true);
    // A space PATCH of x/z places a space as well.
    const k3 = randomUUID();
    const third = await save(u, body({ captureKey: k3, homeId: first.homeId, placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    expect((await flags())[third.spaceId]).toBe(false);
    await t.http().patch(`${api}/homes/${first.homeId}/spaces/${third.spaceId}`).set(bearer(u.accessToken)).send({ x: 5, z: 2 }).expect(200);
    expect((await flags())[third.spaceId]).toBe(true);
  });

  // ───────────────────────── idempotency ─────────────────────────

  it('a replay returns the original ids and writes no room, consent row or quota use; also without homeId after later rooms', async () => {
    const u = await user();
    const k1 = randomUUID();
    const b1 = body({ captureKey: k1 });
    const first = await save(u, b1);
    const second = await save(u, body({ homeId: first.homeId }));
    const counts = async () => [
      await t.prisma.room.count({ where: { userId: u.id } }),
      await t.prisma.userConsent.count({ where: { userId: u.id } }),
      await t.prisma.homeSpace.count({ where: { home: { userId: u.id } } }),
      await t.prisma.home.count({ where: { userId: u.id } }),
    ];
    const before = await counts();
    // The app was killed between the commit and the ledger write: the retry has no homeId and lands in the same home.
    const replay = await post(u, b1).expect(200);
    expect(replay.body).toMatchObject({ homeId: first.homeId, levelId: first.levelId, spaceId: first.spaceId, room: { id: first.room.id, homeId: first.homeId, spaceId: first.spaceId } });
    expect(replay.body.room).not.toHaveProperty('captureReport');
    // A replay is answered before any check: even an otherwise invalid consent state passes.
    await post(u, { ...b1, consent: false, consentVersion: undefined }).expect(200);
    expect(await counts()).toEqual(before);
    expect(second.homeId).toBe(first.homeId);
    const me = (await t.http().get(`${api}/users/me`).set(bearer(u.accessToken)).expect(200)).body;
    // S6 §4.5: two rooms of one home are two rooms of the quota; the replays added none.
    expect(me.entitlements.rooms.used).toBe(2);
  });

  it('parallel duplicates create one room; the others answer as replays', async () => {
    const u = await user();
    const b = body({ homeName: 'Paralel' });
    const results = await Promise.all([post(u, b), post(u, b), post(u, b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.spaceId)).size).toBe(1);
    expect(new Set(results.map((r) => r.body.homeId)).size).toBe(1);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(1);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(1);
  });

  it('a deleted room’s key answers 410; another user’s key 409', async () => {
    const u = await user();
    const other = await user();
    const { a, b, ka, kb } = await twoRooms(u);
    await t.http().delete(`${api}/rooms/${b.room.id}`).set(bearer(u.accessToken)).expect(204);
    const gone = await post(u, body({ captureKey: kb, homeId: a.homeId })).expect(410);
    expect(gone.body.code).toBe('CAPTURE_ROOM_DELETED');
    const taken = await post(other, body({ captureKey: ka })).expect(409);
    expect(taken.body.code).toBe('CAPTURE_KEY_CONFLICT');
    expect(await t.prisma.room.count({ where: { userId: other.id } })).toBe(0);
  });

  // ───────────────────────── isolation ─────────────────────────

  it('foreign or soft-deleted homes answer 404 HOME_NOT_FOUND; foreign or unknown keys in a layout 404', async () => {
    const owner = await user();
    const intruder = await user();
    const { homeId, ka, kb, a } = await twoRooms(owner);
    expect((await post(intruder, body({ homeId })).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    expect((await layout(intruder, homeId, { levels: [], spaces: [], connections: [] }).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    expect(await t.prisma.room.count({ where: { userId: intruder.id } })).toBe(0);
    // The intruder's own home with the owner's keys: 404, nothing about the owner's space is disclosed.
    const own = await save(intruder, body());
    const foreign = await layout(intruder, own.homeId, { levels: [], spaces: [place(ka)], connections: [] }).expect(404);
    expect(foreign.body).toMatchObject({ code: 'CAPTURE_SPACE_NOT_FOUND', details: { captureKey: ka } });
    // R5: a key that is not in the home (pending on the phone) → 404.
    const pending = randomUUID();
    expect((await layout(owner, homeId, { levels: [], spaces: [place(pending)], connections: [] }).expect(404)).body.details.captureKey).toBe(pending);
    // A space of a deleted room is not live any more.
    await t.http().delete(`${api}/rooms/${a.room.id}`).set(bearer(owner.accessToken)).expect(204);
    await layout(owner, homeId, { levels: [], spaces: [place(ka)], connections: [] }).expect(404);
    // Deleting the last room soft-deletes the home: both endpoints answer HOME_NOT_FOUND (the uploader's reset).
    const b = await t.prisma.homeSpace.findUniqueOrThrow({ where: { captureKey: kb } });
    await t.http().delete(`${api}/rooms/${b.roomId}`).set(bearer(owner.accessToken)).expect(204);
    expect((await post(owner, body({ homeId })).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    expect((await layout(owner, homeId, { levels: [], spaces: [], connections: [] }).expect(404)).body.code).toBe('HOME_NOT_FOUND');
  });

  // ───────────────────────── limits, plan, consent, body size ─────────────────────────

  it('enforces 30 rooms, 20 levels and 600 connections with 422 HOME_LIMIT and its `what` (seeded near-limit rows)', async () => {
    const u = await user();
    const { homeId, a, ka, oa, ob } = await twoRooms(u);
    const levelId = a.levelId;
    // 20 levels: 19 more.
    await t.prisma.homeLevel.createMany({ data: Array.from({ length: 19 }, (_, i) => ({ homeId, name: `L${i}`, elevation: 10 + i * 3, sortOrder: 1 + i })) });
    const lv = await post(u, body({ homeId, levelElevation: -50, levelName: 'Too many' })).expect(422);
    expect(lv.body).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'levels', limit: 20 } });
    expect((await layout(u, homeId, { levels: [{ elevation: -50, name: 'x' }], spaces: [place(ka, { levelElevation: -50 })], connections: [] }).expect(422)).body.code).toBe('HOME_LIMIT');
    // A level within ±0.5 m of an existing one is still fine at 20 levels.
    await save(u, body({ homeId, levelElevation: 10.2 }));
    // 600 connections: seeded USER rows (lifts without openings); a new capture link is one too many.
    await t.prisma.homeConnection.createMany({ data: Array.from({ length: 600 }, () => ({ homeId, kind: 'LIFT' as const, spaceAId: a.spaceId })) });
    const conn = await layout(u, homeId, { levels: [], spaces: [oa, ob].map((o) => ({ captureKey: o.key, placed: false })), connections: [doorLink(oa, ob)] }).expect(422);
    expect(conn.body).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'connections', limit: 600 } });
    expect(await t.prisma.homeConnection.count({ where: { homeId, source: 'CAPTURE' } })).toBe(0);
    // P3-quota: 30 live rooms per home (HOME_LIMITS.rooms replaced the 200-space check): seed raw rooms and spaces up to it.
    const live = await t.prisma.homeSpace.count({ where: { homeId, room: { deletedAt: null } } });
    const extra = Array.from({ length: 30 - live }, () => randomUUID());
    await t.prisma.room.createMany({ data: extra.map((id) => ({ id, userId: u.id, name: 'seed', source: 'CONFIGURATOR_RECT' as const, floorPolygon: [[0, 0], [1, 0], [1, 1]], ceilingHeight: 2.5, document: {} })) });
    await t.prisma.homeSpace.createMany({ data: extra.map((roomId) => ({ homeId, levelId, roomId })) });
    const sp = await post(u, body({ homeId })).expect(422);
    expect(sp.body).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'rooms', limit: 30 } });
    // Body caps are validation errors.
    const many = Array.from({ length: 301 }, () => doorLink(oa, ob));
    expect((await layout(u, homeId, { levels: [], spaces: [], connections: many }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await layout(u, homeId, { levels: [], spaces: [place(ka), place(ka)], connections: [] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
  });

  /** A plan with `roomQuota` homes; the e2e DB's user_free row holds CI values, so the test owns its plan. */
  async function userWithQuota(roomQuota: number): Promise<User> {
    const u = await user();
    const plan = await t.prisma.planDefinition.create({
      data: { code: `home-capture-quota-${roomQuota}-${u.id}`, name: `Capture quota ${roomQuota}`, audience: 'END_USER', period: 'MONTHLY', price: 1, captureEnabled: true, roomQuota },
    });
    plans.push(plan.id);
    await t.prisma.userSubscription.updateMany({ where: { userId: u.id }, data: { planId: plan.id } });
    return u;
  }
  const usedUnits = async (u: User) =>
    (await t.http().get(`${api}/users/me`).set(bearer(u.accessToken)).expect(200)).body.entitlements.rooms.used as number;

  it('quota (S6 §4.5): every room counts; on the free plan (3 rooms) a multi-room scan saves 3 rooms, its 4th room is refused with nothing written', async () => {
    const u = await user(null); // the catalogue's free plan: 3 rooms, capture included
    const first = await save(u, body());
    await save(u, body({ homeId: first.homeId, levelElevation: 3, levelName: '1. kat' }));
    await save(u, body({ homeId: first.homeId, x: 4 }));
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(3);
    expect(await usedUnits(u)).toBe(3);
    // The 4th room into the same live home (the old per-home bypass is gone) is refused before anything is written, a new level included.
    const res = await post(u, body({ homeId: first.homeId, levelElevation: 6, levelName: '2. kat' })).expect(403);
    expect(res.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'room.create', used: 4, limit: 3, scope: 'room' } });
    expect(await t.prisma.homeLevel.count({ where: { home: { userId: u.id } } })).toBe(2);
    // So is the first room of a new home: neither a home, a level nor a room is left behind (one transaction).
    const fresh = await post(u, body()).expect(403);
    expect(fresh.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'room.create', used: 4, limit: 3 } });
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(3);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(1);
    expect(await t.prisma.homeLevel.count({ where: { home: { userId: u.id } } })).toBe(2);
    expect(await usedUnits(u)).toBe(3);
  });

  it('quota (P3-quota): deleting a room frees its place in the quota', async () => {
    const u = await userWithQuota(1);
    const only = await save(u, body());
    await post(u, body()).expect(403);
    await t.http().delete(`${api}/rooms/${only.room.id}`).set(bearer(u.accessToken)).expect(204);
    expect(await usedUnits(u)).toBe(0);
    await save(u, body());
    expect(await usedUnits(u)).toBe(1);
  });

  it('quota (P3-quota): the home cap is 30 live rooms on every plan; a deleted room frees a place', async () => {
    const u = await userWithQuota(100);
    const first = await save(u, body());
    const extra = Array.from({ length: 28 }, () => randomUUID());
    await t.prisma.room.createMany({ data: extra.map((id) => ({ id, userId: u.id, name: 'seed', source: 'CONFIGURATOR_RECT' as const, floorPolygon: [[0, 0], [1, 0], [1, 1]], ceilingHeight: 2.5, document: {} })) });
    await t.prisma.homeSpace.createMany({ data: extra.map((roomId) => ({ homeId: first.homeId, levelId: first.levelId, roomId })) });
    const thirtieth = await save(u, body({ homeId: first.homeId })); // 30th live room
    expect(await usedUnits(u)).toBe(30);
    const refused = await post(u, body({ homeId: first.homeId })).expect(422);
    expect(refused.body).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'rooms', limit: 30 } });
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(30);
    await t.http().delete(`${api}/rooms/${thirtieth.room.id}`).set(bearer(u.accessToken)).expect(204);
    await save(u, body({ homeId: first.homeId }));
    expect(await t.prisma.room.count({ where: { userId: u.id, deletedAt: null } })).toBe(30);
  });

  it('quota (S6 §4.5): two parallel captures into one live home at 2 of 3 rooms give exactly one 201 (home lock, then user lock)', async () => {
    const u = await userWithQuota(3);
    const first = await save(u, body());
    await save(u, body({ homeId: first.homeId, x: 4 }));
    const results = await Promise.all([post(u, body({ homeId: first.homeId, x: 8 })), post(u, body({ homeId: first.homeId, x: 12 }))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(results.find((r) => r.status === 403)!.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { used: 4, limit: 3, scope: 'room' } });
    expect(await t.prisma.room.count({ where: { userId: u.id, deletedAt: null } })).toBe(3);
  });

  it('quota (P3-quota): two parallel first-room creates at roomQuota 1 give exactly one success (user lock)', async () => {
    const u = await userWithQuota(1);
    const results = await Promise.all([post(u, body()), post(u, body()), post(u, body())]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 403, 403]);
    expect(results.filter((r) => r.status === 403).every((r) => r.body.code === 'QUOTA_EXCEEDED')).toBe(true);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(1);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(1);
  });

  it('quota (P3-quota): a retry of the first room with the same captureKey racing the original is a replay, not QUOTA_EXCEEDED (user lock)', async () => {
    const u = await userWithQuota(1);
    const b = body();
    const results = await Promise.all([post(u, b), post(u, b)]);
    for (const r of results) expect([200, 201]).toContain(r.status);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(results[0]!.body.room.id).toBe(results[1]!.body.room.id);
    expect(results[0]!.body.spaceId).toBe(results[1]!.body.spaceId);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(1);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(1);
  });

  it('checks plan and consent like POST /rooms/capture', async () => {
    // user_free includes capture since the 2026-10-29 plan change (1f1c9c7b), so the entitlement case uses its own plan.
    const free = await user(null);
    const noCapture = await t.prisma.planDefinition.create({
      data: { code: `home-no-capture-${free.id}`, name: 'No capture', audience: 'END_USER', period: 'MONTHLY', price: 1, captureEnabled: false },
    });
    plans.push(noCapture.id);
    await t.prisma.userSubscription.updateMany({ where: { userId: free.id }, data: { planId: noCapture.id } });
    expect((await post(free, body()).expect(403)).body.code).toBe('FEATURE_NOT_IN_PLAN');
    const u = await user();
    expect((await post(u, body({ consent: undefined, consentVersion: undefined })).expect(400)).body.code).toBe('CAPTURE_CONSENT_REQUIRED');
    expect((await post(u, body({ consentVersion: 1 })).expect(400)).body.code).toBe('CAPTURE_CONSENT_OUTDATED');
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(0);
    // Consent recorded once (v4 text, P3-2c: covers the home-scan pending store); the next room needs no consent flag.
    const first = await save(u, body({ consentVersion: 4 }));
    await save(u, body({ homeId: first.homeId, consent: undefined, consentVersion: undefined }));
    expect(await t.prisma.userConsent.findMany({ where: { userId: u.id, type: 'CAPTURE' } })).toEqual([expect.objectContaining({ textVersion: 4 })]);
    expect((await post(u, body({ homeId: first.homeId, consentVersion: 5 })).expect(400)).body.code).toBe('VALIDATION_FAILED');
  });

  it('accepts a room body just under 100 kB with the home fields; just over is 413', async () => {
    const u = await user();
    const first = await save(u, body());
    const objects = Array.from({ length: 150 }, (_, i) => ({
      category: 'sofa', width: 0.81234567890123, depth: 0.61234567890123, height: 0.91234567890123,
      position: { x: 1.01234567890123 + (i % 10) * 0.2, y: 0, z: 1.01234567890123 + Math.floor(i / 10) * 0.1 },
      rotationY: 0.21234567890123, visible: true, userCorrected: false,
    }));
    const json = (extra: Record<string, unknown>) => JSON.stringify(body({ homeId: first.homeId, homeName: 'x'.repeat(80), name: 'y'.repeat(80), levelName: 'z'.repeat(80), capturedObjects: objects, ...extra }));
    const padded = (size: number, extra: Record<string, unknown> = {}) => {
      const raw = json(extra);
      expect(raw.length).toBeLessThan(size);
      return `${raw.slice(0, -1)}${' '.repeat(size - raw.length)}}`;
    };
    const limit = 100 * 1024;
    const under = padded(limit - 64);
    expect(Buffer.byteLength(under)).toBe(limit - 64);
    await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).set('content-type', 'application/json').send(under).expect(201);
    const over = padded(limit + 64, { captureKey: randomUUID() });
    expect((await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).set('content-type', 'application/json').send(over).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  // ───────────────────────── layout ─────────────────────────

  it('applies a layout; a retry after a lost response gives the same result and connection ids', async () => {
    const u = await user();
    const { homeId, ka, kb, oa, ob, a, b } = await twoRooms(u);
    const k3 = randomUUID();
    const c = await save(u, body({ captureKey: k3, homeId, levelElevation: 2.8, levelName: '1. kat', kind: 'STAIR_HALL', roomType: null, name: 'Merdiven' }));
    const desired = {
      levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 2.8, name: '1. kat' }],
      spaces: [place(ka, { x: 1, z: 1, rotationY: 0.1 }), place(kb, { x: 5.2, z: 1, rotationY: 0.1 }), place(k3, { levelElevation: 2.8, x: 2, z: 4, elevation: -0.1 })],
      connections: [doorLink(oa, ob), { kind: 'STAIR', a: { captureKey: k3 }, b: { captureKey: ka } }],
    };
    const first = (await layout(u, homeId, desired).expect(200)).body;
    expect(first.skipped).toEqual([]);
    expect(first.connections).toHaveLength(2);
    // The capture stair is stored lower → A (the ground-floor room) / upper → B (the stair hall).
    expect(first.connections.find((x: { kind: string }) => x.kind === 'STAIR')).toMatchObject({ spaceAId: a.spaceId, spaceBId: c.spaceId });
    expect(first.connections.every((x: { source: string }) => x.source === 'CAPTURE')).toBe(true);
    expect(first.connections.find((x: { kind: string }) => x.kind === 'DOOR')).toMatchObject({ spaceAId: a.spaceId, openingAId: oa.opening, spaceBId: b.spaceId, openingBId: ob.opening });
    expect(first.spaces.find((s: { id: string }) => s.id === c.spaceId)).toMatchObject({ x: 2, z: 4, elevation: -0.1, levelId: c.levelId });
    const rows = async () => (await t.prisma.homeConnection.findMany({ where: { homeId }, orderBy: { id: 'asc' } })).map((r) => ({ id: r.id, updatedAt: r.updatedAt.getTime() }));
    const spacesBefore = await t.prisma.homeSpace.findMany({ where: { homeId }, orderBy: { id: 'asc' } });
    const connectionsBefore = await rows();
    // The response was lost; the identical body is sent again.
    const retry = (await layout(u, homeId, desired).expect(200)).body;
    const { updatedAt: _u1, ...firstRest } = first;
    const { updatedAt: _u2, ...retryRest } = retry;
    expect(retryRest).toEqual(firstRest);
    expect(await rows()).toEqual(connectionsBefore);
    expect(await t.prisma.homeSpace.findMany({ where: { homeId }, orderBy: { id: 'asc' } })).toEqual(spacesBefore);
    // A later layout without the door removes only that capture connection; the stair keeps its id.
    const stairId = first.connections.find((x: { kind: string }) => x.kind === 'STAIR').id;
    const next = (await layout(u, homeId, { ...desired, connections: [desired.connections[1]] }).expect(200)).body;
    expect(next.connections.map((x: { id: string }) => x.id)).toEqual([stairId]);
  });

  it('P3-5a G1: a second session\'s layout names only its own rooms and leaves the first session\'s door links; each session keeps owning its own', async () => {
    const u = await user();
    const { homeId, ka, kb, oa, ob } = await twoRooms(u);
    const first = (await layout(u, homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(ka), place(kb, { x: 4 })], connections: [doorLink(oa, ob)] }).expect(200)).body;
    expect(first.connections).toHaveLength(1);
    const doorId = first.connections[0].id;
    // Day two: a new session joins the live home (no room-quota unit) and lays out its own room only.
    const k3 = randomUUID();
    const c = await save(u, body({ captureKey: k3, homeId, name: 'Yatak odası', roomType: 'BEDROOM', placed: false }));
    expect(c.homeId).toBe(homeId);
    const second = (await layout(u, homeId, { levels: [], spaces: [{ captureKey: k3, placed: false }], connections: [] }).expect(200)).body;
    expect(second.connections.map((x: { id: string }) => x.id)).toEqual([doorId]);
    const placed = (await layout(u, homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(k3, { x: 9, z: 0 })], connections: [] }).expect(200)).body;
    expect(placed.connections.map((x: { id: string }) => x.id)).toEqual([doorId]);
    expect(placed.spaces.find((s: { id: string }) => s.id === c.spaceId)).toMatchObject({ x: 9, placed: true });
    expect(placed.spaces.find((s: { id: string }) => s.id === first.spaces[0].id)).toBeTruthy();
    // The first session's own layout (its rooms named) still removes its own link when it no longer wants it.
    const cleared = (await layout(u, homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(ka), place(kb, { x: 4 })], connections: [] }).expect(200)).body;
    expect(cleared.connections).toEqual([]);
    expect(cleared.spaces).toHaveLength(3);
  });

  it('P3-5a review: a connection naming none of its two spaces in spaces is 400 CONNECTION_SPACE_NOT_NAMED and inserts nothing', async () => {
    const u = await user();
    const { homeId, ka, kb, oa, ob } = await twoRooms(u);
    const k3 = randomUUID();
    await save(u, body({ captureKey: k3, homeId, name: 'Yatak odası', roomType: 'BEDROOM', placed: false }));
    for (let i = 0; i < 2; i++) {
      const res = await layout(u, homeId, { levels: [], spaces: [{ captureKey: k3, placed: false }], connections: [doorLink(oa, ob)] }).expect(400);
      expect(res.body).toMatchObject({ code: 'CONNECTION_SPACE_NOT_NAMED', details: { ref: 'connections[0]' } });
    }
    expect(await t.prisma.homeConnection.count({ where: { homeId } })).toBe(0);
    // Naming one side is enough: the link is in scope, inserted once and not duplicated by a second PUT.
    const desired = { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(ka), place(kb, { x: 4 })], connections: [doorLink(oa, ob)] };
    await layout(u, homeId, desired).expect(200);
    await layout(u, homeId, desired).expect(200);
    expect(await t.prisma.homeConnection.count({ where: { homeId } })).toBe(1);
  });

  it('P3-6 R5: a CAPTURE stair edited by PATCH becomes USER and survives the same layout again', async () => {
    const u = await user();
    const { homeId, ka, a } = await twoRooms(u);
    // P3-6k: the PATCH below only passes when the lower room is a stair room ("Merdiven odası yap" is a kind-only space PATCH).
    // It keeps the space capture-managed: later scans still move it, so the layout below skips only the edited connection.
    await t.http().patch(`${api}/homes/${homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ kind: 'STAIR_HALL' }).expect(200);
    expect(await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: a.spaceId } })).toMatchObject({ kind: 'STAIR_HALL', captureManaged: true });
    const k3 = randomUUID();
    await save(u, body({ captureKey: k3, homeId, levelElevation: 2.8, levelName: '1. kat', kind: 'STAIR_HALL', roomType: null, name: 'Merdiven' }));
    const desired = {
      levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 2.8, name: '1. kat' }],
      spaces: [place(ka), place(k3, { levelElevation: 2.8, x: 2, z: 4 })],
      connections: [{ kind: 'STAIR', a: { captureKey: k3 }, b: { captureKey: ka } }],
    };
    const first = (await layout(u, homeId, desired).expect(200)).body;
    const stair = first.connections.find((x: { kind: string }) => x.kind === 'STAIR');
    expect(stair).toMatchObject({ source: 'CAPTURE', params: null });
    const params = { version: 1, type: 'STRAIGHT', origin: [0.3, 0.6], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.2 }; // P3-6n: inside the 4 x 3 m lower room
    const patched = (await t.http().patch(`${api}/homes/${homeId}/connections/${stair.id}`).set(bearer(u.accessToken)).send({ params }).expect(200)).body;
    expect(patched.connections.find((x: { id: string }) => x.id === stair.id)).toMatchObject({ source: 'USER', params });
    // The lower space (ka's) is now A.
    expect(patched.connections.find((x: { id: string }) => x.id === stair.id).spaceAId).toBe(a.spaceId);
    const again = (await layout(u, homeId, desired).expect(200)).body;
    expect(again.skipped).toEqual([{ kind: 'connection', ref: 'connections[0]', code: 'USER_EDITED' }]);
    const stairs = again.connections.filter((x: { kind: string }) => x.kind === 'STAIR');
    expect(stairs).toHaveLength(1);
    expect(stairs[0]).toMatchObject({ id: stair.id, source: 'USER', params });
    // A layout without the stair does not remove the USER stair either.
    const without = (await layout(u, homeId, { ...desired, connections: [] }).expect(200)).body;
    expect(without.connections.filter((x: { kind: string }) => x.kind === 'STAIR')).toHaveLength(1);
  });

  /**
   * P3-6i i3: a ground-floor stair hall (the lower space, 2.4 x 4 m: a U fits), a second ground room and a large upper room on
   * the level above; the layout's stair joins them. `lowerElevation` and `lowerX` are layout inputs.
   */
  async function seededStairHome(u: User, o: { lowerElevation?: number; lowerX?: number; lowerPolygon?: number[][]; lowerKind?: 'ROOM' | 'STAIR_HALL' } = {}) {
    const ka = randomUUID();
    const kb = randomUUID();
    const k3 = randomUUID();
    const hall = await save(u, body({ captureKey: ka, name: 'Hol', homeName: 'Evim', kind: o.lowerKind ?? 'STAIR_HALL', roomType: null, floorPolygon: o.lowerPolygon ?? [[0, 0], [2.4, 0], [2.4, 4], [0, 4]] }));
    await save(u, body({ captureKey: kb, name: 'Mutfak', homeId: hall.homeId, roomType: 'KITCHEN' }));
    const upper = await save(u, body({ captureKey: k3, homeId: hall.homeId, levelElevation: 2.8, levelName: '1. kat', kind: 'STAIR_HALL', roomType: null, name: 'Merdiven', floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]] }));
    const desired = (lowerX = o.lowerX ?? 0) => ({
      levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 2.8, name: '1. kat' }],
      spaces: [place(ka, { x: lowerX, z: 0, elevation: o.lowerElevation ?? 0 }), place(kb, { x: 10, z: 0 }), place(k3, { levelElevation: 2.8, x: -2, z: -2 })],
      connections: [{ kind: 'STAIR', a: { captureKey: k3 }, b: { captureKey: ka } }],
    });
    return { homeId: hall.homeId, hall, upper, desired };
  }
  const stairOf = (h: { connections: { kind: string }[] }) => h.connections.find((x) => x.kind === 'STAIR') as unknown as { id: string; source: string; params: { version: number; type: string } | null };
  const connectionRow = (id: string) => t.prisma.homeConnection.findUniqueOrThrow({ where: { id } });

  it('P3-6i i3: the first layout seeds a CAPTURE stair from the hall shape; GET /homes/:id shows the same params', async () => {
    const u = await user();
    const { homeId, desired } = await seededStairHome(u);
    const res = (await layout(u, homeId, desired()).expect(200)).body;
    expect(res.skipped).toEqual([]);
    const stair = stairOf(res);
    expect(stair.source).toBe('CAPTURE');
    expect(stair.params).not.toBeNull();
    expect(stair.params!.type).toBe('U'); // 2.4 x 4 m: a = 1.67 tries U first
    expect(stairParamsOk(stair.params)).toBe(true);
    expect(stairOf(await home(u, homeId)).params).toEqual(stair.params);
  });

  it('P3-6i i3: an unchanged re-layout does not touch the connection row (updatedAt, params)', async () => {
    const u = await user();
    const { homeId, desired } = await seededStairHome(u);
    const stair = stairOf((await layout(u, homeId, desired()).expect(200)).body);
    const before = await connectionRow(stair.id);
    expect(before.params).not.toBeNull();
    await layout(u, homeId, desired()).expect(200);
    const after = await connectionRow(stair.id);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(after.params).toEqual(before.params);
  });

  it('P3-6i i3: a re-layout after the hall moved re-seeds the same CAPTURE stair', async () => {
    const u = await user();
    const { homeId, desired } = await seededStairHome(u);
    const first = stairOf((await layout(u, homeId, desired()).expect(200)).body);
    const before = await connectionRow(first.id);
    const moved = stairOf((await layout(u, homeId, desired(0.5)).expect(200)).body);
    expect(moved.id).toBe(first.id);
    expect(moved.params).not.toBeNull();
    expect(moved.params).not.toEqual(first.params);
    expect((await connectionRow(first.id)).updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });

  it('P3-6i i3: a stair the user PATCHed (USER) keeps its params through later layouts', async () => {
    const u = await user();
    const { homeId, desired } = await seededStairHome(u);
    const stair = stairOf((await layout(u, homeId, desired()).expect(200)).body);
    // E22d: 2.1 m long, so it stays inside the 2.4 x 4 m hall (a 3.5 m stair there would run through the wall and is refused)
    const params = { version: 2, type: 'STRAIGHT', origin: [0.1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.15 };
    await t.http().patch(`${api}/homes/${homeId}/connections/${stair.id}`).set(bearer(u.accessToken)).send({ params }).expect(200);
    const again = (await layout(u, homeId, desired(0.5)).expect(200)).body;
    expect(again.skipped).toEqual([{ kind: 'connection', ref: 'connections[0]', code: 'USER_EDITED' }]);
    expect(stairOf(again)).toMatchObject({ id: stair.id, source: 'USER', params });
  });

  it('P3-6i i3: a hall 1 m below its level gets no seed', async () => {
    const u = await user();
    const big = [[0, 0], [2.4, 0], [2.4, 5], [0, 5]]; // long enough for the 0.6 m foot clearance at a 2.9 m rise
    const { homeId, desired } = await seededStairHome(u, { lowerElevation: -1, lowerPolygon: big });
    const res = (await layout(u, homeId, desired()).expect(200)).body;
    expect(stairOf(res)).toMatchObject({ source: 'CAPTURE', params: null });
    // Control: the same home with the hall only 0.1 m off its level (below the 0.25 m mismatch threshold) is seeded.
    const near = await seededStairHome(u, { lowerElevation: -0.1, lowerPolygon: big });
    expect(stairOf((await layout(u, near.homeId, near.desired()).expect(200)).body).params).not.toBeNull();
  });

  it('P3-6k: a lower room that is neither a stair hall nor holds a captured stair is not seeded; a captured stair makes it eligible', async () => {
    const u = await user();
    const plain = await seededStairHome(u, { lowerKind: 'ROOM' });
    const res = (await layout(u, plain.homeId, plain.desired()).expect(200)).body;
    expect(stairOf(res)).toMatchObject({ source: 'CAPTURE', params: null });
    // RoomPlan saw a stair in the lower room: it is a stair room without being marked, so the next layout seeds it.
    await t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{capturedObjects}', '[{"id":"s1","category":"structure.stairs","rawCategory":"stairs","width":1,"depth":2,"height":2.4,"position":{"x":1,"y":0,"z":1},"rotationY":0,"visible":true,"userCorrected":false}]'::jsonb) WHERE id = ${plain.hall.room.id}`;
    const seeded = stairOf((await layout(u, plain.homeId, plain.desired(0.5)).expect(200)).body);
    expect(seeded.params).not.toBeNull();
    expect(stairParamsOk(seeded.params)).toBe(true);
  });

  it('P3-6l: a hall with flight boxes seeds the stair they describe instead of the hall-shape stair', async () => {
    const u = await user();
    // 2.4 x 5.4 m: the scan seed keeps the 0.6 m clearances at both ends of a 4.05 m flight and the comfort checks (tread 0.27 m).
    const { homeId, desired, hall } = await seededStairHome(u, { lowerPolygon: [[0, 0], [2.4, 0], [2.4, 5.4], [0, 5.4]] });
    expect(stairOf((await layout(u, homeId, desired()).expect(200)).body).params!.type).toBe('U'); // the shape seed
    // One flight along the hall: 1.0 m wide, 4.05 m long (z 0.65 to 4.7), rising the 2.8 m of the level above.
    await t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{capturedObjects}', '[{"id":"s1","category":"structure.stairs","rawCategory":"stairs","width":1,"depth":4.05,"height":2.8,"position":{"x":1.2,"y":0,"z":2.675},"rotationY":0,"visible":true,"userCorrected":false}]'::jsonb) WHERE id = ${hall.room.id}`;
    const seeded = stairOf((await layout(u, homeId, desired()).expect(200)).body);
    expect(seeded.source).toBe('CAPTURE');
    expect(seeded.params).toMatchObject({ type: 'STRAIGHT', width: 1, riserCount: 16 });
    expect(stairParamsOk(seeded.params)).toBe(true);
    expect(stairOf(await home(u, homeId)).params).toEqual(seeded.params);
  });

  it('P3-6i i3: an old v1 PATCH on a seeded v2 row is refused with 409 STAIR_VERSION_DOWNGRADE', async () => {
    const u = await user();
    const { homeId, desired } = await seededStairHome(u);
    const stair = stairOf((await layout(u, homeId, desired()).expect(200)).body);
    expect(stair.params!.version).toBeGreaterThanOrEqual(2);
    const v1 = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    const res = await t.http().patch(`${api}/homes/${homeId}/connections/${stair.id}`).set(bearer(u.accessToken)).send({ params: v1 }).expect(409);
    expect(res.body.code).toBe('STAIR_VERSION_DOWNGRADE');
    expect((await connectionRow(stair.id)).source).toBe('CAPTURE');
  });

  it('P3-6 R7: a layout stair between spaces at the same floor height is skipped with STAIR_FLOOR_HEIGHT', async () => {
    const u = await user();
    const { homeId, ka } = await twoRooms(u);
    const k3 = randomUUID();
    await save(u, body({ captureKey: k3, homeId, levelElevation: 0, kind: 'STAIR_HALL', roomType: null, name: 'Merdiven' }));
    const res = (await layout(u, homeId, {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka), place(k3, { x: 2, z: 4 })],
      connections: [{ kind: 'STAIR', a: { captureKey: k3 }, b: { captureKey: ka } }],
    }).expect(200)).body;
    expect(res.skipped).toEqual([{ kind: 'connection', ref: 'connections[0]', code: 'STAIR_FLOOR_HEIGHT' }]);
    expect(res.connections.filter((x: { kind: string }) => x.kind === 'STAIR')).toHaveLength(0);
  });

  it('one invalid connection rolls back the placements', async () => {
    const u = await user();
    const { homeId, ka, kb, oa } = await twoRooms(u);
    const before = await t.prisma.homeSpace.findMany({ where: { homeId }, orderBy: { id: 'asc' } });
    const res = await layout(u, homeId, {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka, { x: 7 }), place(kb, { x: 9 })],
      connections: [doorLink(oa, oa)],
    }).expect(400);
    expect(res.body.code).toBe('CONNECTION_INVALID');
    expect(await t.prisma.homeSpace.findMany({ where: { homeId }, orderBy: { id: 'asc' } })).toEqual(before);
  });

  it('R1: USER connections are never touched; their openings and vanished openings are skipped, the rest applies', async () => {
    const u = await user();
    const { homeId, a, b, ka, kb, oa, ob } = await twoRooms(u);
    const kc = randomUUID();
    const c = await save(u, body({ captureKey: kc, homeId, name: 'Banyo', openings: [door(0.5), door(0.5, 2)], x: 8 }));
    const oc1 = { key: kc, opening: c.room.document.openings[0]!.id };
    const oc2 = { key: kc, opening: c.room.document.openings[1]!.id };
    // The user links A's door to C's first door by hand.
    const manual = (await t.http().post(`${api}/homes/${homeId}/connections`).set(bearer(u.accessToken))
      .send({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: oa.opening, spaceBId: c.spaceId, openingBId: oc1.opening }).expect(201)).body;
    const userConn = manual.connections[0];
    expect(userConn.source).toBe('USER');
    const res = (await layout(u, homeId, {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka, { x: 0.5 }), place(kb, { x: 4.5 }), place(kc, { x: 8.5 })],
      connections: [
        doorLink(oa, ob), // A's door is held by the USER connection
        doorLink({ key: kb, opening: ob.opening }, { key: kc, opening: 'vanished-opening' }),
        doorLink(ob, oc2),
      ],
    }).expect(200)).body;
    expect(res.skipped).toEqual([
      { kind: 'connection', ref: 'connections[0]', code: 'OPENING_IN_USE' },
      { kind: 'connection', ref: 'connections[1]', code: 'OPENING_UNKNOWN' },
    ]);
    expect(res.spaces.map((s: { x: number }) => s.x).sort()).toEqual([0.5, 4.5, 8.5]);
    const byId = new Map(res.connections.map((x: { id: string }) => [x.id, x]));
    expect(byId.get(userConn.id)).toEqual(userConn);
    expect(res.connections.filter((x: { source: string }) => x.source === 'CAPTURE')).toEqual([
      expect.objectContaining({ kind: 'DOOR', spaceAId: b.spaceId, openingAId: ob.opening, spaceBId: c.spaceId, openingBId: oc2.opening }),
    ]);
    // An empty connection list removes capture connections only (P3-5a G1: of the spaces the body names).
    const cleared = (await layout(u, homeId, { levels: [], spaces: [ka, kb, kc].map((k) => ({ captureKey: k, placed: false })), connections: [] }).expect(200)).body;
    expect(cleared.connections).toEqual([userConn]);
  });

  it('R4: after PATCH of a space a PUT leaves it alone (USER_EDITED); R2: an existing level keeps its user-given name', async () => {
    const u = await user();
    const { homeId, a, b, ka, kb } = await twoRooms(u);
    await t.http().patch(`${api}/homes/${homeId}/spaces/${b.spaceId}`).set(bearer(u.accessToken)).send({ x: 12 }).expect(200);
    const res = (await layout(u, homeId, {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka, { x: 3 }), place(kb, { x: 4 })],
      connections: [],
    }).expect(200)).body;
    expect(res.skipped).toEqual([{ kind: 'space', ref: kb, code: 'USER_EDITED' }]);
    expect(res.spaces.find((s: { id: string }) => s.id === b.spaceId).x).toBe(12);
    expect(res.spaces.find((s: { id: string }) => s.id === a.spaceId).x).toBe(3);
    expect((await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: b.spaceId } })).captureManaged).toBe(false);
    // R2: a rename keeps the rooms capture-managed; a late PUT still places them and keeps the user-given name.
    await t.http().patch(`${api}/homes/${homeId}/levels/${a.levelId}`).set(bearer(u.accessToken)).send({ name: 'Giriş katı' }).expect(200);
    await t.http().patch(`${api}/homes/${homeId}/levels/${a.levelId}`).set(bearer(u.accessToken)).send({ sortOrder: 0 }).expect(200);
    const named = (await layout(u, homeId, {
      levels: [{ elevation: 0.2, name: 'Zemin kat' }],
      spaces: [place(ka, { levelElevation: 0.2, x: 5 }), place(kb, { levelElevation: 0.2, x: 6 })],
      connections: [],
    }).expect(200)).body;
    expect(named.skipped).toEqual([{ kind: 'space', ref: kb, code: 'USER_EDITED' }]);
    expect(named.spaces.find((s: { id: string }) => s.id === a.spaceId).x).toBe(5);
    expect(named.levels).toEqual([expect.objectContaining({ id: a.levelId, name: 'Giriş katı', elevation: 0 })]);
    // An elevation change does hand the level's rooms over.
    await t.http().patch(`${api}/homes/${homeId}/levels/${a.levelId}`).set(bearer(u.accessToken)).send({ elevation: 0.1 }).expect(200);
    expect((await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: a.spaceId } })).captureManaged).toBe(false);
    expect((await layout(u, homeId, { levels: [], spaces: [place(ka, { levelElevation: 0.1, x: 7 })], connections: [] }).expect(200)).body.skipped)
      .toEqual([{ kind: 'space', ref: ka, code: 'USER_EDITED' }]);
  });

  it('review fix 1: a level edit (elevation moved > 0.5 m) survives a late PUT; its rooms are user-edited', async () => {
    const u = await user();
    const { homeId, a, ka, kb } = await twoRooms(u);
    await t.http().patch(`${api}/homes/${homeId}/levels/${a.levelId}`).set(bearer(u.accessToken)).send({ elevation: 1.2 }).expect(200);
    expect(await t.prisma.homeLevel.findUniqueOrThrow({ where: { id: a.levelId } })).toMatchObject({ elevation: 1.2, captureManaged: false });
    const late = {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka, { x: 3 }), place(kb, { x: 7 })],
      connections: [],
    };
    const res = (await layout(u, homeId, late).expect(200)).body;
    expect(res.skipped).toEqual([{ kind: 'space', ref: ka, code: 'USER_EDITED' }, { kind: 'space', ref: kb, code: 'USER_EDITED' }]);
    expect(res.levels).toEqual([expect.objectContaining({ id: a.levelId, elevation: 1.2 })]);
    expect(res.spaces.map((sp: { levelId: string; x: number }) => [sp.levelId, sp.x])).toEqual([[a.levelId, 0], [a.levelId, 4]]);
  });

  it('review fix 2: levels wanted only by user-edited spaces are not created, so retries do not churn level ids', async () => {
    const u = await user();
    const { homeId, b, ka, kb } = await twoRooms(u);
    await t.http().patch(`${api}/homes/${homeId}/spaces/${b.spaceId}`).set(bearer(u.accessToken)).send({ x: 12 }).expect(200);
    const desired = {
      levels: [{ elevation: 0, name: 'Zemin kat' }, { elevation: 3, name: '1. kat' }],
      spaces: [place(ka, { x: 1 }), place(kb, { levelElevation: 3 })],
      connections: [],
    };
    const levelRows = async () => (await t.prisma.homeLevel.findMany({ where: { homeId }, orderBy: { id: 'asc' } }));
    const first = (await layout(u, homeId, desired).expect(200)).body;
    const before = await levelRows();
    expect(before).toHaveLength(1);
    const again = (await layout(u, homeId, desired).expect(200)).body;
    expect(await levelRows()).toEqual(before);
    expect(again.levels).toEqual(first.levels);
  });

  it('a concurrent room POST and layout PUT on the same home serialise on the home lock; both apply', async () => {
    const u = await user();
    const { homeId, ka, kb, oa, ob } = await twoRooms(u);
    const k3 = randomUUID();
    const [room, put] = await Promise.all([
      post(u, body({ captureKey: k3, homeId, name: 'Banyo', x: 8 })),
      layout(u, homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(ka, { x: 0.5 }), place(kb, { x: 4.5 })], connections: [doorLink(oa, ob)] }),
    ]);
    expect(room.status).toBe(201);
    expect(put.status).toBe(200);
    const h = await home(u, homeId);
    expect(h.spaces).toHaveLength(3);
    expect(h.spaces.map((sp: { x: number }) => sp.x).sort()).toEqual([0.5, 4.5, 8]);
    expect(h.connections).toEqual([expect.objectContaining({ kind: 'DOOR', source: 'CAPTURE' })]);
  });

  it('R6: empty capture levels are removed; an empty level added by addLevel stays', async () => {
    const u = await user();
    const { homeId, ka, kb } = await twoRooms(u);
    const k3 = randomUUID();
    const up = await save(u, body({ captureKey: k3, homeId, levelElevation: 3, levelName: '1. kat' }));
    const added = (await t.http().post(`${api}/homes/${homeId}/levels`).set(bearer(u.accessToken)).send({ name: 'Çatı', elevation: 6 }).expect(201)).body;
    const roof = added.levels.find((l: { name: string }) => l.name === 'Çatı');
    // The storey-1 room really is on the ground floor: the layout moves it, and the empty capture level goes.
    const res = (await layout(u, homeId, {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [place(ka), place(kb, { x: 4 }), place(k3, { x: 8 })],
      connections: [],
    }).expect(200)).body;
    expect(res.levels.map((l: { id: string; sortOrder: number }) => [l.id, l.sortOrder])).toEqual([[res.spaces[0].levelId, 0], [roof.id, 1]]);
    expect(res.levels.some((l: { id: string }) => l.id === up.levelId)).toBe(false);
  });

  // ───────────────────────── sweep, copy, move ─────────────────────────

  it('sweep keeps a capture home; copy-invite never copies captureKey; a moved one-room capture home answers 404 to a later PUT', async () => {
    const u = await user();
    const { homeId, a, ka } = await twoRooms(u);
    const list = (await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body;
    expect(list).toEqual([expect.objectContaining({ id: homeId, spaceCount: 2, levelCount: 1 })]);

    // Copy through a design copy-invite.
    const design = (await t.http().post(`${api}/designs`).set(bearer(u.accessToken)).send({ roomId: a.room.id, name: 'D' }).expect(201)).body;
    const invite = (await t.http().post(`${api}/designs/${design.id}/copy-invites`).set(bearer(u.accessToken)).expect(201)).body;
    const other = await user();
    const accepted = (await t.http().post(`${api}/copy-invites/${invite.code}/accept`).set(bearer(other.accessToken)).expect(201)).body;
    const copied = await t.prisma.homeSpace.findUniqueOrThrow({ where: { roomId: accepted.roomId } });
    expect(copied).toMatchObject({ captureKey: null, captureManaged: false });
    expect(await t.prisma.homeSpace.count({ where: { captureKey: ka } })).toBe(1);

    // A one-room capture home moved into another home: its key goes along, the source home answers 404.
    const solo = randomUUID();
    const one = await save(u, body({ captureKey: solo, name: 'Depo', kind: 'OTHER', roomType: null }));
    const target = await home(u, homeId);
    const moved = (await t.http().post(`${api}/homes/${homeId}/spaces/move`).set(bearer(u.accessToken))
      .send({ roomId: one.room.id, levelId: target.levels[0].id, x: 9 }).expect(200)).body;
    expect(moved.spaces).toHaveLength(3);
    const row = await t.prisma.homeSpace.findUniqueOrThrow({ where: { captureKey: solo } });
    expect(row).toMatchObject({ homeId, captureManaged: false });
    expect((await layout(u, one.homeId, { levels: [], spaces: [place(solo)], connections: [] }).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    // In the target home the moved space is user-edited, and its replay reports the new home.
    expect((await layout(u, homeId, { levels: [], spaces: [place(solo)], connections: [] }).expect(200)).body.skipped)
      .toEqual([{ kind: 'space', ref: solo, code: 'USER_EDITED' }]);
    expect((await post(u, body({ captureKey: solo })).expect(200)).body.homeId).toBe(homeId);
  });
  it('P3-3d placements: a manual move keeps captureManaged only for untouched spaces, records the scan pose once, restores it, and a layout forgets it', async () => {
    const u = await user();
    const { homeId, a, b, ka, kb } = await twoRooms(u); // A at (0, 0), B at (4, 0), both capture-managed
    const put = (body: Record<string, unknown>) => t.http().put(`${api}/homes/${homeId}/placements`).set(bearer(u.accessToken)).send(body);
    const rows = async () => ({
      a: await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: a.spaceId } }),
      b: await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: b.spaceId } }),
    });
    const spaceView = (h: { spaces: { id: string; scanPose: unknown; captureManaged: boolean }[] }, id: string) => h.spaces.find((s) => s.id === id)!;
    expect(spaceView(await home(u, homeId), a.spaceId)).toMatchObject({ scanPose: null, captureManaged: true });

    // B's pose is sent back unchanged (within 1e-6): not a move, it stays capture-managed; A moves.
    let base = (await home(u, homeId)).updatedAt;
    let res = (await put({ baseUpdatedAt: base, spaces: [{ id: b.spaceId, x: 4 + 5e-7, z: 0, rotationY: 0 }, { id: a.spaceId, x: 0.08, z: -0.03, rotationY: 0.02 }] }).expect(200)).body;
    let r = await rows();
    expect(r.a).toMatchObject({ x: 0.08, z: -0.03, rotationY: 0.02, placed: true, captureManaged: false, scanPose: { x: 0, z: 0, rotationY: 0 } });
    expect(r.b).toMatchObject({ x: 4, captureManaged: true, scanPose: null });
    expect(spaceView(res, a.spaceId).scanPose).toEqual({ x: 0, z: 0, rotationY: 0 });
    expect(spaceView(res, b.spaceId).scanPose).toBeNull();
    // the view carries the flag: A (moved by hand) is no longer scan-managed, B (sent back unchanged) still is, also on GET
    expect(spaceView(res, a.spaceId).captureManaged).toBe(false);
    expect(spaceView(res, b.spaceId).captureManaged).toBe(true);
    expect(spaceView(await home(u, homeId), a.spaceId).captureManaged).toBe(false);

    // A second manual move keeps the first scan pose; B moves now too and records its own.
    res = (await put({ baseUpdatedAt: res.updatedAt, spaces: [{ id: a.spaceId, x: 0.2, z: 0.1, rotationY: 0.05 }, { id: b.spaceId, x: 4.1, z: 0, rotationY: 0 }] }).expect(200)).body;
    r = await rows();
    expect(r.a).toMatchObject({ x: 0.2, scanPose: { x: 0, z: 0, rotationY: 0 } });
    expect(r.b).toMatchObject({ x: 4.1, captureManaged: false, scanPose: { x: 4, z: 0, rotationY: 0 } });

    // "Back to the scan": the same endpoint with the stored pose. The space is on its scanned pose again: no scan pose, and scans
    // (capture layouts) manage it once more.
    const scan = spaceView(res, a.spaceId).scanPose as { x: number; z: number; rotationY: number };
    res = (await put({ baseUpdatedAt: res.updatedAt, spaces: [{ id: a.spaceId, ...scan }] }).expect(200)).body;
    expect(res.spaces.find((s: { id: string }) => s.id === a.spaceId)).toMatchObject({ x: 0, z: 0, rotationY: 0, scanPose: null, captureManaged: true });
    expect((await rows()).a).toMatchObject({ x: 0, z: 0, rotationY: 0, placed: true, captureManaged: true, scanPose: null });
    expect((await rows()).b).toMatchObject({ captureManaged: false, scanPose: { x: 4, z: 0, rotationY: 0 } });

    // A layout skips the user-edited B and places the capture-managed A again.
    const sent = (await layout(u, homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(ka, { x: 1 }), place(kb, { x: 4 })], connections: [] }).expect(200)).body;
    expect(sent.skipped).toEqual([{ kind: 'space', ref: kb, code: 'USER_EDITED' }]);
    expect(sent.spaces.find((s: { id: string }) => s.id === a.spaceId)).toMatchObject({ x: 1, scanPose: null });
    expect((await rows()).a).toMatchObject({ x: 1, scanPose: null, captureManaged: true });
    // The layout still forgets a scan pose a capture-managed row carries (a row edited otherwise; a guard, no normal flow gets there).
    await t.prisma.homeSpace.update({ where: { id: a.spaceId }, data: { scanPose: { x: 9, z: 9, rotationY: 0 } } });
    await layout(u, homeId, { levels: [{ elevation: 0, name: 'Zemin kat' }], spaces: [place(ka, { x: 1 })], connections: [] }).expect(200);
    expect((await rows()).a.scanPose).toBeNull();
    base = (await home(u, homeId)).updatedAt;
    expect(base).toEqual(expect.any(String));
  });

  it('P3-3d placements: a room edit that re-anchors the polygon shifts the scan pose with its own rotation, as it shifts the space', async () => {
    const u = await user();
    const saved = await save(u, body({ captureKey: randomUUID(), floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], x: 1, z: 2, rotationY: 0.4 }));
    const scan = { x: 1, z: 2, rotationY: 0.4 };
    // moved by hand: the live pose turns, the scan pose keeps the scanned rotation
    const live = { x: 3, z: 3, rotationY: 1.2 };
    let h = await home(u, saved.homeId);
    h = (await t.http().put(`${api}/homes/${saved.homeId}/placements`).set(bearer(u.accessToken)).send({ baseUpdatedAt: h.updatedAt, spaces: [{ id: saved.spaceId, ...live }] }).expect(200)).body;
    expect(h.spaces[0].scanPose).toEqual(scan);
    // the edit moves the minimum corner from (0, 0) to (-1, 0): the origin shift is (-1, 0)
    await t.http().patch(`${api}/rooms/${saved.room.id}`).set(bearer(u.accessToken)).send({ floorPolygon: [[-1, 0], [4, 0], [4, 3], [-1, 3]] }).expect(200);
    const after = (await home(u, saved.homeId)).spaces[0];
    const expectedLive = compensateOriginShift(live, [0, 0], [-1, 0]);
    const expectedScan = compensateOriginShift(scan, [0, 0], [-1, 0]);
    expect(expectedLive.x).not.toBeCloseTo(expectedScan.x, 3); // the two rotations differ, so the two shifts differ
    expect(after).toMatchObject({ x: expect.closeTo(expectedLive.x, 9), z: expect.closeTo(expectedLive.z, 9), rotationY: 1.2 });
    expect(after.scanPose).toEqual({ x: expect.closeTo(expectedScan.x, 9), z: expect.closeTo(expectedScan.z, 9), rotationY: 0.4 });
    // a room without a scan pose is untouched by the hook
    const other = await save(u, body({ captureKey: randomUUID(), homeId: saved.homeId, floorPolygon: [[0, 0], [2, 0], [2, 2], [0, 2]] }));
    await t.http().patch(`${api}/rooms/${other.room.id}`).set(bearer(u.accessToken)).send({ floorPolygon: [[-1, 0], [2, 0], [2, 2], [-1, 2]] }).expect(200);
    expect((await home(u, saved.homeId)).spaces.find((x: { id: string }) => x.id === other.spaceId).scanPose).toBeNull();
  });

  it('P3-3d placements: dragging an unplaced capture room into the plan places it, even at its stored coordinates, and records no scan pose', async () => {
    const u = await user();
    const { homeId, a } = await twoRooms(u);
    const k3 = randomUUID();
    const c = await save(u, body({ captureKey: k3, homeId, placed: false, x: undefined, z: undefined, rotationY: undefined, elevation: undefined }));
    expect(await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: c.spaceId } })).toMatchObject({ placed: false, x: 0, z: 0, captureManaged: true });
    const base = (await home(u, homeId)).updatedAt;
    const res = (await t.http().put(`${api}/homes/${homeId}/placements`).set(bearer(u.accessToken))
      .send({ baseUpdatedAt: base, spaces: [{ id: c.spaceId, x: 0, z: 0, rotationY: 0 }, { id: a.spaceId, x: 0, z: 0, rotationY: 0 }] }).expect(200)).body;
    expect(await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: c.spaceId } })).toMatchObject({ placed: true, captureManaged: false, scanPose: null });
    // A was sent unchanged: still capture-managed.
    expect(await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: a.spaceId } })).toMatchObject({ captureManaged: true, scanPose: null });
    expect(res.spaces.find((s: { id: string }) => s.id === c.spaceId)).toMatchObject({ placed: true, scanPose: null });
  });
});
