import { afterAll, beforeAll, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// CV3-01a §3.3: stable wall ids through the HTTP surface (DTO validation, update rules, ensure endpoint).
let app: TestApp;
let token: string;
const ids = (body: { document: { walls?: { id: string }[] } }) => body.document.walls?.map((wall) => wall.id);
beforeAll(async () => {
  app = await createTestApp();
  token = (await registerUser(app)).accessToken;
  await app.http().post('/api/v1/users/me/plan').set(bearer(token)).send({ planCode: 'user_premium_monthly' }).expect(201);
});
afterAll(async () => {
  await app.close();
});
const createRect = async (name: string) =>
  (await app.http().post('/api/v1/rooms/rect').set(bearer(token)).send({ name, width: 4, depth: 3, ceilingHeight: 2.7 }).expect(201)).body;

it('a new room gets one id per wall; sent ids are kept, foreign ones replaced', async () => {
  const room = await createRect('Wall ids');
  const walls = ids(room)!;
  expect(walls).toHaveLength(4);
  expect(new Set(walls).size).toBe(4);
  const path = `/api/v1/rooms/${room.id}`;
  expect(ids((await app.http().get(path).set(bearer(token)).expect(200)).body)).toEqual(walls);
  const wider = [[0, 0], [5, 0], [5, 3], [0, 3]];
  const kept = await app.http().patch(path).set(bearer(token)).send({ floorPolygon: wider, wallIds: walls }).expect(200);
  expect(ids(kept.body)).toEqual(walls);
  const foreign = await app.http().patch(path).set(bearer(token))
    .send({ floorPolygon: wider, wallIds: [walls[0], 'not-a-wall-here', walls[0], walls[3]] }).expect(200);
  const next = ids(foreign.body)!;
  expect([next[0], next[3]]).toEqual([walls[0], walls[3]]);
  expect(next[1]).not.toBe('not-a-wall-here');
  expect(next[2]).not.toBe(walls[0]);
  // Older clients send no ids: a resize in place keeps them.
  const resized = await app.http().patch(path).set(bearer(token)).send({ floorPolygon: [[0, 0], [4.5, 0], [4.5, 3], [0, 3]] }).expect(200);
  expect(ids(resized.body)).toEqual(next);
});

it('rejects malformed wall ids, ids without a polygon and clockwise polygons without writing', async () => {
  const room = await createRect('Wall id guards');
  const path = `/api/v1/rooms/${room.id}`;
  const polygon = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const before = await app.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
  const walls = ids(room)!;
  const cases: [unknown, string][] = [
    [{ floorPolygon: polygon, wallIds: walls.slice(0, 3) }, 'WALL_IDS_INVALID'],
    [{ wallIds: walls }, 'WALL_IDS_INVALID'],
    [{ ceilingHeight: 2.8, wallIds: walls }, 'WALL_IDS_INVALID'],
    [{ floorPolygon: polygon, wallIds: ['a b', ...walls.slice(1)] }, 'VALIDATION_FAILED'],
    [{ floorPolygon: polygon, wallIds: ['x'.repeat(65), ...walls.slice(1)] }, 'VALIDATION_FAILED'],
    [{ floorPolygon: polygon, wallIds: Array.from({ length: 41 }, (_, i) => `w${i}`) }, 'VALIDATION_FAILED'],
    [{ floorPolygon: polygon, wallIds: 'S' }, 'VALIDATION_FAILED'],
    [{ floorPolygon: polygon, wallIds: null }, 'VALIDATION_FAILED'],
    [{ structures: [{ kind: 'COLUMN', x: 1, z: 1, width: 0.3, depth: 0.3 }] }, 'STRUCTURE_INVALID'],
    [{ structures: [{ id: 7, kind: 'COLUMN', x: 1, z: 1, width: 0.3, depth: 0.3 }] }, 'STRUCTURE_INVALID'],
    [{ floorPolygon: [...polygon].reverse() }, 'POLYGON_WINDING'],
    [{ floorPolygon: [...polygon].reverse(), wallIds: walls }, 'POLYGON_WINDING'],
  ];
  for (const [body, code] of cases) {
    const res = await app.http().patch(path).set(bearer(token)).send(body as object).expect(400);
    expect(res.body.code, JSON.stringify(body)).toBe(code);
  }
  expect(await app.prisma.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(before);
  // Capture never takes ids.
  const capture = await app.http().post('/api/v1/rooms/capture').set(bearer(token))
    .send({ name: 'c', ceilingHeight: 2.7, floorPolygon: polygon, openings: [], capturedObjects: [], consent: true, consentVersion: 3, wallIds: walls });
  expect(capture.status).toBe(400);
});

it('ensure is idempotent, owner-only and safe under two concurrent calls', async () => {
  const room = await createRect('Legacy room');
  const stored = await app.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
  const { walls: _walls, ...legacy } = stored.document as Record<string, unknown>;
  await app.prisma.room.update({ where: { id: room.id }, data: { document: legacy as object } });
  const path = `/api/v1/rooms/${room.id}/wall-ids`;
  const stranger = (await registerUser(app)).accessToken;
  expect((await app.http().post(path).set(bearer(stranger)).expect(404)).body.code).toBe('NOT_FOUND');
  const [a, b] = await Promise.all([app.http().post(path).set(bearer(token)), app.http().post(path).set(bearer(token))]);
  expect([a.status, b.status]).toEqual([200, 200]);
  expect(ids(a.body)).toHaveLength(4);
  expect(ids(b.body)).toEqual(ids(a.body));
  const minted = await app.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
  expect(minted.updatedAt.getTime()).toBeGreaterThan(stored.updatedAt.getTime());
  expect(minted.floorPolygon).toEqual(stored.floorPolygon);
  const again = await app.http().post(path).set(bearer(token)).expect(200);
  expect(ids(again.body)).toEqual(ids(a.body));
  expect((await app.prisma.room.findUniqueOrThrow({ where: { id: room.id } })).updatedAt).toEqual(minted.updatedAt);
});

it('create keeps structure ids in the wall-id charset and rejects others (review S4)', async () => {
  const column = { kind: 'COLUMN', x: 1, z: 1, width: 0.3, depth: 0.3 };
  const bad = await app.http().post('/api/v1/rooms/rect').set(bearer(token))
    .send({ name: 'Bad structure id', width: 4, depth: 3, ceilingHeight: 2.7, structures: [{ ...column, id: 'a b' }] }).expect(400);
  expect(bad.body.code).toBe('STRUCTURE_INVALID');
  expect(bad.body.details[0]).toMatchObject({ code: 'STRUCTURE_SCHEMA', path: '0.id' });
  const ok = await app.http().post('/api/v1/rooms/rect').set(bearer(token))
    .send({ name: 'Good structure id', width: 4, depth: 3, ceilingHeight: 2.7, structures: [{ ...column, id: 's-0' }] }).expect(201);
  expect(ok.body.document.structures[0].id).toBe('s-0');
});
