import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { adminToken, bearer, createTestApp, pinPlanLimits, registerUser, registerVendor, type TestApp, unique, assignPlan } from './helpers/app';
import type { Prisma } from '../src/generated/prisma/client';

/**
 * P3-7 S1/S2 (docs/tasks/mobile/P3-7-home-wide-design.md Rev 4): home design sets, their quota unit and lifecycle, the ensure-member route and the
 * raw-scan contents route. Run only with the isolated e2e wrapper (DB keyif_*_e2e).
 */
describe('home design sets', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(plan: 'free' | 'premium' = 'premium'): Promise<User> {
    const u = await registerUser(t);
    if (plan === 'premium') await assignPlan(t, u.accessToken, 'user_plus_monthly');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
  const body = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(), name: 'Oda', ceilingHeight: 2.6, floorPolygon: rect(4, 3), openings: [], capturedObjects: [],
    consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, ...extra,
  });
  type Saved = { homeId: string; spaceId: string; levelId: string; room: { id: string } };
  /** A captured room; with `homeId` it joins that home (placed at `x`), else it starts its own one-room home. */
  async function room(u: User, over: Record<string, unknown> = {}): Promise<Saved> {
    return (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(body(over)).expect(201)).body as Saved;
  }
  /** A home of `n` rooms (4 x 3 m, 5 m apart on one level). */
  async function homeOf(u: User, n: number) {
    const first = await room(u, { name: 'Oda 1' });
    const rooms = [first];
    for (let i = 1; i < n; i++) rooms.push(await room(u, { homeId: first.homeId, name: `Oda ${i + 1}`, x: i * 5 }));
    return { homeId: first.homeId, levelId: first.levelId, rooms };
  }
  const create = (u: User, homeId: string, payload: Record<string, unknown> = { name: 'Yaz' }) => t.http().post(`${api}/homes/${homeId}/designs`).set(as(u)).send(payload);
  const ensure = (u: User, setId: string, roomId: string) => t.http().put(`${api}/home-designs/${setId}/members/${roomId}`).set(as(u));
  const used = async (u: User) => ((await t.http().get(`${api}/users/me`).set(as(u)).expect(200)).body as { entitlements: { designs: { used: number; limit: number } } }).entitlements.designs;
  const standalone = async (u: User, roomId: string, name = 'Tek') =>
    (await t.http().post(`${api}/designs`).set(as(u)).send({ roomId, name }).expect(201)).body as { id: string; version: number; scene: Record<string, unknown>; homeDesignId: string | null };
  type SetView = { id: string; homeId: string; name: string; members: { roomId: string; spaceId: string; designId: string; version: number; itemCount: number }[]; updatedAt: string };
  const getSet = async (u: User, id: string) => (await t.http().get(`${api}/home-designs/${id}`).set(as(u)).expect(200)).body as SetView;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('401 without a token; bodies are validated (empty name, long name, unknown adopt, extra field)', async () => {
    await t.http().post(`${api}/homes/${randomUUID()}/designs`).send({ name: 'x' }).expect(401);
    await t.http().get(`${api}/home-designs/${randomUUID()}`).expect(401);
    const u = await user();
    const h = await homeOf(u, 1);
    for (const bad of [{}, { name: '' }, { name: 'x'.repeat(81) }, { name: 'ok', adopt: 'ALL' }, { name: 'ok', extra: 1 }]) await create(u, h.homeId, bad).expect(400);
    await t.http().patch(`${api}/home-designs/${randomUUID()}`).set(as(u)).send({ name: '' }).expect(400);
    await t.http().get(`${api}/home-designs/not-a-uuid`).set(as(u)).expect(400);
  });

  // The free plan's design quota comes from the plan row (billing/catalogue.ts, admin-editable): these tests read it instead of assuming it.
  it('an EMPTY set counts one unit, a member adds nothing, a standalone design adds one; the design view carries homeDesignId', async () => {
    const u = await user('free');
    const before = await used(u);
    expect(before.used).toBe(0);
    const h = await homeOf(u, 2);
    const set = (await create(u, h.homeId).expect(201)).body as SetView;
    expect(set).toMatchObject({ homeId: h.homeId, name: 'Yaz', members: [] });
    expect((await used(u)).used).toBe(1);
    const m1 = (await ensure(u, set.id, h.rooms[0]!.room.id).expect(200)).body as { designId: string };
    await ensure(u, set.id, h.rooms[1]!.room.id).expect(200);
    expect((await used(u)).used).toBe(1);
    const detail = (await t.http().get(`${api}/designs/${m1.designId}`).set(as(u)).expect(200)).body as { homeDesignId: string };
    expect(detail.homeDesignId).toBe(set.id);
    expect((await getSet(u, set.id)).members).toHaveLength(2);
    // a standalone design is one more unit (it may be refused when the plan holds a single unit)
    const loose = await t.http().post(`${api}/designs`).set(as(u)).send({ roomId: h.rooms[0]!.room.id, name: 'Tek' });
    if (before.limit === null || before.limit > 1) {
      expect(loose.status).toBe(201);
      expect(loose.body.homeDesignId).toBeNull();
      expect((await used(u)).used).toBe(2);
    } else {
      expect(loose.status).toBe(403);
    }
  });

  it('adopt LATEST at a full quota passes (the set replaces the standalone designs it takes); NONE at the same quota is refused', async () => {
    const u = await user('free');
    const limit = (await used(u)).limit!;
    const h = await homeOf(u, limit);
    for (const r of h.rooms) await standalone(u, r.room.id);
    expect(await used(u)).toMatchObject({ used: limit, limit });
    const refused = await create(u, h.homeId, { name: 'Boş', adopt: 'NONE' }).expect(403);
    expect(refused.body).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(await t.prisma.homeDesign.count({ where: { userId: u.id } })).toBe(0);
    const set = (await create(u, h.homeId, { name: 'Hepsi', adopt: 'LATEST' }).expect(201)).body as SetView;
    expect(set.members.map((m) => m.roomId).sort()).toEqual(h.rooms.map((r) => r.room.id).sort());
    expect(await used(u)).toMatchObject({ used: 1, limit });
    await create(u, h.homeId, { name: 'İki' }).expect(limit > 1 ? 201 : 403);
  });

  it('adopt LATEST takes the newest standalone design per room only and leaves its updated_at and version alone', async () => {
    const u = await user();
    const h = await homeOf(u, 2);
    const older = await standalone(u, h.rooms[0]!.room.id, 'Eski');
    const newer = await standalone(u, h.rooms[0]!.room.id, 'Yeni');
    const before = await t.prisma.design.findUniqueOrThrow({ where: { id: newer.id } });
    const set = (await create(u, h.homeId, { name: 'Set', adopt: 'LATEST' }).expect(201)).body as SetView;
    expect(set.members.map((m) => m.designId)).toEqual([newer.id]);
    const after = await t.prisma.design.findUniqueOrThrow({ where: { id: newer.id } });
    expect(after.homeDesignId).toBe(set.id);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(after.version).toBe(before.version);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: older.id } })).homeDesignId).toBeNull();
    expect((await used(u)).used).toBe(2); // the set + the older standalone design
  });

  it('at most 5 live sets per home (the 6th is 422 HOME_LIMIT; a deleted one frees a slot; another home is unaffected)', async () => {
    const u = await user();
    const h = await homeOf(u, 1);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(((await create(u, h.homeId, { name: `S${i}` }).expect(201)).body as SetView).id);
    const sixth = await create(u, h.homeId, { name: 'S5' }).expect(422);
    expect(sixth.body).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'design sets', limit: 5 } });
    await t.http().delete(`${api}/home-designs/${ids[0]}`).set(as(u)).expect(204);
    await create(u, h.homeId, { name: 'S5' }).expect(201);
    const other = await homeOf(u, 1);
    await create(u, other.homeId).expect(201);
    expect(((await t.http().get(`${api}/homes/${h.homeId}/designs`).set(as(u)).expect(200)).body as SetView[]).map((s) => s.name)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5']);
  });

  it('two concurrent creates stay within BOTH caps (the plan quota and the 5 sets per home)', async () => {
    const free = await user('free');
    const limit = (await used(free)).limit!;
    const h = await homeOf(free, Math.max(1, limit - 1));
    for (const r of h.rooms.slice(0, limit - 1)) await standalone(free, r.room.id);
    expect((await used(free)).used).toBe(limit - 1); // exactly one unit left
    const quota = await Promise.all([create(free, h.homeId, { name: 'A' }), create(free, h.homeId, { name: 'B' })]);
    expect(quota.map((r) => r.status).sort()).toEqual([201, 403]);
    expect((await used(free)).used).toBe(limit);

    const u = await user();
    const home = await homeOf(u, 1);
    for (let i = 0; i < 4; i++) await create(u, home.homeId, { name: `S${i}` }).expect(201);
    const cap = await Promise.all([create(u, home.homeId, { name: 'X' }), create(u, home.homeId, { name: 'Y' })]);
    expect(cap.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await t.prisma.homeDesign.count({ where: { homeId: home.homeId, deletedAt: null } })).toBe(5);
  });

  it('a set create racing a standalone create, two standalone creates, and a duplicate racing a create never pass the design quota (10 rounds)', async () => {
    // S6 §4.5: every room counts, and the free plan's rooms equal its designs; the race needs one room more than the design quota,
    // so the free plan's room quota is lifted here (its design quota stays the catalogue's) and restored after.
    const restorePlan = await pinPlanLimits(t, 'user_free', { roomQuota: null });
    try {
      await designQuotaRounds();
    } finally {
      await restorePlan();
    }
  }, 240_000);

  async function designQuotaRounds() {
    for (let round = 0; round < 10; round++) {
      const free = await user('free');
      const limit = (await used(free)).limit!;
      const h = await homeOf(free, limit + 1);
      const sources: { id: string }[] = [];
      for (const r of h.rooms.slice(0, limit - 1)) sources.push(await standalone(free, r.room.id));
      expect((await used(free)).used, `round ${round}`).toBe(limit - 1); // exactly one unit left
      const spare = h.rooms[limit]!.room.id;
      const post = () => t.http().post(`${api}/designs`).set(as(free)).send({ roomId: spare, name: 'B' });
      const mode = limit > 1 ? round % 3 : round % 2;
      const results =
        mode === 0
          ? await Promise.all([create(free, h.homeId, { name: 'A' }), post()])
          : mode === 1
            ? await Promise.all([post(), post()])
            : await Promise.all([t.http().post(`${api}/designs/${sources[0]!.id}/duplicate`).set(as(free)), create(free, h.homeId, { name: 'A' })]);
      const detail = `round ${round} mode ${mode}: ${JSON.stringify(results.map((r) => [r.status, r.body?.code]))}`;
      expect(results.map((r) => r.status).sort(), detail).toEqual([201, 403]);
      expect((await used(free)).used, detail).toBe(limit);
    }
  }

  it('ensure-member is idempotent, creates an empty design under the set, and racing calls give ONE member', async () => {
    const u = await user();
    const h = await homeOf(u, 2);
    const set = (await create(u, h.homeId).expect(201)).body as SetView;
    const r0 = h.rooms[0]!;
    const results = await Promise.all([1, 2, 3, 4].map(() => ensure(u, set.id, r0.room.id)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => (r.body as { designId: string }).designId)).size).toBe(1);
    expect(results[0]!.body).toMatchObject({ roomId: r0.room.id, spaceId: r0.spaceId, version: 1, itemCount: 0 });
    const live = await t.prisma.design.findMany({ where: { homeDesignId: set.id, roomId: r0.room.id, deletedAt: null } });
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ homeId: h.homeId, userId: u.id, name: 'Yaz', itemCount: 0 });
    // A member deleted through the design route can be ensured again (a fresh one).
    await t.http().delete(`${api}/designs/${live[0]!.id}`).set(as(u)).expect(204);
    const again = (await ensure(u, set.id, r0.room.id).expect(200)).body as { designId: string };
    expect(again.designId).not.toBe(live[0]!.id);
  });

  it('ensure-member vs the delete of the home’s LAST room, both queued behind a held home lock and woken together (both orders, 10 rounds): no 5xx or deadlock, the set dies with the home', async () => {
    const u = await user();
    const HOLD_MS = 500;
    const outcomes = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const h = await homeOf(u, 1);
      const set = (await create(u, h.homeId).expect(201)).body as SetView;
      const roomId = h.rooms[0]!.room.id;
      const timed = <T extends { status: number; body: unknown }>(request: PromiseLike<T>, since: number) => Promise.resolve(request).then((r) => ({ status: r.status, body: r.body, waited: Date.now() - since }));
      // A raw transaction holds the home row (the lock both requests need first) while both requests are fired, so they provably overlap: both wait
      // for it and are woken together. Even rounds queue ensure first, odd rounds the delete first (the order the lock queue then serves them in).
      const fired = await t.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM homes WHERE id = ${h.homeId} FOR NO KEY UPDATE`;
          const since = Date.now();
          const startEnsure = () => timed(ensure(u, set.id, roomId), since);
          const startDelete = () => timed(t.http().delete(`${api}/rooms/${roomId}`).set(as(u)), since);
          const first = i % 2 === 0 ? startEnsure() : startDelete();
          await new Promise((r) => setTimeout(r, 80));
          const second = i % 2 === 0 ? startDelete() : startEnsure();
          await tx.$executeRaw`SELECT pg_sleep(${HOLD_MS / 1000})`;
          return { first, second };
        },
        { timeout: 20_000 },
      );
      const [a, b] = await Promise.all([fired.first, fired.second]);
      const put = i % 2 === 0 ? a : b;
      const del = i % 2 === 0 ? b : a;
      expect(put.status, `round ${i}: ensure ${put.status} ${JSON.stringify(put.body)}`).not.toBeGreaterThanOrEqual(500);
      expect([200, 404], `round ${i}: ensure ${put.status} ${JSON.stringify(put.body)}`).toContain(put.status);
      expect([204], `round ${i}: delete ${del.status} ${JSON.stringify(del.body)}`).toContain(del.status);
      // both requests were queued behind the held lock: neither came back before it was released
      expect(put.waited, `round ${i}: ensure did not wait`).toBeGreaterThanOrEqual(HOLD_MS - 150);
      expect(del.waited, `round ${i}: delete did not wait`).toBeGreaterThanOrEqual(HOLD_MS - 150);
      outcomes.add(`ensure ${put.status}`);
      expect((await t.prisma.homeDesign.findUniqueOrThrow({ where: { id: set.id } })).deletedAt, `round ${i}`).not.toBeNull();
      expect(await t.prisma.design.count({ where: { roomId, deletedAt: null } }), `round ${i}`).toBe(0);
    }
    expect([...outcomes].sort()).toEqual(['ensure 200', 'ensure 404']);
  }, 120_000);

  it('deleting a room soft-deletes its member and keeps the set; deleting the last room deletes the set', async () => {
    const u = await user();
    const h = await homeOf(u, 2);
    const set = (await create(u, h.homeId, { name: 'Set' }).expect(201)).body as SetView;
    for (const r of h.rooms) await ensure(u, set.id, r.room.id).expect(200);
    await t.http().delete(`${api}/rooms/${h.rooms[0]!.room.id}`).set(as(u)).expect(204);
    expect((await getSet(u, set.id)).members.map((m) => m.roomId)).toEqual([h.rooms[1]!.room.id]);
    await ensure(u, set.id, h.rooms[0]!.room.id).expect(404); // a deleted room is not a room of the home
    await t.http().delete(`${api}/rooms/${h.rooms[1]!.room.id}`).set(as(u)).expect(204);
    await t.http().get(`${api}/home-designs/${set.id}`).set(as(u)).expect(404);
    await t.http().get(`${api}/homes/${h.homeId}/designs`).set(as(u)).expect(404);
    expect((await used(u)).used).toBe(0);
  });

  it('rename, delete (the set and its live members go; the room and its standalone designs stay) and the list', async () => {
    const u = await user();
    const h = await homeOf(u, 1);
    const roomId = h.rooms[0]!.room.id;
    const loose = await standalone(u, roomId);
    const set = (await create(u, h.homeId, { name: 'Yaz' }).expect(201)).body as SetView;
    const member = (await ensure(u, set.id, roomId).expect(200)).body as { designId: string };
    const renamed = (await t.http().patch(`${api}/home-designs/${set.id}`).set(as(u)).send({ name: 'Kış' }).expect(200)).body as SetView;
    expect(renamed.name).toBe('Kış');
    expect(renamed.members).toHaveLength(1);
    await t.http().delete(`${api}/home-designs/${set.id}`).set(as(u)).expect(204);
    await t.http().delete(`${api}/home-designs/${set.id}`).set(as(u)).expect(404);
    await t.http().patch(`${api}/home-designs/${set.id}`).set(as(u)).send({ name: 'x' }).expect(404);
    await ensure(u, set.id, roomId).expect(404);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: member.designId } })).deletedAt).not.toBeNull();
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: loose.id } })).deletedAt).toBeNull();
    expect((await t.http().get(`${api}/homes/${h.homeId}/designs`).set(as(u)).expect(200)).body).toEqual([]);
    expect((await used(u)).used).toBe(1);
  });

  it('a foreign user, an unknown id and a room of another home are all 404 (nothing leaks, nothing is locked for the stranger)', async () => {
    const owner = await user();
    const stranger = await user();
    const h = await homeOf(owner, 1);
    const set = (await create(owner, h.homeId).expect(201)).body as SetView;
    const mine = h.rooms[0]!;
    const theirs = await homeOf(stranger, 1);
    const level = h.levelId;
    await create(stranger, h.homeId).expect(404);
    await t.http().get(`${api}/homes/${h.homeId}/designs`).set(as(stranger)).expect(404);
    await t.http().get(`${api}/home-designs/${set.id}`).set(as(stranger)).expect(404);
    await t.http().patch(`${api}/home-designs/${set.id}`).set(as(stranger)).send({ name: 'x' }).expect(404);
    await t.http().delete(`${api}/home-designs/${set.id}`).set(as(stranger)).expect(404);
    await ensure(stranger, set.id, mine.room.id).expect(404);
    await ensure(stranger, set.id, theirs.rooms[0]!.room.id).expect(404);
    await t.http().get(`${api}/home-designs/${set.id}/contents?levelId=${level}`).set(as(stranger)).expect(404);
    // the owner: unknown ids, and a room that is not in the set's home
    await create(owner, randomUUID()).expect(404);
    await t.http().get(`${api}/home-designs/${randomUUID()}`).set(as(owner)).expect(404);
    await ensure(owner, set.id, randomUUID()).expect(404);
    const second = await homeOf(owner, 1);
    await ensure(owner, set.id, second.rooms[0]!.room.id).expect(404);
    await t.http().get(`${api}/home-designs/${set.id}/contents?levelId=${second.levelId}`).set(as(owner)).expect(404);
    expect(await t.prisma.design.count({ where: { homeDesignId: set.id } })).toBe(0);
  });

  it('moveSpace soft-deletes the source home’s sets and frees the moved room’s design from its set', async () => {
    const u = await user();
    const a = await homeOf(u, 1);
    const b = await homeOf(u, 1);
    const roomA = a.rooms[0]!.room.id;
    const setA = (await create(u, a.homeId, { name: 'Kaynak' }).expect(201)).body as SetView;
    const member = (await ensure(u, setA.id, roomA).expect(200)).body as { designId: string };
    const setB = (await create(u, b.homeId, { name: 'Hedef' }).expect(201)).body as SetView;
    expect((await used(u)).used).toBe(2);
    await t.http().post(`${api}/homes/${b.homeId}/spaces/move`).set(as(u)).send({ roomId: roomA, levelId: b.levelId, x: 5, z: 0 }).expect(200);
    expect((await t.prisma.homeDesign.findUniqueOrThrow({ where: { id: setA.id } })).deletedAt).not.toBeNull();
    expect((await t.prisma.homeDesign.findUniqueOrThrow({ where: { id: setB.id } })).deletedAt).toBeNull();
    expect(await t.prisma.design.findUniqueOrThrow({ where: { id: member.designId } })).toMatchObject({ homeId: b.homeId, homeDesignId: null, deletedAt: null });
    await t.http().get(`${api}/home-designs/${setA.id}`).set(as(u)).expect(404);
    expect((await getSet(u, setB.id)).members).toEqual([]);
    expect((await used(u)).used).toBe(2); // the target set + the moved (now standalone) design
  });

  it('sweepUser (any home list) soft-deletes the sets of a home whose rooms were deleted around the API', async () => {
    const u = await user();
    const h = await homeOf(u, 2);
    const set = (await create(u, h.homeId).expect(201)).body as SetView;
    await ensure(u, set.id, h.rooms[0]!.room.id).expect(200);
    await t.prisma.room.updateMany({ where: { id: { in: h.rooms.map((r) => r.room.id) } }, data: { deletedAt: new Date() } });
    // Before the sweep the home is still live but the set is already not a unit (no live space is left, reads hide it)...
    await t.http().get(`${api}/homes`).set(as(u)).expect(200); // ... the list sweeps the user
    expect((await t.prisma.home.findUniqueOrThrow({ where: { id: h.homeId } })).deletedAt).not.toBeNull();
    expect((await t.prisma.homeDesign.findUniqueOrThrow({ where: { id: set.id } })).deletedAt).not.toBeNull();
    await t.http().get(`${api}/home-designs/${set.id}`).set(as(u)).expect(404);
  });

  it('a P3-4d merge of a room whose member design is empty keeps the set and A’s member; B’s empty member goes with B', async () => {
    const u = await user();
    const a = await room(u, { name: 'Koridor', kind: 'CORRIDOR', floorPolygon: rect(6, 5), homeName: 'Evim' });
    const b = await room(u, { homeId: a.homeId, name: 'Küçük', floorPolygon: rect(2, 2), x: 0, z: 1 });
    const set = (await create(u, a.homeId).expect(201)).body as SetView;
    const memberA = (await ensure(u, set.id, a.room.id).expect(200)).body as { designId: string };
    const memberB = (await ensure(u, set.id, b.room.id).expect(200)).body as { designId: string };
    const homeNow = (await t.http().get(`${api}/homes/${a.homeId}`).set(as(u)).expect(200)).body as { updatedAt: string };
    const merged = await t.http().post(`${api}/homes/${a.homeId}/spaces/${b.spaceId}/merge`).set(as(u)).send({ intoSpaceId: a.spaceId, baseUpdatedAt: homeNow.updatedAt });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    expect((await t.prisma.homeDesign.findUniqueOrThrow({ where: { id: set.id } })).deletedAt).toBeNull();
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: memberA.designId } })).deletedAt).toBeNull();
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: memberB.designId } })).deletedAt).not.toBeNull();
    expect((await getSet(u, set.id)).members.map((m) => m.designId)).toEqual([memberA.designId]);
  });

  it('account deletion soft-deletes the sets and blanks every set name (also a set deleted earlier); the hard delete cascades through the composite key', async () => {
    const u = await user();
    const h = await homeOf(u, 1);
    const live = (await create(u, h.homeId, { name: 'Gizli yaz' }).expect(201)).body as SetView;
    const gone = (await create(u, h.homeId, { name: 'Gizli kış' }).expect(201)).body as SetView;
    await ensure(u, live.id, h.rooms[0]!.room.id).expect(200);
    await t.http().delete(`${api}/home-designs/${gone.id}`).set(as(u)).expect(204);
    await t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password }).expect(202);
    const rows = await t.prisma.homeDesign.findMany({ where: { userId: u.id } });
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.name).toBe('');
      expect(r.deletedAt).not.toBeNull();
    }
    expect(await t.prisma.design.count({ where: { userId: u.id, deletedAt: null } })).toBe(0);
    await t.prisma.user.delete({ where: { id: u.id } }); // what the 30-day job ends with: user -> rooms, homes, designs, sets in one statement
    expect(await t.prisma.homeDesign.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.design.count({ where: { userId: u.id } })).toBe(0);
  });

  it('account deletion racing an ensure-member that holds the set row leaves no live member design (the design step runs after the set step)', async () => {
    const u = await user();
    const h = await homeOf(u, 1);
    const set = (await create(u, h.homeId, { name: 'Yaz' }).expect(201)).body as SetView;
    const roomId = h.rooms[0]!.room.id;
    // What ensure-member does, left uncommitted for a while: the set row FOR NO KEY UPDATE, then the member insert.
    const held = await t.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM home_designs WHERE id = ${set.id} FOR NO KEY UPDATE`;
        await tx.design.create({ data: { userId: u.id, roomId, homeId: h.homeId, homeDesignId: set.id, name: 'Yaz', scene: {}, itemCount: 0 } });
        const request = Promise.resolve(t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password })).then((r) => r);
        await new Promise((r) => setTimeout(r, 500)); // the deletion has run its design step and waits for the set row
        return { request }; // wrapped: returning the bare promise would make the transaction wait for it
      },
      { timeout: 20_000 },
    );
    expect((await held.request).status).toBe(202);
    expect(await t.prisma.design.count({ where: { userId: u.id, deletedAt: null } })).toBe(0);
    expect(await t.prisma.homeDesign.count({ where: { userId: u.id, deletedAt: null } })).toBe(0);
  });

  describe('GET /home-designs/:id/contents (raw scan, this set’s edits)', () => {
    const obj = (category: string, x: number, z: number) => ({
      category, rawCategory: category.split('.')[1], anchor: 'FLOOR', width: 1, depth: 0.6, height: 0.8,
      position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false,
    });
    type Cap = { homeId: string; levelId: string; spaceId: string; roomId: string; ids: string[] };
    async function scanned(u: User, over: Record<string, unknown> = {}): Promise<Cap> {
      const res = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(body({ floorPolygon: rect(8, 8), capturedObjects: [obj('seating.sofa', 2, 2), obj('tables.dining', 5, 5)], ...over })).expect(201)).body as
        { homeId: string; levelId: string; spaceId: string; room: { id: string; document: { capturedObjects: { id: string }[] } } };
      return { homeId: res.homeId, levelId: res.levelId, spaceId: res.spaceId, roomId: res.room.id, ids: res.room.document.capturedObjects.map((o) => o.id) };
    }
    type Contents = { rooms: { spaceId: string; objects: { i: string }[] }[] };
    const url = (setId: string, levelId: string) => `${api}/home-designs/${setId}/contents?levelId=${levelId}`;
    const hide = async (u: User, designId: string, capturedId: string) => {
      const d = (await t.http().get(`${api}/designs/${designId}`).set(as(u)).expect(200)).body as { version: number; scene: Record<string, unknown> };
      await t.http().put(`${api}/designs/${designId}`).set(as(u)).send({ baseVersion: d.version, scene: { ...d.scene, capturedEdits: [{ capturedId, hidden: true }] } }).expect(200);
    };

    it('401; a missing or malformed level is 400; headers; 304 on repeat; the legacy route keeps its own tag recipe', async () => {
      await t.http().get(url(randomUUID(), randomUUID())).expect(401);
      const u = await user();
      const c = await scanned(u);
      const set = (await create(u, c.homeId).expect(201)).body as SetView;
      await t.http().get(`${api}/home-designs/${set.id}/contents`).set(as(u)).expect(400);
      await t.http().get(`${api}/home-designs/${set.id}/contents?levelId=nope`).set(as(u)).expect(400);
      const first = await t.http().get(url(set.id, c.levelId)).set(as(u)).expect(200);
      expect((first.body as Contents).rooms[0]!.objects.map((o) => o.i).sort()).toEqual([...c.ids].sort());
      expect(first.headers['cache-control']).toBe('private, no-cache');
      const etag = first.headers.etag as string;
      expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
      const same = await t.http().get(url(set.id, c.levelId)).set(as(u)).set('If-None-Match', etag).expect(304);
      expect(same.text).toBe('');
      expect(same.headers.etag).toBe(etag);
      await t.http().get(url(set.id, c.levelId)).set(as(u)).set('If-None-Match', `W/${etag}`).expect(304);
      await t.http().get(url(set.id, c.levelId)).set(as(u)).set('If-None-Match', '"stale"').expect(200);
      const legacy = await t.http().get(`${api}/homes/${c.homeId}/contents?levelId=${c.levelId}`).set(as(u)).expect(200);
      expect(legacy.headers.etag).not.toBe(etag); // its own recipe and version (v1 vs hd1)
    });

    it('the tag moves when a member is saved or ensured, and not on another set, a standalone design or a rename; a room without a member shows the raw scan', async () => {
      const u = await user();
      const c1 = await scanned(u);
      const c2 = await scanned(u, { homeId: c1.homeId, name: 'İkinci', x: 10 });
      const set = (await create(u, c1.homeId, { name: 'A' }).expect(201)).body as SetView;
      const other = (await create(u, c1.homeId, { name: 'B' }).expect(201)).body as SetView;
      const tag = async () => ((await t.http().get(url(set.id, c1.levelId)).set(as(u)).expect(200)).headers.etag as string);
      const t0 = await tag();
      const memberOfOther = (await ensure(u, other.id, c1.roomId).expect(200)).body as { designId: string };
      await hide(u, memberOfOther.designId, c1.ids[0]!);
      const loose = await standalone(u, c2.roomId);
      await hide(u, loose.id, c2.ids[0]!);
      await t.http().patch(`${api}/home-designs/${set.id}`).set(as(u)).send({ name: 'A2' }).expect(200);
      expect(await tag()).toBe(t0); // nothing of this set changed; a hidden object of ANOTHER set's / a standalone design shows no edit here
      const raw = (await t.http().get(url(set.id, c1.levelId)).set(as(u)).expect(200)).body as Contents;
      expect(raw.rooms.flatMap((r) => r.objects.map((o) => o.i)).sort()).toEqual([...c1.ids, ...c2.ids].sort());

      const m1 = (await ensure(u, set.id, c1.roomId).expect(200)).body as { designId: string };
      const t1 = await tag();
      expect(t1).not.toBe(t0); // ensure-member
      await hide(u, m1.designId, c1.ids[0]!);
      const t2 = await tag();
      expect(t2).not.toBe(t1); // member save
      await t.http().get(url(set.id, c1.levelId)).set(as(u)).set('If-None-Match', t1).expect(200);
      await t.http().get(url(set.id, c1.levelId)).set(as(u)).set('If-None-Match', t2).expect(304);
      const edited = (await t.http().get(url(set.id, c1.levelId)).set(as(u)).expect(200)).body as Contents;
      const shown = edited.rooms.flatMap((r) => r.objects.map((o) => o.i));
      expect(shown).not.toContain(c1.ids[0]); // this set's member hides it
      expect(shown).toContain(c2.ids[0]); // c2 has no member in this set: raw scan, although a standalone design hides the object
    });
  });

  // P3-7 S3: the member designs' placed items as boxes in the set contents route.
  describe('GET /home-designs/:id/contents (design items as boxes)', () => {
    let vendorEmail: string;
    let vendorProfileId: string;
    let categoryId: string;
    const prod: Record<'sofa' | 'tiny' | 'radiator' | 'table' | 'floorFin' | 'ege', string> = { sofa: '', tiny: '', radiator: '', table: '', floorFin: '', ege: '' };
    const stamp = unique('hdbox');

    beforeAll(async () => {
      const v = await registerVendor(t, `HdBox ${stamp}`);
      vendorEmail = v.email;
      const admin = await adminToken(t);
      const me = await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200);
      vendorProfileId = me.body.id as string;
      await t.http().post(`${api}/admin/vendors/${vendorProfileId}/approve`).set(bearer(admin)).send({}).expect(201);
      categoryId = (await t.prisma.category.create({ data: { name: `Kutu ${stamp}`, slug: `kutu-${stamp}`, depth: 2 } })).id;
      const make = async (key: keyof typeof prod, dims: [number, number, number], extra: Record<string, unknown> = {}) => {
        prod[key] = (await t.prisma.product.create({
          data: { vendorId: vendorProfileId, categoryId, name: `${key} ${stamp}`, slug: `${key}-${stamp}`, status: 'ACTIVE', price: 100, width: dims[0], depth: dims[1], height: dims[2], ...extra } as never,
        })).id;
      };
      await make('sofa', [2, 0.9, 0.8]);
      await make('tiny', [0.2, 0.2, 0.2]);
      await make('table', [1.2, 0.7, 0.75]);
      // PRO-V1-3: listed 228×98×85 cm, but its current model measures 2.40 × 1.05 × 0.90 m (the engine places by the model).
      await make('ege', [2.28, 0.98, 0.85]);
      await t.prisma.asset3D.create({
        data: { productId: prod.ege, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-ege.glb`, version: 1, status: 'VALIDATED', isCurrent: true, boundsWidth: 2.4, boundsDepth: 1.05, boundsHeight: 0.9 },
      });
      await make('floorFin', [1, 1, 0.01], { kind: 'SURFACE', price: 40, surface: { create: { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 0.6, repeatHeight: 0.6, colorMapUrl: 'https://example.invalid/c.jpg' } } });
      await make('radiator', [0.8, 0.1, 0.6], {
        paramSpec: { create: { axes: [{ axis: 'width', min: 0.4, max: 2, step: 0.1, default: 0.8, mode: 'SCALE' }], hostKinds: [], priceUnit: 'PIECE', basePrice: 0 } },
      });
    });
    afterAll(async () => {
      if (!t) return;
      await t.prisma.product.deleteMany({ where: { vendorId: vendorProfileId } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
      await t.prisma.user.deleteMany({ where: { email: vendorEmail } });
    });

    const item = (id: string, productId: string, over: Record<string, unknown> = {}) => ({
      id, productId, variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...over,
    });
    const seed = async (designId: string, patch: Record<string, unknown>) => {
      const row = await t.prisma.design.findUniqueOrThrow({ where: { id: designId } });
      await t.prisma.design.update({ where: { id: designId }, data: { scene: { ...(row.scene as Record<string, unknown>), ...patch } as unknown as Prisma.InputJsonValue } });
    };
    type Box = { i: string; c: string; x: number; y: number; z: number; w: number; d: number; h: number; r: number };
    type Body = { truncated: number; skipped: Record<string, number>; rooms: { spaceId: string; objects: Box[] }[] };
    const contents = (u: User, setId: string, levelId: string) => t.http().get(`${api}/home-designs/${setId}/contents?levelId=${levelId}`).set(as(u));
    async function scene2(u: User) {
      const res = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(body({
        floorPolygon: rect(8, 8),
        capturedObjects: [
          { category: 'seating.sofa', rawCategory: 'sofa', anchor: 'FLOOR', width: 1, depth: 0.6, height: 0.8, position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: false },
          { category: 'tables.dining', rawCategory: 'dining', anchor: 'FLOOR', width: 1, depth: 0.6, height: 0.8, position: { x: 5, y: 0, z: 5 }, rotationY: 0, visible: true, userCorrected: false },
        ],
      })).expect(201)).body as { homeId: string; levelId: string; spaceId: string; room: { id: string; document: { capturedObjects: { id: string }[] } } };
      const set = (await create(u, res.homeId).expect(201)).body as SetView;
      const member = (await ensure(u, set.id, res.room.id).expect(200)).body as { designId: string };
      return { ...res, set, designId: member.designId, ids: res.room.document.capturedObjects.map((o) => o.id) };
    }

    it('a member with items shows them as boxes at their own size (plain, stretched, configured run member, wall item), a hidden scanned object is not drawn', async () => {
      const u = await user();
      const c = await scene2(u);
      await seed(c.designId, {
        items: [
          item('plain', prod.sofa, { position: { x: 4, y: 0, z: 6 }, rotationY: 0.3 }),
          item('stretched', prod.radiator, { position: { x: 1, y: 0.1, z: 1 }, params: { width: 1.26 } }),
          item('config', prod.sofa, { position: { x: 6, y: 0, z: 2 }, runId: 'run-1', rotationY: 1.5, config: { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} } }),
          item('wall', prod.table, { anchor: 'WALL', wallIndex: 0, position: { x: 4, y: 1.2, z: 0.05 }, rotationY: 2.2 }),
          item('lamp', prod.tiny, { anchor: 'CEILING', position: { x: 4, y: 2.2, z: 4 } }),
          item('ghost', randomUUID()),
        ],
        capturedEdits: [{ capturedId: c.ids[0]!, hidden: true }],
      });
      const res = await contents(u, c.set.id, c.levelId).expect(200);
      const b = res.body as Body;
      const boxes = new Map(b.rooms.flatMap((r) => r.objects).map((o) => [o.i, o]));
      expect([...boxes.keys()].sort()).toEqual([c.ids[1], 'config', 'plain', 'stretched', 'wall'].sort());
      expect(boxes.get('plain')).toMatchObject({ c: 'unknown', x: 4, y: 0, z: 6, w: 2, d: 0.9, h: 0.8, r: 0.3 });
      expect(boxes.get('stretched')).toMatchObject({ w: 1.3, d: 0.1, h: 0.6, y: 0.1 }); // 1.26 snapped to the 0.1 grid
      expect(boxes.get('config')).toMatchObject({ w: 0.6, d: 0.56, h: 0.72, r: 1.5 });
      expect(boxes.get('wall')).toMatchObject({ w: 1.2, d: 0.7, h: 0.75, y: 1.2, r: 0 }); // y is the bottom; a wall item faces into the room
      expect(b.skipped).toMatchObject({ hidden: 1, ceiling: 1, size: 1 });
      expect(b.truncated).toBe(0);
    });

    it('a vendor product size change moves the ETag and the box; the old tag no longer answers 304', async () => {
      const u = await user();
      const c = await scene2(u);
      await seed(c.designId, { items: [item('plain', prod.table, { position: { x: 4, y: 0, z: 6 } })] });
      const first = await contents(u, c.set.id, c.levelId).expect(200);
      const tag = first.headers.etag as string;
      await contents(u, c.set.id, c.levelId).set('If-None-Match', tag).expect(304);
      try {
        await t.prisma.product.update({ where: { id: prod.table }, data: { width: 1.5 } });
        const after = await contents(u, c.set.id, c.levelId).set('If-None-Match', tag).expect(200);
        expect(after.headers.etag).not.toBe(tag);
        expect((after.body as Body).rooms.flatMap((r) => r.objects).find((o) => o.i === 'plain')).toMatchObject({ w: 1.5 });
        await contents(u, c.set.id, c.levelId).set('If-None-Match', after.headers.etag as string).expect(304);
      } finally {
        await t.prisma.product.update({ where: { id: prod.table }, data: { width: 1.2 } });
      }
    });

    it('items and scan boxes share ONE cap of 400 (largest volume first), truncated counts the rest', async () => {
      const u = await user();
      const c = await scene2(u);
      const many = Array.from({ length: 400 }, (_, n) => item(`t${n}`, prod.tiny, { position: { x: 0.5 + (n % 20) * 0.35, y: 0, z: 0.5 + Math.floor(n / 20) * 0.35 } }));
      await seed(c.designId, { items: [...many, item('big', prod.sofa, { position: { x: 4, y: 0, z: 7 } })] });
      const b = (await contents(u, c.set.id, c.levelId).expect(200)).body as Body;
      const all = b.rooms.flatMap((r) => r.objects);
      expect(all).toHaveLength(400);
      expect(b.truncated).toBe(403 - 400); // 2 scan objects + 401 items
      const ids = all.map((o) => o.i);
      expect(ids).toContain('big');
      for (const id of c.ids) expect(ids).toContain(id);
    });

    it('a room without a member still shows only the raw scan (no items of any design)', async () => {
      const u = await user();
      const c = await scene2(u);
      const other = (await create(u, c.homeId, { name: 'Boş' }).expect(201)).body as SetView; // a set with no member for the room
      const standaloneDesign = await standalone(u, c.room.id);
      await seed(standaloneDesign.id, { items: [item('loose', prod.sofa)] });
      const b = (await contents(u, other.id, c.levelId).expect(200)).body as Body;
      expect(b.rooms.flatMap((r) => r.objects.map((o) => o.i)).sort()).toEqual([...c.ids].sort());
    });

    // PRO-V1-3: the furniture layout plan's data.
    describe('GET /home-designs/:id/furniture', () => {
      type Furn = { spaceId: string; itemId: string; productId: string; variantId: string | null; name: string; variantName: string | null; vendorName: string | null; x: number; y: number; z: number; w: number; d: number; h: number; r: number };
      type FurnBody = { homeDesignId: string; items: Furn[]; skipped: { unknownProduct: number } };
      const furniture = (u: User, setId: string) => t.http().get(`${api}/home-designs/${setId}/furniture`).set(as(u));

      it('acceptance: every drawable product with its room, position, yaw, product size, name and vendor; guests, ceiling items and doors left out, deleted products counted', async () => {
        const u = await user();
        const c = await scene2(u);
        await seed(c.designId, {
          items: [
            item('plain', prod.sofa, { position: { x: 4, y: 0, z: 6 }, rotationY: 0.3 }),
            item('wall', prod.table, { anchor: 'WALL', wallIndex: 0, position: { x: 4, y: 1.2, z: 0.05 }, rotationY: 2.2 }),
            item('guest', prod.tiny, { anchor: 'SURFACE', parentItemId: 'plain', position: { x: 4, y: 0.8, z: 6 } }),
            item('lamp', prod.tiny, { anchor: 'CEILING', position: { x: 4, y: 2.2, z: 4 } }),
            item('ghost', randomUUID()),
          ],
        });
        const b = (await furniture(u, c.set.id).expect(200)).body as FurnBody;
        expect(b.homeDesignId).toBe(c.set.id);
        expect(b.items.map((i) => i.itemId).sort()).toEqual(['plain', 'wall']);
        expect(b.items.find((i) => i.itemId === 'plain')).toEqual({
          spaceId: c.spaceId, itemId: 'plain', productId: prod.sofa, variantId: null, name: `sofa ${stamp}`, variantName: null, vendorName: `HdBox ${stamp}`,
          x: 4, y: 0, z: 6, w: 2, d: 0.9, h: 0.8, r: 0.3,
        });
        expect(b.items.find((i) => i.itemId === 'wall')).toMatchObject({ y: 1.2, r: 0, w: 1.2, d: 0.7, h: 0.75 }); // faces into the room
        expect(b.skipped).toEqual({ unknownProduct: 1 });
      });

      it('draws and lists the catalogue size (228×98×85), not the measured model size the 3D home view uses (240×105×90)', async () => {
        const u = await user();
        const c = await scene2(u);
        await seed(c.designId, { items: [item('ege', prod.ege, { position: { x: 4, y: 0, z: 6 } })] });
        const b = (await furniture(u, c.set.id).expect(200)).body as FurnBody;
        expect(b.items.find((i) => i.itemId === 'ege')).toMatchObject({ w: 2.28, d: 0.98, h: 0.85, x: 4, z: 6 });
        // The home view's box is the model: the plan differs from it in size only, on purpose.
        const view = (await contents(u, c.set.id, c.levelId).expect(200)).body as Body;
        expect(view.rooms.flatMap((r) => r.objects).find((o) => o.i === 'ege')).toMatchObject({ w: 2.4, d: 1.05, h: 0.9 });
      });

      it('another user, an unknown set and a missing token get 404 / 404 / 401; a room without a member contributes nothing', async () => {
        const u = await user();
        const stranger = await user();
        const c = await scene2(u);
        await seed(c.designId, { items: [item('plain', prod.sofa)] });
        await furniture(stranger, c.set.id).expect(404);
        await furniture(u, randomUUID()).expect(404);
        await t.http().get(`${api}/home-designs/${c.set.id}/furniture`).expect(401);
        const other = (await create(u, c.homeId, { name: 'Boş' }).expect(201)).body as SetView;
        const loose = await standalone(u, c.room.id);
        await seed(loose.id, { items: [item('loose', prod.sofa)] });
        expect(((await furniture(u, other.id).expect(200)).body as FurnBody).items).toEqual([]);
      });
    });

    describe('GET /home-designs/:id/cost', () => {
      type CostBody = {
        homeDesignId: string; currency: string; total: number; itemCount: number; unpriced: string[];
        rooms: { roomId: string; designId: string; itemCount: number; total: number; cost: { total: number; lines: unknown[]; vendors: { acceptsInquiries?: boolean }[] } }[];
        vendors: { vendorId: string; itemCount: number; subtotal: number; acceptsInquiries: boolean }[];
        lines: { productId: string; quantity: number; subtotal: number; roomIds: string[] }[];
        surfaceLines: { productId: string; area: number; total: number; roomIds: string[] }[];
      };
      const costOf = (u: User, setId: string, rooms?: string) => t.http().get(`${api}/home-designs/${setId}/cost${rooms === undefined ? '' : `?rooms=${rooms}`}`).set(as(u));
      /** A home of three rooms; rooms 0 and 1 get a member with items and a floor finish, room 2 none. */
      async function costHome(u: User) {
        const h = await homeOf(u, 3);
        const set = (await create(u, h.homeId, { name: 'Maliyet' }).expect(201)).body as SetView;
        const members: string[] = [];
        for (const [n, r] of h.rooms.slice(0, 2).entries()) {
          const m = (await ensure(u, set.id, r.room.id).expect(200)).body as { designId: string };
          members.push(m.designId);
          await seed(m.designId, {
            items: [
              item('a', prod.sofa, { position: { x: 2, y: 0, z: 1.5 } }),
              item('b', prod.table, { position: { x: 1, y: 0, z: 1 }, variantId: null }),
              ...(n === 0 ? [item('c', prod.sofa, { position: { x: 3, y: 0, z: 1 }, config: { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} } })] : []),
            ],
            floor: { key: 'floor/fayans', productId: prod.floorFin },
          });
        }
        return { ...h, set, members };
      }

      it('401; the total is the sum of each member’s own GET /designs/:id cost, and each room’s cost IS that cost', async () => {
        await t.http().get(`${api}/home-designs/${randomUUID()}/cost`).expect(401);
        const u = await user();
        const c = await costHome(u);
        const res = (await costOf(u, c.set.id).expect(200)).body as CostBody;
        expect(res.homeDesignId).toBe(c.set.id);
        expect(res.rooms.map((r) => r.designId)).toEqual(c.members); // room 2 has no member: omitted
        let sum = 0;
        for (const [n, designId] of c.members.entries()) {
          const own = (await t.http().get(`${api}/designs/${designId}`).set(as(u)).expect(200)).body as { cost: Record<string, unknown> & { total: number } };
          expect(res.rooms[n]!.cost, `room ${n}`).toEqual(own.cost);
          sum += own.cost.total;
        }
        expect(sum).toBeGreaterThan(0);
        expect(res.total).toBeCloseTo(sum, 2);
        expect(res.rooms.reduce((a, r) => a + r.total, 0)).toBeCloseTo(res.total, 2);
        // merged: both rooms hold a sofa and a table (one more sofa in room 0 is configured: unpriced, never a line)
        expect(res.lines.find((l) => l.productId === prod.sofa)).toMatchObject({ quantity: 2, roomIds: [c.rooms[0]!.room.id, c.rooms[1]!.room.id] });
        expect(res.lines.find((l) => l.productId === prod.table)).toMatchObject({ quantity: 2 });
        expect(res.surfaceLines).toHaveLength(1);
        expect(res.surfaceLines[0]).toMatchObject({ productId: prod.floorFin, roomIds: [c.rooms[0]!.room.id, c.rooms[1]!.room.id] });
        expect(res.vendors).toHaveLength(1);
        expect(res.vendors[0]!.acceptsInquiries).toBe(true);
        expect(res.unpriced).toContain('c');
        expect(res.itemCount).toBe(res.rooms.reduce((a, r) => a + r.itemCount, 0));
      });

      it('?rooms= narrows to those rooms; a room of the home without a member is omitted; a room outside the home, a foreign set and a malformed list are refused', async () => {
        const u = await user();
        const c = await costHome(u);
        const only = (await costOf(u, c.set.id, c.rooms[1]!.room.id).expect(200)).body as CostBody;
        expect(only.rooms.map((r) => r.roomId)).toEqual([c.rooms[1]!.room.id]);
        const all = (await costOf(u, c.set.id).expect(200)).body as CostBody;
        expect(only.total).toBe(all.rooms[1]!.total);
        const withEmpty = (await costOf(u, c.set.id, `${c.rooms[0]!.room.id},${c.rooms[2]!.room.id}`).expect(200)).body as CostBody;
        expect(withEmpty.rooms.map((r) => r.roomId)).toEqual([c.rooms[0]!.room.id]); // room 2 has no member
        expect(((await costOf(u, c.set.id, '').expect(200)).body as CostBody).rooms).toHaveLength(2);
        const elsewhere = await room(u); // another home of the same user
        await costOf(u, c.set.id, elsewhere.room.id).expect(404);
        await costOf(u, c.set.id, `${c.rooms[0]!.room.id},${elsewhere.room.id}`).expect(404);
        await costOf(u, c.set.id, randomUUID()).expect(404);
        await costOf(u, c.set.id, 'not-a-uuid').expect(400);
        const stranger = await user();
        await costOf(stranger, c.set.id).expect(404);
        await costOf(u, randomUUID()).expect(404);
        // a deleted room is no longer a room of the home
        await t.http().delete(`${api}/rooms/${c.rooms[2]!.room.id}`).set(as(u)).expect(204);
        await costOf(u, c.set.id, c.rooms[2]!.room.id).expect(404);
      });

      it('an empty set costs nothing; a set whose member design is deleted drops that room', async () => {
        const u = await user();
        const h = await homeOf(u, 1);
        const set = (await create(u, h.homeId).expect(201)).body as SetView;
        expect(((await costOf(u, set.id).expect(200)).body as CostBody)).toMatchObject({ total: 0, itemCount: 0, rooms: [], lines: [], surfaceLines: [], vendors: [] });
        const m = (await ensure(u, set.id, h.rooms[0]!.room.id).expect(200)).body as { designId: string };
        expect(((await costOf(u, set.id).expect(200)).body as CostBody).rooms).toHaveLength(1);
        await t.http().delete(`${api}/designs/${m.designId}`).set(as(u)).expect(204);
        expect(((await costOf(u, set.id).expect(200)).body as CostBody).rooms).toHaveLength(0);
      });
    });
  });
});
