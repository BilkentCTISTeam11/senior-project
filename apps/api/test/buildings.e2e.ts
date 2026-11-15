import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-8a building model (docs/tasks/mobile/P3-8a-building-model.md §4-§8, §10). */
describe('buildings', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(planCode?: string): Promise<User> {
    const u = await registerUser(t);
    if (planCode) await t.http().post(`${api}/users/me/plan`).set(bearer(u.accessToken)).send({ planCode }).expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const premium = () => user('user_premium_monthly');
  const as = (u: User) => bearer(u.accessToken);
  async function rect(u: User, name = 'Oda', width = 4, depth = 3) {
    const res = await t.http().post(`${api}/rooms/rect`).set(as(u)).send({ name, width, depth, ceilingHeight: 2.6 }).expect(201);
    return res.body as { id: string; homeId: string; spaceId: string };
  }
  const homeOf = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(as(u)).expect(200)).body as { levels: { id: string }[] };
  async function building(u: User, body: Record<string, unknown> = {}) {
    const res = await t.http().post(`${api}/buildings`).set(as(u))
      .send({ name: 'Güneş Apt.', blockName: 'A Blok', levels: [{ name: 'Zemin', kind: 'GROUND', elevation: 0 }, { name: '1. Kat', elevation: 3 }, { name: 'Bodrum', kind: 'BASEMENT', elevation: -3 }], ...body })
      .expect(201);
    return res.body as { building: { id: string; updatedAt: string }; levels: { id: string; name: string; sortOrder: number }[]; units: unknown[]; schedule: { rows: unknown[] } };
  }
  const levelId = (b: Awaited<ReturnType<typeof building>>, name: string) => b.levels.find((l) => l.name === name)!.id;
  const addUnit = (u: User, buildingId: string, body: Record<string, unknown>) => t.http().post(`${api}/buildings/${buildingId}/units`).set(as(u)).send(body);
  const detail = async (u: User, id: string) => (await t.http().get(`${api}/buildings/${id}`).set(as(u)).expect(200)).body;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('quota: the free plan is refused, premium may create 3 (the 4th is refused), a downgrade keeps existing buildings editable', async () => {
    const free = await user();
    const refused = await t.http().post(`${api}/buildings`).set(as(free)).send({ name: 'X' }).expect(403);
    expect(refused.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'building.create', limit: 0 } });
    const u = await premium();
    const first = await building(u);
    await building(u, { name: 'B' });
    await building(u, { name: 'C' });
    const fourth = await t.http().post(`${api}/buildings`).set(as(u)).send({ name: 'D' }).expect(403);
    expect(fourth.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'building.create', used: 4, limit: 3 } });
    expect((await t.http().get(`${api}/buildings`).set(as(u)).expect(200)).body).toHaveLength(3);
    await t.http().post(`${api}/users/me/plan`).set(as(u)).send({ planCode: 'user_free' }).expect(201);
    await t.http().patch(`${api}/buildings/${first.building.id}`).set(as(u)).send({ baseUpdatedAt: first.building.updatedAt, name: 'Yeni ad' }).expect(200);
    await t.http().post(`${api}/buildings`).set(as(u)).send({ name: 'E' }).expect(403);
  });

  it('creates a building with levels sorted by elevation; answers the detail shape without any room document; foreign users get 404', async () => {
    const u = await premium();
    const b = await building(u);
    expect(b.levels.map((l) => [l.name, l.sortOrder])).toEqual([['Bodrum', 0], ['Zemin', 1], ['1. Kat', 2]]);
    const d = await detail(u, b.building.id);
    expect(Object.keys(d).sort()).toEqual(['building', 'levels', 'schedule', 'units']);
    expect(d.schedule).toMatchObject({ areaBasis: 'SCAN_NET_PER_ROOM', areaLabel: 'taramadan net alan' });
    expect(JSON.stringify(d)).not.toContain('"document"');
    const other = await premium();
    await t.http().get(`${api}/buildings/${b.building.id}`).set(as(other)).expect(404);
    await t.http().delete(`${api}/buildings/${b.building.id}`).set(as(other)).expect(404);
    await t.http().get(`${api}/buildings/${b.building.id}/schedule.csv`).set(as(other)).expect(404);
  });

  it('PATCH building: stale baseUpdatedAt is 409 BUILDING_CHANGED; clears the block with null', async () => {
    const u = await premium();
    const b = await building(u);
    const ok = (await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: b.building.updatedAt, blockName: null, northAngle: 0.5 }).expect(200)).body;
    expect(ok).toMatchObject({ blockName: null, northAngle: 0.5 });
    expect((await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: b.building.updatedAt, name: 'Eski' }).expect(409)).body.code).toBe('BUILDING_CHANGED');
    await t.http().patch(`${api}/buildings/${b.building.id}`).set(as(u)).send({ baseUpdatedAt: ok.updatedAt }).expect(400);
  });

  it('levels: add in elevation order, permutation reorder, delete refused while mapped (LEVEL_HAS_UNITS)', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'Salon');
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    const unit = (await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '1', mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b, 'Zemin') }] }).expect(201)).body;
    expect(unit.mappings).toHaveLength(1);
    const added = (await t.http().post(`${api}/buildings/${b.building.id}/levels`).set(as(u)).send({ name: 'Çatı', kind: 'ROOF_FLOOR', elevation: 9 }).expect(201)).body;
    expect((await detail(u, b.building.id)).levels.map((l: { name: string }) => l.name)).toEqual(['Bodrum', 'Zemin', '1. Kat', 'Çatı']);
    const del = await t.http().delete(`${api}/buildings/${b.building.id}/levels/${levelId(b, 'Zemin')}`).set(as(u)).expect(409);
    expect(del.body).toMatchObject({ code: 'LEVEL_HAS_UNITS', details: { units: [{ homeId: a.homeId }] } });
    await t.http().put(`${api}/buildings/${b.building.id}/levels/order`).set(as(u)).send({ levelIds: [added.id] }).expect(422);
    // Bodrum <-> 1. Kat swap keeps the mapping (Zemin, the only mapped level, stays in place relative to itself).
    const order = [levelId(b, '1. Kat'), levelId(b, 'Bodrum'), levelId(b, 'Zemin'), added.id];
    expect((await t.http().put(`${api}/buildings/${b.building.id}/levels/order`).set(as(u)).send({ levelIds: order }).expect(200)).body.map((l: { id: string }) => l.id)).toEqual(order);
    await t.http().delete(`${api}/buildings/${b.building.id}/levels/${added.id}`).set(as(u)).expect(204);
  });

  it('units: ownership 422, another building 409, duplicate unit number 409, stale PATCH 409, placement triple or null, replace-all mappings, monotone rule', async () => {
    const u = await premium();
    const other = await premium();
    const b1 = await building(u);
    const b2 = await building(u, { name: 'İkinci' });
    const a = await rect(u, 'A');
    const c = await rect(u, 'C');
    const foreign = await rect(other, 'Yabancı');
    expect((await addUnit(u, b1.building.id, { homeId: foreign.homeId }).expect(422)).body.code).toBe('UNIT_HOME_INVALID');
    await addUnit(u, b1.building.id, { homeId: randomUUID() }).expect(422);
    const unit = (await addUnit(u, b1.building.id, { homeId: a.homeId, unitNo: '5', kind: 'SHOP', placement: { bx: 10, bz: 4, bRotationY: 0.2 }, by: 3 }).expect(201)).body;
    expect(unit).toMatchObject({ unitNo: '5', kind: 'SHOP', placement: { bx: 10, bz: 4, bRotationY: 0.2 }, by: 3, removed: false });
    expect((await addUnit(u, b1.building.id, { homeId: a.homeId }).expect(409)).body.code).toBe('UNIT_EXISTS');
    expect((await addUnit(u, b2.building.id, { homeId: a.homeId }).expect(409)).body.code).toBe('HOME_IN_OTHER_BUILDING');
    expect((await addUnit(u, b1.building.id, { homeId: c.homeId, unitNo: '5' }).expect(409)).body.code).toBe('UNIT_NO_TAKEN');
    const second = (await addUnit(u, b1.building.id, { homeId: c.homeId, unitNo: '6' }).expect(201)).body;
    const patch = (body: Record<string, unknown>, status = 200) => t.http().patch(`${api}/buildings/${b1.building.id}/units/${a.homeId}`).set(as(u)).send(body).expect(status);
    expect((await patch({ baseUpdatedAt: unit.updatedAt, unitNo: '6' }, 409)).body.code).toBe('UNIT_NO_TAKEN');
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    const mapped = (await patch({ baseUpdatedAt: unit.updatedAt, mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b1, 'Zemin') }], deedGrossArea: 91.5, bbNo: '12' })).body;
    expect(mapped.mappings).toEqual([{ homeLevelId: hl, buildingLevelId: levelId(b1, 'Zemin') }]);
    expect(mapped.updatedAt).not.toBe(unit.updatedAt);
    expect((await patch({ baseUpdatedAt: unit.updatedAt, kind: 'FLAT' }, 409)).body.code).toBe('UNIT_CHANGED');
    expect((await patch({ baseUpdatedAt: mapped.updatedAt, mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b2, 'Zemin') }] }, 422)).body.code).toBe('MAPPING_INVALID');
    expect((await patch({ baseUpdatedAt: mapped.updatedAt, mappings: [{ homeLevelId: (await homeOf(u, c.homeId)).levels[0]!.id, buildingLevelId: levelId(b1, 'Zemin') }] }, 422)).body.code).toBe('MAPPING_INVALID');
    const cleared = (await patch({ baseUpdatedAt: mapped.updatedAt, placement: null, mappings: [] })).body;
    expect(cleared).toMatchObject({ placement: null, mappings: [] });
    await patch({ baseUpdatedAt: cleared.updatedAt, placement: { bx: 1, bz: 2 } }, 400);
    // The database refuses a half-set placement as well (CHECK building_units_placement_all_or_none).
    await expect(t.prisma.$executeRaw`UPDATE building_units SET bx = 1 WHERE home_id = ${a.homeId}`).rejects.toThrow();
    expect((await detail(u, b1.building.id)).units).toHaveLength(2);
    await t.http().delete(`${api}/buildings/${b1.building.id}/units/${second.homeId}`).set(as(u)).expect(204);
    await t.http().delete(`${api}/buildings/${b1.building.id}/units/${second.homeId}`).set(as(u)).expect(404);
    await t.http().get(`${api}/homes/${c.homeId}`).set(as(u)).expect(200); // the home stays
  });

  it('a home of a soft-deleted room reads as removed; the next unit write removes the row and frees its number and its level', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'Silinecek');
    const keep = await rect(u, 'Kalan');
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '9', mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b, '1. Kat') }] }).expect(201);
    await t.http().delete(`${api}/rooms/${a.id}`).set(as(u)).expect(204); // last live room: the home is soft-deleted
    const d = await detail(u, b.building.id);
    expect(d.units[0]).toMatchObject({ homeId: a.homeId, removed: true });
    expect(d.schedule.rows[0]).toMatchObject({ removed: true, notes: ['kaldırıldı'] });
    // The number is free again, the removed unit does not block the level delete, and the row is gone after the write.
    await addUnit(u, b.building.id, { homeId: keep.homeId, unitNo: '9' }).expect(201);
    await t.http().delete(`${api}/buildings/${b.building.id}/levels/${levelId(b, '1. Kat')}`).set(as(u)).expect(204);
    expect((await detail(u, b.building.id)).units.map((x: { homeId: string }) => x.homeId)).toEqual([keep.homeId]);
  });

  it('schedule: net areas per unit and level, open area apart, CSV for the owner', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'Salon', 4, 3);
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '=1', mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b, 'Zemin') }] }).expect(201);
    const d = await detail(u, b.building.id);
    expect(d.schedule.rows[0]).toMatchObject({ unitNo: '=1', netArea: 12, openArea: 0, levelNames: ['Zemin'], roomCount: 1 });
    expect(d.schedule.totals).toMatchObject({ unitCount: 1, netArea: 12 });
    const csv = await t.http().get(`${api}/buildings/${b.building.id}/schedule.csv`).set(as(u)).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/attachment/);
    expect(csv.text).toContain("'=1");
    expect(csv.text).toContain('12,00');
    expect(csv.text).toContain('Ortak alanlar dahil değildir.');
  });

  it('footprints: placed units on one level, no document in the response, ETag and 304, a room edit changes the tag, foreign level 404', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'A', 4, 3);
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    const zemin = levelId(b, 'Zemin');
    await addUnit(u, b.building.id, { homeId: a.homeId, placement: { bx: 2, bz: 1, bRotationY: 0 }, mappings: [{ homeLevelId: hl, buildingLevelId: zemin }] }).expect(201);
    const url = `${api}/buildings/${b.building.id}/footprints?levelId=${zemin}`;
    const res = await t.http().get(url).set(as(u)).expect(200);
    expect(res.body.levelId).toBe(zemin);
    expect(res.body.units).toHaveLength(1);
    expect(res.body.units[0]).toMatchObject({ homeId: a.homeId, placement: { bx: 2, bz: 1, bRotationY: 0 }, fallback: false });
    expect(res.body.units[0].outline[0][0].length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(res.body)).not.toContain('document');
    const etag = res.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    await t.http().get(url).set(as(u)).set('If-None-Match', etag).expect(304);
    // Another level has no unit mapped: empty list, a different tag.
    const empty = await t.http().get(`${api}/buildings/${b.building.id}/footprints?levelId=${levelId(b, 'Bodrum')}`).set(as(u)).expect(200);
    expect(empty.body.units).toEqual([]);
    expect(empty.headers.etag).not.toBe(etag);
    // A room edit bumps home.updatedAt (lockRoomHome): the tag changes and the outline is read again.
    await t.http().patch(`${api}/rooms/${a.id}`).set(as(u)).send({ floorPolygon: [[0, 0], [5, 0], [5, 3], [0, 3]] }).expect(200);
    const after = await t.http().get(url).set(as(u)).set('If-None-Match', etag);
    expect(after.status).toBe(200);
    expect(after.headers.etag).not.toBe(etag);
    await t.http().get(`${api}/buildings/${b.building.id}/footprints?levelId=${randomUUID()}`).set(as(u)).expect(404);
    await t.http().get(`${api}/buildings/${b.building.id}/footprints`).set(as(u)).expect(400);
  });

  it('hard delete removes the building, its units and mappings, and keeps the homes and rooms', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'A');
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b, 'Zemin') }] }).expect(201);
    await t.http().delete(`${api}/buildings/${b.building.id}`).set(as(u)).expect(204);
    await t.http().get(`${api}/buildings/${b.building.id}`).set(as(u)).expect(404);
    expect(await t.prisma.buildingUnit.count({ where: { homeId: a.homeId } })).toBe(0);
    expect(await t.prisma.buildingUnitLevel.count({ where: { homeId: a.homeId } })).toBe(0);
    expect(await t.prisma.buildingLevel.count({ where: { buildingId: b.building.id } })).toBe(0);
    await t.http().get(`${api}/homes/${a.homeId}`).set(as(u)).expect(200);
    expect(await t.prisma.room.count({ where: { id: a.id, deletedAt: null } })).toBe(1);
  });

  it('concurrency (real Postgres): parallel unit adds (same number: exactly one wins, 409 for the other), a unit patch racing a room move, a patch racing a level delete: no 500, no deadlock', async () => {
    const u = await premium();
    const b = await building(u);
    const [a, c, d, e] = [await rect(u, 'A'), await rect(u, 'C'), await rect(u, 'D'), await rect(u, 'E')];
    const same = await Promise.all([
      addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '7' }),
      addUnit(u, b.building.id, { homeId: c.homeId, unitNo: '7' }),
    ]);
    expect(same.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(same.find((r) => r.status === 409)!.body).toMatchObject({ code: 'UNIT_NO_TAKEN' });
    const many = await Promise.all([a, c, d, e].map((r, i) => addUnit(u, b.building.id, { homeId: r.homeId, unitNo: String(20 + i) })));
    expect(many.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const units = await detail(u, b.building.id);
    expect(new Set((units.units as { homeId: string }[]).map((x) => x.homeId)).size).toBe(units.units.length);
    // A unit patch (replace-all mappings) racing the move of another room into that unit's home.
    const home = await homeOf(u, a.homeId);
    const hl = home.levels[0]!.id;
    const unitA = (units.units as { homeId: string; updatedAt: string }[]).find((x) => x.homeId === a.homeId)!;
    const race = await Promise.all([
      t.http().patch(`${api}/buildings/${b.building.id}/units/${a.homeId}`).set(as(u)).send({ baseUpdatedAt: unitA.updatedAt, mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b, 'Zemin') }] }),
      t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(u)).send({ roomId: d.id, levelId: hl }),
      t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(u)).send({ roomId: e.id, levelId: hl }),
    ]);
    for (const r of race) expect([200, 201, 409, 422], JSON.stringify(r.body)).toContain(r.status);
    // A level delete racing a mapping write: the mapping is refused or the level delete is (LEVEL_HAS_UNITS), never a 500.
    const lvl = (await t.http().post(`${api}/buildings/${b.building.id}/levels`).set(as(u)).send({ name: 'Çatı', elevation: 9 }).expect(201)).body as { id: string };
    const u2 = (await detail(u, b.building.id)).units as { homeId: string; updatedAt: string }[];
    const mine = u2.find((x) => x.homeId === a.homeId)!;
    const race2 = await Promise.all([
      t.http().patch(`${api}/buildings/${b.building.id}/units/${a.homeId}`).set(as(u)).send({ baseUpdatedAt: mine.updatedAt, mappings: [{ homeLevelId: hl, buildingLevelId: lvl.id }] }),
      t.http().delete(`${api}/buildings/${b.building.id}/levels/${lvl.id}`).set(as(u)),
    ]);
    for (const r of race2) expect([200, 204, 404, 409, 422], JSON.stringify(r.body)).toContain(r.status);
    expect(race2.filter((r) => r.status >= 500)).toHaveLength(0);
  });

  it('limits: 50 units per building (the 51st is 422 BUILDING_LIMIT), 40 levels', async () => {
    const u = await premium();
    const b = await building(u, { levels: [] });
    const home = await rect(u, 'Ev');
    // Fifty rows are inserted directly (50 homes through the API would hit the room quota); the 51st goes through the API.
    const homes = await Promise.all(Array.from({ length: 50 }, () => t.prisma.home.create({ data: { userId: u.id } })));
    await t.prisma.buildingUnit.createMany({ data: homes.map((h) => ({ homeId: h.id, buildingId: b.building.id })) });
    expect((await addUnit(u, b.building.id, { homeId: home.homeId }).expect(422)).body).toMatchObject({ code: 'BUILDING_LIMIT', details: { what: 'units', limit: 50 } });
    await t.prisma.buildingLevel.createMany({ data: Array.from({ length: 40 }, (_, i) => ({ buildingId: b.building.id, name: `K${i}`, sortOrder: i, elevation: i * 3 })) });
    expect((await t.http().post(`${api}/buildings/${b.building.id}/levels`).set(as(u)).send({ name: 'Fazla', elevation: 200 }).expect(422)).body.code).toBe('BUILDING_LIMIT');
  });

  it('quota counting (§8): a building is one unit, a home outside it one, a legacy home-less room one; removal makes the homes count again', async () => {
    const u = await premium();
    const used = async () => (await t.http().get(`${api}/users/me`).set(as(u)).expect(200)).body.entitlements.rooms.used as number;
    const b = await building(u);
    const a = await rect(u, 'A');
    const c = await rect(u, 'C');
    const loose = await rect(u, 'Dışarıda');
    expect(await used()).toBe(3);
    await addUnit(u, b.building.id, { homeId: a.homeId }).expect(201);
    await addUnit(u, b.building.id, { homeId: c.homeId }).expect(201);
    expect(await used()).toBe(2); // the building (A and C) + the loose home
    const doc = (await t.prisma.room.findUniqueOrThrow({ where: { id: loose.id } }));
    await t.prisma.room.create({ data: { userId: u.id, name: 'Legacy', source: 'CONFIGURATOR_RECT', floorPolygon: doc.floorPolygon as Prisma.InputJsonValue, ceilingHeight: 2.5, document: doc.document as Prisma.InputJsonValue } });
    expect(await used()).toBe(3); // + a legacy room without a home
    await t.http().delete(`${api}/buildings/${b.building.id}/units/${c.homeId}`).set(as(u)).expect(204);
    expect(await used()).toBe(4); // C counts again, A still shares the building
    await t.http().delete(`${api}/buildings/${b.building.id}`).set(as(u)).expect(204);
    expect(await used()).toBe(4); // A counts again: A, C, loose, legacy
  });

  it('account deletion hard-deletes the user’s buildings at once (names and numbers do not survive the anonymisation)', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'A');
    // With a level mapping: the mapping's NO ACTION foreign key to the level is the case a plain cascade trips over.
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '3', mappings: [{ homeLevelId: hl, buildingLevelId: levelId(b, 'Zemin') }] }).expect(201);
    await t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password }).expect((res) => expect([200, 201, 202]).toContain(res.status));
    expect(await t.prisma.building.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.buildingUnit.count({ where: { buildingId: b.building.id } })).toBe(0);
  });
});
