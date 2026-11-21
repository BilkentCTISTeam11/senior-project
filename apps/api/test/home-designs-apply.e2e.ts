import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import type { Prisma } from '../src/generated/prisma/client';

/**
 * P3-7 S6 (docs/tasks/mobile/P3-7-home-wide-design.md §5.2, Rev 4 item 3): `POST /home-designs/:id/apply`, the bulk finish. Run only with the
 * isolated e2e wrapper (DB keyif_*_e2e).
 */
describe('home design apply (bulk finish)', () => {
  let t: TestApp;
  let blockProductId: string | null = null;
  const users: string[] = [];
  const api = '/api/v1';
  const ZONES = { 'x-scene-capabilities': 'design-zones-v1' };

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(): Promise<User> {
    const u = await registerUser(t);
    await t.http().post(`${api}/users/me/plan`).set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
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
  async function room(u: User, over: Record<string, unknown> = {}): Promise<Saved> {
    return (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(body(over)).expect(201)).body as Saved;
  }
  async function homeOf(u: User, n: number) {
    const first = await room(u, { name: 'Oda 1' });
    const rooms = [first];
    for (let i = 1; i < n; i++) rooms.push(await room(u, { homeId: first.homeId, name: `Oda ${i + 1}`, x: i * 5 }));
    return { homeId: first.homeId, levelId: first.levelId, rooms };
  }
  type SetView = { id: string; members: { roomId: string; designId: string; version: number }[] };
  const create = async (u: User, homeId: string) => (await t.http().post(`${api}/homes/${homeId}/designs`).set(as(u)).send({ name: 'Yaz' }).expect(201)).body as SetView;
  const ensure = async (u: User, setId: string, roomId: string) =>
    (await t.http().put(`${api}/home-designs/${setId}/members/${roomId}`).set(as(u)).expect(200)).body as { designId: string; version: number };
  const apply = (u: User, setId: string, payload: Record<string, unknown>, headers: Record<string, string> = ZONES) =>
    t.http().post(`${api}/home-designs/${setId}/apply`).set({ ...as(u), ...headers }).send(payload);
  type Applied = { homeDesignId: string; zonesKept: number; rooms: { roomId: string; designId: string; version: number; created: boolean; previous: unknown; zonesKept: number }[] };
  const scene = async (designId: string) => (await t.prisma.design.findUniqueOrThrow({ where: { id: designId } })).scene as Record<string, unknown>;
  const versionOf = async (designId: string) => (await t.prisma.design.findUniqueOrThrow({ where: { id: designId } })).version;
  const putScene = (designId: string, s: Record<string, unknown>) =>
    t.prisma.design.update({ where: { id: designId }, data: { scene: s as unknown as Prisma.InputJsonValue } });

  const FLOOR = { key: 'floor/e2e-tile' };
  const ZONE = { id: 'zone-1', kind: 'FLOOR_ZONE', polygon: [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]], finish: { key: 'floor/e2e-marble' } };

  /** A set over a 3-room level: rooms 1 and 2 have members (room 1 with a zone floor), room 3 has none. */
  async function fixture() {
    const u = await user();
    const h = await homeOf(u, 3);
    const set = await create(u, h.homeId);
    const [r1, r2, r3] = h.rooms.map((r) => r.room.id) as [string, string, string];
    const m1 = await ensure(u, set.id, r1);
    const m2 = await ensure(u, set.id, r2);
    await putScene(m1.designId, { ...(await scene(m1.designId)), designZones: [ZONE] });
    return { u, h, set, r1, r2, r3, m1, m2 };
  }

  beforeAll(async () => {
    t = await createTestApp();
    const p = await t.prisma.product.findFirst({ where: { status: 'ACTIVE', anchorType: 'FLOOR', isBundle: false, vendor: { status: 'APPROVED' } } });
    blockProductId = p?.id ?? null;
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('401 without a token; the body is an operation and is validated (op, value xor restore, one target kind, at most 64 rooms, uuid versions)', async () => {
    const { u, set, r1, m1 } = await fixture();
    await t.http().post(`${api}/home-designs/${set.id}/apply`).send({}).expect(401);
    const base = { op: 'SET_FLOOR', value: FLOOR, target: { roomIds: [r1] }, baseVersions: { [m1.designId]: m1.version } };
    const bad: Record<string, unknown>[] = [
      {}, { ...base, op: 'SET_NOTHING' }, { ...base, value: undefined }, { ...base, restore: {} }, { ...base, value: 'floor' }, { ...base, value: { key: '' } },
      { ...base, value: { key: 'f', colorHex: '#AABBCC' } }, { ...base, target: {} }, { ...base, target: { roomIds: [] } }, { ...base, target: { levelId: randomUUID(), roomIds: [r1] } },
      { ...base, target: { roomIds: Array.from({ length: 65 }, () => randomUUID()) } }, { ...base, target: { roomIds: ['nope'] } },
      { ...base, baseVersions: { nope: 1 } }, { ...base, baseVersions: { [m1.designId]: 'x' } }, { ...base, baseVersions: undefined }, { ...base, scene: {} }, { ...base, op: 'SET_BASEBOARD', value: { key: 'skirting/x', colorHex: '#aabbcc' } },
    ];
    for (const payload of bad) expect((await apply(u, set.id, payload)).status, JSON.stringify(payload)).toBe(400);
    expect(await versionOf(m1.designId)).toBe(m1.version);
  });

  it('a floor on a level: every room is updated (one has no member yet: created, no quota unit), versions bump, the zone floor is kept and counted', async () => {
    const { u, h, set, r1, r2, r3, m1, m2 } = await fixture();
    const usedBefore = ((await t.http().get(`${api}/users/me`).set(as(u)).expect(200)).body as { entitlements: { designs: { used: number } } }).entitlements.designs.used;
    const res = await apply(u, set.id, {
      op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: { [m1.designId]: m1.version, [m2.designId]: m2.version },
    }).expect(200);
    const out = res.body as Applied;
    expect(out.homeDesignId).toBe(set.id);
    expect(out.rooms.map((r) => r.roomId).sort()).toEqual([r1, r2, r3].sort());
    const by = new Map(out.rooms.map((r) => [r.roomId, r]));
    expect(by.get(r1)).toMatchObject({ designId: m1.designId, version: m1.version + 1, created: false, zonesKept: 1 });
    expect(by.get(r2)).toMatchObject({ designId: m2.designId, version: m2.version + 1, created: false, zonesKept: 0 });
    expect(by.get(r3)).toMatchObject({ created: true, zonesKept: 0 });
    expect(out.zonesKept).toBe(1);
    expect(by.get(r2)!.previous).toMatchObject({ key: expect.any(String) });
    for (const r of out.rooms) {
      const s = await scene(r.designId);
      expect(s.floor).toEqual(FLOOR);
      expect(await versionOf(r.designId)).toBe(r.version);
    }
    expect(((await scene(m1.designId)).designZones as { finish: unknown }[])[0]!.finish).toEqual(ZONE.finish); // the zone floor kept its own finish
    expect(await t.prisma.design.count({ where: { homeDesignId: set.id, deletedAt: null } })).toBe(3);
    expect(((await t.http().get(`${api}/users/me`).set(as(u)).expect(200)).body as { entitlements: { designs: { used: number } } }).entitlements.designs.used).toBe(usedBefore);
  });

  it('the other ops: default wall, ceiling (from none), baseboard (default height and thickness)', async () => {
    const { u, set, r2, m2 } = await fixture();
    const target = { roomIds: [r2] };
    let versions = { [m2.designId]: m2.version };
    const run = async (payload: Record<string, unknown>) => {
      const out = (await apply(u, set.id, { ...payload, target, baseVersions: versions }).expect(200)).body as Applied;
      versions = { [m2.designId]: out.rooms[0]!.version };
      return out;
    };
    // A free colour needs the feature flag: with it off the call is 422 FEATURE_DISABLED and nothing is written; with it on it lands.
    const colour = await apply(u, set.id, { op: 'SET_DEFAULT_WALL', value: { key: 'wall/e2e-blue', colorHex: '#102030' }, target, baseVersions: versions });
    expect([200, 422]).toContain(colour.status);
    if (colour.status === 422) {
      expect(colour.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'material-color-v1' } });
      expect(await versionOf(m2.designId)).toBe(m2.version);
    } else versions = { [m2.designId]: (colour.body as Applied).rooms[0]!.version };
    await run({ op: 'SET_DEFAULT_WALL', value: { key: 'wall/e2e-blue' } });
    expect((await scene(m2.designId)).defaultWall).toEqual({ key: 'wall/e2e-blue' });
    const ceiling = await run({ op: 'SET_CEILING', value: { key: 'ceiling/e2e' } });
    expect(ceiling.rooms[0]!.previous).toBeNull();
    expect((await scene(m2.designId)).ceiling).toEqual({ key: 'ceiling/e2e' });
    const board = await run({ op: 'SET_BASEBOARD', value: { key: 'skirting/e2e' } });
    expect(board.rooms[0]!.previous).toBeNull();
    expect((await scene(m2.designId)).baseboard).toEqual({ key: 'skirting/e2e', height: 0.1, thickness: 0.015 });
  });

  it('a stale base version (or a missing one) is 409 VERSION_CONFLICT {designIds}, and nothing is written (not even the member that would have been created)', async () => {
    const { u, h, set, r2, r3, m1, m2 } = await fixture();
    const before = await Promise.all([m1, m2].map(async (m) => JSON.stringify(await scene(m.designId))));
    const stale = await apply(u, set.id, { op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: { [m1.designId]: m1.version, [m2.designId]: m2.version + 5 } }).expect(409);
    expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT', details: { designIds: [m2.designId] } });
    const missing = await apply(u, set.id, { op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: { [m1.designId]: m1.version } }).expect(409);
    expect(missing.body.details.designIds).toEqual([m2.designId]);
    expect(await Promise.all([m1, m2].map(async (m) => JSON.stringify(await scene(m.designId))))).toEqual(before);
    expect([await versionOf(m1.designId), await versionOf(m2.designId)]).toEqual([m1.version, m2.version]);
    expect(await t.prisma.design.count({ where: { homeDesignId: set.id, roomId: r3, deletedAt: null } })).toBe(0);
    expect(r2).toBeDefined();
  });

  it('a BLOCK in one room is 400 PLACEMENT_BLOCKED {perRoom} and nothing is written in any room', async () => {
    if (!blockProductId) return; // needs a seeded FLOOR product to place outside the room
    const { u, h, set, r1, r2, r3, m1, m2 } = await fixture();
    const item = { id: 'out', productId: blockProductId, variantId: null, assetVersion: 1, position: { x: 40, y: 0, z: 40 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    await putScene(m2.designId, { ...(await scene(m2.designId)), items: [item] });
    const before = await Promise.all([m1, m2].map(async (m) => JSON.stringify(await scene(m.designId))));
    const res = await apply(u, set.id, { op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: { [m1.designId]: m1.version, [m2.designId]: m2.version } }).expect(400);
    expect(res.body.code).toBe('PLACEMENT_BLOCKED');
    expect(res.body.details.perRoom.map((p: { roomId: string }) => p.roomId)).toEqual([r2]);
    expect(res.body.details.perRoom[0]).toMatchObject({ designId: m2.designId, message: expect.any(String) });
    expect(await Promise.all([m1, m2].map(async (m) => JSON.stringify(await scene(m.designId))))).toEqual(before);
    expect([await versionOf(m1.designId), await versionOf(m2.designId)]).toEqual([m1.version, m2.version]);
    expect(await t.prisma.design.count({ where: { homeDesignId: set.id, roomId: r3, deletedAt: null } })).toBe(0);
    expect(r1).toBeDefined();
  });

  it('undo = apply again with the previous values and the new versions: every field is back; after any further edit the undo is 409 and writes nothing', async () => {
    const { u, h, set, r1, r2, r3, m1, m2 } = await fixture();
    const originals = new Map<string, unknown>([[r1, (await scene(m1.designId)).floor], [r2, (await scene(m2.designId)).floor]]);
    const done = (await apply(u, set.id, { op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: { [m1.designId]: m1.version, [m2.designId]: m2.version } }).expect(200)).body as Applied;
    const restore = Object.fromEntries(done.rooms.map((r) => [r.roomId, r.previous]));
    const versions = Object.fromEntries(done.rooms.map((r) => [r.designId, r.version]));
    const undo = (await apply(u, set.id, { op: 'SET_FLOOR', restore, target: { roomIds: done.rooms.map((r) => r.roomId) }, baseVersions: versions }).expect(200)).body as Applied;
    expect((await scene(m1.designId)).floor).toEqual(originals.get(r1));
    expect((await scene(m2.designId)).floor).toEqual(originals.get(r2));
    const created = done.rooms.find((r) => r.roomId === r3)!;
    expect((await scene(created.designId)).floor).toEqual(created.previous);
    expect(undo.rooms.every((r) => r.version === (versions as Record<string, number>)[r.designId]! + 1)).toBe(true);
    // redo, then edit one room by hand: the undo is refused as a whole
    const redo = (await apply(u, set.id, { op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: Object.fromEntries(undo.rooms.map((r) => [r.designId, r.version])) }).expect(200)).body as Applied;
    const afterRedo = Object.fromEntries(redo.rooms.map((r) => [r.designId, r.version]));
    const cur = (await t.http().get(`${api}/designs/${m1.designId}`).set(as(u)).expect(200)).body as { scene: Record<string, unknown>; version: number };
    await t.http().put(`${api}/designs/${m1.designId}`).set({ ...as(u), ...ZONES }).send({ scene: { ...cur.scene, ceiling: { key: 'ceiling/by-hand' } }, baseVersion: cur.version }).expect(200);
    const refused = await apply(u, set.id, { op: 'SET_FLOOR', restore: Object.fromEntries(redo.rooms.map((r) => [r.roomId, r.previous])), target: { roomIds: redo.rooms.map((r) => r.roomId) }, baseVersions: afterRedo }).expect(409);
    expect(refused.body).toMatchObject({ code: 'VERSION_CONFLICT', details: { designIds: [m1.designId] } });
    expect((await scene(m2.designId)).floor).toEqual(FLOOR); // nothing of the refused undo landed
  });

  it('a restore needs a value for every target room; floor and wall cannot be removed', async () => {
    const { u, set, r1, r2, m1, m2 } = await fixture();
    const versions = { [m1.designId]: m1.version, [m2.designId]: m2.version };
    await apply(u, set.id, { op: 'SET_FLOOR', restore: { [r1]: FLOOR }, target: { roomIds: [r1, r2] }, baseVersions: versions }).expect(400);
    await apply(u, set.id, { op: 'SET_FLOOR', restore: { [r1]: null, [r2]: FLOOR }, target: { roomIds: [r1, r2] }, baseVersions: versions }).expect(400);
    expect(await versionOf(m1.designId)).toBe(m1.version);
  });

  it('foreign user, unknown set, a level of another home and a room outside the home are all 404', async () => {
    const { u, h, set, r1, m1 } = await fixture();
    const stranger = await user();
    const theirs = await homeOf(stranger, 1);
    const base = { op: 'SET_FLOOR', value: FLOOR, baseVersions: { [m1.designId]: m1.version } };
    await apply(stranger, set.id, { ...base, target: { roomIds: [r1] } }).expect(404);
    await apply(u, randomUUID(), { ...base, target: { roomIds: [r1] } }).expect(404);
    await apply(u, set.id, { ...base, target: { levelId: theirs.levelId } }).expect(404);
    await apply(u, set.id, { ...base, target: { levelId: randomUUID() } }).expect(404);
    await apply(u, set.id, { ...base, target: { roomIds: [theirs.rooms[0]!.room.id] } }).expect(404);
    await apply(u, set.id, { ...base, target: { roomIds: [r1, randomUUID()] } }).expect(404);
    expect(await versionOf(m1.designId)).toBe(m1.version);
    expect(h.homeId).toBeDefined();
  });

  it('apply vs ensure-member (a room without a member) and vs the delete of a target room, queued behind a held home lock and woken together: no 5xx / deadlock, one member', async () => {
    const u = await user();
    const HOLD_MS = 500;
    const timed = <T extends { status: number; body: unknown }>(request: PromiseLike<T>) => Promise.resolve(request).then((r) => ({ status: r.status, body: r.body }));
    for (let i = 0; i < 6; i++) {
      const h = await homeOf(u, 3);
      const set = await create(u, h.homeId);
      const [r1, r2, r3] = h.rooms.map((r) => r.room.id) as [string, string, string];
      const m1 = await ensure(u, set.id, r1);
      const m2 = await ensure(u, set.id, r2);
      const payload = { op: 'SET_FLOOR', value: FLOOR, target: { levelId: h.levelId }, baseVersions: { [m1.designId]: m1.version, [m2.designId]: m2.version } };
      const fired = await t.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM homes WHERE id = ${h.homeId} FOR NO KEY UPDATE`;
          const starts = [
            () => timed(apply(u, set.id, payload)),
            () => timed(t.http().put(`${api}/home-designs/${set.id}/members/${r3}`).set(as(u))),
            () => timed(t.http().delete(`${api}/rooms/${r2}`).set(as(u))),
          ];
          const order = i % 2 === 0 ? [0, 1, 2] : [2, 1, 0];
          const pending: Promise<{ status: number; body: unknown }>[] = [];
          for (const k of order) {
            pending.push(starts[k]!());
            await new Promise((r) => setTimeout(r, 60));
          }
          await tx.$executeRaw`SELECT pg_sleep(${HOLD_MS / 1000})`;
          return { applied: pending[order.indexOf(0)]!, ensured: pending[order.indexOf(1)]!, deleted: pending[order.indexOf(2)]! };
        },
        { timeout: 20_000 },
      );
      const [a, e, d] = await Promise.all([fired.applied, fired.ensured, fired.deleted]);
      expect([200, 404, 409], `round ${i}: apply ${a.status} ${JSON.stringify(a.body)}`).toContain(a.status);
      expect([200, 404], `round ${i}: ensure ${e.status}`).toContain(e.status);
      expect(d.status, `round ${i}: delete`).toBe(204);
      expect(await t.prisma.design.count({ where: { homeDesignId: set.id, roomId: r3, deletedAt: null } }), `round ${i}`).toBeLessThanOrEqual(1);
      if (a.status === 200) {
        for (const room of (a.body as Applied).rooms) expect((await scene(room.designId)).floor, `round ${i}`).toEqual(FLOOR);
      } else expect(await scene(m1.designId), `round ${i}: a refused apply writes nothing`).not.toHaveProperty('floor.key', FLOOR.key);
    }
  }, 180_000);
});
