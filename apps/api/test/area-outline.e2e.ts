import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { bearer, createTestApp, registerUser, type TestApp, assignPlan } from './helpers/app';

/** P3-2m: POST /homes/:id/spaces/outline, an ARKit corner-tap outline (garden, terrace) as an OUTDOOR space. */
describe('area outline (P3-2m)', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';
  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(): Promise<User> {
    const u = await registerUser(t);
    await assignPlan(t, u.accessToken, 'user_plus_monthly');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  /** A 4 x 3 living room at the home origin, saved by the multi-room capture route. */
  async function house(u: User) {
    const res = await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, homeName: 'Evim',
    }).expect(201);
    return res.body as { homeId: string; levelId: string; spaceId: string };
  }
  const rect = (x: number, z: number, w: number, d: number): Vec2[] => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
  const outline = (u: User, homeId: string, levelId: string, extra: Record<string, unknown> = {}) =>
    t.http().post(`${api}/homes/${homeId}/spaces/outline`).set(as(u)).send({
      name: 'Bahçe', kind: 'OUTDOOR', roomType: 'GARDEN', source: 'ARKIT', levelId, floorPolygon: rect(6, 0, 10, 8), ...extra,
    });
  const roomsUsed = async (u: User) => (await t.http().get(`${api}/users/me`).set(as(u)).expect(200)).body.entitlements.rooms.used as number;
  const homeOf = async (u: User, id: string) => (await t.http().get(`${api}/homes/${id}`).set(as(u)).expect(200)).body;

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

  it('creates a garden and a terrace: OUTDOOR spaces, Room.source ARKIT (stored and on the home read), each a room of the quota (S6 §4.5)', async () => {
    const u = await user();
    const h = await house(u);
    const before = await roomsUsed(u);
    const g = (await outline(u, h.homeId, h.levelId).expect(201)).body;
    expect(g).toMatchObject({ homeId: h.homeId, levelId: h.levelId, room: { source: 'ARKIT', name: 'Bahçe' } });
    const tr = (await outline(u, h.homeId, h.levelId, { name: 'Teras', roomType: 'TERRACE', floorPolygon: rect(0, 4, 3, 2) }).expect(201)).body;
    expect(await roomsUsed(u)).toBe(before + 2);

    const row = await t.prisma.room.findUniqueOrThrow({ where: { id: g.room.id } });
    expect(row.source).toBe('ARKIT');
    expect((row.document as { source: string }).source).toBe('ARKIT');
    const space = await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: g.spaceId } });
    expect(space).toMatchObject({ kind: 'OUTDOOR', roomType: 'GARDEN', placed: true, elevation: 0, captureKey: null, captureManaged: false });

    const detail = await homeOf(u, h.homeId);
    const garden = detail.spaces.find((s: { id: string }) => s.id === g.spaceId);
    const terrace = detail.spaces.find((s: { id: string }) => s.id === tr.spaceId);
    expect(garden).toMatchObject({ kind: 'OUTDOOR', roomType: 'GARDEN', placed: true, room: { source: 'ARKIT', invalid: false } });
    expect(terrace).toMatchObject({ kind: 'OUTDOOR', roomType: 'TERRACE', room: { source: 'ARKIT' } });
    // the polygon lands where it was tapped (home frame): corners (6,0)..(16,8)
    const corners = (garden.room.floorPolygon as Vec2[]).map((p) => { const c = spaceToHome(garden, 0, p); return [c.x, c.z]; });
    for (const want of rect(6, 0, 10, 8)) expect(corners.some((c) => Math.hypot(c[0]! - want[0], c[1]! - want[1]) < 1e-3)).toBe(true);
    // the indoor room reads its own source
    expect(detail.spaces.find((s: { id: string }) => s.id === h.spaceId).room.source).toBe('CAPTURE');
  });

  it('a polygon with a placement is mapped into the home frame', async () => {
    const u = await user();
    const h = await house(u);
    const res = await outline(u, h.homeId, h.levelId, { floorPolygon: rect(0, 0, 4, 3), placement: { x: 10, z: 10, rotationY: 0 } });
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ homeId: h.homeId });
    const g = res.body;
    const s = (await homeOf(u, h.homeId)).spaces.find((x: { id: string }) => x.id === g.spaceId);
    const corners = (s.room.floorPolygon as Vec2[]).map((p) => { const c = spaceToHome(s, 0, p); return [c.x, c.z]; });
    for (const want of rect(10, 10, 4, 3)) expect(corners.some((c) => Math.hypot(c[0]! - want[0], c[1]! - want[1]) < 1e-3)).toBe(true);
  });

  it('a garden that overlaps the house outline is 400 GARDEN_OVERLAPS_HOUSE and writes nothing; touching the wall or a terrace over the house is fine', async () => {
    const u = await user();
    const h = await house(u);
    const spaces = () => t.prisma.homeSpace.count({ where: { homeId: h.homeId } });
    const rooms = () => t.prisma.room.count({ where: { userId: u.id } });
    const [s0, r0] = [await spaces(), await rooms()];
    const refused = await outline(u, h.homeId, h.levelId, { floorPolygon: rect(3, 0, 5, 3) }).expect(400);
    expect(refused.body).toMatchObject({ code: 'GARDEN_OVERLAPS_HOUSE' });
    expect(refused.body.details.overlapArea).toBeCloseTo(3, 2);
    expect([await spaces(), await rooms()]).toEqual([s0, r0]);
    // edge to edge with the inner face: no overlap
    await outline(u, h.homeId, h.levelId, { floorPolygon: rect(4, 0, 6, 3) }).expect(201);
    // the overlap rule is the garden's; a terrace may sit on the outline
    await outline(u, h.homeId, h.levelId, { roomType: 'TERRACE', name: 'Teras', floorPolygon: rect(3, 0, 5, 3) }).expect(201);
  });

  it('owner only: another user\'s or an unknown home is 404 HOME_NOT_FOUND; a foreign or unknown level is 404 LEVEL_NOT_FOUND', async () => {
    const u = await user();
    const other = await user();
    const h = await house(u);
    const foreign = await outline(other, h.homeId, h.levelId).expect(404);
    expect(foreign.body.code).toBe('HOME_NOT_FOUND');
    expect((await outline(u, randomUUID(), h.levelId).expect(404)).body.code).toBe('HOME_NOT_FOUND');
    expect((await outline(u, h.homeId, randomUUID()).expect(404)).body.code).toBe('LEVEL_NOT_FOUND');
    await t.http().post(`${api}/homes/${h.homeId}/spaces/outline`).expect(401);
  });

  it('validation: only OUTDOOR TERRACE|GARDEN ARKIT bodies; a bad polygon is POLYGON_INVALID; a terrace or garden type on an indoor kind is refused on PATCH', async () => {
    const u = await user();
    const h = await house(u);
    await outline(u, h.homeId, h.levelId, { roomType: 'LIVING' }).expect(400);
    await outline(u, h.homeId, h.levelId, { roomType: 'ENTRANCE' }).expect(400);
    await outline(u, h.homeId, h.levelId, { kind: 'ROOM' }).expect(400);
    await outline(u, h.homeId, h.levelId, { source: 'CAPTURE' }).expect(400);
    await outline(u, h.homeId, h.levelId, { floorPolygon: [[0, 0], [1, 1]] }).expect(400);
    expect((await outline(u, h.homeId, h.levelId, { floorPolygon: [[6, 0], [10, 4], [10, 0], [6, 4]] }).expect(400)).body.code).toBe('POLYGON_INVALID');
    const patch = (body: Record<string, unknown>) => t.http().patch(`${api}/homes/${h.homeId}/spaces/${h.spaceId}`).set(as(u)).send(body);
    // TERRACE and GARDEN are never zone labels
    const zone = (roomType: string) => ({ name: 'Z', ceilingHeight: 2.6, floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]], openings: [], zones: [{ id: 'z1', name: 'Alan', roomType, polygon: [[0, 0], [3, 0], [3, 4], [0, 4]], source: 'USER' }] });
    await t.http().post(`${api}/rooms/polygon`).set(as(u)).send(zone('GARDEN')).expect(400);
    await t.http().post(`${api}/rooms/polygon`).set(as(u)).send(zone('TERRACE')).expect(400);
    await patch({ roomType: 'GARDEN' }).expect(400);
    await patch({ roomType: 'TERRACE' }).expect(400);
    await patch({ roomType: 'ENTRANCE' }).expect(200);
  });

  it('a garden lies at the ground: elevation is the ground (lowest level minus floorAboveGround) relative to its level', async () => {
    const u = await user();
    const h = await house(u);
    await t.http().patch(`${api}/homes/${h.homeId}`).set(as(u)).send({ exterior: { v: 1, ground: { floorAboveGround: 0.4 } } }).expect(200);
    const g = (await outline(u, h.homeId, h.levelId).expect(201)).body;
    expect((await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: g.spaceId } })).elevation).toBeCloseTo(-0.4, 6);
  });

  it('the building schedule gives the garden its own subtotal outside the unit net area and open area; a terrace is open area', async () => {
    const u = await user();
    const h = await house(u);
    await outline(u, h.homeId, h.levelId).expect(201); // 80 m2 garden
    await outline(u, h.homeId, h.levelId, { roomType: 'TERRACE', name: 'Teras', floorPolygon: rect(0, 4, 3, 2) }).expect(201); // 6 m2 terrace
    const b = (await t.http().post(`${api}/buildings`).set(as(u)).send({ name: 'Apt', levels: [{ name: 'Zemin', kind: 'GROUND', elevation: 0 }] }).expect(201)).body;
    await t.http().post(`${api}/buildings/${b.building.id}/units`).set(as(u)).send({ homeId: h.homeId, unitNo: '1', mappings: [{ homeLevelId: h.levelId, buildingLevelId: b.levels[0].id }] }).expect(201);
    const d = (await t.http().get(`${api}/buildings/${b.building.id}`).set(as(u)).expect(200)).body;
    expect(d.schedule.rows[0]).toMatchObject({ netArea: 12, openArea: 6, gardenArea: 80 });
    expect(d.schedule.totals).toMatchObject({ netArea: 12, openArea: 6, gardenArea: 80 });
    expect(d.schedule.totals.perLevel[0]).toMatchObject({ netArea: 12, openArea: 6 });
    const csv = await t.http().get(`${api}/buildings/${b.building.id}/schedule.csv`).set(as(u)).expect(200);
    expect(csv.text).toContain('Bahçe (bina toplamına dahil değil)');
  });

  it('review M1: the capture route refuses TERRACE and GARDEN on every kind (they come only from /spaces/outline); ENTRANCE is accepted', async () => {
    const u = await user();
    const body = (kind: string, roomType: string) => ({
      captureKey: randomUUID(), name: 'X', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind, roomType, x: 0, z: 0, rotationY: 0, elevation: 0, homeName: 'Evim',
    });
    for (const [kind, roomType] of [['ROOM', 'GARDEN'], ['STAIR_HALL', 'TERRACE'], ['OUTDOOR', 'GARDEN'], ['OUTDOOR', 'TERRACE'], ['ROOM', 'TERRACE']] as const) {
      const res = await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(body(kind, roomType));
      expect([kind, roomType, res.status]).toEqual([kind, roomType, 400]);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    }
    await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send(body('ROOM', 'ENTRANCE')).expect(201);
  });

  it('review M2: a garden is checked against the ground (lowest) level\'s indoor rooms and stored on that level, whatever levelId says', async () => {
    const u = await user();
    const h = await house(u); // Salon 0..4 x 0..3 on the ground level
    const upper = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name: 'Üst', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, homeId: h.homeId, levelElevation: 3, levelName: 'Kat 1', kind: 'ROOM', roomType: 'BEDROOM', x: 20, z: 0, rotationY: 0, elevation: 0,
    }).expect(201)).body as { levelId: string };
    expect(upper.levelId).not.toBe(h.levelId);
    // asking for the upper level must not hide the ground house: the garden over the Salon is refused
    const refused = await outline(u, h.homeId, upper.levelId, { floorPolygon: rect(3, 0, 5, 3) }).expect(400);
    expect(refused.body.code).toBe('GARDEN_OVERLAPS_HOUSE');
    // a clear garden asked on the upper level lands on the ground level
    const ok = (await outline(u, h.homeId, upper.levelId, { floorPolygon: rect(6, 0, 4, 3) }).expect(201)).body;
    expect(ok.levelId).toBe(h.levelId);
    expect((await t.prisma.homeSpace.findUniqueOrThrow({ where: { id: ok.spaceId } })).levelId).toBe(h.levelId);
    // a terrace keeps the level it was asked for
    const terrace = (await outline(u, h.homeId, upper.levelId, { roomType: 'TERRACE', name: 'Teras', floorPolygon: rect(20, 5, 3, 2) }).expect(201)).body;
    expect(terrace.levelId).toBe(upper.levelId);
  });

  it('review L2: ARKit outlines are not in GET /rooms, cannot be opened as designs (400 ROOM_NOT_DESIGNABLE), and stay in the home detail', async () => {
    const u = await user();
    const h = await house(u);
    const g = (await outline(u, h.homeId, h.levelId).expect(201)).body;
    const list = (await t.http().get(`${api}/rooms`).set(as(u)).expect(200)).body as { id: string }[];
    expect(list.some((r) => r.id === g.room.id)).toBe(false);
    expect(list.some((r) => r.id !== g.room.id)).toBe(true); // the indoor room is still listed
    const design = await t.http().post(`${api}/designs`).set(as(u)).send({ roomId: g.room.id, name: 'Bahçe tasarımı' }).expect(400);
    expect(design.body.code).toBe('ROOM_NOT_DESIGNABLE');
    const set = (await t.http().post(`${api}/homes/${h.homeId}/designs`).set(as(u)).send({ name: 'Set' }).expect(201)).body as { id: string };
    const member = await t.http().put(`${api}/home-designs/${set.id}/members/${g.room.id}`).set(as(u)).send({});
    expect(member.status).toBe(400);
    expect(member.body.code).toBe('ROOM_NOT_DESIGNABLE');
    expect(await t.prisma.design.count({ where: { roomId: g.room.id } })).toBe(0);
    expect((await homeOf(u, h.homeId)).spaces.some((s: { id: string }) => s.id === g.spaceId)).toBe(true);
  });
});
