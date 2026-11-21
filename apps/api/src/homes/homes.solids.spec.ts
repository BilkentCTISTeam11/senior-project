import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { assertPlacementSolids, assertStairSolids, homeSolidInput } from './homes.solids';

// E22d D3: the decision logic of the stair solid guards on synthetic homes (no database).
const rect = [[0, 0], [8, 0], [8, 4], [0, 4]];
const roomRow = (id: string) => ({ id, name: id, ceilingHeight: 2.6 });
const space = (id: string, levelId: string, x = 0, z = 0) => ({ id, levelId, kind: 'STAIR_HALL', roomType: null, x, z, rotationY: 0, elevation: 0, placed: true, captureManaged: false, scanPose: null, room: roomRow(`r-${id}`) });
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
const stair = { version: 1, type: 'STRAIGHT', origin: [0.1, 0.5], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };

interface Fixture { spaces: ReturnType<typeof space>[]; structures?: Record<string, unknown[]>; connections?: { id: string; spaceAId: string; spaceBId: string; params: unknown }[] }
function tx(f: Fixture) {
  return {
    homeLevel: { findMany: vi.fn(async () => levels) },
    homeSpace: { findMany: vi.fn(async () => f.spaces) },
    homeConnection: { findMany: vi.fn(async () => f.connections ?? []), count: vi.fn(async () => f.connections?.length ?? 0) },
    $queryRaw: vi.fn(async () => f.spaces.map((s) => ({ id: s.room.id, floor_polygon: rect, openings: [], structure_openings: [], structures: f.structures?.[s.id] ?? [], raised_areas: [], stair_objects: [] }))),
  } as never;
}
const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2, z: 0.95, width: 0.4, depth: 0.4, rotationY: 0 };

describe('assertStairSolids', () => {
  it('P3-6n: acknowledgeConflicts skips the confirmed conflict but never the unresolved geometry', async () => {
    const spaces = [space('a', 'L0'), space('b', 'L1')];
    const cand = [{ id: 'c1', spaceAId: 'a', spaceBId: 'b', params: stair }];
    await expect(assertStairSolids(tx({ spaces, structures: { a: [column] } }), 'h', cand)).rejects.toBeInstanceOf(ConflictException);
    await expect(assertStairSolids(tx({ spaces, structures: { a: [column] } }), 'h', cand, true)).resolves.toBeUndefined();
    const spaces2 = [...spaces, space('n', 'L0')];
    const t = tx({ spaces: spaces2 }) as unknown as { homeSpace: { findMany: ReturnType<typeof vi.fn> } };
    t.homeSpace.findMany = vi.fn(async () => spaces2.map((s) => (s.id === 'n' ? { ...s, room: { ...s.room, ceilingHeight: Number.NaN } } : s)));
    const err = await assertStairSolids(t as never, 'h', cand, true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'STAIR_GEOMETRY_UNRESOLVED' });
  });
  it('passes a clear stair, 409s a column through it with bounded identifiers, and never throws for a stair without layout', async () => {
    const spaces = [space('a', 'L0'), space('b', 'L1')];
    await expect(assertStairSolids(tx({ spaces }), 'h', [{ id: '__draft__', spaceAId: 'a', spaceBId: 'b', params: stair }])).resolves.toBeUndefined();
    const err = await assertStairSolids(tx({ spaces, structures: { a: [column] } }), 'h', [{ id: 'c1', spaceAId: 'a', spaceBId: 'b', params: stair }]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: 'STAIR_GEOMETRY_CONFLICT', details: { connectionId: 'c1', total: 1, conflicts: [{ spaceId: 'a', obstacleId: 'col', obstaclePart: 'column' }] } });
    await expect(assertStairSolids(tx({ spaces }), 'h', [{ id: 'c1', spaceAId: 'a', spaceBId: 'b', params: { nonsense: true } }])).resolves.toBeUndefined();
  });
  it('422s an unreadable neighbouring room near the stair as unresolved, with ids only', async () => {
    const spaces = [space('a', 'L0'), space('b', 'L1'), space('n', 'L0')];
    const t = tx({ spaces }) as unknown as { homeSpace: { findMany: ReturnType<typeof vi.fn> } };
    t.homeSpace.findMany = vi.fn(async () => spaces.map((s) => (s.id === 'n' ? { ...s, room: { ...s.room, ceilingHeight: Number.NaN } } : s)));
    const err = await assertStairSolids(t as never, 'h', [{ id: 'c1', spaceAId: 'a', spaceBId: 'b', params: stair }]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'STAIR_GEOMETRY_UNRESOLVED', details: { connectionId: 'c1', spaceIds: ['n'] } });
  });
});

describe('assertPlacementSolids', () => {
  const connections = [{ id: 'c1', spaceAId: 'a', spaceBId: 'b', params: stair }];
  it('rejects a move that pushes a neighbouring room column into the stair; a distant unchanged legacy conflict does not block', async () => {
    const clearBefore = await homeSolidInput(tx({ spaces: [space('a', 'L0'), space('b', 'L1')], connections }), 'h');
    // after: room "a" itself did not move, but a neighbour holding a column moved onto it
    const after = tx({ spaces: [space('a', 'L0'), space('b', 'L1'), space('n', 'L0', 1, 0.5)], structures: { n: [column] }, connections });
    await expect(assertPlacementSolids(after, 'h', clearBefore, new Set(['n']))).rejects.toBeInstanceOf(ConflictException);
    // legacy: the conflict exists before and after and no moved room is involved -> not blocked
    const legacy = tx({ spaces: [space('a', 'L0'), space('b', 'L1')], structures: { a: [column] }, connections });
    const legacyBefore = await homeSolidInput(legacy, 'h');
    await expect(assertPlacementSolids(legacy, 'h', legacyBefore, new Set(['z']))).resolves.toBeUndefined();
    // but moving an endpoint of that stair must resolve it
    await expect(assertPlacementSolids(legacy, 'h', legacyBefore, new Set(['a']))).rejects.toBeInstanceOf(ConflictException);
  });
  it('moving only the UPPER endpoint does not block on an unchanged legacy conflict, but moving the lower one does (E22d review)', async () => {
    const legacy = tx({ spaces: [space('a', 'L0'), space('b', 'L1')], structures: { a: [column] }, connections });
    const legacyBefore = await homeSolidInput(legacy, 'h');
    await expect(assertPlacementSolids(legacy, 'h', legacyBefore, new Set(['b']))).resolves.toBeUndefined();
    await expect(assertPlacementSolids(legacy, 'h', legacyBefore, new Set(['a']))).rejects.toBeInstanceOf(ConflictException);
    // a conflict that the upper move newly creates still blocks
    const clearBefore = await homeSolidInput(tx({ spaces: [space('a', 'L0'), space('b', 'L1')], connections }), 'h');
    await expect(assertPlacementSolids(legacy, 'h', clearBefore, new Set(['b']))).rejects.toBeInstanceOf(ConflictException);
  });
  it('does nothing without a pre-move read (home without stairs)', async () => {
    await expect(assertPlacementSolids(tx({ spaces: [] }), 'h', null, new Set())).resolves.toBeUndefined();
  });
});
