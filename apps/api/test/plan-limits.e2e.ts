import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, catalogueLimits, createTestApp, registerUser, type TestApp } from './helpers/app';

/**
 * S6-3 (docs/tasks/plans/S6-00-plans-credits.md §4.5): rooms counted per room, placements per room and in total, and the
 * grandfather rule (only growth above a limit is refused). Runs on the catalogue's free plan (global-setup re-syncs it):
 * 3 rooms, 10 placements per room, 30 in total.
 */
describe('S6-3 plan limits', () => {
  let t: TestApp;
  const emails: string[] = [];
  let small: { id: string; width: number; depth: number };
  const api = '/api/v1';
  const free = catalogueLimits('user_free');

  type User = { token: string; id: string };
  async function freeUser(): Promise<User> {
    const u = await registerUser(t);
    emails.push(u.email);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    return { token: u.accessToken, id: row.id };
  }
  const rect = (u: User, name = 'Oda') =>
    t.http().post(`${api}/rooms/rect`).set(bearer(u.token)).send({ name, width: 10, depth: 10, ceilingHeight: 2.6 });
  async function roomWithDesign(u: User): Promise<{ roomId: string; designId: string; scene: Record<string, unknown> }> {
    const room = await rect(u).expect(201);
    const design = await t.http().post(`${api}/designs`).set(bearer(u.token)).send({ roomId: room.body.id, name: 'Tasarım' }).expect(201);
    return { roomId: room.body.id as string, designId: design.body.id as string, scene: design.body.scene as Record<string, unknown> };
  }
  /** `n` small floor items on a 1.4 m grid of a 10 × 10 m room (no overlap, inside the walls); `shift` moves the first one. */
  const items = (n: number, shift = 0) =>
    Array.from({ length: n }, (_, i) => ({
      id: `it-${i}`, productId: small.id, variantId: null, assetVersion: 1,
      position: { x: 1 + (i % 6) * 1.4 + (i === 0 ? shift : 0), y: 0, z: 1 + Math.floor(i / 6) * 1.4 },
      rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
    }));
  const put = (u: User, d: { designId: string; scene: Record<string, unknown> }, n: number, baseVersion: number, shift = 0) =>
    t.http().put(`${api}/designs/${d.designId}`).set(bearer(u.token)).send({ scene: { ...d.scene, items: items(n, shift) }, baseVersion });
  const entitlements = async (u: User) => (await t.http().get(`${api}/users/me`).set(bearer(u.token)).expect(200)).body.entitlements;
  const placementCount = async (id: string) => (await t.prisma.design.findUniqueOrThrow({ where: { id } })).placementCount;

  beforeAll(async () => {
    t = await createTestApp();
    const p = await t.prisma.product.findFirstOrThrow({
      where: { status: 'ACTIVE', anchorType: 'FLOOR', isBundle: false, vendor: { status: 'APPROVED' }, width: { lte: 0.9 }, depth: { lte: 0.9 } },
      orderBy: [{ width: 'asc' }, { id: 'asc' }],
    });
    if (p.width === null || p.depth === null) throw new Error('A FLOOR object always has dimensions.');
    small = { id: p.id, width: p.width, depth: p.depth };
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.close();
    }
  });

  it('runs on the catalogue free plan: 3 rooms, 10 per room, 30 in total', () => {
    expect(free).toMatchObject({ roomQuota: 3, placementQuota: 10, placementTotalQuota: 30 });
  });

  it('rooms: every room counts (rect, template, polygon); the 4th is refused with scope room and nothing is written', async () => {
    const u = await freeUser();
    await rect(u, 'A').expect(201);
    await t.http().post(`${api}/rooms/from-template`).set(bearer(u.token)).send({ templateKey: 'bedroom-small' }).expect(201);
    await t.http().post(`${api}/rooms/polygon`).set(bearer(u.token)).send({ name: 'C', ceilingHeight: 2.6, floorPolygon: [[0, 0], [3, 0], [3, 3], [0, 3]] }).expect(201);
    expect((await entitlements(u)).rooms).toEqual({ used: 3, limit: 3 });
    const refused = await rect(u, 'D').expect(403);
    expect(refused.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'room.create', used: 4, limit: 3, scope: 'room' } });
    const template = await t.http().post(`${api}/rooms/from-template`).set(bearer(u.token)).send({ templateKey: 'bedroom-small' }).expect(403);
    expect(template.body.details).toMatchObject({ scope: 'room' });
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(3);
  });

  it('placements per room: 10 save and write placement_count; the 11th is QUOTA_EXCEEDED scope perRoom; a duplicate adds to the total', async () => {
    const u = await freeUser();
    const d = await roomWithDesign(u);
    const ten = await put(u, d, 10, 1);
    expect(ten.status, JSON.stringify(ten.body).slice(0, 400)).toBe(200);
    expect(await placementCount(d.designId)).toBe(10);
    expect((await entitlements(u)).placementsTotal).toEqual({ used: 10, limit: 30 });
    const eleven = await put(u, d, 11, 2).expect(403);
    expect(eleven.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'design.place', used: 11, limit: 10, scope: 'perRoom' } });
    // A duplicate is a new design of 10 counted placements (counted from its scene, written to its column).
    const copy = await t.http().post(`${api}/designs/${d.designId}/duplicate`).set(bearer(u.token)).expect(201);
    expect(await placementCount(copy.body.id as string)).toBe(10);
    expect((await entitlements(u)).placementsTotal).toEqual({ used: 20, limit: 30 });
    // Removing items lowers the total.
    await put(u, d, 4, 2).expect(200);
    expect((await entitlements(u)).placementsTotal.used).toBe(14);
  });

  it('placements in total: 30 across three rooms save; past it growth is refused (scope total), shrinking and moving still save', async () => {
    const u = await freeUser();
    const designs = [await roomWithDesign(u), await roomWithDesign(u), await roomWithDesign(u)];
    for (const d of designs) expect((await put(u, d, 10, 1)).status).toBe(200);
    expect((await entitlements(u)).placementsTotal).toEqual({ used: 30, limit: 30 });
    // Grandfathered data above the total (e.g. after a downgrade): one more live design of 5 placements, written around the API.
    await t.prisma.design.create({
      data: { userId: u.id, roomId: designs[0]!.roomId, name: 'Eski', scene: emptyScene(designs[0]!.roomId) as unknown as Prisma.InputJsonValue, placementCount: 5 },
    });
    expect((await entitlements(u)).placementsTotal.used).toBe(35);
    const [a] = designs;
    // Not growing: a move and a removal save although the user is above the total.
    await put(u, a!, 10, 2, 0.2).expect(200);
    await put(u, a!, 9, 3).expect(200);
    // Growing back by one is within the room's 10 but over the total: refused with the total after the write.
    const grown = await put(u, a!, 10, 4).expect(403);
    expect(grown.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'design.place', used: 35, limit: 30, scope: 'total' } });
    expect(await placementCount(a!.designId)).toBe(9);
  });

  it('a duplicate that takes the total over the limit is refused with scope total (per room it fits)', async () => {
    const u = await freeUser();
    const d = await roomWithDesign(u);
    await put(u, d, 10, 1).expect(200);
    // Grandfathered placements elsewhere: one more design unit of 15, written around the API (2 of 3 design units used).
    await t.prisma.design.create({
      data: { userId: u.id, roomId: d.roomId, name: 'Eski', scene: emptyScene(d.roomId) as unknown as Prisma.InputJsonValue, placementCount: 15 },
    });
    const copy = await t.http().post(`${api}/designs/${d.designId}/duplicate`).set(bearer(u.token)).expect(403);
    expect(copy.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'design.place', used: 35, limit: 30, scope: 'total' } });
    expect(await t.prisma.design.count({ where: { userId: u.id, deletedAt: null } })).toBe(2);
  });

  it('placement_count follows the room: a floor polygon PATCH and the backfill pass correct an overstated column (version untouched)', async () => {
    const u = await freeUser();
    const d = await roomWithDesign(u);
    await put(u, d, 4, 1).expect(200);
    // As the migration may leave it (item_count approximation): overstated.
    await t.prisma.design.update({ where: { id: d.designId }, data: { placementCount: 99 } });
    const { backfillPlacementCounts } = await import('../src/scripts/placement-count-backfill');
    expect(await backfillPlacementCounts(t.prisma as never, { apply: false, userId: u.id })).toMatchObject({ scanned: 1, stale: 1, written: 0 });
    expect(await placementCount(d.designId)).toBe(99);
    expect(await backfillPlacementCounts(t.prisma as never, { apply: true, userId: u.id })).toMatchObject({ scanned: 1, stale: 1, written: 1 });
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: d.designId } });
    expect([row.placementCount, row.version]).toEqual([4, 2]);
    expect(await backfillPlacementCounts(t.prisma as never, { apply: true, userId: u.id })).toMatchObject({ stale: 0, written: 0 });
    // A floor polygon edit recounts the room's designs in its transaction (column only: the design version stays).
    await t.prisma.design.update({ where: { id: d.designId }, data: { placementCount: 99 } });
    await t.http().patch(`${api}/rooms/${d.roomId}`).set(bearer(u.token)).send({ floorPolygon: [[0, 0], [11, 0], [11, 10], [0, 10]] }).expect(200);
    const after = await t.prisma.design.findUniqueOrThrow({ where: { id: d.designId } });
    expect([after.placementCount, after.version]).toEqual([4, 2]);
  });

  it('grandfather: a design above the per-room limit stays readable and savable while it does not grow', async () => {
    const u = await freeUser();
    const d = await roomWithDesign(u);
    // 15 items in one room of a plan that allows 10 (stored before a downgrade), written around the API.
    await t.prisma.design.update({
      where: { id: d.designId },
      data: { scene: { ...d.scene, items: items(15) } as unknown as Prisma.InputJsonValue, itemCount: 15, placementCount: 15 },
    });
    await t.http().get(`${api}/designs/${d.designId}`).set(bearer(u.token)).expect(200);
    const moved = await put(u, d, 15, 1, 0.3);
    expect(moved.status, JSON.stringify(moved.body).slice(0, 400)).toBe(200);
    await put(u, d, 14, 2).expect(200);
    expect(await placementCount(d.designId)).toBe(14);
    const grown = await put(u, d, 15, 3).expect(403);
    expect(grown.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { used: 15, limit: 10, scope: 'perRoom' } });
    // A copy of it is new growth: refused per room.
    const copy = await t.http().post(`${api}/designs/${d.designId}/duplicate`).set(bearer(u.token)).expect(403);
    expect(copy.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { action: 'design.place', used: 14, limit: 10, scope: 'perRoom' } });
  });
});
