import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildBuildingEnvelope, type BuildingFacadeBody } from '@keyif/scene-engine';
import { bearer, createTestApp, registerUser, type TestApp, assignPlan } from './helpers/app';

/** P3-8e S3: `buildings.exterior` (PATCH / GET /buildings/:id) and `GET /buildings/:id/facade` (docs/tasks/mobile/P3-8e-building-exterior.md section 4). */
describe('building exterior and facade', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';
  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function premium(): Promise<User> {
    const u = await registerUser(t);
    await assignPlan(t, u.accessToken, 'user_plus_monthly');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  type Detail = { building: { id: string; updatedAt: string; exterior: unknown }; levels: { id: string; name: string }[] };
  async function building(u: User): Promise<Detail> {
    const res = await t.http().post(`${api}/buildings`).set(as(u)).send({ name: 'Güneş Apt.', levels: [{ name: 'Zemin', kind: 'GROUND', elevation: 0 }, { name: '1. Kat', elevation: 3 }] }).expect(201);
    return res.body as Detail;
  }
  const getB = async (u: User, id: string) => (await t.http().get(`${api}/buildings/${id}`).set(as(u)).expect(200)).body as Detail;
  const facadeOf = (u: User, id: string) => t.http().get(`${api}/buildings/${id}/facade`).set(as(u));
  const capture = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(), name: 'Gizli-Oda-Adi', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    openings: [
      { type: 'WINDOW', wallIndex: 0, width: 1.2, height: 1.3, sillHeight: 0.9, offset: 1 },
      { type: 'DOOR', wallIndex: 2, width: 0.9, height: 2.1, offset: 0.5 },
    ],
    capturedObjects: [], consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, ...extra,
  });
  async function flat(u: User, extra: Record<string, unknown> = {}) {
    const home = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(capture({ homeName: 'Daire-Gizli-Ad', ...extra })).expect(201)).body as { homeId: string; levelId: string };
    const space = await t.prisma.homeSpace.findFirstOrThrow({ where: { homeId: home.homeId }, select: { roomId: true } });
    return { ...home, id: space.roomId };
  }
  async function unit(u: User, b: Detail, home: { homeId: string; levelId: string }, level: string, bx: number, by = 0) {
    const lvl = b.levels.find((l) => l.name === level)!.id;
    await t.http().post(`${api}/buildings/${b.building.id}/units`).set(as(u))
      .send({ homeId: home.homeId, placement: { bx, bz: 0, bRotationY: 0 }, by, mappings: [{ homeLevelId: home.levelId, buildingLevelId: lvl }] }).expect(201);
  }
  /** Two flats side by side on the ground and one on the first floor. */
  async function block(u: User) {
    const b = await building(u);
    const a = await flat(u);
    const c = await flat(u);
    const d = await flat(u);
    await unit(u, b, a, 'Zemin', 0);
    await unit(u, b, c, 'Zemin', 4.2);
    await unit(u, b, d, '1. Kat', 0, 3);
    return { b, a, c, d };
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      // Units (and their level mappings) first: the level mapping FK is NO ACTION, so the user cascade can fail on its trigger order.
      await t.prisma.buildingUnit.deleteMany({ where: { building: { userId: { in: users } } } });
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('exterior round trip: GET shows null, PATCH replaces (defaults filled, entrance in mm), GET returns it, null clears, the list never carries it', async () => {
    const u = await premium();
    const b = await building(u);
    expect(b.building.exterior).toBeNull();
    const patched = await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u))
      .send({ baseUpdatedAt: b.building.updatedAt, exterior: { v: 1, roof: {}, wallThickness: 0.35, entrance: { x: 1.23456, z: 2 }, doors: { abc: 'BALCONY' } } }).expect(200);
    expect(patched.body.exterior).toEqual({ v: 1, roof: { type: 'HIP', scope: 'WINGS' }, wallThickness: 0.35, entrance: { x: 1.235, z: 2 }, doors: { abc: 'BALCONY' }, doorsDefault: 'ASK' });
    expect((await getB(u, b.building.id)).building.exterior).toEqual(patched.body.exterior);
    const list = (await t.http().get(`${api}/buildings`).set(as(u)).expect(200)).body as Record<string, unknown>[];
    expect(list[0]).not.toHaveProperty('exterior');
    const cleared = await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: patched.body.updatedAt, exterior: null }).expect(200);
    expect(cleared.body.exterior).toBeNull();
    expect((await getB(u, b.building.id)).building.exterior).toBeNull();
    // a stale base is the usual 409
    await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: b.building.updatedAt, exterior: { v: 1 } }).expect(409);
  });

  it('exterior validation: bad value, unknown key, bad version are 400 EXTERIOR_INVALID with path and reason; over the byte cap is 400', async () => {
    const u = await premium();
    const b = await building(u);
    const send = (exterior: unknown) => t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: b.building.updatedAt, exterior }).expect(400);
    expect((await send({ v: 1, wallThickness: 2 })).body).toMatchObject({ code: 'EXTERIOR_INVALID', details: { path: 'wallThickness' } });
    expect((await send({ v: 1, address: 'x' })).body).toMatchObject({ code: 'EXTERIOR_INVALID', details: { path: 'address' } });
    expect((await send({ v: 2 })).body.code).toBe('EXTERIOR_INVALID');
    const doors = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`${'d'.repeat(60)}${String(i).padStart(4, '0')}`, 'UNSCANNED_ROOM']));
    const byLevel = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`L${String(i).padStart(2, '0')}${'x'.repeat(58)}`, { key: `facade/${'k'.repeat(40)}` }]));
    expect((await send({ v: 1, doors, facade: { byLevel } })).body).toMatchObject({ code: 'EXTERIOR_INVALID', details: { reason: 'EXTERIOR_TOO_LARGE' } });
    expect((await getB(u, b.building.id)).building.exterior).toBeNull();
  });

  it('a foreign building is 404 for GET, PATCH exterior and facade', async () => {
    const u = await premium();
    const other = await premium();
    const b = await building(u);
    await t.http().get(`${api}/buildings/${b.building.id}`).set(as(other)).expect(404);
    await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(other)).send({ baseUpdatedAt: b.building.updatedAt, exterior: { v: 1 } }).expect(404);
    await facadeOf(other, b.building.id).expect(404);
    await facadeOf(u, randomUUID()).expect(404);
  });

  it('facade: the body shape, geometry only (no room, home or unit names, no document), 304 on repeat', async () => {
    const u = await premium();
    const { b, a } = await block(u);
    const res = await facadeOf(u, b.building.id).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-cache');
    const body = res.body as BuildingFacadeBody;
    expect(body.levels.map((l) => l.kind)).toEqual(['GROUND', 'NORMAL']);
    expect(body.units).toHaveLength(3);
    const unitA = body.units.find((x) => x.homeId === a.homeId)!;
    expect(unitA).toMatchObject({ placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 0, kind: expect.any(String) });
    expect(unitA.homeLevels).toEqual([{ id: a.levelId, elevation: 0, buildingLevelId: b.levels.find((l) => l.name === 'Zemin')!.id }]);
    expect(unitA.rooms).toHaveLength(1);
    expect(unitA.rooms[0]).toMatchObject({ id: expect.any(String), homeLevelId: a.levelId, kind: 'ROOM', roomType: null, ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]] });
    expect(unitA.rooms[0]!.openings.map((o) => [o.type, o.wallIndex, o.width, o.height, o.sillHeight, o.offset]).sort()).toEqual([['DOOR', 2, 0.9, 2.1, 0, 0.5], ['WINDOW', 0, 1.2, 1.3, 0.9, 1]]);
    expect(unitA.rooms[0]!.openings[0]!.id).toMatch(/[0-9a-f-]{36}/);
    expect(Object.keys(unitA.rooms[0]!).sort()).toEqual(['ceilingHeight', 'elevation', 'floorPolygon', 'homeLevelId', 'id', 'kind', 'openings', 'roomType', 'rotationY', 'x', 'z']);
    const json = JSON.stringify(res.body);
    for (const forbidden of ['Gizli-Oda-Adi', 'Daire-Gizli-Ad', 'Güneş', '"name"', '"document"', '"bbNo"', '"deedGrossArea"', '"unitNo"', '"capturedObjects"', '"items"', 'photo']) expect(json).not.toContain(forbidden);
    await facadeOf(u, b.building.id).set('If-None-Match', res.headers.etag as string).expect(304);
  });

  it('facade ETag: moves with a home change and a level kind, but not with a building exterior PATCH', async () => {
    const u = await premium();
    const { b, a } = await block(u);
    const first = (await facadeOf(u, b.building.id).expect(200)).headers.etag as string;
    // building exterior: unchanged tag
    const patched = await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: b.building.updatedAt, exterior: { v: 1, roof: { type: 'GABLE' } } }).expect(200);
    await facadeOf(u, b.building.id).set('If-None-Match', first).expect(304);
    // a home change: the room is renamed (a home write) -> new tag, and a second 304 on the new tag
    await t.http().patch(`${api}/rooms/${a.id}`).set(as(u)).send({ name: 'Baska Ad' }).expect(200);
    const second = await facadeOf(u, b.building.id).set('If-None-Match', first).expect(200);
    expect(second.headers.etag).not.toBe(first);
    await facadeOf(u, b.building.id).set('If-None-Match', second.headers.etag as string).expect(304);
    // a level kind
    const level = b.levels.find((l) => l.name === '1. Kat')!;
    await t.http().patch(`${api}/buildings/${b.building.id}/levels/${level.id}`).set(as(u)).send({ kind: 'ATTIC' }).expect(200);
    const third = await facadeOf(u, b.building.id).set('If-None-Match', second.headers.etag as string).expect(200);
    expect(third.headers.etag).not.toBe(second.headers.etag);
    expect((third.body as BuildingFacadeBody).levels.map((l) => l.kind)).toEqual(['GROUND', 'ATTIC']);
    expect(patched.body.exterior).toBeTruthy();
  });

  it('facade: the unit’s own door answers ride along; an unplaced unit is left out', async () => {
    const u = await premium();
    const { b, a, c } = await block(u);
    const opening = ((await facadeOf(u, b.building.id).expect(200)).body as BuildingFacadeBody).units.find((x) => x.homeId === a.homeId)!.rooms[0]!.openings.find((o) => o.type === 'DOOR')!.id;
    await t.http().patch(`${api}/homes/${a.homeId}`).set(as(u)).send({ exterior: { v: 1, doors: { [opening]: 'EXTERIOR_DOOR' } } }).expect(200);
    await t.http().patch(`${api}/buildings/${b.building.id}/units/${c.homeId}`).set(as(u))
      .send({ baseUpdatedAt: (await t.prisma.buildingUnit.findUniqueOrThrow({ where: { homeId: c.homeId } })).updatedAt.toISOString(), placement: null }).expect(200);
    const body = (await facadeOf(u, b.building.id).expect(200)).body as BuildingFacadeBody;
    expect(body.units.map((x) => x.homeId)).not.toContain(c.homeId);
    expect(body.units.find((x) => x.homeId === a.homeId)!.homeDoorAnswers).toEqual({ [opening]: 'EXTERIOR_DOOR' });
  });

  it('end to end: the served facade body feeds the engine, which builds a non-empty envelope with exterior openings and a roof-ready top level', async () => {
    const u = await premium();
    const { b } = await block(u);
    const body = (await facadeOf(u, b.building.id).expect(200)).body as BuildingFacadeBody;
    const result = buildBuildingEnvelope(body, { wallThickness: 0.3 });
    expect(result.ok).toBe(true);
    expect(result.notes.filter((n) => n.code === 'ID_COLLISION')).toEqual([]);
    expect(result.envelope).not.toBeNull();
    const env = result.envelope!;
    expect(env.levels.length).toBe(2);
    expect(env.segments.length).toBeGreaterThan(0);
    expect(env.segments.some((s) => s.openings.length > 0)).toBe(true);
  });

  it('deleting the building takes its exterior with the row; deleting the account removes the building', async () => {
    const u = await premium();
    const b = await building(u);
    await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: b.building.updatedAt, exterior: { v: 1 } }).expect(200);
    await t.http().delete(`${api}/buildings/${b.building.id}`).set(as(u)).expect(204);
    expect(await t.prisma.building.count({ where: { id: b.building.id } })).toBe(0);
    const v = await premium();
    const bv = await building(v);
    await t.http().patch(`${api}/buildings/${bv.building.id}`).set(as(v)).send({ baseUpdatedAt: bv.building.updatedAt, exterior: { v: 1 } }).expect(200);
    await t.prisma.user.delete({ where: { id: v.id } });
    expect(await t.prisma.building.count({ where: { id: bv.building.id } })).toBe(0);
  });
});
