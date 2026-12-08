import { emptyScene, type RoomDocument, RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { recountRoomPlacements } from '../rooms/placement-count';
import { backfillPlacementCounts, type BackfillDb, main, parseArgs } from './placement-count-backfill';

const room: RoomDocument = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.6 });
const item = (id: string) => ({ id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
const scene = (n: number) => ({ ...emptyScene('r1'), items: Array.from({ length: n }, (_, i) => item(`i${i}`)) });

/** A design table double: `findMany` pages by id, `$executeRaw` is the column-only compare-and-set. */
function fakeDb(rows: { id: string; version: number; placementCount: number; scene: unknown; room: { document: unknown } }[]) {
  const executeRaw = vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const [count, id, version] = values as [number, string, number];
    const row = rows.find((r) => r.id === id && r.version === version && r.placementCount !== count);
    if (!row) return 0;
    row.placementCount = count;
    return 1;
  });
  const findMany = vi.fn(async (args: { where: { id?: { gt: string }; roomId?: string }; take?: number }) => {
    const gt = args.where.id?.gt;
    const list = rows.filter((r) => (!gt || r.id > gt) && (!args.where.roomId || args.where.roomId === 'r1')).sort((a, b) => a.id.localeCompare(b.id));
    return args.take ? list.slice(0, args.take) : list;
  });
  return { rows, executeRaw, db: { design: { findMany }, $executeRaw: executeRaw } };
}

describe('placement-count-backfill (S6-3)', () => {
  it('corrects an overstated (item_count) column to the exact count; a dry run writes nothing; a rerun is a no-op', async () => {
    const f = fakeDb([
      { id: 'a', version: 3, placementCount: 9, scene: scene(2), room: { document: room } },
      { id: 'b', version: 1, placementCount: 2, scene: scene(2), room: { document: room } },
      { id: 'c', version: 1, placementCount: 4, scene: { not: 'a scene' }, room: { document: room } },
    ]);
    expect(await backfillPlacementCounts(f.db as never, { apply: false })).toEqual({ scanned: 3, stale: 1, written: 0, skipped: 1 });
    expect(f.executeRaw).not.toHaveBeenCalled();
    expect(await backfillPlacementCounts(f.db as never, { apply: true })).toEqual({ scanned: 3, stale: 1, written: 1, skipped: 1 });
    expect(f.rows.map((r) => r.placementCount)).toEqual([2, 2, 4]);
    // Only placement_count is written, compare-and-set on the counted version.
    const sql = (f.executeRaw.mock.calls[0]![0] as unknown as string[]).join('?');
    expect(sql).toContain('SET placement_count = ?');
    expect(sql).toContain('version = ?');
    expect(sql).not.toMatch(/SET[^W]*version/);
    expect(await backfillPlacementCounts(f.db as never, { apply: true })).toEqual({ scanned: 3, stale: 0, written: 0, skipped: 1 });
  });

  it('a save that landed in between (new version) wins: the stale count is not written over it', async () => {
    const f = fakeDb([{ id: 'a', version: 1, placementCount: 9, scene: scene(2), room: { document: room } }]);
    f.db.design.findMany.mockImplementationOnce(async () => [{ ...f.rows[0]!, version: 1 }]).mockImplementationOnce(async () => []);
    f.rows[0]!.version = 2; // the save
    expect(await backfillPlacementCounts(f.db as never, { apply: true })).toMatchObject({ stale: 1, written: 0 });
    expect(f.rows[0]!.placementCount).toBe(9);
  });

  it('recountRoomPlacements (room geometry writes) fixes the room\'s stale rows only', async () => {
    const f = fakeDb([
      { id: 'a', version: 1, placementCount: 7, scene: scene(3), room: { document: room } },
      { id: 'b', version: 1, placementCount: 1, scene: scene(1), room: { document: room } },
    ]);
    expect(await recountRoomPlacements(f.db as never, 'r1', room)).toBe(1);
    expect(f.rows.map((r) => r.placementCount)).toEqual([3, 1]);
  });

  it('requires --expect-database, refuses another database and is a dry run without --apply', async () => {
    expect(() => parseArgs([])).toThrow('--expect-database');
    expect(parseArgs(['--', '--expect-database', 'keyif_s6', '--apply', '--user', 'u1'])).toEqual({ expectDatabase: 'keyif_s6', apply: true, userId: 'u1' });
    const run = vi.fn(async () => ({ scanned: 1, stale: 1, written: 0, skipped: 0 }));
    const db: BackfillDb = { currentDatabase: async () => 'keyif', run, close: vi.fn(async () => undefined) };
    const out = vi.fn();
    const err = vi.fn();
    expect(await main(['--expect-database', 'other', '--apply'], { DATABASE_URL: 'postgresql://x' }, () => db, out, err)).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(await main(['--expect-database', 'keyif'], {}, () => db, out, err)).toBe(1);
    expect(await main(['--expect-database', 'keyif'], { DATABASE_URL: 'postgresql://x' }, () => db, out, err)).toBe(0);
    expect(run).toHaveBeenCalledWith({ apply: false, userId: null });
    expect(out.mock.calls.flat().join('\n')).toContain('dry run');
  });
});
