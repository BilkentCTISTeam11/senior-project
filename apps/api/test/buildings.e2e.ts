import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeAreaTable, type HomePlanInput } from '@keyif/scene-engine';
import { BuildingsService } from '../src/buildings/buildings.service';
import { Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, pinPlanLimits, registerUser, type TestApp, assignPlan } from './helpers/app';

/** P3-8a building model (docs/tasks/mobile/P3-8a-building-model.md §4-§8, §10). */
describe('buildings', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(planCode?: string): Promise<User> {
    const u = await registerUser(t);
    if (planCode) await assignPlan(t, u.accessToken, planCode);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const premium = () => user('user_plus_monthly');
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
      // Units (and their level mappings) first: the level mapping FK is NO ACTION, so the user cascade can fail on its trigger order.
      await t.prisma.buildingUnit.deleteMany({ where: { building: { userId: { in: users } } } });
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('quota: the free plan is refused, a paid plan may create its quota (pinned to 3 here; the 4th is refused), a downgrade keeps existing buildings editable', async () => {
    const free = await user();
    const refused = await t.http().post(`${api}/buildings`).set(as(free)).send({ name: 'X' }).expect(403);
    expect(refused.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'building.create', limit: 0 } });
    // The Plus row's building quota is DB state (catalogue value, admin-editable): pin it to 3 here and restore it after.
    const restorePlan = await pinPlanLimits(t, 'user_plus_monthly', { buildingQuota: 3 });
    try {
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
    } finally {
      await restorePlan();
    }
  });

  it('creates a building with levels sorted by elevation; answers the detail shape without any room document; foreign users get 404', async () => {
    const u = await premium();
    const b = await building(u);
    expect(b.levels.map((l) => [l.name, l.sortOrder])).toEqual([['Bodrum', 0], ['Zemin', 1], ['1. Kat', 2]]);
    const d = await detail(u, b.building.id);
    expect(Object.keys(d).sort()).toEqual(['building', 'levels', 'schedule', 'units']);
    expect(d.schedule).toMatchObject({ areaBasis: 'HOME_AREA_TABLE', areaLabel: 'taramadan net alan' });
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

  it('home detail buildingUnit (P3-7 S11a): null outside a building, the live unit count of a 1- and a 2-unit building, null after the delete, never another user’s building', async () => {
    const u = await premium();
    const other = await premium();
    const bu = async (who: User, homeId: string) => (await t.http().get(`${api}/homes/${homeId}`).set(as(who)).expect(200)).body.buildingUnit;
    const a = await rect(u, 'A');
    const c = await rect(u, 'C');
    expect(await bu(u, a.homeId)).toBeNull();
    const b = await building(u);
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '1' }).expect(201);
    expect(await bu(u, a.homeId)).toEqual({ buildingId: b.building.id, unitCount: 1 });
    expect(await bu(u, c.homeId)).toBeNull();
    await addUnit(u, b.building.id, { homeId: c.homeId, unitNo: '2' }).expect(201);
    expect(await bu(u, a.homeId)).toEqual({ buildingId: b.building.id, unitCount: 2 });
    expect(await bu(u, c.homeId)).toEqual({ buildingId: b.building.id, unitCount: 2 });
    // another user's home is a 404 and its building id never appears in the caller's reads
    await t.http().get(`${api}/homes/${a.homeId}`).set(as(other)).expect(404);
    const o = await rect(other, 'O');
    expect(await bu(other, o.homeId)).toBeNull();
    // a unit row pointing at a building of another user (defensive: the API never writes it) does not leak
    await t.prisma.buildingUnit.create({ data: { homeId: o.homeId, buildingId: b.building.id } });
    expect(await bu(other, o.homeId)).toBeNull();
    await t.prisma.buildingUnit.delete({ where: { homeId: o.homeId } });
    await t.http().delete(`${api}/buildings/${b.building.id}`).set(as(u)).expect(204);
    expect(await bu(u, a.homeId)).toBeNull();
    expect(await bu(u, c.homeId)).toBeNull();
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

  it('quota counting (S6 §4.5): every live room counts, in a building or not; adding or removing units changes nothing', async () => {
    const u = await premium();
    const used = async () => (await t.http().get(`${api}/users/me`).set(as(u)).expect(200)).body.entitlements.rooms.used as number;
    const b = await building(u);
    expect(await used()).toBe(0); // a building holds no room of its own
    const a = await rect(u, 'A');
    const c = await rect(u, 'C');
    const loose = await rect(u, 'Dışarıda');
    expect(await used()).toBe(3);
    await addUnit(u, b.building.id, { homeId: a.homeId }).expect(201);
    await addUnit(u, b.building.id, { homeId: c.homeId }).expect(201);
    expect(await used()).toBe(3); // no building collapsing: A, C and the loose room
    const doc = (await t.prisma.room.findUniqueOrThrow({ where: { id: loose.id } }));
    await t.prisma.room.create({ data: { userId: u.id, name: 'Legacy', source: 'CONFIGURATOR_RECT', floorPolygon: doc.floorPolygon as Prisma.InputJsonValue, ceilingHeight: 2.5, document: doc.document as Prisma.InputJsonValue } });
    expect(await used()).toBe(4); // + a legacy room without a home
    await t.http().delete(`${api}/buildings/${b.building.id}/units/${c.homeId}`).set(as(u)).expect(204);
    expect(await used()).toBe(4);
    await t.http().delete(`${api}/buildings/${b.building.id}`).set(as(u)).expect(204);
    expect(await used()).toBe(4); // A, C, loose, legacy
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

  // ───────────────────────── P3-8a Rev 3: R3-3 massing and batch placements, R3-4 schedule ─────────────────────────

  const captureBody = (extra: Record<string, unknown> = {}) => ({
    captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [{ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
    capturedObjects: [], consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, ...extra,
  });
  const massingOf = (u: User, id: string) => t.http().get(`${api}/buildings/${id}/massing`).set(as(u));
  type MassingBody = {
    levels: { id: string; elevation: number; kind: string; sortOrder: number }[];
    units: { homeId: string; kind: string; unitNo: string | null; name: string; placement: { bx: number; bz: number; bRotationY: number }; by: number; warnings: { code: string; otherHomeId?: string }[];
      levels: { levelId: string; outline: number[][][][]; floorY: number; topY: number }[] }[];
  };

  it('massing (R3-3): every level in one body, heights from plain columns, warnings, no document / bbNo / deed, ETag 304, 404 for others; /footprints keeps its shape', async () => {
    const u = await premium();
    const b = await building(u);
    const zemin = levelId(b, 'Zemin');
    const a = await rect(u, 'A', 4, 3);
    const c = await rect(u, 'C', 4, 3);
    const hlA = (await homeOf(u, a.homeId)).levels[0]!.id;
    const hlC = (await homeOf(u, c.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '1', bbNo: 'BB-7', deedGrossArea: 77.7, placement: { bx: 0, bz: 0, bRotationY: 0 }, mappings: [{ homeLevelId: hlA, buildingLevelId: zemin }] }).expect(201);
    await addUnit(u, b.building.id, { homeId: c.homeId, unitNo: '2', placement: { bx: 2, bz: 0, bRotationY: 0 }, mappings: [{ homeLevelId: hlC, buildingLevelId: zemin }] }).expect(201);
    const res = await massingOf(u, b.building.id).expect(200);
    const body = res.body as MassingBody;
    expect(body.levels.map((l) => [l.elevation, l.kind, l.sortOrder])).toEqual([[-3, 'BASEMENT', 0], [0, 'GROUND', 1], [3, 'NORMAL', 2]]);
    expect(body.units.map((x) => x.homeId).sort()).toEqual([a.homeId, c.homeId].sort());
    const ua = body.units.find((x) => x.homeId === a.homeId)!;
    expect(ua).toMatchObject({ kind: 'FLAT', unitNo: '1', placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 0 });
    expect(ua.levels).toHaveLength(1);
    expect(ua.levels[0]).toMatchObject({ levelId: zemin, floorY: 0, topY: 2.6 });
    expect(ua.levels[0]!.outline[0]![0]!.length).toBeGreaterThanOrEqual(4);
    // The two 4 x 3 flats overlap by 2 x 3 m2: both carry the warning, naming each other.
    expect(ua.warnings).toEqual([expect.objectContaining({ code: 'OVERLAP', otherHomeId: c.homeId })]);
    // No document, no deed area, no bağımsız bölüm number, no room list. (The unit's `name` is its display name: the home's, or the primary room's when
    // the home has none, so here 'A' and 'C'. The earlier `"Salon"` check looked for a string no fixture room has and could never fail; the
    // privacy rule is pinned with real, distinct room names in the next test.)
    const json = JSON.stringify(body);
    for (const forbidden of ['"document"', 'deedGrossArea', 'bbNo', 'BB-7', '77.7', '"rooms"', '"spaces"']) expect(json).not.toContain(forbidden);
    expect(body.units.map((x) => x.name).sort()).toEqual(['A', 'C']);
    // ETag and 304; the detail carries the same warnings.
    const etag = res.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(res.headers['cache-control']).toBe('private, no-cache');
    await massingOf(u, b.building.id).set('If-None-Match', etag).expect(304);
    const d = await detail(u, b.building.id);
    expect(d.units.find((x: { homeId: string }) => x.homeId === a.homeId).warnings).toEqual(ua.warnings);
    // The other user and an unknown building get 404; /footprints keeps its first-slice shape.
    const other = await premium();
    await massingOf(other, b.building.id).expect(404);
    await massingOf(u, randomUUID()).expect(404);
    const fp = (await t.http().get(`${api}/buildings/${b.building.id}/footprints?levelId=${zemin}`).set(as(u)).expect(200)).body;
    expect(Object.keys(fp.units[0]).sort()).toEqual(['by', 'fallback', 'homeId', 'outline', 'placement']);
    expect(Object.keys(fp).sort()).toEqual(['levelId', 'units']);
  });

  it('massing (R3-3): an unmapped home level, a mismatched level height and an unplaced unit are reported on the detail; the massing lists the placed units only', async () => {
    const u = await premium();
    const b = await building(u);
    const a = await rect(u, 'A');
    const c = await rect(u, 'C');
    const hlA = (await homeOf(u, a.homeId)).levels[0]!.id;
    const hlC = (await homeOf(u, c.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 1, mappings: [{ homeLevelId: hlA, buildingLevelId: levelId(b, 'Zemin') }] }).expect(201);
    await addUnit(u, b.building.id, { homeId: c.homeId }).expect(201); // not placed, not mapped
    const d = await detail(u, b.building.id);
    const warn = (id: string) => (d.units.find((x: { homeId: string }) => x.homeId === id).warnings as { code: string; homeLevelId?: string }[]);
    expect(warn(a.homeId).map((w) => w.code)).toEqual(['ELEVATION_MISMATCH']);
    expect(warn(c.homeId)).toEqual([{ code: 'UNMAPPED_LEVEL', homeLevelId: hlC }]);
    expect(((await massingOf(u, b.building.id).expect(200)).body as MassingBody).units.map((x) => x.homeId)).toEqual([a.homeId]);
  });

  it('massing (R3-3, review 2): a named home shows its own name and no room name of any of its rooms; an unnamed one shows its primary room only', async () => {
    const u = await premium();
    const b = await building(u);
    const zemin = levelId(b, 'Zemin');
    const named = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(captureBody({ name: 'Birincil-Salon', homeName: 'Daire Bir' })).expect(201)).body as { homeId: string; levelId: string };
    await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(captureBody({ name: 'Ikincil-Yatak', homeId: named.homeId, x: 9 })).expect(201);
    const bare = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(captureBody({ name: 'Tek-Mutfak' })).expect(201)).body as { homeId: string; levelId: string };
    await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(captureBody({ name: 'Gizli-Banyo', homeId: bare.homeId, x: 9 })).expect(201);
    await addUnit(u, b.building.id, { homeId: named.homeId, unitNo: '1', placement: { bx: 0, bz: 0, bRotationY: 0 }, mappings: [{ homeLevelId: named.levelId, buildingLevelId: zemin }] }).expect(201);
    await addUnit(u, b.building.id, { homeId: bare.homeId, unitNo: '2', placement: { bx: 30, bz: 0, bRotationY: 0 }, mappings: [{ homeLevelId: bare.levelId, buildingLevelId: zemin }] }).expect(201);
    const body = (await massingOf(u, b.building.id).expect(200)).body as MassingBody;
    expect(body.units.find((x) => x.homeId === named.homeId)!.name).toBe('Daire Bir');
    expect(body.units.find((x) => x.homeId === bare.homeId)!.name).toBe('Tek-Mutfak');
    const json = JSON.stringify(body);
    for (const forbidden of ['Birincil-Salon', 'Ikincil-Yatak', 'Gizli-Banyo']) expect(json).not.toContain(forbidden);
  });

  it('massing ETag (review 2): renaming the primary room of an unnamed home changes the displayed unit name, so the ETag changes and an old tag is no longer a 304', async () => {
    const u = await premium();
    const b = await building(u);
    const zemin = levelId(b, 'Zemin');
    const a = await rect(u, 'Eski Ad', 4, 3);
    const hl = (await homeOf(u, a.homeId)).levels[0]!.id;
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '1', placement: { bx: 0, bz: 0, bRotationY: 0 }, mappings: [{ homeLevelId: hl, buildingLevelId: zemin }] }).expect(201);
    const first = await massingOf(u, b.building.id).expect(200);
    expect((first.body as MassingBody).units[0]!.name).toBe('Eski Ad');
    const etag = first.headers.etag as string;
    const homeBefore = (await t.prisma.home.findUniqueOrThrow({ where: { id: a.homeId } })).updatedAt.getTime();
    await t.http().patch(`${api}/rooms/${a.id}`).set(as(u)).send({ name: 'Yeni Ad' }).expect(200);
    // The rename is a home write now (it takes the home lock): every cache keyed by home.updatedAt follows.
    expect((await t.prisma.home.findUniqueOrThrow({ where: { id: a.homeId } })).updatedAt.getTime()).toBeGreaterThan(homeBefore);
    const second = await massingOf(u, b.building.id).set('If-None-Match', etag).expect(200);
    expect((second.body as MassingBody).units[0]!.name).toBe('Yeni Ad');
    expect(second.headers.etag).not.toBe(etag);
    await massingOf(u, b.building.id).set('If-None-Match', second.headers.etag as string).expect(304);
  });

  it('massing cache pin (R3-3): every writer of a height or an outline bumps home.updatedAt, so the ETag and the cached entry change with it; a unit write changes the ETag only', async () => {
    const u = await premium();
    const b = await building(u);
    const zemin = levelId(b, 'Zemin');
    const kat1 = levelId(b, '1. Kat');
    const ka = randomUUID();
    const kb = randomUUID();
    const first = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(captureBody({ captureKey: ka, homeName: 'Evim' })).expect(201)).body as { homeId: string; levelId: string; spaceId: string; room: { id: string } };
    await addUnit(u, b.building.id, { homeId: first.homeId, placement: { bx: 0, bz: 0, bRotationY: 0 }, mappings: [{ homeLevelId: first.levelId, buildingLevelId: zemin }] }).expect(201);
    const svc = t.app.get(BuildingsService);
    const read = async () => {
      const res = await massingOf(u, b.building.id).expect(200);
      const home = (await t.prisma.home.findUniqueOrThrow({ where: { id: first.homeId } })).updatedAt.getTime();
      const unit = (await t.prisma.buildingUnit.findUniqueOrThrow({ where: { homeId: first.homeId } })).updatedAt.getTime();
      const level = (res.body as MassingBody).units[0]!.levels[0]!;
      return { etag: res.headers.etag as string, home, unit, level };
    };
    let prev = await read();
    expect(prev.level).toMatchObject({ levelId: zemin, floorY: 0, topY: 2.6 });
    // No write: the tag is stable and the entry comes from the cache.
    const misses0 = svc.footprintCache.misses;
    const again = await read();
    expect(again.etag).toBe(prev.etag);
    expect(svc.footprintCache.misses).toBe(misses0);
    const maxX = (l: { outline: number[][][][] }) => Math.max(...l.outline.flatMap((poly) => poly.flat().map((p) => p[0]!)));
    const bumped = async (name: string, write: () => Promise<unknown>, check: (l: typeof prev.level) => void) => {
      const missesBefore = svc.footprintCache.misses;
      await write();
      const next = await read();
      expect(next.home, `${name}: home.updatedAt`).toBeGreaterThan(prev.home);
      expect(next.etag, `${name}: massing ETag`).not.toBe(prev.etag);
      expect(svc.footprintCache.misses, `${name}: the entry is computed again`).toBeGreaterThan(missesBefore);
      check(next.level);
      prev = next;
    };
    const home = `${api}/homes/${first.homeId}`;
    // A capture write: another room in the home (3 m from the first: a second ring), then a capture layout that places it 0.4 m below the first.
    let second = { spaceId: '', room: { id: '' } };
    await bumped('capture room', async () => {
      second = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(captureBody({ captureKey: kb, homeId: first.homeId, x: 7 })).expect(201)).body;
    }, (l) => { expect(maxX(l)).toBeGreaterThan(10.9); expect(l.outline).toHaveLength(2); });
    await bumped('capture layout', () => t.http().put(`${home}/capture-layout`).set(as(u)).send({
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [{ captureKey: ka, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 }, { captureKey: kb, levelElevation: 0, x: 7, z: 0, rotationY: 0, elevation: -0.4 }],
      connections: [],
    }).expect(200), (l) => expect(l.floorY).toBeCloseTo(-0.4, 9));
    await bumped('home level elevation', () => t.http().patch(`${home}/levels/${first.levelId}`).set(as(u)).send({ elevation: 0.3 }).expect(200), (l) => expect(l.floorY).toBeCloseTo(-0.1, 9));
    await bumped('space elevation', () => t.http().patch(`${home}/spaces/${second.spaceId}`).set(as(u)).send({ elevation: 0.1 }).expect(200), (l) => expect(l.floorY).toBeCloseTo(0.3, 9));
    await bumped('room ceiling height', () => t.http().patch(`${api}/rooms/${first.room.id}`).set(as(u)).send({ ceilingHeight: 3.1 }).expect(200), (l) => expect(l.topY - l.floorY).toBeCloseTo(3.1, 9));
    await bumped('room floor polygon', () => t.http().patch(`${api}/rooms/${first.room.id}`).set(as(u)).send({ floorPolygon: [[0, 0], [6.8, 0], [6.8, 3], [0, 3]] }).expect(200), (l) => expect(l.outline).toHaveLength(1)); // 0.2 m to the second room: one closed ring
    // A unit PATCH changes the tag through the unit row alone: the home is not touched and nothing is recomputed.
    const missesBefore = svc.footprintCache.misses;
    const unitRow = await t.prisma.buildingUnit.findUniqueOrThrow({ where: { homeId: first.homeId } });
    await t.http().patch(`${api}/buildings/${b.building.id}/units/${first.homeId}`).set(as(u)).send({ baseUpdatedAt: unitRow.updatedAt.toISOString(), kind: 'SHOP' }).expect(200);
    const afterKind = await read();
    expect(afterKind.etag).not.toBe(prev.etag);
    expect(afterKind.home).toBe(prev.home);
    expect(svc.footprintCache.misses).toBe(missesBefore);
    // A mapping change moves the level of the unit in the body.
    const unitRow2 = await t.prisma.buildingUnit.findUniqueOrThrow({ where: { homeId: first.homeId } });
    await t.http().patch(`${api}/buildings/${b.building.id}/units/${first.homeId}`).set(as(u)).send({ baseUpdatedAt: unitRow2.updatedAt.toISOString(), mappings: [{ homeLevelId: first.levelId, buildingLevelId: kat1 }] }).expect(200);
    const afterMap = await read();
    expect(afterMap.etag).not.toBe(afterKind.etag);
    expect(afterMap.level.levelId).toBe(kat1);
  });

  it('batch placements (R3-3): atomic and optimistic per unit, under the building lock only; a stale item writes nothing and names the unit', async () => {
    const u = await premium();
    const other = await premium();
    const b = await building(u);
    const b2 = await building(u, { name: 'Diğer' });
    const [a, c, d] = [await rect(u, 'A'), await rect(u, 'C'), await rect(u, 'D')];
    const foreign = await rect(other, 'Yabancı');
    const mk = async (r: { homeId: string }, unitNo: string, into = b) =>
      (await addUnit(u, into.building.id, { homeId: r.homeId, unitNo, placement: { bx: 0, bz: 0, bRotationY: 0 } }).expect(201)).body as { homeId: string; updatedAt: string };
    const [ua, uc] = [await mk(a, '1'), await mk(c, '2')];
    const ud = await mk(d, '9', b2);
    const url = `${api}/buildings/${b.building.id}/placements`;
    const send = (token: User, units: unknown[], target = url) => t.http().patch(target).set(as(token)).send({ units });
    const place = (x: { homeId: string; updatedAt: string }, over: Record<string, unknown> = {}) => ({ homeId: x.homeId, baseUpdatedAt: x.updatedAt, placement: { bx: 5, bz: 6, bRotationY: 0.25 }, ...over });
    const homeStamp = async (id: string) => (await t.prisma.home.findUniqueOrThrow({ where: { id } })).updatedAt.getTime();
    const stampsBefore = [await homeStamp(a.homeId), await homeStamp(c.homeId)];

    // Both units in one write: a placement, and a clear; new updatedAt values come back; no home is touched (no home lock, no 409 storm).
    const ok = (await send(u, [place(ua), place(uc, { placement: null })]).expect(200)).body as { units: { homeId: string; placement: unknown; updatedAt: string }[] };
    expect(ok.units.map((x) => x.homeId)).toEqual([a.homeId, c.homeId]);
    expect(ok.units[0]).toMatchObject({ placement: { bx: 5, bz: 6, bRotationY: 0.25 } });
    expect(ok.units[1]).toMatchObject({ placement: null });
    expect(ok.units.every((x, i) => x.updatedAt !== [ua, uc][i]!.updatedAt)).toBe(true);
    expect([await homeStamp(a.homeId), await homeStamp(c.homeId)]).toEqual(stampsBefore);

    // A stale item: the whole batch is refused, nothing is written, the response names the unit.
    const stale = await send(u, [place(ok.units[0]!, { placement: { bx: 9, bz: 9, bRotationY: 0 } }), place(uc /* the old updatedAt */)]).expect(409);
    expect(stale.body).toMatchObject({ code: 'UNIT_CHANGED', details: { homeId: c.homeId, homeIds: [c.homeId] } });
    const after = (await detail(u, b.building.id)).units as { homeId: string; placement: unknown }[];
    expect(after.find((x) => x.homeId === a.homeId)!.placement).toEqual({ bx: 5, bz: 6, bRotationY: 0.25 });
    expect(after.find((x) => x.homeId === c.homeId)!.placement).toBeNull();

    // `by` travels with the placement; absent, it is left alone.
    const byOnly = (await send(u, [place(ok.units[0]!, { by: 3 })]).expect(200)).body.units[0];
    expect(byOnly).toMatchObject({ by: 3, placement: { bx: 5, bz: 6, bRotationY: 0.25 } });
    expect((await send(u, [place(byOnly)]).expect(200)).body.units[0]).toMatchObject({ by: 3 });

    // 404: another user, a home of another building, a home that is no unit; 400: duplicates, a half triple, no placement key, an empty list, 51 items.
    await send(other, [place(ua)]).expect(404);
    expect((await send(u, [place(ud)]).expect(404)).body).toMatchObject({ code: 'NOT_FOUND', details: { homeIds: [ud.homeId] } });
    await send(u, [place({ homeId: foreign.homeId, updatedAt: ua.updatedAt })]).expect(404);
    await send(u, [place(ua), place(ua)]).expect(400);
    await send(u, [place(ua, { placement: { bx: 1, bz: 2 } })]).expect(400);
    await send(u, [{ homeId: a.homeId, baseUpdatedAt: byOnly.updatedAt }]).expect(400);
    await send(u, []).expect(400);
    await send(u, Array.from({ length: 51 }, () => place(ua))).expect(400);
    await send(u, [place(ua)], `${api}/buildings/${randomUUID()}/placements`).expect(404);
    // The database refuses a half-set placement as well (the all-or-null CHECK), whatever a batch says.
    await expect(t.prisma.$executeRaw`UPDATE building_units SET bz = NULL WHERE home_id = ${a.homeId}`).rejects.toThrow();
  });

  it('batch placements (R3-3, real Postgres): two racing batches on the same bases: exactly one wins; a batch racing a room move and a unit PATCH: no 500, no deadlock', async () => {
    const u = await premium();
    const b = await building(u);
    const [a, c, m] = [await rect(u, 'A'), await rect(u, 'C'), await rect(u, 'M')];
    const mk = async (r: { homeId: string }, unitNo: string) => (await addUnit(u, b.building.id, { homeId: r.homeId, unitNo, placement: { bx: 0, bz: 0, bRotationY: 0 } }).expect(201)).body as { homeId: string; updatedAt: string };
    const [ua, uc] = [await mk(a, '1'), await mk(c, '2')];
    const send = (units: unknown[]) => t.http().patch(`${api}/buildings/${b.building.id}/placements`).set(as(u)).send({ units });
    const place = (x: { homeId: string; updatedAt: string }, bx: number) => ({ homeId: x.homeId, baseUpdatedAt: x.updatedAt, placement: { bx, bz: 0, bRotationY: 0 } });
    const race = await Promise.all([send([place(ua, 1), place(uc, 1)]), send([place(ua, 2), place(uc, 2)])]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const placed = ((await detail(u, b.building.id)).units as { placement: { bx: number } }[]).map((x) => x.placement.bx);
    expect(new Set(placed).size).toBe(1); // both units carry the winner's value: nothing is half-written
    const fresh = ((await detail(u, b.building.id)).units as { homeId: string; updatedAt: string }[]);
    const home = await homeOf(u, a.homeId);
    const mixed = await Promise.all([
      send(fresh.map((x) => place(x, 7))),
      t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(u)).send({ roomId: m.id, levelId: home.levels[0]!.id }),
      t.http().patch(`${api}/buildings/${b.building.id}/units/${a.homeId}`).set(as(u)).send({ baseUpdatedAt: fresh.find((x) => x.homeId === a.homeId)!.updatedAt, unitNo: '5' }),
    ]);
    for (const r of mixed) expect([200, 409, 422], JSON.stringify(r.body)).toContain(r.status);
    expect(mixed.filter((r) => r.status >= 500)).toHaveLength(0);
  });

  it('schedule (R3-4): a unit’s net area is its home’s own area-table total (overlap once, stair void off the upper room, open area apart); a room edit refreshes it; no document in the response', async () => {
    const u = await premium();
    const b = await building(u);
    const [a, up, c, f] = [await rect(u, 'A', 24, 8), await rect(u, 'B', 24, 8), await rect(u, 'C', 6, 4), await rect(u, 'Balkon', 5, 2)];
    const move = async (roomId: string, levelId: string) =>
      t.http().post(`${api}/homes/${a.homeId}/spaces/move`).set(as(u)).send({ roomId, levelId }).expect(200);
    const ground = (await homeOf(u, a.homeId)).levels[0]!.id;
    for (const r of [up, c, f]) await move(r.id, ground);
    const upper = (await t.http().post(`${api}/homes/${a.homeId}/levels`).set(as(u)).send({ name: '1. kat', elevation: 2.8 }).expect(201)).body.levels.find((l: { elevation: number }) => l.elevation === 2.8) as { id: string };
    const home = () => t.http().get(`${api}/homes/${a.homeId}`).set(as(u)).expect(200).then((r) => r.body as HomePlanInput & { spaces: { id: string }[] });
    const spaceOf = async (roomId: string) => (await t.prisma.homeSpace.findUniqueOrThrow({ where: { roomId } })).id;
    const patchSpace = (roomId: string, body: Record<string, unknown>) => spaceOf(roomId).then((id) => t.http().patch(`${api}/homes/${a.homeId}/spaces/${id}`).set(as(u)).send(body).expect(200));
    await patchSpace(a.id, { kind: 'STAIR_HALL' });
    await patchSpace(up.id, { levelId: upper.id, x: 0, z: 0 });
    await patchSpace(c.id, { x: 20, z: 2 }); // sticks out of A: an overlap
    await patchSpace(f.id, { kind: 'OUTDOOR', x: 0, z: 10 });
    const stair = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    await t.http().post(`${api}/homes/${a.homeId}/connections`).set(as(u)).send({ kind: 'STAIR', spaceAId: await spaceOf(a.id), spaceBId: await spaceOf(up.id), params: stair }).expect(201);
    const hl0 = ground;
    await addUnit(u, b.building.id, { homeId: a.homeId, unitNo: '1', mappings: [{ homeLevelId: hl0, buildingLevelId: levelId(b, 'Zemin') }, { homeLevelId: upper.id, buildingLevelId: levelId(b, '1. Kat') }] }).expect(201);

    const table = async () => {
      const h = await home();
      return homeAreaTable({ levels: h.levels, spaces: h.spaces, connections: h.connections } as HomePlanInput);
    };
    const full = await table();
    // The fixture must really exercise the rules, or the parity proves nothing.
    expect(full.rows.find((r) => r.name === 'B')!.stairVoid).toBeGreaterThan(0);
    expect(full.rows.find((r) => r.name === 'A')!.stairVoid).toBe(0);
    expect(full.rows.find((r) => r.name === 'C')!.overlapArea).toBeGreaterThan(0);
    const openTotal = full.groups.find((g) => g.key === 'OUTDOOR')!.subtotal;
    expect(openTotal).toBe(10);

    const d = await detail(u, b.building.id);
    const row = d.schedule.rows[0] as { netArea: number; openArea: number; roomSummary: unknown };
    expect(d.schedule.areaBasis).toBe('HOME_AREA_TABLE');
    expect(row.netArea).toBe(full.total);
    expect(row.openArea).toBe(openTotal);
    const naive = full.rows.filter((r) => r.group !== 'OUTDOOR' && r.placed).reduce((s, r) => s + r.netArea, 0);
    expect(row.netArea).toBeLessThan(naive); // the stair void and the overlap are really off
    expect(d.schedule.totals).toMatchObject({ netArea: full.total, openArea: openTotal });
    const levelSum = (d.schedule.totals.perLevel as { netArea: number }[]).reduce((s, l) => s + l.netArea, 0) + d.schedule.totals.unmapped.netArea;
    expect(Math.round(levelSum * 100) / 100).toBe(full.total);
    expect(row.roomSummary).toBeNull(); // rect rooms carry no room type: neither a room nor a salon to count
    expect(JSON.stringify(d)).not.toContain('"document"');
    const csv = await t.http().get(`${api}/buildings/${b.building.id}/schedule.csv`).set(as(u)).expect(200);
    expect(csv.text).toContain(String(full.total.toFixed(2)).replace('.', ','));
    expect(csv.text).toContain(d.schedule.areaBasisNote.split('.')[0]);

    // A room edit (the home's updatedAt moves): the cached entry is not served again.
    await t.http().patch(`${api}/rooms/${c.id}`).set(as(u)).send({ floorPolygon: [[0, 0], [6, 0], [6, 2], [0, 2]] }).expect(200);
    const full2 = await table();
    expect(full2.total).not.toBe(full.total);
    expect((await detail(u, b.building.id)).schedule.rows[0].netArea).toBe(full2.total);
  });

  it('writers of a home’s area inputs bump home.updatedAt (the key of the area and footprint caches): a stair, a placement, a level, a space and a room write', async () => {
    const u = await premium();
    const a = await rect(u, 'A', 24, 8);
    const c = await rect(u, 'C', 4, 3);
    const stamp = async () => (await t.prisma.home.findUniqueOrThrow({ where: { id: a.homeId } })).updatedAt.getTime();
    const home = `${api}/homes/${a.homeId}`;
    await t.http().post(`${home}/spaces/move`).set(as(u)).send({ roomId: c.id, levelId: (await homeOf(u, a.homeId)).levels[0]!.id }).expect(200);
    const sp = async (roomId: string) => (await t.prisma.homeSpace.findUniqueOrThrow({ where: { roomId } })).id;
    const level = (await homeOf(u, a.homeId)).levels[0]!.id;
    const writes: [string, () => Promise<unknown>][] = [
      ['space pose', async () => t.http().patch(`${home}/spaces/${await sp(c.id)}`).set(as(u)).send({ x: 3 }).expect(200)],
      ['space placements batch', async () => t.http().put(`${home}/placements`).set(as(u)).send({ baseUpdatedAt: (await t.prisma.home.findUniqueOrThrow({ where: { id: a.homeId } })).updatedAt.toISOString(), spaces: [{ id: await sp(c.id), x: 6, z: 1, rotationY: 0 }] }).expect(200)],
      ['level elevation', async () => t.http().patch(`${home}/levels/${level}`).set(as(u)).send({ elevation: 0.2 }).expect(200)],
      ['room floor polygon', async () => t.http().patch(`${api}/rooms/${c.id}`).set(as(u)).send({ floorPolygon: [[0, 0], [5, 0], [5, 3], [0, 3]] }).expect(200)],
      ['room ceiling height', async () => t.http().patch(`${api}/rooms/${c.id}`).set(as(u)).send({ ceilingHeight: 3 }).expect(200)],
      ['connection', async () => t.http().post(`${home}/connections`).set(as(u)).send({ kind: 'LIFT', spaceAId: await sp(a.id), spaceBId: await sp(c.id) }).expect(201)],
    ];
    for (const [name, write] of writes) {
      const before = await stamp();
      await write();
      expect(await stamp(), name).toBeGreaterThan(before);
    }
  });

  it('cold and warm cost of GET /buildings/:id for 20 units x 10 rooms with realistic documents (gate: cold <= 2 s); what the queries read', async () => {
    const u = await premium();
    const b = await building(u);
    const zemin = levelId(b, 'Zemin');
    const svc = t.app.get(BuildingsService);
    // 20 x 10 is the measured case; PERF_UNITS / PERF_ROOMS / PERF_OBJECTS scale it (e.g. 50 x 30 for the schedule gate).
    const UNITS = Number(process.env.PERF_UNITS ?? 20);
    const ROOMS = Number(process.env.PERF_ROOMS ?? 10);
    const OBJECTS = Number(process.env.PERF_OBJECTS ?? 400);
    // A room document of a real size: interior structures plus a few hundred captured objects (the bulk of a scanned room), TOASTed by Postgres.
    const rnd = (() => { let s = 12345; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; })();
    const objects = (n: number) => Array.from({ length: n }, (_, i) => ({
      id: randomUUID(), category: i % 3 === 0 ? 'chair' : 'table', rawCategory: 'Chair', visible: true, confidence: rnd(),
      width: rnd() * 2, depth: rnd() * 2, height: rnd() * 2, position: [rnd() * 4, rnd() * 2, rnd() * 3], rotationY: rnd() * 3,
      transform: Array.from({ length: 16 }, () => rnd()), dimensions: [rnd(), rnd(), rnd()],
    }));
    const wall = (i: number) => ({ id: randomUUID(), kind: 'WALL', x: 1 + i * 0.1, z: 1.5, length: 2, thickness: 0.1, height: 2.4, rotationY: 0 });
    const colRoom = { id: randomUUID(), kind: 'COLUMN', shape: 'RECT', x: 2, z: 2, width: 0.4, depth: 0.4, rotationY: 0 };
    const polygon = [[0, 0], [4, 0], [4, 3], [0, 3]];
    const homes = await Promise.all(Array.from({ length: UNITS }, () => t.prisma.home.create({ data: { userId: u.id, name: 'Perf' } })));
    const levelRows = await Promise.all(homes.map((h) => t.prisma.homeLevel.create({ data: { homeId: h.id, name: 'Zemin', sortOrder: 0, elevation: 0 } })));
    const roomRows: Prisma.RoomCreateManyInput[] = [];
    const spaceRows: Prisma.HomeSpaceCreateManyInput[] = [];
    homes.forEach((h, hi) => {
      for (let r = 0; r < ROOMS; r++) {
        const id = randomUUID();
        roomRows.push({
          id, userId: u.id, name: `Oda ${hi}-${r}`, source: 'CONFIGURATOR_RECT', floorPolygon: polygon as Prisma.InputJsonValue, ceilingHeight: 2.6,
          document: { version: 1, floorPolygon: polygon, ceilingHeight: 2.6, openings: [], structures: [wall(0), wall(1), colRoom], capturedObjects: objects(OBJECTS) } as Prisma.InputJsonValue,
        });
        spaceRows.push({ homeId: h.id, levelId: levelRows[hi]!.id, roomId: id, kind: 'ROOM', roomType: r === 0 ? 'LIVING' : r < 4 ? 'BEDROOM' : null, x: (r % 5) * 4.4, z: Math.floor(r / 5) * 3.4, rotationY: 0, placed: true });
      }
    });
    await t.prisma.room.createMany({ data: roomRows });
    await t.prisma.homeSpace.createMany({ data: spaceRows });
    await t.prisma.buildingUnit.createMany({ data: homes.map((h, i) => ({ homeId: h.id, buildingId: b.building.id, unitNo: String(i + 1), bx: (i % 5) * 30, bz: Math.floor(i / 5) * 20, bRotationY: 0 })) });
    await t.prisma.buildingUnitLevel.createMany({ data: homes.map((h, i) => ({ homeId: h.id, homeLevelId: levelRows[i]!.id, buildingLevelId: zemin })) });
    const size = await t.prisma.$queryRaw<{ avg_stored: number; avg_text: number }[]>`SELECT avg(pg_column_size(document))::float AS avg_stored, avg(octet_length(document::text))::float AS avg_text FROM rooms WHERE user_id = ${u.id}`;

    // Vitest swallows console output of this suite; the numbers are evidence, so they go straight to stdout.
    const out = (line: string) => process.stdout.write(`${line}\n`);
    const timed = async (label: string, fn: () => Promise<unknown>) => { const t0 = performance.now(); await fn(); const ms = performance.now() - t0; out(`[perf] ${label}: ${ms.toFixed(0)} ms`); return ms; };
    const get = () => t.http().get(`${api}/buildings/${b.building.id}`).set(as(u)).expect(200).then((r) => r);
    svc.footprintCache.clear();
    svc.areaCache.clear();
    let body: { schedule: { rows: unknown[] } } = { schedule: { rows: [] } };
    const cold = await timed('GET /buildings/:id cold (caches empty)', async () => { body = (await get()).body; });
    const warm = await timed('GET /buildings/:id warm', get);
    svc.areaCache.clear();
    const coldAreas = await timed('GET /buildings/:id, footprints warm, areas cold', get);
    svc.footprintCache.clear();
    const coldMassing = await timed('GET /massing cold (outlines only)', () => massingOf(u, b.building.id).expect(200));
    const warmMassing = await timed('GET /massing warm', () => massingOf(u, b.building.id).expect(200));
    const sizeMassing = (await massingOf(u, b.building.id).expect(200)).text.length;
    const sizeDetail = JSON.stringify(body).length;
    out(`[perf] documents: avg stored ${Math.round(size[0]!.avg_stored / 1024)} kB (pg_column_size), avg text ${Math.round(size[0]!.avg_text / 1024)} kB; massing body ${sizeMassing} B, detail body ${sizeDetail} B`);
    expect(body.schedule.rows).toHaveLength(UNITS);
    expect(cold).toBeLessThanOrEqual(2000 * Number(process.env.PERF_BUDGET_SCALE ?? 1));
    expect(warm).toBeLessThan(cold);

    // What the queries read: EXPLAIN (ANALYZE, BUFFERS) of the area query (one detoast of `structures` per room), of the same query without the document, and of the old schedule query (three).
    const ids = homes.map((h) => h.id);
    const plan = async (label: string, sql: Prisma.Sql) => {
      const rows = await t.prisma.$queryRaw<{ 'QUERY PLAN': string }[]>(Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${sql}`);
      out(`[explain] ${label}\n${rows.map((r) => r['QUERY PLAN']).join('\n')}`);
    };
    await plan('columns only (no document)', Prisma.sql`SELECT s.id, r.floor_polygon, r.ceiling_height FROM home_spaces s JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL WHERE s.home_id = ANY(${ids}::text[])`);
    const { areaSpacesSql } = await import('../src/buildings/buildings.areas');
    await plan('areaSpacesSql (one document -> structures per room)', areaSpacesSql(ids));
    await plan('old schedule query (three document -> structures per room)', Prisma.sql`SELECT s.id, r.floor_polygon, CASE WHEN jsonb_typeof(r.document -> 'structures') = 'array' AND jsonb_array_length(r.document -> 'structures') > 0 THEN r.document -> 'structures' END AS structures FROM home_spaces s JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL WHERE s.home_id = ANY(${ids}::text[])`);
    out(`[perf-summary] ${JSON.stringify({ cold, warm, coldAreas, coldMassing, warmMassing })}`);
  }, 600_000);
});
