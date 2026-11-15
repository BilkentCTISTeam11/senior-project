import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { emptyScene, RoomDocumentSchema, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeMergeService } from './merge.service';
import type { MergeSpaceDto } from './dto/merge.dto';

const HOME = 'home-1';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const USER = 'user-1';
const BASE = '2026-11-15T10:00:00.000Z';
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const doc = (floor: Vec2[], extra: Record<string, unknown> = {}): RoomDocument =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: floor, ceilingHeight: 2.6, ...extra });
const roomRow = (id: string, document: RoomDocument, name: string) => ({
  id, userId: USER, name, source: 'CAPTURE', originClass: 'A', document, captureStatus: null, deletedAt: null, updatedAt: new Date(BASE),
});
const spaceRow = (id: string, roomId: string, room: ReturnType<typeof roomRow>, extra: Record<string, unknown> = {}) => ({
  id, homeId: HOME, levelId: 'lvl', roomId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  scanPose: null, level: { elevation: 0 }, room, ...extra,
});
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?').replace(/\s+/g, ' ').trim();

/** A 6 x 5 room A with a 2 x 2 room B 1 m inside it (B's pose puts it at (1, 1) in the home frame). */
function setup(options: { aDoc?: RoomDocument; bDoc?: RoomDocument; designs?: { roomId: string; scene: unknown }[]; connections?: unknown[]; aKind?: string } = {}) {
  const order: string[] = [];
  const aRoom = roomRow('room-a', options.aDoc ?? doc(rect(6, 5)), 'Corridor');
  const bRoom = roomRow('room-b', options.bDoc ?? doc(rect(2, 2)), 'Stairs');
  const spaces = [spaceRow(A, 'room-a', aRoom, { kind: options.aKind ?? 'ROOM' }), spaceRow(B, 'room-b', bRoom, { x: 1, z: 1 })];
  const rec = <T,>(name: string, value: T) => vi.fn(async (..._args: unknown[]) => { order.push(name); return value; });
  const tx = {
    $queryRaw: vi.fn(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      order.push(`raw:${sql.split(' FROM ')[1]?.split(' ')[0]}`);
      return sql.includes('FROM home_spaces') ? [{ room_id: 'room-a' }, { room_id: 'room-b' }] : [];
    }),
    home: { count: rec('home.count', 1) },
    homeSpace: { findMany: rec('space.findMany', spaces) },
    design: { findMany: rec('design.findMany', options.designs ?? []), updateMany: rec('design.softDelete', { count: 1 }) },
    homeConnection: {
      findMany: rec('connection.findMany', options.connections ?? []),
      deleteMany: rec('connection.deleteMany', { count: 0 }),
      update: rec('connection.update', {}),
    },
    room: { updateMany: rec('room.softDelete', { count: 1 }) },
  };
  const prisma = {
    ...tx,
    homeSpace: { ...tx.homeSpace, findFirst: vi.fn(async () => null) },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const homes = {
    lock: rec('lock', undefined),
    get: rec('get', { id: HOME, updatedAt: 'later' }),
    afterRoomDocument: rec('afterRoomDocument', undefined),
    afterRoomDeleted: rec('afterRoomDeleted', undefined),
  };
  const rooms = {
    prepareMergeDocument: vi.fn((_room: unknown, document: RoomDocument) => { order.push('prepare'); return { document, originShift: [0, 0], changed: true }; }),
    writeMergeInTx: rec('writeMerge', undefined),
    enqueueCapture: rec('enqueue', undefined),
  };
  const service = new HomeMergeService(prisma as never, homes as never, rooms as never);
  return { service, prisma, tx, homes, rooms, order };
}
const dto = (extra: Partial<MergeSpaceDto> = {}): MergeSpaceDto => ({ intoSpaceId: A, baseUpdatedAt: BASE, ...extra });
const failure = async (run: Promise<unknown>) => run.then(() => { throw new Error('expected a rejection'); }, (e: { getResponse?: () => unknown; getStatus?: () => number }) => e);
const codeOf = (e: { getResponse?: () => unknown }) => (e.getResponse!() as { code: string }).code;
const writes = (t: ReturnType<typeof setup>) =>
  [t.rooms.writeMergeInTx, t.tx.design.updateMany, t.tx.room.updateMany, t.tx.homeConnection.deleteMany, t.tx.homeConnection.update, t.homes.afterRoomDocument, t.homes.afterRoomDeleted, t.rooms.enqueueCapture];
