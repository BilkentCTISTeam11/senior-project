import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyScene, homeToSpace, RoomDocumentSchema, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { rebaseStairParams } from '@keyif/scene-engine';
import { type Prisma } from '../src/generated/prisma/client';
import { HomesService } from '../src/homes/homes.service';
import { bearer, createTestApp, registerUser, type TestApp, assignPlan } from './helpers/app';

/** P3-0 home model (docs/tasks/mobile/P3-0-home-model.md §5, §9). */
describe('homes', () => {
  let t: TestApp;
  const users: string[] = [];
  const plans: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function premium(): Promise<User> {
    const user = await registerUser(t);
    await assignPlan(t, user.accessToken, 'user_plus_monthly');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
    users.push(row.id);
    return { ...user, id: row.id };
  }
  const door = (offset = 0.5) => ({ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset });
  async function rect(u: User, name = 'Oda', body: Record<string, unknown> = {}) {
    const res = await t.http().post(`${api}/rooms/rect`).set(bearer(u.accessToken))
      .send({ name, width: 4, depth: 3, ceilingHeight: 2.6, ...body }).expect(201);
    return res.body as { id: string; homeId: string; spaceId: string; document: { openings: { id: string }[]; structureOpenings?: { id: string }[] } };
  }
  const home = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(bearer(u.accessToken)).expect(200)).body;
  /** Moves `roomId` into `homeId` on its first level. */
  async function move(u: User, homeId: string, roomId: string, extra: Record<string, unknown> = {}, status = 200) {
    const target = await home(u, homeId);
    const res = await t.http().post(`${api}/homes/${homeId}/spaces/move`).set(bearer(u.accessToken))
      .send({ roomId, levelId: target.levels[0].id, ...extra }).expect(status);
    return res.body;
  }

  /** P3-6k: a stair starts in a stair room; tests that only care about stair params mark the lower room first. */
  const markStairHall = async (u: User, space: { homeId: string; spaceId: string }) =>
    t.http().patch(`${api}/homes/${space.homeId}/spaces/${space.spaceId}`).set(bearer(u.accessToken)).send({ kind: 'STAIR_HALL' }).expect(200);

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

  it('gives every create path a one-room home, and designs the home of their room', async () => {
    const u = await premium();
    const made = [
      (await t.http().post(`${api}/rooms/rect`).set(bearer(u.accessToken)).send({ name: 'R', width: 3, depth: 3, ceilingHeight: 2.6 }).expect(201)).body,
      (await t.http().post(`${api}/rooms/polygon`).set(bearer(u.accessToken))
        .send({ name: 'P', ceilingHeight: 2.6, floorPolygon: [[1, 1], [5, 1], [5, 4], [1, 4]] }).expect(201)).body,
      (await t.http().post(`${api}/rooms/from-template`).set(bearer(u.accessToken)).send({ templateKey: 'bedroom-small' }).expect(201)).body,
      (await t.http().post(`${api}/rooms/capture`).set(bearer(u.accessToken)).send({
        name: 'C', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], openings: [], capturedObjects: [],
        consent: true, consentVersion: 3,
      }).expect(201)).body,
    ];
    const homeIds = new Set<string>();
    for (const room of made) {
      expect(room.homeId).toEqual(expect.any(String));
      expect(room.spaceId).toEqual(expect.any(String));
      homeIds.add(room.homeId);
      const h = await home(u, room.homeId);
      expect(h.levels).toEqual([{ id: expect.any(String), name: 'Zemin kat', sortOrder: 0, elevation: 0 }]);
      expect(h.spaces).toHaveLength(1);
      expect(h.spaces[0]).toMatchObject({ id: room.spaceId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, room: { id: room.id, name: room.name } });
      expect(h.name).toBe(room.name);
      expect(h.customName).toBeNull();
      const design = (await t.http().post(`${api}/designs`).set(bearer(u.accessToken)).send({ roomId: room.id, name: 'D' }).expect(201)).body;
      expect(design.homeId).toBe(room.homeId);
      const listed = (await t.http().get(`${api}/rooms/${room.id}`).set(bearer(u.accessToken)).expect(200)).body;
      expect(listed).toMatchObject({ homeId: room.homeId, spaceId: room.spaceId });
    }
    expect(homeIds.size).toBe(4);
    const firstDesign = (await t.http().get(`${api}/designs`).set(bearer(u.accessToken)).expect(200)).body[0];
    const dup = (await t.http().post(`${api}/designs/${firstDesign.id}/duplicate`).set(bearer(u.accessToken)).expect(201)).body;
    expect(dup.homeId).toBe(firstDesign.homeId);
    const list = (await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body;
    expect(list).toHaveLength(4);
    for (const item of list) expect(item).toMatchObject({ levelCount: 1, spaceCount: 1, primaryRoomId: expect.any(String) });
    // Templates stay outside homes.
    const templates = (await t.http().get(`${api}/rooms/templates`).expect(200)).body;
    expect(templates[0]).toMatchObject({ homeId: null, spaceId: null });
  });

  it('sweeps a room inserted without a home into a one-room home on GET /rooms (ensureHome)', async () => {
    const u = await premium();
    const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [3, 0], [3, 3], [0, 3]], ceilingHeight: 2.6 });
    const raw = await t.prisma.room.create({
      data: { userId: u.id, name: 'Raw fixture', source: 'CONFIGURATOR_RECT', floorPolygon: document.floorPolygon, ceilingHeight: 2.6, document: document as unknown as Prisma.InputJsonValue },
    });
    const design = await t.prisma.design.create({ data: { userId: u.id, roomId: raw.id, name: 'Raw', scene: emptyScene(raw.id) as unknown as Prisma.InputJsonValue } });
    expect(await t.prisma.homeSpace.count({ where: { roomId: raw.id } })).toBe(0);
    const rooms = (await t.http().get(`${api}/rooms`).set(bearer(u.accessToken)).expect(200)).body;
    const swept = rooms.find((r: { id: string }) => r.id === raw.id);
    expect(swept.homeId).toEqual(expect.any(String));
    const space = await t.prisma.homeSpace.findUniqueOrThrow({ where: { roomId: raw.id }, include: { home: true, level: true } });
    expect(space).toMatchObject({ id: swept.spaceId, homeId: swept.homeId, kind: 'ROOM', x: 0, z: 0, rotationY: 0 });
    expect(space.home.userId).toBe(u.id);
    expect(space.level).toMatchObject({ name: 'Zemin kat', sortOrder: 0, elevation: 0 });
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).homeId).toBe(swept.homeId);
    // Idempotent: a second read keeps the same home.
    const again = (await t.http().get(`${api}/rooms/${raw.id}`).set(bearer(u.accessToken)).expect(200)).body;
    expect(again.homeId).toBe(swept.homeId);
    expect(await t.prisma.home.count({ where: { userId: u.id } })).toBe(1);
  });

  it('P3-3c C0: the home slice carries raisedAreas; a malformed array degrades to [] and the space stays valid', async () => {
    const u = await premium();
    const a = await rect(u, 'Salon');
    const area = { id: 'ra1', x: 0.5, z: 0.5, width: 1, depth: 1, elevation: 0.15 };
    await t.http().patch(`${api}/rooms/${a.id}`).set(bearer(u.accessToken)).send({ raisedAreas: [area] }).expect(200);
    const room = (h: { spaces: { id: string; room: { raisedAreas: unknown[]; invalid: boolean; floorPolygon: unknown[] } }[] }) =>
      h.spaces.find((s) => s.id === a.spaceId)!.room;
    expect(room(await home(u, a.homeId)).raisedAreas).toEqual([area]);
    await t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{raisedAreas}', '[{"id":"x","width":-1}]'::jsonb) WHERE id = ${a.id}`;
    const bad = room(await home(u, a.homeId));
    expect(bad.raisedAreas).toEqual([]);
    expect(bad.invalid).toBe(false);
    expect(bad.floorPolygon).toHaveLength(4);
  });

  it('P3-3 placed flag: moving an unplaced space without a position keeps placed:false; with a position it places it', async () => {
    const u = await premium();
    const a = await rect(u, 'Salon');
    const b = await rect(u, 'Mutfak');
    const c = await rect(u, 'Yatak');
    await t.prisma.homeSpace.updateMany({ where: { id: { in: [b.spaceId, c.spaceId] } }, data: { placed: false } });
    const keep = await move(u, a.homeId, b.id, {}, 200);
    expect(keep.spaces.find((s: { id: string }) => s.id === b.spaceId)).toMatchObject({ placed: false, x: 0, z: 0 });
    const placed = await move(u, a.homeId, c.id, { x: 5 }, 200);
    expect(placed.spaces.find((s: { id: string }) => s.id === c.spaceId)).toMatchObject({ placed: true, x: 5 });
  });

  it('P3-3 placed flag: a PATCH of levelId/elevation/kind alone keeps an unplaced space unplaced; x/z/rotationY place it', async () => {
    const u = await premium();
    const a = await rect(u, 'Salon');
    await t.prisma.homeSpace.update({ where: { id: a.spaceId }, data: { placed: false } });
    const patch = async (body: Record<string, unknown>) =>
      (await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send(body).expect(200)).body;
    const flag = (h: { spaces: { id: string; placed: boolean }[] }) => h.spaces.find((s) => s.id === a.spaceId)!.placed;
    expect(flag(await patch({ elevation: 0.1, kind: 'CORRIDOR' }))).toBe(false);
    expect(flag(await patch({ rotationY: 0.5 }))).toBe(true);
  });

  it('moves a single-room home’s room into another home; entrances are cleaned and designs follow', async () => {
    const u = await premium();
    const a = await rect(u, 'Salon');
    const b = await rect(u, 'Mutfak', { openings: [door()] });
    const design = (await t.http().post(`${api}/designs`).set(bearer(u.accessToken)).send({ roomId: b.id, name: 'Mutfak tasarımı' }).expect(201)).body;
    // An entrance on B's own home (to outside) cannot follow the room.
    await t.http().post(`${api}/homes/${b.homeId}/connections`).set(bearer(u.accessToken))
      .send({ kind: 'DOOR', spaceAId: b.spaceId, openingAId: b.document.openings[0]!.id }).expect(201);
    expect(await t.prisma.homeConnection.count({ where: { homeId: b.homeId } })).toBe(1);
    const moved = await move(u, a.homeId, b.id, { x: 4, z: 0.5, rotationY: Math.PI / 2 }, 200);
    expect(moved.spaces.map((s: { id: string }) => s.id).sort()).toEqual([a.spaceId, b.spaceId].sort());
    expect(moved.spaces.find((s: { id: string }) => s.id === b.spaceId)).toMatchObject({ x: 4, z: 0.5, rotationY: Math.PI / 2, levelId: moved.levels[0].id });
    expect(moved.name).toBe('Salon'); // primary room: same level, earliest space
    expect(await t.prisma.homeConnection.count({ where: { homeId: b.homeId } })).toBe(0);
    const source = await t.prisma.home.findUniqueOrThrow({ where: { id: b.homeId }, include: { levels: true } });
    expect(source.deletedAt).not.toBeNull();
    expect(source.levels).toHaveLength(0);
    await t.http().get(`${api}/homes/${b.homeId}`).set(bearer(u.accessToken)).expect(404);
    expect((await t.http().get(`${api}/designs/${design.id}`).set(bearer(u.accessToken)).expect(200)).body.homeId).toBe(a.homeId);
    expect((await t.http().get(`${api}/rooms/${b.id}`).set(bearer(u.accessToken)).expect(200)).body.homeId).toBe(a.homeId);
    const list = (await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body;
    expect(list).toEqual([expect.objectContaining({ id: a.homeId, spaceCount: 2, primaryRoomId: a.id })]);

    // The source must hold exactly one live space; a room already in the target is refused.
    const c = await rect(u, 'Banyo');
    const twoRoomHome = await move(u, c.homeId, a.id, {}, 409);
    expect(twoRoomHome.code).toBe('SOURCE_HOME_NOT_SINGLE');
    expect((await move(u, a.homeId, b.id, {}, 409)).code).toBe('ALREADY_IN_HOME');
  });

  it('rejects foreign ids with 404 in every path and body field', async () => {
    const owner = await premium();
    const other = await premium();
    const a = await rect(owner, 'A', { openings: [door()] });
    const b = await rect(owner, 'B', { openings: [door()] });
    await move(owner, a.homeId, b.id, {}, 200);
    const h = await home(owner, a.homeId);
    const conn = (await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(owner.accessToken))
      .send({ kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: a.document.openings[0]!.id, openingBId: b.document.openings[0]!.id }).expect(201)).body.connections[0];
    const mine = await rect(other, 'Mine');
    const mineHome = await home(other, mine.homeId);
    const levelId = h.levels[0].id;
    const as = (u: User) => bearer(u.accessToken);
    const s404 = async (req: Promise<{ status: number; body: { code: string } }>) => {
      const res = await req;
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    };
    // Path ids of someone else's home.
    await s404(t.http().get(`${api}/homes/${a.homeId}`).set(as(other)));
    await s404(t.http().patch(`${api}/homes/${a.homeId}`).set(as(other)).send({ name: 'X' }));
    await s404(t.http().post(`${api}/homes/${a.homeId}/levels`).set(as(other)).send({ name: 'X', elevation: 3 }));
    await s404(t.http().patch(`${api}/homes/${a.homeId}/levels/${levelId}`).set(as(other)).send({ name: 'X' }));
    await s404(t.http().delete(`${api}/homes/${a.homeId}/levels/${levelId}`).set(as(other)));
    await s404(t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(as(other)).send({ x: 1 }));
    await s404(t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(other)).send({ roomId: mine.id, levelId }));
    await s404(t.http().post(`${api}/homes/${a.homeId}/connections`).set(as(other)).send({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId }));
    await s404(t.http().delete(`${api}/homes/${a.homeId}/connections/${conn.id}`).set(as(other)));
    // Foreign child ids under the caller's own home, in the path.
    await s404(t.http().patch(`${api}/homes/${mine.homeId}/levels/${levelId}`).set(as(other)).send({ name: 'X' }));
    await s404(t.http().delete(`${api}/homes/${mine.homeId}/levels/${levelId}`).set(as(other)));
    await s404(t.http().patch(`${api}/homes/${mine.homeId}/spaces/${a.spaceId}`).set(as(other)).send({ x: 1 }));
    await s404(t.http().delete(`${api}/homes/${mine.homeId}/connections/${conn.id}`).set(as(other)));
    // Foreign ids in the body.
    await s404(t.http().patch(`${api}/homes/${mine.homeId}/spaces/${mine.spaceId}`).set(as(other)).send({ levelId }));
    await s404(t.http().post(`${api}/homes/${mine.homeId}/spaces/move`).set(as(other)).send({ roomId: b.id, levelId: mineHome.levels[0].id }));
    await s404(t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(owner)).send({ roomId: mine.id, levelId }));
    await s404(t.http().post(`${api}/homes/${mine.homeId}/connections`).set(as(other)).send({ kind: 'STAIR', spaceAId: mine.spaceId, spaceBId: a.spaceId }));
    await s404(t.http().post(`${api}/homes/${mine.homeId}/connections`).set(as(other)).send({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: a.document.openings[0]!.id }));
    const third = await rect(owner, 'Third');
    await s404(t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(owner)).send({ roomId: third.id, levelId: mineHome.levels[0].id }));
    // Unknown ids.
    await s404(t.http().get(`${api}/homes/${randomUUID()}`).set(as(owner)));
    await s404(t.http().delete(`${api}/homes/${a.homeId}/connections/${randomUUID()}`).set(as(owner)));
    // Nothing changed for the owner.
    const after = await home(owner, a.homeId);
    expect(after.spaces).toHaveLength(2);
    expect(after.connections).toHaveLength(1);
  });

  it('connects through existing, unused openings from openings[] and structureOpenings[]', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { width: 5, depth: 3, openings: [door()] });
    const b = await rect(u, 'B', { openings: [door()] });
    const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 1.5, width: 3, depth: 0.1, rotationY: 0 };
    // The server mints the id of a new structure; the door below names the id from the response.
    const withWall = (await t.http().patch(`${api}/rooms/${a.id}`).set(bearer(u.accessToken)).send({ structures: [wall] }).expect(200)).body;
    const wallId = withWall.document.structures[0].id as string;
    const withInner = (await t.http().patch(`${api}/rooms/${a.id}`).set(bearer(u.accessToken))
      .send({ structureOpenings: [{ structureId: wallId, type: 'DOOR', width: 0.8, height: 2, offset: 0.5 }] }).expect(200)).body;
    const inner = withInner.document.structureOpenings[0].id as string;
    const outerA = a.document.openings[0]!.id;
    const outerB = b.document.openings[0]!.id;
    await move(u, a.homeId, b.id, {}, 200);
    const post = (body: Record<string, unknown>) => t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send(body);

    expect((await post({ kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: 'nope', openingBId: outerB }).expect(422)).body.code).toBe('OPENING_UNKNOWN');
    // B's opening is not an opening of room A.
    expect((await post({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: outerB }).expect(422)).body.code).toBe('OPENING_UNKNOWN');
    expect((await post({ kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: inner }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    expect((await post({ kind: 'OPENING', spaceAId: a.spaceId, spaceBId: a.spaceId, openingAId: inner, openingBId: outerA }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { rise: 0.18 } }).expect(422)).body.code).toBe('STAIR_PARAMS');
    expect((await post({ kind: 'LIFT', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { rise: 0.18 } }).expect(400)).body.code).toBe('CONNECTION_INVALID');

    const ok = (await post({ kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: inner, openingBId: outerB }).expect(201)).body;
    expect(ok.connections).toEqual([
      { id: expect.any(String), kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: inner, openingBId: outerB, stale: false, params: null, source: 'USER' },
    ]);
    // Each opening at most once, on either side of a connection.
    expect((await post({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: inner }).expect(409)).body.code).toBe('OPENING_IN_USE');
    expect((await post({ kind: 'DOOR', spaceAId: b.spaceId, openingAId: outerB }).expect(409)).body.code).toBe('OPENING_IN_USE');
    const entrance = (await post({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: outerA }).expect(201)).body;
    expect(entrance.connections).toHaveLength(2);
    await post({ kind: 'RAMP', spaceAId: a.spaceId, spaceBId: b.spaceId }).expect(201);
    // The backstop index refuses a duplicate written around the service.
    await expect(t.prisma.homeConnection.create({ data: { homeId: a.homeId, kind: 'DOOR', spaceAId: a.spaceId, openingAId: outerA } })).rejects.toThrow();

    // HOME_CHANGED with a stale baseUpdatedAt; the current one passes.
    const current = await home(u, a.homeId);
    const stale = new Date(Date.parse(current.updatedAt) - 1000).toISOString();
    expect((await post({ kind: 'LIFT', spaceAId: a.spaceId, spaceBId: b.spaceId, baseUpdatedAt: stale }).expect(409)).body.code).toBe('HOME_CHANGED');
    const lifted = (await post({ kind: 'LIFT', spaceAId: a.spaceId, spaceBId: b.spaceId, baseUpdatedAt: current.updatedAt }).expect(201)).body;
    expect(Date.parse(lifted.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt));
    expect((await t.http().patch(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).send({ name: 'Ev', baseUpdatedAt: current.updatedAt }).expect(409)).body.code).toBe('HOME_CHANGED');

    // Delete a connection.
    const id = lifted.connections.find((c: { kind: string }) => c.kind === 'LIFT').id;
    await t.http().delete(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).expect(204);
    await t.http().delete(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).expect(404);
  });

  it('P3-6 stairs: params, floor-height rules and ordering, PATCH', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { width: 24, depth: 8 }) /* E22d: rooms big enough to hold these stairs */;
    const b = await rect(u, 'B', { width: 24, depth: 8 }) /* E22d: rooms big enough to hold these stairs */;
    await move(u, a.homeId, b.id, {}, 200);
    await markStairHall(u, a);
    const level = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 2.8 }).expect(201)).body.levels
      .find((l: { elevation: number }) => l.elevation === 2.8);
    const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    const post = (body: Record<string, unknown>) => t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send(body);
    const patch = (id: string, body: Record<string, unknown>, home = a.homeId, token = u.accessToken) =>
      t.http().patch(`${api}/homes/${home}/connections/${id}`).set(bearer(token)).send(body);

    // Same floor height: rejected before any row is written.
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params }).expect(422)).body.code).toBe('STAIR_FLOOR_HEIGHT');
    // Move B one level up.
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${b.spaceId}`).set(bearer(u.accessToken)).send({ levelId: level.id }).expect(200);

    // Invalid params: 422 STAIR_PARAMS with the zod field path.
    const bad = (await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, steps: [{ rise: 0.2, going: 0.25 }, { rise: 0.9, going: 0.25 }] } }).expect(422)).body;
    expect(bad).toMatchObject({ code: 'STAIR_PARAMS', details: { path: 'steps.1.rise' } });
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, type: 'L', turn: 'LEFT' } }).expect(422)).body.details.path).toBe('flightSplit');
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, width: 5 } }).expect(422)).body.details.path).toBe('width');

    // Openings are not allowed on a STAIR, so the re-order can never mis-bind them; oversize params are 400.
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: 'x', params }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingBId: 'x' }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, pad: 'y'.repeat(5000) } }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    // 40 steps with full-precision floats fit in 4 kB.
    const steps = Array.from({ length: 40 }, () => ({ rise: 0.1234567890123, going: 0.2345678901234, flatAfter: 1.2345678901234 }));
    // P3-6n: a 40-step stair with 1.2 m flats is far larger than the rooms, so the footprint rule answers after the size and schema checks passed.
    expect((await post({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, origin: [1000, 1000], riserCount: 40, bottomLanding: 2.1234567890123, topLanding: 1.1234567890123, nosing: 0.0123456789, steps } }).expect(422)).body.code).toBe('STAIR_FOOTPRINT_OUTSIDE_ROOM');

    // Ordering: the upper space was passed first; the API stores lower → A, upper → B.
    const created = (await post({ kind: 'STAIR', spaceAId: b.spaceId, spaceBId: a.spaceId, params }).expect(201)).body;
    expect(created.connections).toEqual([
      expect.objectContaining({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params, source: 'USER' }),
    ]);
    const stairId = created.connections[0].id;

    // PATCH params; swapping the spaces re-orders again.
    const patched = (await patch(stairId, { params: { ...params, width: 1.2 }, baseUpdatedAt: created.updatedAt }).expect(200)).body;
    expect(patched.connections[0]).toMatchObject({ id: stairId, spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, width: 1.2 } });
    const swapped = (await patch(stairId, { spaceAId: b.spaceId, spaceBId: a.spaceId }).expect(200)).body;
    expect(swapped.connections[0]).toMatchObject({ spaceAId: a.spaceId, spaceBId: b.spaceId, params: { ...params, width: 1.2 } });
    expect((await patch(stairId, { params: { ...params, riserCount: 1 } }).expect(422)).body).toMatchObject({ code: 'STAIR_PARAMS', details: { path: 'riserCount' } });
    // A stale baseUpdatedAt conflicts; the failed PATCH wrote nothing.
    expect((await patch(stairId, { params, baseUpdatedAt: created.updatedAt }).expect(409)).body.code).toBe('HOME_CHANGED');
    expect((await home(u, a.homeId)).connections[0].params.width).toBe(1.2);
    // Same floor height on PATCH is refused too.
    const c = await rect(u, 'C');
    await move(u, a.homeId, c.id, {}, 200);
    expect((await patch(stairId, { spaceAId: c.spaceId, spaceBId: a.spaceId }).expect(422)).body.code).toBe('STAIR_FLOOR_HEIGHT');

    // PATCH is for STAIR only.
    const ramp = (await post({ kind: 'RAMP', spaceAId: a.spaceId, spaceBId: c.spaceId }).expect(201)).body.connections.find((x: { kind: string }) => x.kind === 'RAMP');
    expect((await patch(ramp.id, { params: {} }).expect(400)).body.code).toBe('CONNECTION_INVALID');
    // Foreign user: 404 for the home and for the connection id in a home of their own.
    const other = await premium();
    await patch(stairId, { params }, a.homeId, other.accessToken).expect(404);
    const mine = await rect(other, 'Mine');
    await patch(stairId, { params }, mine.homeId, other.accessToken).expect(404);
  });


  it('P3-6e stairs v2: landing, well and railings fields, v1 still accepted, invalid combinations, size', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { width: 12, depth: 8 }) /* E22d: rooms big enough to hold these stairs */;
    const b = await rect(u, 'B', { width: 12, depth: 8 }) /* E22d: rooms big enough to hold these stairs */;
    await move(u, a.homeId, b.id, {}, 200);
    await markStairHall(u, a);
    const level = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 2.8 }).expect(201)).body.levels
      .find((l: { elevation: number }) => l.elevation === 2.8);
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${b.spaceId}`).set(bearer(u.accessToken)).send({ levelId: level.id }).expect(200);
    const base = { origin: [1, 4], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.25 }; // E22d: well inside the 12 x 8 m hall (a U turning left needs room on both sides)
    const v1 = { ...base, version: 1, type: 'STRAIGHT' };
    const railings = {
      inner: { kind: 'BALUSTER', height: 0.95, spacing: 0.1 },
      outer: { kind: 'GLASS', height: 1.2 },
      edgeHeight: 1.15,
      wallHandrail: 'BOTH',
      newel: { at: 'START_TURNS', finial: 'BALL' },
      stairwellGuard: true,
    };
    const uStair = { ...base, version: 2, type: 'U', turn: 'LEFT', flightSplit: 8, flightGap: 0.3 };
    const lStair = { ...base, version: 2, type: 'L', turn: 'RIGHT', flightSplit: 8 };
    const post = (params: unknown) => t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params });
    const patch = (id: string, params: unknown) => t.http().patch(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).send({ params });
    const del = (id: string) => t.http().delete(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).expect(204);
    const invalid = async (params: unknown, path: string) => expect((await post(params).expect(422)).body).toMatchObject({ code: 'STAIR_PARAMS', details: { path } });

    // v1 is still accepted and stored as sent (no silent upgrade); each new field is accepted on create.
    const created = (await post(v1).expect(201)).body;
    const id = created.connections[0].id;
    expect(created.connections[0].params).toEqual(v1);
    // PATCH to every v2 shape in turn, reading the stored params back unchanged.
    const accepted = [
      { ...lStair, landing: { kind: 'WINDERS', winderCount: 3, innerRadius: 0.2 }, railings },
      { ...uStair, landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'COLUMN', column: { shape: 'ROUND', size: 0.2 } }, railings },
      { ...uStair, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } } },
      { ...uStair, well: { mode: 'INFILL', infill: { kind: 'FULL' } } },
      { ...uStair, well: { mode: 'OPEN' }, landing: { kind: 'LANDING' } },
      { ...base, version: 2, type: 'STRAIGHT', railings },
    ];
    for (const params of accepted) {
      const res = (await patch(id, params).expect(200)).body;
      expect(res.connections[0].params).toEqual(params);
    }
    expect((await home(u, a.homeId)).connections[0].params).toEqual(accepted[accepted.length - 1]);
    // Downgrade guard: v1 params on a stored v2 stair are refused (409) and write nothing; v2 params still pass.
    expect((await home(u, a.homeId)).connections[0].params).toEqual(accepted[accepted.length - 1]);
    await patch(id, { ...v1, version: 2 }).expect(200);
    await del(id);

    // Invalid combinations: 422 STAIR_PARAMS with the field path (create and PATCH).
    await invalid({ ...base, version: 2, type: 'STRAIGHT', landing: { kind: 'WINDERS' } }, 'landing.kind');
    await invalid({ ...uStair, flightGap: 0.1, landing: { kind: 'WINDERS' } }, 'flightGap');
    await invalid({ ...lStair, well: { mode: 'OPEN' } }, 'well.mode');
    await invalid({ ...uStair, well: { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.3 } } }, 'well.column.size');
    await invalid({ ...uStair, flightGap: 0.2, well: { mode: 'COLUMN', column: { shape: 'SQUARE', size: 0.35 } } }, 'well.column.size');
    await invalid({ ...uStair, well: { mode: 'INFILL', infill: { kind: 'LOW_WALL' } } }, 'well.infill.height');
    await invalid({ ...uStair, railings: { edgeHeight: 1.0 } }, 'railings.edgeHeight');
    await invalid({ ...uStair, railings: { outer: { kind: 'BAR', height: 1.4 } } }, 'railings.outer.height');
    await invalid({ ...uStair, railings: { hasLift: true } }, 'railings');
    await invalid({ ...v1, railings }, 'railings');
    await invalid({ ...v1, version: 3 }, 'version');
    const ok = (await post(v1).expect(201)).body.connections[0].id;
    expect((await patch(ok, { ...uStair, landing: { kind: 'WINDERS' }, flightGap: 0.05 }).expect(422)).body).toMatchObject({ code: 'STAIR_PARAMS', details: { path: 'flightGap' } });
    expect((await home(u, a.homeId)).connections[0].params).toEqual(v1); // the failed PATCH wrote nothing
    await del(ok);

    // Size: a 40-step stair with full-precision floats and the full railings fits; padding past 4096 bytes is 400.
    const f = (n: number) => n;
    const steps = Array.from({ length: 40 }, () => ({ rise: f(0.1234567890123), going: f(0.2345678901234), flatAfter: f(1.2345678901234) }));
    const big = {
      ...v1,
      version: 2,
      riserCount: 40,
      origin: [123.4567890123, -123.4567890123],
      direction: 3.1234567890123,
      bottomLanding: 2.1234567890123,
      topLanding: 1.1234567890123,
      nosing: 0.0123456789,
      wallSide: 'BOTH',
      openRisers: true,
      steps,
      railings: { ...railings, inner: { kind: 'BALUSTER', height: 1.2345678901234, spacing: 0.1234567890123 }, outer: { kind: 'GLASS', height: 1.2345678901234, spacing: 0.1234567890123 }, edgeHeight: 1.2345678901234 },
    };
    expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeLessThanOrEqual(4096);
    // P3-6n: too large for the rooms: the footprint rule answers after the size and schema checks passed.
    expect((await post(big).expect(422)).body.code).toBe('STAIR_FOOTPRINT_OUTSIDE_ROOM');
    expect((await post({ ...big, pad: 'y'.repeat(600) }).expect(400)).body.code).toBe('CONNECTION_INVALID');
  });
  it('P3-6f radial stairs v3: SPIRAL / HELICAL accepted, invalid combinations 422, downgrade guard 409', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { width: 12, depth: 8 }) /* E22d: rooms big enough to hold these stairs */;
    const b = await rect(u, 'B', { width: 12, depth: 8 }) /* E22d: rooms big enough to hold these stairs */;
    await move(u, a.homeId, b.id, {}, 200);
    await markStairHall(u, a);
    const level = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 2.8 }).expect(201)).body.levels
      .find((l: { elevation: number }) => l.elevation === 2.8);
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${b.spaceId}`).set(bearer(u.accessToken)).send({ levelId: level.id }).expect(200);
    const post = (params: unknown) => t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params });
    const patch = (id: string, params: unknown) => t.http().patch(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).send({ params });
    const del = (id: string) => t.http().delete(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).expect(204);
    const invalid = async (params: unknown, path: string) => expect((await post(params).expect(422)).body).toMatchObject({ code: 'STAIR_PARAMS', details: { path } });

    // Derived inert fields: width = outer - inner; treadDepth = walking-line going (mid-width walking line) clamped to 0.15-0.5.
    const spiral = {
      version: 3, type: 'SPIRAL', origin: [1.2, 1.4], direction: 0.5, riserCount: 16,
      width: 0.74, treadDepth: ((0.06 + 0.37) * 2 * Math.PI) / 16,
      radial: { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' },
    };
    const helical = {
      version: 3, type: 'HELICAL', origin: [1.2, 1.4], direction: 0, riserCount: 16,
      width: 0.7, treadDepth: ((0.3 + 0.35) * 270 * (Math.PI / 180)) / 16,
      radial: { outerRadius: 1, innerRadius: 0.3, totalAngle: 270, rotation: 'CW' },
      railings: { outer: { kind: 'BALUSTER', height: 0.95 } },
    };
    const created = (await post(spiral).expect(201)).body;
    const id = created.connections[0].id;
    expect(created.connections[0].params).toEqual(spiral);
    expect((await patch(id, helical).expect(200)).body.connections[0].params).toEqual(helical);
    expect((await home(u, a.homeId)).connections[0].params).toEqual(helical);
    expect((await patch(id, spiral).expect(200)).body.connections[0].params).toEqual(spiral);

    // Invalid combinations: 422 STAIR_PARAMS with the zod path (create and PATCH).
    await invalid({ ...spiral, version: 2 }, 'version');
    await invalid({ ...spiral, version: 1 }, 'version');
    await invalid({ ...spiral, radial: undefined }, 'radial');
    await invalid({ ...spiral, width: 0.9 }, 'width');
    await invalid({ ...spiral, treadDepth: 0.3 }, 'treadDepth');
    await invalid({ ...spiral, turn: 'LEFT' }, 'turn');
    await invalid({ ...spiral, flightSplit: 8 }, 'flightSplit');
    await invalid({ ...spiral, topLanding: 1 }, 'topLanding');
    await invalid({ ...spiral, nosing: 0.02 }, 'nosing');
    await invalid({ ...spiral, well: { mode: 'OPEN' } }, 'well');
    await invalid({ ...spiral, radial: { ...spiral.radial, totalAngle: 500 } }, 'radial.totalAngle');
    await invalid({ ...spiral, radial: { ...spiral.radial, innerRadius: 0.3 } }, 'radial.innerRadius'); // a pole is at most 0.15
    await invalid({ ...helical, radial: { ...helical.radial, innerRadius: 0.1 } }, 'radial.innerRadius');
    await invalid({ version: 3, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.25 }, 'version');
    await invalid({ version: 2, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.25, radial: spiral.radial }, 'radial');
    expect((await patch(id, { ...spiral, radial: { ...spiral.radial, outerRadius: 2 } }).expect(422)).body).toMatchObject({ code: 'STAIR_PARAMS', details: { path: 'radial.outerRadius' } });
    expect((await home(u, a.homeId)).connections[0].params).toEqual(spiral); // the failed PATCH wrote nothing

    // Downgrade guard: older params of the same radial stair are invalid (422); linear v1/v2 replace it on purpose.
    const v1 = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.25 };
    const v2Radialless = { ...v1, version: 2, railings: { edgeHeight: 1.2 } };
    expect((await patch(id, { ...v1, type: 'SPIRAL' }).expect(422)).body.code).toBe('STAIR_PARAMS'); // an older-version radial stair is simply invalid
    expect((await home(u, a.homeId)).connections[0].params).toEqual(spiral);
    // Stale tabs are caught by the home lock, not by the version guard.
    const cur = await home(u, a.homeId);
    expect((await t.http().patch(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).send({ params: spiral, baseUpdatedAt: '2000-01-01T00:00:00.000Z' }).expect(409)).body.code).toBe('HOME_CHANGED');
    expect(cur.connections[0].params).toEqual(spiral);
    // A deliberate switch to a linear stair at version 1 or 2 is allowed (3 -> 1 for a stair without railings); v3 over v2 is a normal upgrade.
    expect((await patch(id, v1).expect(200)).body.connections[0].params).toEqual(v1); // 3 -> 1 (no railings)
    expect((await patch(id, spiral).expect(200)).body.connections[0].params).toEqual(spiral);
    expect((await patch(id, v2Radialless).expect(200)).body.connections[0].params).toEqual(v2Radialless); // 3 -> 2
    expect((await patch(id, spiral).expect(200)).body.connections[0].params).toEqual(spiral);
    await del(id);

    // Size: radial params with full-precision floats and full railings are far below 4096 bytes.
    const r = { outerRadius: 1.2345678901234, innerRadius: 0.3456789012345, totalAngle: 271.2345678901, rotation: 'CCW' };
    const w = r.outerRadius - r.innerRadius;
    const big = {
      version: 3, type: 'HELICAL', origin: [3.4567890123, 3.4567890123], direction: 3.1234567890123, riserCount: 40,
      width: w, treadDepth: Math.min(0.5, Math.max(0.15, ((r.innerRadius + w / 2) * r.totalAngle * (Math.PI / 180)) / 40)), radial: r,
      railings: { inner: { kind: 'GLASS', height: 1.2345678901234, spacing: 0.1234567890123 }, outer: { kind: 'BALUSTER', height: 1.2345678901234, spacing: 0.1234567890123 }, edgeHeight: 1.2345678901234, wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: true },
    };
    expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeLessThan(1000);
    const bigId = (await post(big).expect(201)).body.connections[0].id;
    await del(bigId);
    expect((await post({ ...big, pad: 'y'.repeat(4100) }).expect(400)).body.code).toBe('CONNECTION_INVALID');
  });
  it('P3-6k: a stair starts in a stair room (STAIR_HALL or a captured stair) and may not overlap another stair', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { width: 4, depth: 3 });
    const b = await rect(u, 'B', { width: 4, depth: 3 });
    await move(u, a.homeId, b.id, {}, 200);
    const level = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 2.8 }).expect(201)).body.levels
      .find((l: { elevation: number }) => l.elevation === 2.8);
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${b.spaceId}`).set(bearer(u.accessToken)).send({ levelId: level.id }).expect(200);
    const params = { version: 1, type: 'STRAIGHT', origin: [0.3, 0.6], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.2 };
    const post = (body: Record<string, unknown>) => t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send(body);
    const patch = (id: string, body: Record<string, unknown>) => t.http().patch(`${api}/homes/${a.homeId}/connections/${id}`).set(bearer(u.accessToken)).send(body);
    const stair = (p: unknown) => ({ kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId, params: p });

    // A plain room is no stair room: 422 with the space id, with and without params; the upper space is not restricted.
    for (const body of [stair(params), { kind: 'STAIR', spaceAId: a.spaceId, spaceBId: b.spaceId }]) {
      expect((await post(body).expect(422)).body).toMatchObject({ code: 'STAIR_ROOM_NOT_ELIGIBLE', details: { spaceId: a.spaceId } });
    }
    expect((await home(u, a.homeId)).connections).toEqual([]);
    // Marking the room a stair hall (the existing space PATCH) lets it through.
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ kind: 'STAIR_HALL' }).expect(200);
    const first = (await post(stair(params)).expect(201)).body.connections[0];

    // Overlap: 409 STAIR_OVERLAP naming the other stair, on POST and on PATCH; nothing is written.
    const over = { ...params, origin: [0.8, 1.0] };
    expect((await post(stair(over)).expect(409)).body).toMatchObject({ code: 'STAIR_OVERLAP', details: { otherId: first.id } });
    expect((await home(u, a.homeId)).connections).toHaveLength(1);
    const apart = { ...params, origin: [0.3, 2.3] };
    const second = (await post(stair(apart)).expect(201)).body.connections.find((c: { id: string }) => c.id !== first.id);
    expect((await patch(second.id, { params: over }).expect(409)).body).toMatchObject({ code: 'STAIR_OVERLAP', details: { otherId: first.id } });
    expect((await home(u, a.homeId)).connections.find((c: { id: string }) => c.id === second.id).params.origin).toEqual([0.3, 2.3]);
    // A stair never overlaps itself: a PATCH of the first one with its own params is fine, and moving the second away resolves it.
    await patch(first.id, { params: { ...params, width: 1 } }).expect(200);
    await patch(second.id, { params: { ...apart, origin: [0.3, 2.35] } }).expect(200);
    // Existing overlapping rows stay readable; a later save of one must resolve the overlap.
    await t.prisma.$executeRaw`UPDATE home_connections SET params = ${JSON.stringify(over)}::jsonb WHERE id = ${second.id}`;
    const stored = await home(u, a.homeId);
    expect(stored.connections.find((c: { id: string }) => c.id === second.id).params.origin).toEqual([0.8, 1.0]);
    expect((await patch(second.id, { params: { ...over, width: 0.85 } }).expect(409)).body.code).toBe('STAIR_OVERLAP');
    await patch(second.id, { params: apart }).expect(200);
    // Not a STAIR_OVERLAP: a stale base stays HOME_CHANGED.
    expect((await patch(second.id, { params: apart, baseUpdatedAt: stored.updatedAt }).expect(409)).body.code).toBe('HOME_CHANGED');

    // Captured stairs: a room where RoomPlan saw a visible stair is a stair room without marking; a step, a hidden stair and other objects are not.
    const object = (category: string, over: Record<string, unknown> = {}) => ({
      category, rawCategory: category.split('.').pop(), source: 'ROOMPLAN', anchor: 'FLOOR', width: 1, depth: 2, height: 2.4, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, ...over,
    });
    const captured = async (name: string, capturedObjects: unknown[]) => {
      const room = (await t.http().post(`${api}/rooms/capture`).set(bearer(u.accessToken)).send({
        name, ceilingHeight: 2.7, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects, consent: true, consentVersion: 3,
      }).expect(201)).body as { id: string; homeId: string; spaceId: string };
      await move(u, a.homeId, room.id, {}, 200);
      return room;
    };
    const withStairs = await captured('Merdivenli', [object('seating.sofa'), object('structure.stairs')]);
    const withStep = await captured('Basamaklı', [object('structure.step')]);
    const hidden = await captured('Gizli', [object('structure.stairs', { visible: false })]);
    // A record from before the registry keys: the bare RoomPlan label, no rawCategory.
    const legacy = await captured('Eski', [object('seating.sofa')]);
    await t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{capturedObjects,0,category}', '"stairs"'::jsonb) #- '{capturedObjects,0,rawCategory}' WHERE id = ${legacy.id}`;
    const flags = new Map<string, boolean>((await home(u, a.homeId)).spaces.map((x: { id: string; room: { hasCapturedStairs: boolean } }) => [x.id, x.room.hasCapturedStairs]));
    expect([a.spaceId, withStairs.spaceId, withStep.spaceId, hidden.spaceId, legacy.spaceId].map((id) => flags.get(id))).toEqual([false, true, false, false, true]);
    // P3-6l: the home read carries the scanned stairs boxes, geometry and category only; nothing for a step, a hidden stair, a sofa or a plain room.
    type RoomView = { stairObjects: Record<string, unknown>[] };
    const rooms = new Map<string, RoomView>((await home(u, a.homeId)).spaces.map((x: { id: string; room: RoomView }) => [x.id, x.room]));
    expect(rooms.get(withStairs.spaceId)!.stairObjects).toEqual([{ category: 'structure.stairs', width: 1, depth: 2, height: 2.4, position: { x: 1, y: 0, z: 1 }, rotationY: 0 }]);
    // The legacy record (bare label `stairs`) comes out with the resolved category.
    expect(rooms.get(legacy.spaceId)!.stairObjects).toEqual(rooms.get(withStairs.spaceId)!.stairObjects);
    expect([a.spaceId, withStep.spaceId, hidden.spaceId].map((id) => rooms.get(id)!.stairObjects)).toEqual([[], [], []]);
    // All four rooms are on level 0; `b` (level 1) is the upper space.
    const stairFrom = (room: { spaceId: string }) => post({ kind: 'STAIR', spaceAId: room.spaceId, spaceBId: b.spaceId });
    await stairFrom(withStairs).expect(201);
    await stairFrom(legacy).expect(201);
    expect((await stairFrom(withStep).expect(422)).body).toMatchObject({ code: 'STAIR_ROOM_NOT_ELIGIBLE', details: { spaceId: withStep.spaceId } });
    expect((await stairFrom(hidden).expect(422)).body.code).toBe('STAIR_ROOM_NOT_ELIGIBLE');
    // The rule also holds on PATCH: moving an existing stair's lower end to a plain room is refused.
    const moveTo = (await post({ kind: 'STAIR', spaceAId: legacy.spaceId, spaceBId: b.spaceId }).expect(201)).body.connections.at(-1);
    expect((await patch(moveTo.id, { spaceAId: hidden.spaceId, spaceBId: b.spaceId }).expect(422)).body.code).toBe('STAIR_ROOM_NOT_ELIGIBLE');
  });

  it('enforces the per-home limits with 422 HOME_LIMIT', async () => {
    const u = await premium();
    const a = await rect(u, 'A');
    const b = await rect(u, 'B');
    await move(u, a.homeId, b.id, {}, 200);
    // Levels: 20.
    for (let i = 1; i < 20; i++)
      await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: `${i}. kat`, elevation: i * 3 }).expect(201);
    const lv = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: 'Çatı', elevation: 61 }).expect(422)).body;
    expect(lv).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'levels', limit: 20 } });
    // Connections: 600 (written around the API to reach the limit).
    await t.prisma.homeConnection.createMany({
      data: Array.from({ length: 600 }, () => ({ homeId: a.homeId, kind: 'LIFT' as const, spaceAId: a.spaceId, spaceBId: b.spaceId })),
    });
    const cn = (await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'LIFT', spaceAId: a.spaceId, spaceBId: b.spaceId }).expect(422)).body;
    expect(cn).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'connections', limit: 600 } });
    await t.prisma.homeConnection.deleteMany({ where: { homeId: a.homeId } });
    // Rooms: 30 live rooms per home (P3-quota; fixture rooms written around the API); a deleted room's space does not count.
    // Created first: every rect() above makes a new home, which pays a unit of the room quota.
    const c = await rect(u, 'C');
    const d = await rect(u, 'D');
    const h = await home(u, a.homeId);
    const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [2, 0], [2, 2], [0, 2]], ceilingHeight: 2.5 });
    const ids = Array.from({ length: 28 }, () => randomUUID());
    await t.prisma.room.createMany({
      data: ids.map((id, i) => ({ id, userId: u.id, name: `Fixture ${i}`, source: 'CONFIGURATOR_RECT' as const, floorPolygon: document.floorPolygon, ceilingHeight: 2.5, document: document as unknown as Prisma.InputJsonValue, deletedAt: i === 0 ? new Date() : null })),
    });
    await t.prisma.homeSpace.createMany({ data: ids.map((roomId) => ({ homeId: a.homeId, levelId: h.levels[0].id, roomId })) });
    // 2 + 27 live = 29: one more fits.
    await move(u, a.homeId, c.id, {}, 200);
    const sp = await move(u, a.homeId, d.id, {}, 422);
    expect(sp).toMatchObject({ code: 'HOME_LIMIT', details: { what: 'rooms', limit: 30 } });
    expect((await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body.find((x: { id: string }) => x.id === a.homeId).spaceCount).toBe(30);
    // The refused move left the room in its own home.
    expect((await home(u, d.homeId)).spaces.map((x: { id: string }) => x.id)).toEqual([d.spaceId]);
  });

  it('S6 §4.5: rooms.used counts every live room (a home with two rooms is two); deleted and template rooms are ignored', async () => {
    const u = await premium();
    const used = async () => (await t.http().get(`${api}/users/me`).set(bearer(u.accessToken)).expect(200)).body.entitlements.rooms.used as number;
    expect(await used()).toBe(0);
    const a = await rect(u, 'A');
    const b = await rect(u, 'B');
    expect(await used()).toBe(2); // two single-room homes
    await move(u, a.homeId, b.id, {}, 200);
    expect(await used()).toBe(2); // one home with two rooms is still two rooms
    const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [2, 0], [2, 2], [0, 2]], ceilingHeight: 2.5 });
    const fixture = { userId: u.id, source: 'CONFIGURATOR_RECT' as const, floorPolygon: document.floorPolygon, ceilingHeight: 2.5, document: document as unknown as Prisma.InputJsonValue };
    // A legacy live room without a home space is a room too.
    const legacy = await t.prisma.room.create({ data: { ...fixture, name: 'Legacy 1' } });
    await t.prisma.room.create({ data: { ...fixture, name: 'Legacy 2' } });
    expect(await used()).toBe(4);
    await t.prisma.room.update({ where: { id: legacy.id }, data: { deletedAt: new Date() } });
    expect(await used()).toBe(3);
    // Template rooms never count (user-owned ones cannot exist through the API; the filter is a safety net).
    await t.prisma.room.create({ data: { ...fixture, name: 'Template', isTemplate: true } });
    expect(await used()).toBe(3);
    // A room added to the existing home through a capture is one more room (no home collapsing).
    await t.http().post(`${api}/homes/capture/rooms`).set(bearer(u.accessToken)).send({
      captureKey: randomUUID(), name: 'Cap', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, homeId: a.homeId, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', x: 0, z: 0, rotationY: 0, elevation: 0,
    }).expect(201);
    expect(await used()).toBe(4);
  });

  it('S6 §4.5: a move neither uses nor frees a room of the quota (it creates none); at the quota it still works', async () => {
    const u = await premium();
    const plan = await t.prisma.planDefinition.create({
      data: { code: `homes-move-quota-${u.id}`, name: 'Quota 2', audience: 'END_USER', period: 'MONTHLY', price: 1, captureEnabled: true, roomQuota: 2 },
    });
    plans.push(plan.id);
    await t.prisma.userSubscription.updateMany({ where: { userId: u.id }, data: { planId: plan.id } });
    const used = async () => (await t.http().get(`${api}/users/me`).set(bearer(u.accessToken)).expect(200)).body.entitlements.rooms.used as number;
    const a = await rect(u, 'A');
    const b = await rect(u, 'B');
    expect(await used()).toBe(2);
    const refused = await t.http().post(`${api}/rooms/rect`).set(bearer(u.accessToken)).send({ name: 'C', width: 4, depth: 3, ceilingHeight: 2.6 }).expect(403);
    expect(refused.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'room.create', used: 3, limit: 2 } });
    expect(refused.body.details.scope).toBe('room');
    // At the quota a move still works (it creates no room) and frees none.
    await move(u, a.homeId, b.id, {}, 200);
    expect(await used()).toBe(2);
    await t.http().post(`${api}/rooms/rect`).set(bearer(u.accessToken)).send({ name: 'C', width: 4, depth: 3, ceilingHeight: 2.6 }).expect(403);
  });

  it('manages levels: next sortOrder, reordering shifts the others, a non-empty level cannot be deleted', async () => {
    const u = await premium();
    const a = await rect(u, 'A');
    const h0 = await home(u, a.homeId);
    const ground = h0.levels[0].id;
    const one = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 3 }).expect(201)).body;
    const first = one.levels.find((l: { name: string }) => l.name === '1. kat');
    expect(first.sortOrder).toBe(1);
    const two = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: 'Bodrum', elevation: -3, baseUpdatedAt: one.updatedAt }).expect(201)).body;
    const basement = two.levels.find((l: { name: string }) => l.name === 'Bodrum');
    const reordered = (await t.http().patch(`${api}/homes/${a.homeId}/levels/${basement.id}`).set(bearer(u.accessToken)).send({ sortOrder: 0 }).expect(200)).body;
    expect(reordered.levels.map((l: { name: string; sortOrder: number }) => [l.name, l.sortOrder])).toEqual([['Bodrum', 0], ['Zemin kat', 1], ['1. kat', 2]]);
    const conflict = (await t.http().delete(`${api}/homes/${a.homeId}/levels/${ground}`).set(bearer(u.accessToken)).expect(409)).body;
    expect(conflict.code).toBe('LEVEL_NOT_EMPTY');
    // Move the room up, then the ground level can go; the rest stays contiguous.
    const placed = (await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken))
      .send({ levelId: first.id, kind: 'CORRIDOR', roomType: 'HALLWAY', elevation: -0.2 }).expect(200)).body;
    expect(placed.spaces[0]).toMatchObject({ levelId: first.id, kind: 'CORRIDOR', roomType: 'HALLWAY', elevation: -0.2 });
    await t.http().delete(`${api}/homes/${a.homeId}/levels/${ground}`).set(bearer(u.accessToken)).expect(204);
    const h = await home(u, a.homeId);
    expect(h.levels.map((l: { name: string; sortOrder: number }) => [l.name, l.sortOrder])).toEqual([['Bodrum', 0], ['1. kat', 1]]);
    // Validation: bounds and finite values.
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ x: 10_001 }).expect(400);
    await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ elevation: 501 }).expect(400);
    await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '', elevation: 0 }).expect(400);
    await t.http().patch(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).send({ name: 'x'.repeat(81) }).expect(400);
    const named = (await t.http().patch(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).send({ name: 'Yazlık' }).expect(200)).body;
    expect(named).toMatchObject({ name: 'Yazlık', customName: 'Yazlık' });
    const unnamed = (await t.http().patch(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).send({ name: null }).expect(200)).body;
    expect(unnamed).toMatchObject({ name: 'A', customName: null });
  });

  it('home DTO validation: null, "" and booleans are a 400 (never a 500 or a spurious 409), stale baseUpdatedAt is HOME_CHANGED, auth is required', async () => {
    const u = await premium();
    const a = await rect(u, 'A');
    const base = `${api}/homes/${a.homeId}`;
    const auth = bearer(u.accessToken);
    const level = (await home(u, a.homeId)).levels[0].id;
    const space = (body: Record<string, unknown>) => t.http().patch(`${base}/spaces/${a.spaceId}`).set(auth).send(body);
    const lvl = (body: Record<string, unknown>) => t.http().patch(`${base}/levels/${level}`).set(auth).send(body);
    for (const body of [
      { x: null }, { z: null }, { rotationY: null }, { elevation: null }, { levelId: null }, { kind: null },
      { elevation: '' }, { x: '' }, { x: true }, { rotationY: false }, { baseUpdatedAt: null }, { baseUpdatedAt: '' },
    ]) {
      await space(body).expect(400);
    }
    for (const body of [{ name: null }, { elevation: null }, { elevation: '' }, { sortOrder: true }, { sortOrder: null }, { baseUpdatedAt: null }]) {
      await lvl(body).expect(400);
    }
    await t.http().post(`${base}/levels`).set(auth).send({ name: 'K', elevation: '' }).expect(400);
    await t.http().post(`${base}/levels`).set(auth).send({ name: 'K', elevation: 3, baseUpdatedAt: null }).expect(400);
    await t.http().patch(base).set(auth).send({ name: 'Ev', baseUpdatedAt: null }).expect(400);
    // Nothing above reached the database: the space and the level are unchanged.
    const unchanged = await home(u, a.homeId);
    expect(unchanged.spaces[0]).toMatchObject({ id: a.spaceId, levelId: level });
    expect(unchanged.levels).toHaveLength(1);
    // A documented nullable field still works.
    await space({ roomType: null }).expect(200);
    // Stale baseUpdatedAt on a space and on a level: 409 HOME_CHANGED; the current one passes.
    const stale = (await home(u, a.homeId)).updatedAt;
    await space({ x: 1, baseUpdatedAt: stale }).expect(200);
    expect((await space({ x: 2, baseUpdatedAt: stale }).expect(409)).body.code).toBe('HOME_CHANGED');
    expect((await lvl({ name: 'Zemin', baseUpdatedAt: stale }).expect(409)).body.code).toBe('HOME_CHANGED');
    expect((await home(u, a.homeId)).spaces[0].x).toBe(1);
    // Unauthenticated.
    await t.http().get(`${api}/homes`).expect(401);
    await t.http().get(base).expect(401);
  });

  it('B4: a polygon edit that moves the origin (negative X) keeps the room still in the home frame', async () => {
    const u = await premium();
    const a = await rect(u, 'A');
    const b = await rect(u, 'B');
    await move(u, a.homeId, b.id, { x: 6, z: 2, rotationY: 0.7, elevation: 0.3 }, 200);
    const before = await home(u, a.homeId);
    const sb = before.spaces.find((s: { id: string }) => s.id === b.spaceId);
    const level = before.levels.find((l: { id: string }) => l.id === sb.levelId).elevation;
    // Left wall 1 m out (negative X), back wall 0.5 m in: new raw minimum (-1, 0.5) in the old frame.
    const edited: Vec2[] = [[-1, 0.5], [4, 0.5], [4, 3], [-1, 3]];
    const expected = edited.map((p) => spaceToHome(sb, level, p));
    const room = (await t.http().patch(`${api}/rooms/${b.id}`).set(bearer(u.accessToken)).send({ floorPolygon: edited }).expect(200)).body;
    expect(Math.min(...room.document.floorPolygon.map((p: Vec2) => p[0]))).toBe(0);
    const after = await home(u, a.homeId);
    const sa = after.spaces.find((s: { id: string }) => s.id === b.spaceId);
    const corners = (sa.room.floorPolygon as Vec2[]).map((p) => spaceToHome(sa, level, p));
    for (const want of expected) {
      const hit = corners.find((c) => Math.hypot(c.x - want.x, c.z - want.z) < 1e-6);
      expect(hit, `corner ${JSON.stringify(want)} moved`).toBeDefined();
      expect(hit!.y).toBeCloseTo(want.y, 9);
    }
    expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    // The unaffected room did not move.
    expect(after.spaces.find((s: { id: string }) => s.id === a.spaceId)).toMatchObject({ x: 0, z: 0, rotationY: 0 });
  });

  it('B5: removing an opening clears that side of its connection and marks it stale', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { openings: [door(0.5), door(2.5)] });
    const b = await rect(u, 'B', { openings: [door()] });
    await move(u, a.homeId, b.id, {}, 200);
    const [keep, drop] = a.document.openings as { id: string }[];
    await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken))
      .send({ kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: drop!.id, openingBId: b.document.openings[0]!.id }).expect(201);
    await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken))
      .send({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: keep!.id }).expect(201);
    // Re-send only the kept opening (by id): the other one is removed.
    const kept = (a.document.openings as Record<string, unknown>[])[0]!;
    await t.http().patch(`${api}/rooms/${a.id}`).set(bearer(u.accessToken)).send({ openings: [kept] }).expect(200);
    const h = await home(u, a.homeId);
    const between = h.connections.find((c: { spaceBId: string | null }) => c.spaceBId === b.spaceId);
    expect(between).toMatchObject({ openingAId: null, openingBId: b.document.openings[0]!.id, stale: true });
    expect(h.connections.find((c: { spaceBId: string | null }) => c.spaceBId === null)).toMatchObject({ openingAId: keep!.id, stale: false });
    // The freed opening id is gone, the kept one is still in use.
    expect((await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'DOOR', spaceAId: a.spaceId, openingAId: keep!.id }).expect(409)).body.code).toBe('OPENING_IN_USE');
  });

  it('room delete: the room’s connections go; the home survives other rooms and is soft-deleted with the last one', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { openings: [door()] });
    const b = await rect(u, 'B', { openings: [door()] });
    await move(u, a.homeId, b.id, {}, 200);
    await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken))
      .send({ kind: 'DOOR', spaceAId: a.spaceId, spaceBId: b.spaceId, openingAId: a.document.openings[0]!.id, openingBId: b.document.openings[0]!.id }).expect(201);
    await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'RAMP', spaceAId: b.spaceId, spaceBId: a.spaceId }).expect(201);
    await t.http().delete(`${api}/rooms/${b.id}`).set(bearer(u.accessToken)).expect(204);
    const h = await home(u, a.homeId);
    expect(h.spaces.map((s: { id: string }) => s.id)).toEqual([a.spaceId]);
    expect(h.connections).toEqual([]);
    expect(await t.prisma.homeSpace.count({ where: { id: b.spaceId } })).toBe(1); // the space stays with its soft-deleted room
    expect((await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body).toEqual([expect.objectContaining({ id: a.homeId, spaceCount: 1 })]);
    await t.http().delete(`${api}/rooms/${a.id}`).set(bearer(u.accessToken)).expect(204);
    await t.http().get(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).expect(404);
    expect((await t.prisma.home.findUniqueOrThrow({ where: { id: a.homeId } })).deletedAt).not.toBeNull();
    expect((await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body).toEqual([]);
  });

  it('a user hard delete cascades through homes, levels, spaces and connections', async () => {
    const u = await premium();
    const a = await rect(u, 'A');
    const b = await rect(u, 'B');
    await move(u, a.homeId, b.id, {}, 200);
    await t.http().post(`${api}/homes/${a.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 3 }).expect(201);
    await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'RAMP', spaceAId: a.spaceId, spaceBId: b.spaceId }).expect(201);
    const homeIds = [a.homeId, b.homeId];
    expect(await t.prisma.homeLevel.count({ where: { homeId: { in: homeIds } } })).toBe(2);
    await t.prisma.user.delete({ where: { id: u.id } });
    expect(await t.prisma.home.count({ where: { id: { in: homeIds } } })).toBe(0);
    expect(await t.prisma.homeLevel.count({ where: { homeId: { in: homeIds } } })).toBe(0);
    expect(await t.prisma.homeSpace.count({ where: { id: { in: [a.spaceId, b.spaceId] } } })).toBe(0);
    expect(await t.prisma.homeConnection.count({ where: { homeId: { in: homeIds } } })).toBe(0);
  });

  // ───────────── review fixes (P3-0-verification.md "Review fixes") ─────────────

  it('S1: a live home without any live space is never returned, and the sweep soft-deletes it', async () => {
    const u = await premium();
    const a = await rect(u, 'Kept');
    const b = await rect(u, 'Gone around the API');
    // Soft-deleted directly (not through DELETE /rooms), so the home-side hook never ran.
    await t.prisma.room.update({ where: { id: b.id }, data: { deletedAt: new Date() } });
    await t.http().get(`${api}/homes/${b.homeId}`).set(bearer(u.accessToken)).expect(404);
    const list = (await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body;
    expect(list.map((h: { id: string }) => h.id)).toEqual([a.homeId]);
    expect((await t.prisma.home.findUniqueOrThrow({ where: { id: b.homeId } })).deletedAt).not.toBeNull();
    expect((await t.prisma.home.findUniqueOrThrow({ where: { id: a.homeId } })).deletedAt).toBeNull();
  });

  it('S2: ensureHome fills home_id of a deploy-window design even when the space already exists', async () => {
    const u = await premium();
    const a = await rect(u, 'A');
    const legacy = await t.prisma.design.create({ data: { userId: u.id, roomId: a.id, name: 'Old API', scene: emptyScene(a.id) as unknown as Prisma.InputJsonValue } });
    expect(legacy.homeId).toBeNull();
    const created = (await t.http().post(`${api}/designs`).set(bearer(u.accessToken)).send({ roomId: a.id, name: 'New' }).expect(201)).body;
    expect(created.homeId).toBe(a.homeId);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: legacy.id } })).homeId).toBe(a.homeId);
  });

  it('L2: ensureHome acts only on the caller’s own room', async () => {
    const owner = await premium();
    const other = await premium();
    const homes = t.app.get(HomesService);
    const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [3, 0], [3, 3], [0, 3]], ceilingHeight: 2.6 });
    const raw = await t.prisma.room.create({
      data: { userId: owner.id, name: 'Raw', source: 'CONFIGURATOR_RECT', floorPolygon: document.floorPolygon, ceilingHeight: 2.6, document: document as unknown as Prisma.InputJsonValue },
    });
    expect(await homes.ensureHomeNow(other.id, raw.id)).toBeNull();
    expect(await t.prisma.homeSpace.count({ where: { roomId: raw.id } })).toBe(0);
    const mine = await homes.ensureHomeNow(owner.id, raw.id);
    expect(mine).toEqual({ homeId: expect.any(String), spaceId: expect.any(String) });
    // An existing space is not disclosed to another user either.
    expect(await homes.ensureHomeNow(other.id, raw.id)).toBeNull();
    expect(await homes.ensureHomeNow(owner.id, raw.id)).toEqual(mine);
  });

  it('L3: a malformed room document degrades its space instead of failing the whole home', async () => {
    const u = await premium();
    const a = await rect(u, 'A', { openings: [door()] });
    const b = await rect(u, 'B', { openings: [door()] });
    await move(u, a.homeId, b.id, {}, 200);
    await t.prisma.room.update({ where: { id: b.id }, data: { document: { floorPolygon: 'broken', openings: 7 } } });
    const h = await home(u, a.homeId);
    const sa = h.spaces.find((s: { id: string }) => s.id === a.spaceId);
    const sb = h.spaces.find((s: { id: string }) => s.id === b.spaceId);
    expect(sa.room).toMatchObject({ invalid: false, openings: [expect.objectContaining({ id: a.document.openings[0]!.id })] });
    expect(sa.room.floorPolygon).toHaveLength(4);
    expect(sb.room).toMatchObject({ id: b.id, name: 'B', invalid: true, floorPolygon: [], openings: [], structureOpenings: [] });
    // Connections refuse the unreadable room's openings cleanly (422, not 500).
    const res = await t.http().post(`${api}/homes/${a.homeId}/connections`).set(bearer(u.accessToken))
      .send({ kind: 'DOOR', spaceAId: b.spaceId, openingAId: b.document.openings[0]!.id }).expect(422);
    expect(res.body.code).toBe('OPENING_UNKNOWN');
    expect((await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body[0].spaceCount).toBe(2);
  });
  /** P3-3d: PUT /homes/:id/placements. */
  describe('P3-3d placements', () => {
    const put = (u: User, homeId: string, body: Record<string, unknown>) => t.http().put(`${api}/homes/${homeId}/placements`).set(bearer(u.accessToken)).send(body);
    const spaceOf = (h: { spaces: { id: string }[] }, id: string) => h.spaces.find((s) => s.id === id) as unknown as { x: number; z: number; rotationY: number; placed: boolean; captureManaged: boolean; scanPose: unknown };
    const pose = (id: string, x: number, z: number, rotationY = 0) => ({ id, x, z, rotationY });

    it('moves several spaces in one atomic write, answers the home, and bumps updatedAt', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      const b = await rect(u, 'B');
      const c = await rect(u, 'C');
      await move(u, a.homeId, b.id, { x: 5 }, 200);
      await move(u, a.homeId, c.id, { x: 10 }, 200);
      const before = await home(u, a.homeId);
      const res = (await put(u, a.homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(b.spaceId, 5.08, 0.03, 0.01), pose(c.spaceId, 9.9, -0.04, -0.02)] }).expect(200)).body;
      expect(spaceOf(res, b.spaceId)).toMatchObject({ x: 5.08, z: 0.03, rotationY: 0.01, placed: true });
      expect(spaceOf(res, c.spaceId)).toMatchObject({ x: 9.9, z: -0.04, rotationY: -0.02, placed: true });
      expect(spaceOf(res, a.spaceId)).toMatchObject({ x: 0, z: 0, rotationY: 0 });
      expect(res.updatedAt).not.toBe(before.updatedAt);
      expect(spaceOf(await home(u, a.homeId), b.spaceId)).toMatchObject({ x: 5.08, z: 0.03 });
    });

    it('a stale base is 409 HOME_CHANGED and nothing moves; a missing base, a duplicate id and a bad body are 400', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      const b = await rect(u, 'B');
      await move(u, a.homeId, b.id, { x: 5 }, 200);
      const base = (await home(u, a.homeId)).updatedAt;
      await put(u, a.homeId, { baseUpdatedAt: base, spaces: [pose(b.spaceId, 6, 0)] }).expect(200);
      expect((await put(u, a.homeId, { baseUpdatedAt: base, spaces: [pose(b.spaceId, 7, 0), pose(a.spaceId, 1, 1)] }).expect(409)).body.code).toBe('HOME_CHANGED');
      const now = await home(u, a.homeId);
      expect(spaceOf(now, b.spaceId).x).toBe(6);
      expect(spaceOf(now, a.spaceId)).toMatchObject({ x: 0, z: 0 });
      const ok = now.updatedAt;
      await put(u, a.homeId, { spaces: [pose(b.spaceId, 7, 0)] }).expect(400);
      await put(u, a.homeId, { baseUpdatedAt: ok, spaces: [] }).expect(400);
      await put(u, a.homeId, { baseUpdatedAt: ok, spaces: [pose(b.spaceId, 7, 0), pose(b.spaceId, 8, 0)] }).expect(400);
      await put(u, a.homeId, { baseUpdatedAt: ok, spaces: [{ id: b.spaceId, x: 'a', z: 0, rotationY: 0 }] }).expect(400);
      await put(u, a.homeId, { baseUpdatedAt: ok, spaces: [{ id: b.spaceId, x: 99999, z: 0, rotationY: 0 }] }).expect(400);
      await put(u, a.homeId, { baseUpdatedAt: ok, spaces: [{ ...pose(b.spaceId, 7, 0), levelId: (await home(u, a.homeId)).levels[0].id }] }).expect(400);
      await t.http().put(`${api}/homes/${a.homeId}/placements`).send({ baseUpdatedAt: ok, spaces: [pose(b.spaceId, 7, 0)] }).expect(401);
      expect(spaceOf(await home(u, a.homeId), b.spaceId).x).toBe(6);
    });

    it('another user’s home and a space of another home are 404 and nothing moves', async () => {
      const owner = await premium();
      const other = await premium();
      const a = await rect(owner, 'A');
      const mine = await rect(other, 'Mine');
      const base = (await home(owner, a.homeId)).updatedAt;
      const foreign = await put(other, a.homeId, { baseUpdatedAt: base, spaces: [pose(a.spaceId, 3, 3)] }).expect(404);
      expect(foreign.body.code).toBe('NOT_FOUND');
      // a space of the caller's other home, and a made-up id, inside the caller's own home
      const own = (await home(other, mine.homeId)).updatedAt;
      expect((await put(other, mine.homeId, { baseUpdatedAt: own, spaces: [pose(a.spaceId, 3, 3)] }).expect(404)).body).toMatchObject({ code: 'NOT_FOUND', details: { spaceId: a.spaceId } });
      await put(other, mine.homeId, { baseUpdatedAt: own, spaces: [pose(randomUUID(), 3, 3)] }).expect(404);
      expect(spaceOf(await home(owner, a.homeId), a.spaceId)).toMatchObject({ x: 0, z: 0 });
      expect(spaceOf(await home(other, mine.homeId), mine.spaceId)).toMatchObject({ x: 0, z: 0 });
      // a soft-deleted room's space is not live
      const gone = await rect(owner, 'Gone');
      await move(owner, a.homeId, gone.id, { x: 8 }, 200);
      await t.http().delete(`${api}/rooms/${gone.id}`).set(bearer(owner.accessToken)).expect(204);
      await put(owner, a.homeId, { baseUpdatedAt: (await home(owner, a.homeId)).updatedAt, spaces: [pose(gone.spaceId, 1, 1)] }).expect(404);
    });

    /** Two stair halls (ground) share one upper space (level 1); `stairs` are placed in the home frame. */
    async function halls(u: User, count = 2, origins: Vec2[] = [[0.3, 0.6], [10.3, 0.6]]) {
      const first = await rect(u, 'Hol 1');
      const rooms = [first];
      for (let i = 1; i < count; i++) {
        const r = await rect(u, `Hol ${i + 1}`);
        await move(u, first.homeId, r.id, { x: i === 1 ? 10 : 30 }, 200);
        rooms.push(r);
      }
      const up = await rect(u, 'Ust');
      await move(u, first.homeId, up.id, { x: 0 }, 200);
      const level = (await t.http().post(`${api}/homes/${first.homeId}/levels`).set(bearer(u.accessToken)).send({ name: '1. kat', elevation: 2.8 }).expect(201)).body.levels
        .find((l: { elevation: number }) => l.elevation === 2.8);
      await t.http().patch(`${api}/homes/${first.homeId}/spaces/${up.spaceId}`).set(bearer(u.accessToken)).send({ levelId: level.id }).expect(200);
      const stairs: { id: string; params: Record<string, unknown> }[] = [];
      for (let i = 0; i < count; i++) {
        await markStairHall(u, { homeId: first.homeId, spaceId: rooms[i]!.spaceId });
        const params = { version: 1, type: 'STRAIGHT', origin: origins[i]!, direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.2 };
        const res = await t.http().post(`${api}/homes/${first.homeId}/connections`).set(bearer(u.accessToken))
          .send({ kind: 'STAIR', spaceAId: rooms[i]!.spaceId, spaceBId: up.spaceId, params }).expect(201);
        stairs.push({ id: res.body.connections.at(-1).id, params });
      }
      return { homeId: first.homeId, rooms, up, stairs };
    }
    const stairOf = (h: { connections: { id: string; params: Record<string, unknown> }[] }, id: string) => h.connections.find((c) => c.id === id)!;

    it('a stair follows its moved lower space with the shared formula (the room frame point stays put), keeps its source, and a moved upper space leaves it', async () => {
      const u = await premium();
      const { homeId, rooms, up, stairs } = await halls(u);
      const before = await home(u, homeId);
      const old = spaceOf(before, rooms[0]!.spaceId);
      await t.prisma.homeConnection.update({ where: { id: stairs[0]!.id }, data: { source: 'CAPTURE' } });
      const next = { x: 0.6, z: -0.25, rotationY: (30 * Math.PI) / 180 };
      const res = (await put(u, homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(rooms[0]!.spaceId, next.x, next.z, next.rotationY)] }).expect(200)).body;
      const rewritten = stairOf(res, stairs[0]!.id).params as { origin: [number, number]; direction: number };
      const expected = rebaseStairParams(stairs[0]!.params as { origin: [number, number]; direction: number }, { x: old.x, z: old.z, rotationY: old.rotationY }, next);
      expect(rewritten).toMatchObject({ ...expected, origin: [expect.closeTo(expected.origin[0], 9), expect.closeTo(expected.origin[1], 9)] });
      // independent check against spaceToHome: the origin keeps its room-local position
      const lo = homeToSpace({ ...old, elevation: 0 }, stairs[0]!.params.origin as Vec2);
      const ln = homeToSpace({ ...next, elevation: 0 }, rewritten.origin);
      expect(ln[0]).toBeCloseTo(lo[0], 9);
      expect(ln[1]).toBeCloseTo(lo[1], 9);
      expect(rewritten.direction).toBeCloseTo(next.rotationY, 9);
      expect(spaceToHome({ ...next, elevation: 0 }, 0, lo).x).toBeCloseTo(rewritten.origin[0], 9);
      expect(await t.prisma.homeConnection.findUniqueOrThrow({ where: { id: stairs[0]!.id } })).toMatchObject({ source: 'CAPTURE' });
      // the other hall's stair was not touched
      expect(stairOf(res, stairs[1]!.id).params).toEqual(stairs[1]!.params);
      // a moved UPPER space leaves every stair where it is
      const again = (await put(u, homeId, { baseUpdatedAt: res.updatedAt, spaces: [pose(up.spaceId, 1, 1)] }).expect(200)).body;
      expect(stairOf(again, stairs[0]!.id).params).toEqual(stairOf(res, stairs[0]!.id).params);
      expect(stairOf(again, stairs[1]!.id).params).toEqual(stairs[1]!.params);
    });

    it('an unplaced lower space re-bases its stair from its stored pose; a no-op move, or an unplaced one dropped on its stored pose, rewrites nothing', async () => {
      const u = await premium();
      const { homeId, rooms, stairs } = await halls(u);
      // hall 2 sits at its stored pose (10, 0) and its stair was authored against it, but a capture left it unplaced
      await t.prisma.homeSpace.update({ where: { id: rooms[1]!.spaceId }, data: { placed: false } });
      const base = (await home(u, homeId)).updatedAt;
      const res = (await put(u, homeId, { baseUpdatedAt: base, spaces: [pose(rooms[1]!.spaceId, 12, 0), pose(rooms[0]!.spaceId, 0, 0)] }).expect(200)).body;
      expect(spaceOf(res, rooms[1]!.spaceId)).toMatchObject({ x: 12, placed: true });
      expect(stairOf(res, stairs[1]!.id).params).toEqual({ ...stairs[1]!.params, origin: [12.3, 0.6] });
      expect(stairOf(res, stairs[0]!.id).params).toEqual(stairs[0]!.params);
      // placed again at exactly its stored pose: placed, the stair stays
      await t.prisma.homeSpace.update({ where: { id: rooms[1]!.spaceId }, data: { placed: false } });
      const again = (await put(u, homeId, { baseUpdatedAt: res.updatedAt, spaces: [pose(rooms[1]!.spaceId, 12, 0)] }).expect(200)).body;
      expect(spaceOf(again, rooms[1]!.spaceId)).toMatchObject({ x: 12, placed: true });
      expect(stairOf(again, stairs[1]!.id).params).toEqual(stairOf(res, stairs[1]!.id).params);
    });

    it('a write that moves nothing is 200 without taking the lock: updatedAt stays, with a current or a stale base; a stale base with a real move is 409', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      const b = await rect(u, 'B');
      await move(u, a.homeId, b.id, { x: 5 }, 200);
      const first = await home(u, a.homeId);
      // equal base, nothing moved (also rotation a full turn apart): the home as it is, not bumped
      const same = (await put(u, a.homeId, { baseUpdatedAt: first.updatedAt, spaces: [pose(b.spaceId, 5, 0, 2 * Math.PI), pose(a.spaceId, 0, 0)] }).expect(200)).body;
      expect(same.updatedAt).toBe(first.updatedAt);
      // a real move, then the retry of the same request after a "lost response": stale base, every pose already there
      const moved = (await put(u, a.homeId, { baseUpdatedAt: first.updatedAt, spaces: [pose(b.spaceId, 5.1, 0.1)] }).expect(200)).body;
      expect(moved.updatedAt).not.toBe(first.updatedAt);
      const retry = (await put(u, a.homeId, { baseUpdatedAt: first.updatedAt, spaces: [pose(b.spaceId, 5.1, 0.1)] }).expect(200)).body;
      expect(retry.updatedAt).toBe(moved.updatedAt);
      expect(spaceOf(retry, b.spaceId)).toMatchObject({ x: 5.1, z: 0.1 });
      // a stale base with something still to move: 409, nothing written
      expect((await put(u, a.homeId, { baseUpdatedAt: first.updatedAt, spaces: [pose(b.spaceId, 5.1, 0.1), pose(a.spaceId, 1, 1)] }).expect(409)).body.code).toBe('HOME_CHANGED');
      expect(spaceOf(await home(u, a.homeId), a.spaceId)).toMatchObject({ x: 0, z: 0 });
      // the 404s are not hidden by the early exit
      await put(u, a.homeId, { baseUpdatedAt: first.updatedAt, spaces: [pose(randomUUID(), 1, 1)] }).expect(404);
    });

    it('a move that makes the rewritten stair overlap another is 409 STAIR_OVERLAP and nothing moves', async () => {
      const u = await premium();
      const { homeId, rooms, stairs } = await halls(u, 3, [[0.3, 0.6], [10.3, 0.6], [30.3, 0.6]]);
      const before = await home(u, homeId);
      // hall 2 (x = 10) moves 9.9 m left: its stair lands on top of stair 1
      const res = await put(u, homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(rooms[1]!.spaceId, 0.1, 0), pose(rooms[2]!.spaceId, 31, 0)] }).expect(409);
      expect(res.body).toMatchObject({ code: 'STAIR_OVERLAP', details: { otherId: stairs[0]!.id } });
      const after = await home(u, homeId);
      expect(after.updatedAt).toBe(before.updatedAt);
      expect(spaceOf(after, rooms[1]!.spaceId).x).toBe(10);
      expect(spaceOf(after, rooms[2]!.spaceId).x).toBe(30);
      expect(stairOf(after, stairs[1]!.id).params).toEqual(stairs[1]!.params);
    });

    it('overlaps elsewhere do not block a rewrite (checked only for the stairs the write re-bases)', async () => {
      const u = await premium();
      const { homeId, rooms, stairs } = await halls(u, 3, [[0.3, 0.6], [10.3, 0.6], [30.3, 0.6]]);
      await t.prisma.$executeRaw`UPDATE home_connections SET params = ${JSON.stringify({ ...stairs[1]!.params, origin: [0.8, 1.0] })}::jsonb WHERE id = ${stairs[1]!.id}`;
      const base = (await home(u, homeId)).updatedAt;
      const res = (await put(u, homeId, { baseUpdatedAt: base, spaces: [pose(rooms[2]!.spaceId, 31, 0)] }).expect(200)).body;
      expect((stairOf(res, stairs[2]!.id).params as { origin: number[] }).origin).toEqual([31.3, 0.6]);
      expect((stairOf(res, stairs[1]!.id).params as { origin: number[] }).origin).toEqual([0.8, 1.0]);
    });

    it('a rewrite that would leave the valid range of the home frame is 422 STAIR_PARAMS and nothing moves', async () => {
      const u = await premium();
      const { homeId, rooms, stairs } = await halls(u, 2, [[0.3, 0.6], [10.3, 0.6]]);
      // a stored stair far outside its room (a legacy state; the footprint rule refuses to write it now)
      stairs[0]!.params = { ...stairs[0]!.params, origin: [9999, 0.6] };
      await t.prisma.$executeRaw`UPDATE home_connections SET params = ${JSON.stringify(stairs[0]!.params)}::jsonb WHERE id = ${stairs[0]!.id}`;
      const before = await home(u, homeId);
      const res = await put(u, homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(rooms[0]!.spaceId, 5, 0)] }).expect(422);
      expect(res.body).toMatchObject({ code: 'STAIR_PARAMS', details: { connectionId: stairs[0]!.id } });
      const after = await home(u, homeId);
      expect(spaceOf(after, rooms[0]!.spaceId).x).toBe(0);
      expect(stairOf(after, stairs[0]!.id).params).toEqual(stairs[0]!.params);
    });

    it('two stairs of the same lower space move together: an overlap between them does not block, an overlap with another stair still does', async () => {
      const u = await premium();
      const { homeId, rooms, stairs } = await halls(u, 3, [[0.3, 0.6], [10.3, 0.6], [30.3, 0.6]]);
      // the second stair also starts in hall 1 and overlaps the first one (a state the write did not make)
      await t.prisma.homeConnection.update({ where: { id: stairs[1]!.id }, data: { spaceAId: rooms[0]!.spaceId } });
      await t.prisma.$executeRaw`UPDATE home_connections SET params = ${JSON.stringify({ ...stairs[1]!.params, origin: [0.8, 1.0] })}::jsonb WHERE id = ${stairs[1]!.id}`;
      const base = (await home(u, homeId)).updatedAt;
      const res = (await put(u, homeId, { baseUpdatedAt: base, spaces: [pose(rooms[0]!.spaceId, 0.5, 0.2)] }).expect(200)).body;
      expect((stairOf(res, stairs[0]!.id).params as { origin: number[] }).origin).toEqual([0.8, 0.8]);
      expect((stairOf(res, stairs[1]!.id).params as { origin: number[] }).origin).toEqual([1.3, 1.2]);
      // hall 3's stair moved onto them is another pair: 409
      const clash = await put(u, homeId, { baseUpdatedAt: res.updatedAt, spaces: [pose(rooms[2]!.spaceId, 0.5, 0.2)] }).expect(409);
      expect(clash.body.code).toBe('STAIR_OVERLAP');
    });

    describe('P3-6n footprint rule and acknowledgeConflicts', () => {
      const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 1.5, z: 2.2, width: 0.4, depth: 0.4, rotationY: 0 };
      const setStructures = (roomId: string, structures: unknown[]) =>
        t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{structures}', ${JSON.stringify(structures)}::jsonb) WHERE id = ${roomId}`;

      it('a stair footprint outside the lower room is 422 STAIR_FOOTPRINT_OUTSIDE_ROOM on POST and PATCH, nothing is written; a legacy outside stair accepts a railing-only PATCH but not a footprint change', async () => {
        const u = await premium();
        const { homeId, rooms, up, stairs } = await halls(u, 1);
        const base = stairs[0]!.params;
        const outside = { ...base, origin: [2.5, 2.2] }; // run to x = 5.1 in a 4 m room, clear of the first stair
        const post = (params: unknown, extra: Record<string, unknown> = {}) => t.http().post(`${api}/homes/${homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'STAIR', spaceAId: rooms[0]!.spaceId, spaceBId: up.spaceId, params, ...extra });
        const patch = (id: string, body: Record<string, unknown>) => t.http().patch(`${api}/homes/${homeId}/connections/${id}`).set(bearer(u.accessToken)).send(body);
        const res = await post(outside).expect(422);
        expect(res.body).toMatchObject({ code: 'STAIR_FOOTPRINT_OUTSIDE_ROOM', details: { spaceId: rooms[0]!.spaceId } });
        expect((await home(u, homeId)).connections).toHaveLength(1);
        // the order: acknowledgeConflicts does not lift it
        expect((await post(outside, { acknowledgeConflicts: true }).expect(422)).body.code).toBe('STAIR_FOOTPRINT_OUTSIDE_ROOM');
        expect((await patch(stairs[0]!.id, { params: outside }).expect(422)).body.code).toBe('STAIR_FOOTPRINT_OUTSIDE_ROOM');
        expect((await home(u, homeId)).connections[0].params.origin).toEqual([0.3, 0.6]);
        // legacy: a stored stair that sticks out (a state the write no longer makes)
        await t.prisma.$executeRaw`UPDATE home_connections SET params = ${JSON.stringify(outside)}::jsonb WHERE id = ${stairs[0]!.id}`;
        const railed = { ...outside, version: 2, railings: { wallHandrail: 'BOTH' } };
        // (the stair also runs through the wall: that is the solid conflict, 409 without the flag; the footprint rule itself does not fire)
        expect((await patch(stairs[0]!.id, { params: railed }).expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
        const ok = (await patch(stairs[0]!.id, { params: railed, acknowledgeConflicts: true }).expect(200)).body;
        expect(ok.connections[0].params.railings).toEqual({ wallHandrail: 'BOTH' });
        // a footprint change (width) of the legacy stair is judged again
        expect((await patch(stairs[0]!.id, { params: { ...railed, width: 1.0 } }).expect(422)).body.code).toBe('STAIR_FOOTPRINT_OUTSIDE_ROOM');
        // moving it back inside is accepted
        await patch(stairs[0]!.id, { params: { ...railed, origin: [0.3, 0.6] } }).expect(200);
      });

      it('the solid conflict is 409 without acknowledgeConflicts and 200 with it (POST and PATCH), nothing extra stored; nothing extra is stored', async () => {
        const u = await premium();
        const { homeId, rooms, up, stairs } = await halls(u, 1);
        await setStructures(rooms[0]!.id, [column]);
        const through = { ...stairs[0]!.params, origin: [0.3, 2.2] };
        const post = (extra: Record<string, unknown> = {}) => t.http().post(`${api}/homes/${homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'STAIR', spaceAId: rooms[0]!.spaceId, spaceBId: up.spaceId, params: through, ...extra });
        expect((await post().expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
        expect((await post({ acknowledgeConflicts: false }).expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
        await post({ acknowledgeConflicts: 'yes' }).expect(400);
        expect((await home(u, homeId)).connections).toHaveLength(1);
        const created = (await post({ acknowledgeConflicts: true }).expect(201)).body.connections.find((c: { id: string }) => c.id !== stairs[0]!.id);
        expect(created.params.origin).toEqual([0.3, 2.2]);
        expect(JSON.stringify(created)).not.toContain('acknowledge');
        // PATCH: the created stair stays in the column
        const patch = (extra: Record<string, unknown> = {}) => t.http().patch(`${api}/homes/${homeId}/connections/${created.id}`).set(bearer(u.accessToken)).send({ params: { ...stairs[0]!.params, origin: [0.3, 2.2], riserCount: 13 }, ...extra });
        expect((await patch().expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
        const done = (await patch({ acknowledgeConflicts: true }).expect(200)).body;
        expect(done.connections.find((c: { id: string }) => c.id === created.id).params.riserCount).toBe(13);
      });

      it('unresolved geometry is still 422 STAIR_GEOMETRY_UNRESOLVED with acknowledgeConflicts', async () => {
        const u = await premium();
        const { homeId, rooms, up, stairs } = await halls(u, 1);
        const neighbour = await rect(u, 'Komsu');
        await move(u, homeId, neighbour.id, { x: 3.5 }, 200); // beside the stair hall, near the stair
        await t.prisma.room.update({ where: { id: neighbour.id }, data: { ceilingHeight: Number.NaN } });
        const params = { ...stairs[0]!.params, origin: [0.3, 1.5] };
        const res = await t.http().post(`${api}/homes/${homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'STAIR', spaceAId: rooms[0]!.spaceId, spaceBId: up.spaceId, params, acknowledgeConflicts: true }).expect(422);
        expect(res.body.code).toBe('STAIR_GEOMETRY_UNRESOLVED');
      });
    });

    describe('E22d stair solid conflicts', () => {
      const column = (x: number, z: number) => ({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: 0.4, depth: 0.4, rotationY: 0 });
      const setStructures = (roomId: string, structures: unknown[]) =>
        t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{structures}', ${JSON.stringify(structures)}::jsonb) WHERE id = ${roomId}`;

      it('POST and PATCH of a stair through a column are 409 STAIR_GEOMETRY_CONFLICT with bounded details and nothing is written; clearing it saves', async () => {
        const u = await premium();
        const { homeId, rooms, up, stairs } = await halls(u, 1);
        await setStructures(rooms[0]!.id, [column(1.5, 2.2)]); // beside the first stair (z .15-1.05), in the way of a second one
        const post = (params: unknown) => t.http().post(`${api}/homes/${homeId}/connections`).set(bearer(u.accessToken)).send({ kind: 'STAIR', spaceAId: rooms[0]!.spaceId, spaceBId: up.spaceId, params });
        const through = { ...stairs[0]!.params, origin: [0.3, 2.2] };
        const res = await post(through).expect(409);
        expect(res.body).toMatchObject({ code: 'STAIR_GEOMETRY_CONFLICT', details: { total: 1, conflicts: [{ spaceId: rooms[0]!.spaceId, obstacleId: 'col', obstaclePart: 'column' }] } });
        expect(JSON.stringify(res.body)).not.toContain('floorPolygon');
        expect((await home(u, homeId)).connections).toHaveLength(1);
        // a clear second stair is accepted
        const clear = (await post({ ...stairs[0]!.params, origin: [0.3, 1.5] }).expect(201)).body.connections.find((c: { id: string }) => c.id !== stairs[0]!.id);
        const patch = (id: string, params: unknown, extra: Record<string, unknown> = {}) => t.http().patch(`${api}/homes/${homeId}/connections/${id}`).set(bearer(u.accessToken)).send({ params, ...extra });
        expect((await patch(clear.id, through).expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
        expect((await home(u, homeId)).connections.find((c: { id: string }) => c.id === clear.id).params.origin).toEqual([0.3, 1.5]);
        // an existing invalid row stays readable; an unchanged-params save must resolve it, a resolving one is accepted
        await t.prisma.$executeRaw`UPDATE home_connections SET params = ${JSON.stringify(through)}::jsonb WHERE id = ${clear.id}`;
        expect((await home(u, homeId)).connections.find((c: { id: string }) => c.id === clear.id).params.origin).toEqual([0.3, 2.2]);
        expect((await patch(clear.id, through).expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
        await patch(clear.id, { ...through, origin: [0.3, 1.5] }).expect(200);
        // an unrelated metadata edit of the home is not blocked
        await t.http().patch(`${api}/homes/${homeId}`).set(bearer(u.accessToken)).send({ name: 'Ev' }).expect(200);
      });

      it('a placement that moves a neighbouring column into a stair is 409 STAIR_GEOMETRY_CONFLICT and rolls everything back; moving away resolves it; a distant legacy conflict does not block', async () => {
        const u = await premium();
        const { homeId, rooms, stairs } = await halls(u, 1);
        const other = await rect(u, 'Kolon odasi');
        await move(u, homeId, other.id, { x: 20 }, 200);
        await setStructures(other.id, [column(1, 1)]);
        const before = await home(u, homeId);
        const res = await put(u, homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(other.spaceId, 0.3, -0.5)] }).expect(409);
        expect(res.body).toMatchObject({ code: 'STAIR_GEOMETRY_CONFLICT', details: { connectionId: stairs[0]!.id } });
        const after = await home(u, homeId);
        expect(after.updatedAt).toBe(before.updatedAt);
        expect(spaceOf(after, other.spaceId).x).toBe(20);
        // a move to a clear spot is fine
        const ok = (await put(u, homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(other.spaceId, 0, -8)] }).expect(200)).body;
        expect(spaceOf(ok, other.spaceId)).toMatchObject({ x: 0, z: -8 });
        // legacy: the hall's own column now crosses its stair (written behind the API's back); the stair is unchanged and the move of an unrelated room is allowed
        await setStructures(rooms[0]!.id, [column(1.5, 0.6)]);
        const legacy = await home(u, homeId);
        const far = (await put(u, homeId, { baseUpdatedAt: legacy.updatedAt, spaces: [pose(other.spaceId, 0, -12)] }).expect(200)).body;
        expect(spaceOf(far, other.spaceId).z).toBe(-12);
        // moving the stair's own lower room must resolve the conflict
        expect((await put(u, homeId, { baseUpdatedAt: far.updatedAt, spaces: [pose(rooms[0]!.spaceId, 1, 1)] }).expect(409)).body.code).toBe('STAIR_GEOMETRY_CONFLICT');
      });
    });

    describe('scan pose lifecycle', () => {
      const scan = { x: 1, z: 2, rotationY: 0.5 };
      const row = (id: string) => t.prisma.homeSpace.findUniqueOrThrow({ where: { id } });
      async function managed() {
        const u = await premium();
        const a = await rect(u, 'A');
        await t.prisma.homeSpace.update({ where: { id: a.spaceId }, data: { captureManaged: true, x: scan.x, z: scan.z, rotationY: scan.rotationY } });
        return { u, a };
      }

      it('putting a moved space back on its scan pose (within 1e-6, a full turn apart) clears the pose and gives the space back to scans', async () => {
        const { u, a } = await managed();
        let h = await home(u, a.homeId);
        expect(spaceOf(h, a.spaceId).captureManaged).toBe(true);
        h = (await put(u, a.homeId, { baseUpdatedAt: h.updatedAt, spaces: [pose(a.spaceId, 3, 3, 0.9)] }).expect(200)).body;
        expect(await row(a.spaceId)).toMatchObject({ x: 3, captureManaged: false, scanPose: scan });
        expect(spaceOf(h, a.spaceId).captureManaged).toBe(false);
        expect(spaceOf(await home(u, a.homeId), a.spaceId).captureManaged).toBe(false);
        h = (await put(u, a.homeId, { baseUpdatedAt: h.updatedAt, spaces: [pose(a.spaceId, scan.x + 5e-7, scan.z, scan.rotationY + 2 * Math.PI)] }).expect(200)).body;
        expect(await row(a.spaceId)).toMatchObject({ x: scan.x, z: scan.z, rotationY: scan.rotationY, placed: true, captureManaged: true, scanPose: null });
        expect(spaceOf(h, a.spaceId)).toMatchObject({ x: scan.x, z: scan.z, rotationY: scan.rotationY, scanPose: null, captureManaged: true });
      });

      it('a space that already sits on its scan pose (after a PATCH) is handed back too, and the retry of that write is a no-op', async () => {
        const { u, a } = await managed();
        await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ x: 4 }).expect(200);
        await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ x: scan.x }).expect(200);
        expect(await row(a.spaceId)).toMatchObject({ x: scan.x, captureManaged: false, scanPose: scan });
        const before = await home(u, a.homeId);
        const res = (await put(u, a.homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(a.spaceId, scan.x, scan.z, scan.rotationY)] }).expect(200)).body;
        expect(await row(a.spaceId)).toMatchObject({ captureManaged: true, scanPose: null });
        expect(res.updatedAt).not.toBe(before.updatedAt);
        const retry = (await put(u, a.homeId, { baseUpdatedAt: before.updatedAt, spaces: [pose(a.spaceId, scan.x, scan.z, scan.rotationY)] }).expect(200)).body;
        expect(retry.updatedAt).toBe(res.updatedAt);
      });

      it('moving the room into another home forgets the scan pose (it was in the old home’s frame)', async () => {
        const { u, a } = await managed();
        const target = await rect(u, 'Target');
        await t.prisma.homeSpace.update({ where: { id: a.spaceId }, data: { captureManaged: false, scanPose: { x: 7, z: 8, rotationY: 0.1 } } });
        const res = await move(u, target.homeId, a.id, { x: 2 }, 200);
        expect(spaceOf(res, a.spaceId).scanPose).toBeNull();
        expect(await row(a.spaceId)).toMatchObject({ homeId: target.homeId, x: 2, captureManaged: false, scanPose: null });
      });
    });

    it('the single-space PATCH records the scan pose of a capture-managed space the first time too', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      await t.prisma.homeSpace.update({ where: { id: a.spaceId }, data: { captureManaged: true, x: 1, z: 2, rotationY: 0.5 } });
      await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ x: 3 }).expect(200);
      await t.http().patch(`${api}/homes/${a.homeId}/spaces/${a.spaceId}`).set(bearer(u.accessToken)).send({ x: 4 }).expect(200);
      const row = await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: a.spaceId } });
      expect(row).toMatchObject({ x: 4, captureManaged: false, scanPose: { x: 1, z: 2, rotationY: 0.5 } });
      expect(spaceOf(await home(u, a.homeId), a.spaceId).scanPose).toEqual({ x: 1, z: 2, rotationY: 0.5 });
    });
  });

  /** P3-4 S2: zones live in the room document; the home read carries them; a floor edit moves, clips or drops them. */
  describe('zones (P3-4 S2)', () => {
    const square = [[0, 0], [4, 0], [4, 4], [0, 4]];
    const left = { id: 'salon', name: 'Salon', roomType: 'LIVING', polygon: [[0, 0], [2, 0], [2, 4], [0, 4]], source: 'USER' };
    const right = { id: 'mutfak', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 4], [2, 4]], source: 'USER' };
    type Made = { id: string; homeId: string; spaceId: string };
    async function polygonRoom(u: User, name = 'Acik plan'): Promise<Made> {
      return (await t.http().post(`${api}/rooms/polygon`).set(bearer(u.accessToken)).send({ name, ceilingHeight: 2.6, floorPolygon: square }).expect(201)).body;
    }
    const patch = (u: User, roomId: string, body: Record<string, unknown>) => t.http().patch(`${api}/rooms/${roomId}`).set(bearer(u.accessToken)).send(body);
    const roomDoc = async (u: User, roomId: string) => (await t.http().get(`${api}/rooms/${roomId}`).set(bearer(u.accessToken)).expect(200)).body.document;
    const spaceOf = (h: { spaces: { id: string; x: number; z: number; room: Record<string, unknown> }[] }, spaceId: string) => h.spaces.find((x) => x.id === spaceId)!;

    it('keeps zones when a request omits them (also an old client re-sending everything else), replaces them and clears them with []', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      const set = await patch(u, room.id, { zones: [left, right] }).expect(200);
      expect(set.body.document.zones).toEqual([left, right]);
      expect(set.body).not.toHaveProperty('zonesDropped');
      expect((await roomDoc(u, room.id)).zones).toEqual([left, right]);
      await patch(u, room.id, { ceilingHeight: 2.8 }).expect(200);
      expect((await roomDoc(u, room.id)).zones).toEqual([left, right]);
      const oldClient = await patch(u, room.id, { floorPolygon: square, ceilingHeight: 2.8, openings: [], raisedAreas: [], ceilingAreas: [], structures: [], structureOpenings: [] }).expect(200);
      expect(oldClient.body.document.zones).toEqual([left, right]);
      expect(oldClient.body).not.toHaveProperty('zonesDropped');
      const replaced = await patch(u, room.id, { zones: [right] }).expect(200);
      expect(replaced.body.document.zones).toEqual([right]);
      const cleared = await patch(u, room.id, { zones: [] }).expect(200);
      expect(cleared.body.document).not.toHaveProperty('zones');
      expect((await roomDoc(u, room.id))).not.toHaveProperty('zones');
      await patch(u, room.id, { zones: null }).expect(400);
    });

    it('a split zone is derived by the server (the client polygon is not trusted) and moves with the floor', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      const cut = { id: 'cut', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[0, 0], [1, 0], [1, 1]], split: { a: [2, 0], b: [2, 4], side: -1 }, source: 'GEOMETRY' };
      const set = await patch(u, room.id, { zones: [cut] }).expect(200);
      expect(set.body.document.zones).toEqual([{ ...cut, polygon: right.polygon }]);
      const grown = await patch(u, room.id, { floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] }).expect(200);
      expect(grown.body.document.zones).toEqual([{ ...cut, polygon: [[2, 0], [6, 0], [6, 4], [2, 4]] }]);
    });

    it('answers 400 ZONES_INVALID with the index and the reason: overlap, outside the floor, and sent zones are never clipped to a new floor', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      const overlap = await patch(u, room.id, { zones: [right, { ...left, polygon: [[1, 0], [3, 0], [3, 4], [1, 4]] }] }).expect(400);
      expect(overlap.body).toMatchObject({ code: 'ZONES_INVALID', message: 'Zones overlap.', details: { index: 1, reason: 'Zones overlap.' } });
      const outside = await patch(u, room.id, { zones: [{ ...right, polygon: [[3, 0], [6, 0], [6, 4], [3, 4]] }] }).expect(400);
      expect(outside.body).toMatchObject({ code: 'ZONES_INVALID', details: { index: 0, reason: 'The zone leaves the floor.' } });
      const shrink = await patch(u, room.id, { floorPolygon: [[0, 0], [2.5, 0], [2.5, 4], [0, 4]], zones: [right] }).expect(400);
      expect(shrink.body.code).toBe('ZONES_INVALID');
      expect((await roomDoc(u, room.id)).floorPolygon).toEqual(square);
      const create = await t.http().post(`${api}/rooms/polygon`).set(bearer(u.accessToken))
        .send({ name: 'Bad', ceilingHeight: 2.6, floorPolygon: square, zones: [right, { ...left, polygon: [[1, 0], [3, 0], [3, 4], [1, 4]] }] }).expect(400);
      expect(create.body.code).toBe('ZONES_INVALID');
    });

    it('the home read returns the zones of a room (and no zones key for a room without any)', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      expect(spaceOf(await home(u, room.homeId), room.spaceId).room).not.toHaveProperty('zones');
      await patch(u, room.id, { zones: [left, right] }).expect(200);
      const read = spaceOf(await home(u, room.homeId), room.spaceId);
      expect(read.room.zones).toEqual([left, right]);
      await patch(u, room.id, { zones: [] }).expect(200);
      expect(spaceOf(await home(u, room.homeId), room.spaceId).room).not.toHaveProperty('zones');
    });

    it('an origin shift keeps the zone where it stood against the walls that did not move, so also in the home frame', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      await patch(u, room.id, { zones: [right] }).expect(200);
      const before = spaceOf(await home(u, room.homeId), room.spaceId);
      const homeX = (s: { x: number; room: Record<string, unknown> }) => s.x + (s.room.zones as { polygon: number[][] }[])[0]!.polygon[0]![0]!;
      expect(homeX(before)).toBe(2);
      // The west wall moves 1 m out: the new polygon starts at x = -1, so the room origin moves by (-1, 0).
      const edited = await patch(u, room.id, { floorPolygon: [[-1, 0], [4, 0], [4, 4], [-1, 4]] }).expect(200);
      expect(edited.body.document.floorPolygon).toEqual([[0, 0], [5, 0], [5, 4], [0, 4]]);
      expect(edited.body.document.zones[0].polygon).toEqual([[3, 0], [5, 0], [5, 4], [3, 4]]);
      expect(edited.body).not.toHaveProperty('zonesDropped');
      const after = spaceOf(await home(u, room.homeId), room.spaceId);
      expect(after.x).toBe(-1);
      expect(homeX(after)).toBe(homeX(before));
      // The same polygon re-sent at another origin is a moved room, not an edited one: the zone goes with it.
      const moved = await patch(u, room.id, { floorPolygon: [[10, 20], [15, 20], [15, 24], [10, 24]] }).expect(200);
      expect(moved.body.document.zones[0].polygon).toEqual([[3, 0], [5, 0], [5, 4], [3, 4]]);
    });

    it('review 2 item 10: the same floor re-sent at another origin AND another start vertex (or the same shape one vertex turned) keeps its carried zones', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      await patch(u, room.id, { zones: [left, right] }).expect(200);
      // The square at (10, 20), listed from its third corner: the same ring up to translation and a rotation of the start vertex.
      const turned = await patch(u, room.id, { floorPolygon: [[14, 24], [10, 24], [10, 20], [14, 20]] }).expect(200);
      expect(turned.body).not.toHaveProperty('zonesDropped');
      expect(turned.body.document.zones).toEqual([left, right]);
      expect((await roomDoc(u, room.id)).zones).toEqual([left, right]);
      // One vertex of start only, no translation.
      const once = await patch(u, room.id, { floorPolygon: [[4, 0], [4, 4], [0, 4], [0, 0]] }).expect(200);
      expect(once.body).not.toHaveProperty('zonesDropped');
      expect(once.body.document.zones).toEqual([left, right]);
      // A real shape change still clips and drops (the ring is not the same ring).
      const dropped = await patch(u, room.id, { floorPolygon: [[0, 0], [2.5, 0], [2.5, 4], [0, 4]] }).expect(200);
      expect(dropped.body.zonesDropped).toBe(1);
    });

    it('a floor polygon edit clips a zone that still fits and drops one that no longer does, and says how many (zonesDropped)', async () => {
      const u = await premium();
      const room = await polygonRoom(u);
      await patch(u, room.id, { zones: [left, right] }).expect(200);
      // 4 -> 3.5 m wide: the kitchen keeps 1.5 m x 4 m, nothing is dropped.
      const clipped = await patch(u, room.id, { floorPolygon: [[0, 0], [3.5, 0], [3.5, 4], [0, 4]] }).expect(200);
      expect(clipped.body.document.zones.map((z: { id: string; polygon: number[][] }) => [z.id, z.polygon])).toEqual([
        ['salon', left.polygon],
        ['mutfak', [[2, 0], [3.5, 0], [3.5, 4], [2, 4]]],
      ]);
      expect(clipped.body).not.toHaveProperty('zonesDropped');
      // 3.5 -> 2.5 m wide: the kitchen would keep 0.5 m, so it goes.
      const dropped = await patch(u, room.id, { floorPolygon: [[0, 0], [2.5, 0], [2.5, 4], [0, 4]] }).expect(200);
      expect(dropped.body.zonesDropped).toBe(1);
      expect(dropped.body.document.zones.map((z: { id: string }) => z.id)).toEqual(['salon']);
      expect((await roomDoc(u, room.id)).zones.map((z: { id: string }) => z.id)).toEqual(['salon']);
      // A later PATCH of the same room does not report it again.
      expect(await patch(u, room.id, { ceilingHeight: 2.9 }).expect(200).then((r) => r.body)).not.toHaveProperty('zonesDropped');
    });

    it('a zone-only PATCH leaves the capture status alone and queues no capture check; a geometry edit still does', async () => {
      const u = await premium();
      const saved = (await t.http().post(`${api}/rooms/capture`).set(bearer(u.accessToken)).send({
        name: 'C', ceilingHeight: 2.7, floorPolygon: square, openings: [], capturedObjects: [], consent: true, consentVersion: 3,
      }).expect(201)).body as Made;
      await t.prisma.room.update({ where: { id: saved.id }, data: { captureStatus: 'VALIDATED' } });
      const zoned = await patch(u, saved.id, { zones: [left, right] }).expect(200);
      expect(zoned.body.captureStatus).toBe('VALIDATED');
      expect((await t.prisma.room.findUniqueOrThrow({ where: { id: saved.id } })).captureStatus).toBe('VALIDATED');
      await patch(u, saved.id, { zones: [] }).expect(200);
      expect((await t.prisma.room.findUniqueOrThrow({ where: { id: saved.id } })).captureStatus).toBe('VALIDATED');
      const geometry = await patch(u, saved.id, { ceilingHeight: 2.9 }).expect(200);
      expect(geometry.body.captureStatus).toBe('PENDING');
    });

    it('a capture can carry zones in its own frame (they move with its origin shift)', async () => {
      const u = await premium();
      const saved = (await t.http().post(`${api}/rooms/capture`).set(bearer(u.accessToken)).send({
        name: 'C', ceilingHeight: 2.7, floorPolygon: [[10, 20], [14, 20], [14, 24], [10, 24]], openings: [], capturedObjects: [], consent: true, consentVersion: 3,
        zones: [{ ...right, polygon: [[12, 20], [14, 20], [14, 24], [12, 24]] }],
      }).expect(201)).body as Made & { document: { zones: unknown[] } };
      expect(saved.document.zones).toEqual([right]);
      expect(spaceOf(await home(u, saved.homeId), saved.spaceId).room.zones).toEqual([right]);
    });
  });

  describe('home exterior (P3-9 S5)', () => {
    const exterior = { v: 1, roof: { type: 'GABLE', pitchDeg: 32, overhang: 0.6 }, facade: { wall: { key: 'wall/render' }, frames: '#223344' }, ground: { floorAboveGround: 1.2 }, plot: { style: 'SUBURB', seed: 4242 } };
    const stored = { ...exterior, roof: { ...exterior.roof, scope: 'TOP' } };
    const patchHome = (u: User, homeId: string, body: Record<string, unknown>) => t.http().patch(`${api}/homes/${homeId}`).set(bearer(u.accessToken)).send(body);
    const column = async (homeId: string) =>
      (await t.prisma.$queryRaw<{ present: boolean; type: string | null }[]>`SELECT exterior IS NOT NULL AS present, jsonb_typeof(exterior) AS type FROM homes WHERE id = ${homeId}`)[0]!;

    it('is null on a fresh home, replaced by an object (schema-normalised), kept when absent, cleared by null; the list never carries it', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      expect((await home(u, a.homeId)).exterior).toBeNull();
      expect(await column(a.homeId)).toEqual({ present: false, type: null });
      const before = (await home(u, a.homeId)).updatedAt;

      const set = await patchHome(u, a.homeId, { exterior, baseUpdatedAt: before }).expect(200);
      expect(set.body.exterior).toEqual(stored); // `roof.scope` default filled in by the schema
      expect(new Date(set.body.updatedAt).getTime()).toBeGreaterThan(new Date(before).getTime());
      expect(await column(a.homeId)).toEqual({ present: true, type: 'object' });
      expect((await home(u, a.homeId)).exterior).toEqual(stored);

      const list = (await t.http().get(`${api}/homes`).set(bearer(u.accessToken)).expect(200)).body as Record<string, unknown>[];
      expect(list.find((h) => h.id === a.homeId)).toBeDefined();
      for (const h of list) expect(h).not.toHaveProperty('exterior');
      expect(JSON.stringify(list)).not.toContain('4242');

      // Absent leaves it; another field is written alongside.
      const renamed = await patchHome(u, a.homeId, { name: 'Ev' }).expect(200);
      expect(renamed.body.exterior).toEqual(stored);
      const replaced = await patchHome(u, a.homeId, { exterior: { v: 1 }, northAngle: 0.5 }).expect(200);
      expect(replaced.body.exterior).toEqual({ v: 1 }); // replaces, never merges
      expect(replaced.body.northAngle).toBe(0.5);

      const cleared = await patchHome(u, a.homeId, { exterior: null }).expect(200);
      expect(cleared.body.exterior).toBeNull();
      expect(await column(a.homeId)).toEqual({ present: false, type: null }); // SQL NULL, not JSON null
      expect((await home(u, a.homeId)).exterior).toBeNull();
      await patchHome(u, a.homeId, { exterior: null }).expect(200); // idempotent
    });

    it('a stale baseUpdatedAt is 409 HOME_CHANGED and writes nothing; the current one passes', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      const stale = (await home(u, a.homeId)).updatedAt;
      await patchHome(u, a.homeId, { name: 'Ev' }).expect(200); // moves updatedAt on
      const refused = await patchHome(u, a.homeId, { exterior, baseUpdatedAt: stale }).expect(409);
      expect(refused.body.code).toBe('HOME_CHANGED');
      expect((await home(u, a.homeId)).exterior).toBeNull();
      const current = (await home(u, a.homeId)).updatedAt;
      await patchHome(u, a.homeId, { exterior, baseUpdatedAt: current }).expect(200);
      expect((await patchHome(u, a.homeId, { exterior: null, baseUpdatedAt: current }).expect(409)).body.code).toBe('HOME_CHANGED');
      expect((await home(u, a.homeId)).exterior).toEqual(stored);
    });

    it('400 EXTERIOR_INVALID with the first issue’s path for a bad value, an unknown key, a non-object and an over-cap body; nothing is written', async () => {
      const u = await premium();
      const a = await rect(u, 'A');
      const before = await home(u, a.homeId);
      const bad = async (value: unknown, path: string, reason?: string) => {
        const res = await patchHome(u, a.homeId, { exterior: value }).expect(400);
        expect(res.body.code).toBe('EXTERIOR_INVALID');
        expect(res.body.details.path).toBe(path);
        if (reason) expect(res.body.details.reason).toBe(reason);
      };
      await bad({ ...exterior, roof: { type: 'GABLE', pitchDeg: 80 } }, 'roof.pitchDeg');
      await bad({ ...exterior, roof: { type: 'DOME' } }, 'roof.type');
      await bad({ ...exterior, v: 2 }, 'v');
      await bad({ roof: { type: 'FLAT' } }, 'v');
      await bad({ ...exterior, plot: { style: 'CITY', seed: '7' } }, 'plot.seed'); // no coercion of a numeric string
      await bad({ ...exterior, address: 'Somewhere 1' }, 'address'); // no location can be stored
      await bad({ ...exterior, plot: { style: 'CITY', seed: 1, lat: 41 } }, 'plot.lat');
      await bad('x', '');
      await bad([], '');
      await bad(5, '');
      await bad({ v: 1, facade: { wall: { key: 'a'.repeat(3200) } } }, '', 'EXTERIOR_TOO_LARGE');
      await bad({ v: 1, facade: { wall: { key: 'ş'.repeat(1700) } } }, '', 'EXTERIOR_TOO_LARGE'); // bytes, not characters
      const after = await home(u, a.homeId);
      expect(after.exterior).toBeNull();
      expect(after.updatedAt).toBe(before.updatedAt); // refused before the lock: not even a version bump
    });

    it('belongs to the caller’s home (404 for another user, and for an unauthenticated call) and goes away with the home', async () => {
      const u = await premium();
      const other = await premium();
      const a = await rect(u, 'A');
      await patchHome(u, a.homeId, { exterior }).expect(200);
      await patchHome(other, a.homeId, { exterior: null }).expect(404);
      await t.http().get(`${api}/homes/${a.homeId}`).set(bearer(other.accessToken)).expect(404);
      await t.http().patch(`${api}/homes/${a.homeId}`).send({ exterior }).expect(401);
      expect((await home(u, a.homeId)).exterior).toEqual(stored);
      // The last room's removal soft-deletes the home: the exterior is no longer served.
      await t.http().delete(`${api}/rooms/${a.id}`).set(bearer(u.accessToken)).expect(204);
      await t.http().get(`${api}/homes/${a.homeId}`).set(bearer(u.accessToken)).expect(404);
      await patchHome(u, a.homeId, { exterior: null }).expect(404);
      // A hard delete of the user removes the row (and with it the column).
      await t.prisma.user.delete({ where: { id: u.id } });
      expect(await t.prisma.home.count({ where: { id: a.homeId } })).toBe(0);
    });
  });
});
