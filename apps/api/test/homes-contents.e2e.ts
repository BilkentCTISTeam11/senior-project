import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOME_BOXES_MAX } from '@keyif/scene-engine';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-3e-3 S2 (docs/tasks/mobile/P3-3e3-furniture-boxes.md §2): GET /homes/:id/contents. Run only with the isolated e2e wrapper. */
describe('GET /homes/:id/contents', () => {
  let t: TestApp;
  const users: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function premium(): Promise<User> {
    const u = await registerUser(t);
    await t.http().post(`${api}/users/me/plan`).set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  const obj = (category: string, x: number, z: number, over: Record<string, unknown> = {}) => ({
    category, rawCategory: category.split('.')[1], anchor: 'FLOOR', width: 1, depth: 0.6, height: 0.8,
    position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false, ...over,
  });
  const SQUARE = [[0, 0], [8, 0], [8, 8], [0, 8]];
  /** A captured room (its own one-room home) with these objects; answers ids in input order. */
  async function capture(u: User, name: string, objects: Record<string, unknown>[]) {
    const res = await t.http().post(`${api}/rooms/capture`).set(as(u))
      .send({ name, consent: true, consentVersion: 3, ceilingHeight: 3, floorPolygon: SQUARE, openings: [], capturedObjects: objects }).expect(201);
    const body = res.body as { id: string; homeId: string; spaceId: string; document: { capturedObjects: { id: string; category: string }[] } };
    return { roomId: body.id, homeId: body.homeId, spaceId: body.spaceId, objectIds: body.document.capturedObjects.map((o) => o.id) };
  }
  const home = async (u: User, id: string) =>
    (await t.http().get(`${api}/homes/${id}`).set(as(u)).expect(200)).body as { updatedAt: string; levels: { id: string }[]; spaces: { id: string; levelId: string }[] };
  async function addLevel(u: User, homeId: string, name: string, elevation: number) {
    const body = (await t.http().post(`${api}/homes/${homeId}/levels`).set(as(u)).send({ name, elevation }).expect(201)).body as { levels: { id: string; name: string }[] };
    return body.levels.find((l) => l.name === name)!.id;
  }
  async function moveInto(u: User, homeId: string, roomId: string, levelId: string, status = 200) {
    return t.http().post(`${api}/homes/${homeId}/spaces/move`).set(as(u)).send({ roomId, levelId, x: 0, z: 0 }).expect(status);
  }
  const url = (homeId: string, levelId: string) => `${api}/homes/${homeId}/contents?levelId=${levelId}`;
  type Body = { levelId: string; truncated: number; skipped: Record<string, number>; rooms: { spaceId: string; objects: { i: string; c: string; k?: string; h: number }[] }[] };
  const get = async (u: User, homeId: string, levelId: string) => t.http().get(url(homeId, levelId)).set(as(u)).expect(200);
  const idsOf = (body: Body, spaceId: string) => body.rooms.find((r) => r.spaceId === spaceId)?.objects.map((o) => o.i) ?? [];
  const newDesign = async (u: User, roomId: string) => {
    const res = await t.http().post(`${api}/designs`).set(as(u)).send({ roomId, name: 'Contents' }).expect(201);
    return res.body as { id: string; version: number; scene: Record<string, unknown> };
  };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('401 without a token', async () => {
    await t.http().get(url(randomUUID(), randomUUID())).expect(401);
  });

  it('a home with objects on two levels: only the asked level’s rooms; ceiling, structure, opening and stair objects never appear; the headers', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [
      obj('seating.sofa', 2, 2),
      obj('tables.dining', 5, 5, { colorHex: '#aabbcc' }),
      obj('lighting.chandelier', 4, 4, { anchor: 'CEILING' }),
      obj('structure.column', 1, 6),
      obj('structure.stairs', 6, 1),
      obj('openings.door', 0.5, 4),
    ]);
    const b = await capture(u, 'Yatak', [obj('beds.bed', 3, 3)]);
    const upper = await addLevel(u, a.homeId, 'Üst kat', 3);
    await moveInto(u, a.homeId, b.roomId, upper);
    const h = await home(u, a.homeId);
    const ground = h.levels.find((l) => l.id !== upper)!.id;
    const spaceB = h.spaces.find((s) => s.levelId === upper)!.id;

    const res = await get(u, a.homeId, ground);
    const body = res.body as Body;
    expect(body.levelId).toBe(ground);
    expect(body.rooms.map((r) => r.spaceId)).toEqual([a.spaceId]);
    expect(idsOf(body, a.spaceId)).toHaveLength(2);
    expect(body.rooms[0]!.objects.map((o) => o.c).sort()).toEqual(['seating.sofa', 'tables.dining']);
    expect(body.rooms[0]!.objects.find((o) => o.c === 'tables.dining')!.k).toBe('#aabbcc');
    expect(body.truncated).toBe(0);
    expect(body.skipped).toMatchObject({ ceiling: 1, role: 3, hidden: 0 });
    expect(JSON.stringify(body)).not.toMatch(/chandelier|column|stairs|door|document|capturedObjects/);
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.headers.etag).toMatch(/^"[0-9a-f]{32}"$/);

    const upperBody = (await get(u, a.homeId, upper)).body as Body;
    expect(upperBody.rooms.map((r) => r.spaceId)).toEqual([spaceB]);
    expect(upperBody.rooms[0]!.objects.map((o) => o.c)).toEqual(['beds.bed']);
  });

  it('If-None-Match answers 304 with no body; the tag moves on a room edit; a foreign user and an unknown or foreign level are 404; a missing level is 400', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [obj('seating.sofa', 2, 2)]);
    const level = (await home(u, a.homeId)).levels[0]!.id;
    const first = await get(u, a.homeId, level);
    const etag = first.headers.etag as string;
    const same = await t.http().get(url(a.homeId, level)).set(as(u)).set('If-None-Match', etag).expect(304);
    expect(same.text).toBe('');
    expect(same.headers.etag).toBe(etag);
    expect(same.headers['cache-control']).toBe('private, no-cache');
    await t.http().get(url(a.homeId, level)).set(as(u)).set('If-None-Match', `W/${etag}`).expect(304);
    await t.http().get(url(a.homeId, level)).set(as(u)).set('If-None-Match', '"stale"').expect(200);

    const other = await premium();
    await t.http().get(url(a.homeId, level)).set(as(other)).expect(404);
    const otherHome = await capture(other, 'Başka', [obj('seating.sofa', 1, 1)]);
    const otherLevel = (await home(other, otherHome.homeId)).levels[0]!.id;
    await t.http().get(url(a.homeId, otherLevel)).set(as(u)).expect(404);
    await t.http().get(url(a.homeId, randomUUID())).set(as(u)).expect(404);
    await t.http().get(url(randomUUID(), level)).set(as(u)).expect(404);
    await t.http().get(`${api}/homes/${a.homeId}/contents`).set(as(u)).expect(400);
    await t.http().get(`${api}/homes/${a.homeId}/contents?levelId=nope`).set(as(u)).expect(400);
  });

  it('a retype of a captured object changes the tag and shows the new category (home.updatedAt is not the key)', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [obj('seating.sofa', 2, 2), obj('tables.dining', 5, 5)]);
    const h0 = await home(u, a.homeId);
    const level = h0.levels[0]!.id;
    const before = await get(u, a.homeId, level);
    await t.http().patch(`${api}/rooms/${a.roomId}/captured-objects/${a.objectIds[0]}`).set(as(u)).send({ category: 'seating.armchair' }).expect(200);
    const h1 = await home(u, a.homeId);
    const after = await get(u, a.homeId, level);
    expect(after.headers.etag).not.toBe(before.headers.etag);
    expect((after.body as Body).rooms[0]!.objects.find((o) => o.i === a.objectIds[0])!.c).toBe('seating.armchair');
    // The reason the ETag is not keyed on home.updatedAt (spec §1): record whether it moved, the contents tag must move either way.
    console.log(`retype: home.updatedAt moved = ${h1.updatedAt !== h0.updatedAt}`);
    await t.http().get(url(a.homeId, level)).set(as(u)).set('If-None-Match', before.headers.etag as string).expect(200);
    await t.http().get(url(a.homeId, level)).set(as(u)).set('If-None-Match', after.headers.etag as string).expect(304);
  });

  it('a room document edit (rooms.updated_at moved by any writer) changes the tag', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [obj('seating.sofa', 2, 2)]);
    const level = (await home(u, a.homeId)).levels[0]!.id;
    const before = await get(u, a.homeId, level);
    await t.http().patch(`${api}/rooms/${a.roomId}`).set(as(u)).send({ name: 'Salon 2' }).expect(200);
    const after = await get(u, a.homeId, level);
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });

  it('design edits: a hidden and a replaced object are absent, a stale replacement shows the scan object; a design SAVE moves the tag while home.updatedAt stays', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [obj('seating.sofa', 1, 1), obj('tables.dining', 3, 3), obj('storage.wardrobe', 5, 5), obj('beds.bed', 6, 6)]);
    const [sofa, table, wardrobe, bed] = a.objectIds as [string, string, string, string];
    const h0 = await home(u, a.homeId);
    const level = h0.levels[0]!.id;
    const plain = await get(u, a.homeId, level);
    expect(idsOf(plain.body as Body, a.spaceId).sort()).toEqual([...a.objectIds].sort());

    const design = await newDesign(u, a.roomId);
    // The design the room opens in the editor: hiding is saved through the real PUT.
    const saved = await t.http().put(`${api}/designs/${design.id}`).set(as(u))
      .send({ baseVersion: design.version, scene: { ...design.scene, capturedEdits: [{ capturedId: sofa, hidden: true }] } }).expect(200);
    const h1 = await home(u, a.homeId);
    expect(h1.updatedAt).toBe(h0.updatedAt);
    const hidden = await get(u, a.homeId, level);
    expect(hidden.headers.etag).not.toBe(plain.headers.etag);
    expect(idsOf(hidden.body as Body, a.spaceId).sort()).toEqual([table, wardrobe, bed].sort());
    expect((hidden.body as Body).skipped.hidden).toBe(1);

    // A live replacement (the item exists) drops the object; a stale one (no such item) keeps it. Seeded directly: no catalogue product needed.
    const scene = saved.body.scene as Record<string, unknown>;
    const item = { id: 'item-live', productId: randomUUID(), assetVersion: 1, variantId: null, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH' };
    await t.prisma.design.update({
      where: { id: design.id },
      data: { scene: { ...scene, items: [item], capturedEdits: [{ capturedId: sofa, hidden: true }, { capturedId: table, replacedByItemId: 'item-live' }, { capturedId: wardrobe, replacedByItemId: 'item-gone' }] } as unknown as Prisma.InputJsonValue },
    });
    const replaced = await get(u, a.homeId, level);
    expect(replaced.headers.etag).not.toBe(hidden.headers.etag);
    expect(idsOf(replaced.body as Body, a.spaceId).sort()).toEqual([wardrobe, bed].sort());

    // The latest live design wins: a newer second design without edits shows everything again; deleting it returns to the first.
    const second = await newDesign(u, a.roomId);
    const withSecond = await get(u, a.homeId, level);
    expect(withSecond.headers.etag).not.toBe(replaced.headers.etag);
    expect(idsOf(withSecond.body as Body, a.spaceId).sort()).toEqual([...a.objectIds].sort());
    await t.http().delete(`${api}/designs/${second.id}`).set(as(u)).expect(204);
    const back = await get(u, a.homeId, level);
    expect(idsOf(back.body as Body, a.spaceId).sort()).toEqual([wardrobe, bed].sort());
    expect(back.headers.etag).toBe(replaced.headers.etag);
  });

  it('the cap: more than 400 boxes on a level keep the 400 largest and count the rest in truncated', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [obj('seating.sofa', 2, 2)]);
    const level = (await home(u, a.homeId)).levels[0]!.id;
    // 450 boxes seeded straight into the document (the room DTO allows only 150): width grows with n, so the largest are the last ones.
    const crowd = Array.from({ length: 450 }, (_, n) => ({
      id: `crowd-${String(n).padStart(4, '0')}`, category: 'storage.shelf', rawCategory: 'shelf', anchor: 'FLOOR',
      width: Math.round((0.2 + n * 0.01) * 100) / 100, depth: 0.4, height: 0.4, position: { x: 1 + (n % 6), y: 0, z: 1 + (Math.floor(n / 6) % 6) },
      rotationY: 0, visible: true, userCorrected: false,
    }));
    const row = await t.prisma.room.findUniqueOrThrow({ where: { id: a.roomId }, select: { document: true } });
    await t.prisma.room.update({ where: { id: a.roomId }, data: { document: { ...(row.document as object), capturedObjects: crowd } as unknown as Prisma.InputJsonValue } });
    const res = await get(u, a.homeId, level);
    const body = res.body as Body;
    expect(body.rooms).toHaveLength(1);
    expect(body.rooms[0]!.objects).toHaveLength(HOME_BOXES_MAX);
    expect(body.truncated).toBe(50);
    expect(body.rooms[0]!.objects.some((o) => o.i < 'crowd-0050')).toBe(false);
    // ~130 B per box with short keys: the level stays far under the 100 kB request-body size the API otherwise assumes.
    console.log(`cap case: ${HOME_BOXES_MAX} boxes = ${Buffer.byteLength(res.text)} bytes`);
    expect(Buffer.byteLength(res.text)).toBeLessThan(HOME_BOXES_MAX * 200);
  });

  it('a room joining the level adds its boxes; deleting it changes the tag and removes them', async () => {
    const u = await premium();
    const a = await capture(u, 'Salon', [obj('seating.sofa', 2, 2)]);
    const b = await capture(u, 'Yedek', [obj('tables.dining', 2, 2)]);
    const level = (await home(u, a.homeId)).levels[0]!.id;
    await moveInto(u, a.homeId, b.roomId, level);
    const both = await get(u, a.homeId, level);
    expect((both.body as Body).rooms).toHaveLength(2);
    await t.http().delete(`${api}/rooms/${b.roomId}`).set(as(u)).expect(204);
    const one = await get(u, a.homeId, level);
    expect(one.headers.etag).not.toBe(both.headers.etag);
    expect((one.body as Body).rooms.map((r) => r.spaceId)).toEqual([a.spaceId]);
  });
});