const item = { id: 'i1', productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' };

describe('HomeMergeService request checks', () => {
  it('a merge into the same space is a 400 before anything is read', async () => {
    const t = setup();
    const e = await failure(t.service.merge(USER, HOME, A, dto()));
    expect(e).toBeInstanceOf(BadRequestException);
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    expect(t.tx.home.count).not.toHaveBeenCalled();
  });

  it('baseUpdatedAt is required unless dryRun', async () => {
    const t = setup();
    const e = await failure(t.service.merge(USER, HOME, B, { intoSpaceId: A }));
    expect(e).toBeInstanceOf(BadRequestException);
    expect(codeOf(e as never)).toBe('VALIDATION_FAILED');
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a space that is not a live space of the home is a 404 naming it', async () => {
    const t = setup();
    t.tx.homeSpace.findMany.mockResolvedValueOnce([] as never);
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect(e).toBeInstanceOf(NotFoundException);
    expect((e as NotFoundException).getResponse()).toMatchObject({ code: 'NOT_FOUND', details: { spaceId: B } });
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
  });

  it('refuses unplaced spaces and spaces on different levels as MERGE_NOT_NESTED with a reason', async () => {
    const unplaced = setup();
    unplaced.tx.homeSpace.findMany.mockImplementationOnce((async () => [spaceRow(A, 'room-a', roomRow('room-a', doc(rect(6, 5)), 'A')), spaceRow(B, 'room-b', roomRow('room-b', doc(rect(2, 2)), 'B'), { placed: false })]) as never);
    const e1 = await failure(unplaced.service.merge(USER, HOME, B, dto()));
    expect((e1 as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'MERGE_NOT_NESTED', details: { reason: 'NOT_PLACED' } });
    const levels = setup();
    levels.tx.homeSpace.findMany.mockImplementationOnce((async () => [spaceRow(A, 'room-a', roomRow('room-a', doc(rect(6, 5)), 'A')), spaceRow(B, 'room-b', roomRow('room-b', doc(rect(2, 2)), 'B'), { levelId: 'other' })]) as never);
    const e2 = await failure(levels.service.merge(USER, HOME, B, dto()));
    expect((e2 as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'MERGE_NOT_NESTED', details: { reason: 'DIFFERENT_LEVEL' } });
  });

  it('a pair that is not nested carries the engine code and its numbers', async () => {
    const t = setup({ bDoc: doc(rect(2, 2)) });
    t.tx.homeSpace.findMany.mockImplementationOnce((async () => [
      spaceRow(A, 'room-a', roomRow('room-a', doc(rect(6, 5)), 'A')),
      spaceRow(B, 'room-b', roomRow('room-b', doc(rect(2, 2)), 'B'), { x: 20, z: 20 }),
    ]) as never);
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect((e as UnprocessableEntityException).getStatus()).toBe(422);
    expect((e as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'MERGE_NOT_NESTED', details: { share: 0 } });
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
  });
});

describe('HomeMergeService dry run', () => {
  it('answers the summary only, takes no transaction and no lock, and writes nothing', async () => {
    const t = setup();
    const res = await t.service.merge(USER, HOME, B, { intoSpaceId: A, dryRun: true });
    expect(res.home).toBeUndefined();
    expect(res.replay).toBeUndefined();
    expect(res.merge).toMatchObject({ intoSpaceId: A, removedSpaceId: B, zone: { id: `zm_${B}`, name: 'Stairs' }, connections: { removed: 0, repointed: 0, stale: 0 } });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    expect(t.tx.$queryRaw).not.toHaveBeenCalled();
    expect(t.homes.lock).not.toHaveBeenCalled();
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
    // It does run the room validators on the merged document.
    expect(t.rooms.prepareMergeDocument).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale baseUpdatedAt and reports the refusals the real merge would', async () => {
    const t = setup({ designs: [{ roomId: 'room-b', scene: { ...emptyScene('room-b'), items: [item] } }] });
    const e = await failure(t.service.merge(USER, HOME, B, { intoSpaceId: A, dryRun: true, baseUpdatedAt: '2020-01-01T00:00:00.000Z' }));
    expect(e).toBeInstanceOf(ConflictException);
    expect(codeOf(e as never)).toBe('ROOM_HAS_DESIGN');
    expect(t.homes.lock).not.toHaveBeenCalled();
  });
});

describe('HomeMergeService replay', () => {
  const marker = (aDocument: unknown) => {
    const t = setup();
    // First findFirst: B is deleted; second: A is live with the document.
    t.prisma.homeSpace.findFirst.mockResolvedValueOnce({ id: B } as never).mockResolvedValueOnce({ room: { document: aDocument } } as never);
    return t;
  };

  it('answers 200 with the current home and replay: true when B is gone and A carries zm_<B>, before any lock', async () => {
    const t = marker({ zones: [{ id: `zm_${B}`, name: 'Stairs' }] });
    const res = await t.service.merge(USER, HOME, B, dto({ baseUpdatedAt: '2020-01-01T00:00:00.000Z' }));
    expect(res).toEqual({ home: { id: HOME, updatedAt: 'later' }, replay: true });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    expect(t.homes.lock).not.toHaveBeenCalled();
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
  });

  it('is no replay without the marker: the retry goes on and meets the 404 for B', async () => {
    const t = marker({ zones: [{ id: 'zm_someone-else' }] });
    t.tx.homeSpace.findMany.mockResolvedValueOnce([] as never);
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect(e).toBeInstanceOf(NotFoundException);
    expect(t.homes.lock).toHaveBeenCalledTimes(1);
  });

  it('is no replay when B is still live (the first lookup finds no deleted room)', async () => {
    const t = setup();
    await t.service.merge(USER, HOME, B, dto());
    expect(t.prisma.homeSpace.findFirst).toHaveBeenCalledTimes(1);
    expect(t.rooms.writeMergeInTx).toHaveBeenCalledTimes(1);
  });
});

describe('HomeMergeService merge', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => { t = setup(); });

  it('locks home, spaces, rooms, designs in that order (each FOR NO KEY UPDATE, ids ordered), then plans, then writes', async () => {
    await t.service.merge(USER, HOME, B, dto());
    expect(t.order).toEqual([
      'lock', 'raw:home_spaces', 'raw:rooms', 'raw:designs',
      'home.count', 'space.findMany', 'design.findMany', 'prepare', 'connection.findMany',
      'writeMerge', 'connection.deleteMany', 'design.softDelete', 'room.softDelete', 'afterRoomDocument', 'afterRoomDeleted', 'get', 'enqueue',
    ]);
    for (const call of t.tx.$queryRaw.mock.calls) expect(sqlOf(call as unknown[])).toMatch(/ORDER BY id FOR NO KEY UPDATE$/);
    expect(t.homes.lock).toHaveBeenCalledWith(t.tx, USER, HOME, BASE);
  });

  it('answers the home and the summary, soft-deletes B and its (empty) designs, and keeps B’s space row', async () => {
    const res = await t.service.merge(USER, HOME, B, dto({ zoneName: 'Merdiven' }));
    expect(res.replay).toBeUndefined();
    expect(res.home).toEqual({ id: HOME, updatedAt: 'later' });
    expect(res.merge).toMatchObject({ zone: { id: `zm_${B}`, name: 'Merdiven' } });
    expect(t.tx.design.updateMany).toHaveBeenCalledWith({ where: { roomId: 'room-b', deletedAt: null }, data: { deletedAt: expect.any(Date) } });
    expect(t.tx.room.updateMany).toHaveBeenCalledWith({ where: { id: 'room-b', userId: USER, deletedAt: null }, data: { deletedAt: expect.any(Date) } });
    expect(t.rooms.writeMergeInTx).toHaveBeenCalledWith(t.tx, USER, expect.objectContaining({ id: 'room-a' }), expect.objectContaining({ changed: true }));
    expect(t.homes.afterRoomDocument).toHaveBeenCalledWith(t.tx, expect.objectContaining({ id: A }), [0, 0], expect.anything());
    expect(t.homes.afterRoomDeleted).toHaveBeenCalledWith(t.tx, expect.objectContaining({ id: B }), expect.any(Date));
    expect(t.rooms.enqueueCapture).toHaveBeenCalledWith('room-a');
  });

  it('does not enqueue the capture check when the validators say nothing that it reads changed', async () => {
    t.rooms.prepareMergeDocument.mockImplementationOnce(((_r: unknown, document: RoomDocument) => ({ document, originShift: [0, 0], changed: false })) as never);
    await t.service.merge(USER, HOME, B, dto());
    expect(t.rooms.enqueueCapture).not.toHaveBeenCalled();
  });

  it('an empty design of B does not block and goes with it', async () => {
    t = setup({ designs: [{ roomId: 'room-b', scene: emptyScene('room-b') }] });
    const res = await t.service.merge(USER, HOME, B, dto());
    expect(res.merge).toBeDefined();
    expect(t.tx.design.updateMany).toHaveBeenCalledTimes(1);
  });

  it('a design of B with an item is a 409 ROOM_HAS_DESIGN naming the room, and nothing is written', async () => {
    t = setup({ designs: [{ roomId: 'room-b', scene: { ...emptyScene('room-b'), items: [item] } }, { roomId: 'room-b', scene: emptyScene('room-b') }] });
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: 'room-b', name: 'Stairs', count: 1 } });
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
  });

  it('a design of B with only a wall finish is content: it blocks (owner 2026-11-15)', async () => {
    t = setup({ designs: [{ roomId: 'room-b', scene: { ...emptyScene('room-b'), walls: [{ wallIndex: 0, material: { key: 'wall/paint-blue' } }] } }] });
    await expect(t.service.merge(USER, HOME, B, dto())).rejects.toMatchObject({ response: { code: 'ROOM_HAS_DESIGN' } });
  });

  it('a design of A with items blocks only when a wall opening has to move onto A', async () => {
    const designs = [{ roomId: 'room-a', scene: { ...emptyScene('room-a'), items: [item] } }];
    t = setup({ designs });
    expect((await t.service.merge(USER, HOME, B, dto())).merge).toBeDefined();
    // B's door lies on A's left wall (x = 0 after the shift of B to the corner): it moves, so A's design blocks.
    const bDoc = doc(rect(2, 2), { openings: [{ id: 'bd', wallIndex: 3, type: 'DOOR', width: 0.8, height: 2.0, sillHeight: 0, offset: 0.4, swing: 'NONE' }] });
    t = setup({ designs, bDoc });
    t.tx.homeSpace.findMany.mockImplementationOnce((async () => [
      spaceRow(A, 'room-a', roomRow('room-a', doc(rect(6, 5)), 'Corridor')),
      spaceRow(B, 'room-b', roomRow('room-b', bDoc, 'Stairs'), { x: 0, z: 1 }),
    ]) as never);
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect((e as ConflictException).getResponse()).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: 'room-a', name: 'Corridor', count: 1 } });
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
  });

  it('a rejection of the merged document writes nothing', async () => {
    t.rooms.prepareMergeDocument.mockImplementationOnce((() => { throw new UnprocessableEntityException({ code: 'MERGE_INVALID', message: 'no' }); }) as never);
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect(codeOf(e as never)).toBe('MERGE_INVALID');
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
  });

  it('writes the connection plan: deletes first, then the re-pointed rows as USER rows', async () => {
    const row = (id: string, extra: Record<string, unknown>) => ({ id, kind: 'DOOR', spaceAId: B, spaceBId: 'x', openingAId: null, openingBId: null, stale: false, source: 'CAPTURE', ...extra });
    t = setup({ connections: [row('between', { spaceBId: A }), row('stairs', { kind: 'STAIR' })], aKind: 'STAIR_HALL' });
    const res = await t.service.merge(USER, HOME, B, dto());
    expect(t.tx.homeConnection.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['between'] } } });
    expect(t.tx.homeConnection.update).toHaveBeenCalledWith({ where: { id: 'stairs' }, data: { spaceAId: A, source: 'USER' } });
    expect(res.merge!.connections).toEqual({ removed: 1, repointed: 1, stale: 0 });
    expect(t.order.indexOf('connection.deleteMany')).toBeLessThan(t.order.indexOf('connection.update'));
  });

  it('refuses when B starts a stair and A is no stair room (STAIR_ROOM_NOT_ELIGIBLE), and allows it for a stair hall', async () => {
    const stair = { id: 's', kind: 'STAIR', spaceAId: B, spaceBId: 'x', openingAId: null, openingBId: null, stale: false, source: 'CAPTURE' };
    t = setup({ connections: [stair] });
    const e = await failure(t.service.merge(USER, HOME, B, dto()));
    expect(e).toBeInstanceOf(UnprocessableEntityException);
    expect((e as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'STAIR_ROOM_NOT_ELIGIBLE', details: { spaceId: A } });
    for (const w of writes(t)) expect(w).not.toHaveBeenCalled();
    t = setup({ connections: [stair], aKind: 'STAIR_HALL' });
    expect((await t.service.merge(USER, HOME, B, dto())).merge).toBeDefined();
  });

  it('a stair that starts in B is fine when the stair box scanned in B now belongs to A', async () => {
    const stairBox = { id: 'o1', category: 'structure.stairs', position: { x: 1, y: 0, z: 1 }, width: 1, height: 2, depth: 3, rotationY: 0, confidence: 'HIGH', visible: true, source: 'MANUAL', userCorrected: false };
    const bDoc = doc(rect(2, 2), { capturedObjects: [stairBox] });
    const stair = { id: 's', kind: 'STAIR', spaceAId: B, spaceBId: 'x', openingAId: null, openingBId: null, stale: false, source: 'CAPTURE' };
    t = setup({ connections: [stair], bDoc });
    const res = await t.service.merge(USER, HOME, B, dto());
    expect(res.merge).toMatchObject({ mergedHasCapturedStair: true, moved: { objects: 1 } });
  });
});
