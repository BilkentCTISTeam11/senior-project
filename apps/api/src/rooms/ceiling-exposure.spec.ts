import { describe, expect, it, vi } from 'vitest';
import { ceilingExposureOf, loadCeilingExposure, loadStairCeilingRings, type ExposureSpace } from './ceiling-exposure';

const rect = (w: number, d: number): [number, number][] => [[0, 0], [w, 0], [w, d], [0, d]];
const sp = (levelSortOrder: number, over: Partial<ExposureSpace> = {}): ExposureSpace => ({ x: 0, z: 0, rotationY: 0, placed: true, levelSortOrder, polygon: rect(5, 4), ...over });

describe('ceilingExposureOf (LV-8g, spec §4.1 top storey)', () => {
  it('a room without a home, an unplaced room or an unreadable document is UNKNOWN', () => {
    expect(ceilingExposureOf(null, [])).toBe('UNKNOWN');
    expect(ceilingExposureOf(sp(0, { placed: false }), [])).toBe('UNKNOWN');
    expect(ceilingExposureOf(sp(0, { polygon: null }), [sp(1)])).toBe('UNKNOWN');
  });
  it('the only level, or the highest one, is TOP', () => {
    expect(ceilingExposureOf(sp(0), [])).toBe('TOP');
    expect(ceilingExposureOf(sp(2), [sp(0), sp(1)])).toBe('TOP');
  });
  it('a space on a higher level that overlaps the footprint covers the room; one beside it, or on the same level, does not', () => {
    expect(ceilingExposureOf(sp(0), [sp(1, { polygon: rect(3, 3), x: 1, z: 0.5 })])).toBe('COVERED');
    expect(ceilingExposureOf(sp(0), [sp(1, { x: 10 })])).toBe('TOP');
    expect(ceilingExposureOf(sp(0), [sp(0, { x: 1 })])).toBe('TOP');
    // touching edge and a sliver under 0.05 m2 are not a room above
    expect(ceilingExposureOf(sp(0), [sp(1, { x: 5 })])).toBe('TOP');
    expect(ceilingExposureOf(sp(0), [sp(1, { x: 4.99, polygon: rect(3, 3) })])).toBe('TOP');
  });
  it('works in the home frame: both rooms are moved and turned by their own space transform', () => {
    const upper = sp(1, { x: 12, z: 12, rotationY: Math.PI / 2, polygon: rect(2, 2) }); // turned: x 12-14, z 10-12
    expect(ceilingExposureOf(sp(0), [upper])).toBe('TOP');
    expect(ceilingExposureOf(sp(0, { x: 10, z: 10 }), [upper])).toBe('COVERED');
    // the same upper room turned the other way lies at x 10-12, z 12-14 and is still above the lower room's (10-15, 10-14) footprint
    expect(ceilingExposureOf(sp(0, { x: 10, z: 10 }), [{ ...upper, rotationY: -Math.PI / 2 }])).toBe('COVERED');
  });
  it('a basement room or an unscanned upper level is never TOP', () => {
    expect(ceilingExposureOf(sp(0), [], { basement: true })).toBe('UNKNOWN');
    expect(ceilingExposureOf(sp(0), [], { emptyHigherLevel: true })).toBe('UNKNOWN');
    expect(ceilingExposureOf(sp(0), [sp(1, { polygon: rect(3, 3) })], { basement: true })).toBe('COVERED');
  });
  it('an unplaced or unreadable higher space cannot be judged: UNKNOWN, unless another one certainly covers (COVERED wins)', () => {
    expect(ceilingExposureOf(sp(0), [sp(1, { placed: false })])).toBe('UNKNOWN');
    expect(ceilingExposureOf(sp(0), [sp(1, { polygon: null })])).toBe('UNKNOWN');
    expect(ceilingExposureOf(sp(0), [sp(1, { placed: false }), sp(2)])).toBe('COVERED');
  });
});

describe('loadCeilingExposure (rows -> exposure)', () => {
  const self = { id: 'sp1', homeId: 'h1', x: 0, z: 0, rotationY: 0, placed: true, level: { sortOrder: 0, elevation: 0 }, home: { userId: 'u' } };
  const geo = (id: string, w: number, d: number) => ({ id, floor_polygon: rect(w, d), openings: [], structure_openings: [], structures: [], raised_areas: [], stair_objects: [] });
  const db = (space: unknown, higher: unknown[], rows: unknown[], levels: unknown[] = []) => ({
    homeSpace: { findFirst: vi.fn(async () => space), findMany: vi.fn(async () => higher) },
    homeLevel: { findMany: vi.fn(async () => levels) },
    $queryRaw: vi.fn(async () => rows),
  });

  it('no space = no home: UNKNOWN and no further query', async () => {
    const d = db(null, [], []);
    expect(await loadCeilingExposure(d as never, 'room')).toEqual({ exposure: 'UNKNOWN' });
    expect(d.homeSpace.findMany).not.toHaveBeenCalled();
  });
  it('reads only the spaces on HIGHER levels of the same home and judges them by overlap', async () => {
    const d = db(self, [{ roomId: 'up', levelId: 'L1', x: 0, z: 0, rotationY: 0, placed: true, level: { sortOrder: 1 } }], [geo('room', 5, 4), geo('up', 3, 3)], [{ id: 'L1' }]);
    expect(await loadCeilingExposure(d as never, 'room')).toEqual({ exposure: 'COVERED', space: { spaceId: 'sp1', homeId: 'h1', userId: 'u' } });
    expect(d.homeSpace.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { homeId: 'h1', level: { sortOrder: { gt: 0 } }, room: { deletedAt: null } } }));
    expect(d.homeSpace.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { roomId: 'room', room: { deletedAt: null }, home: { deletedAt: null } } }));
    const top = db(self, [], [], []);
    expect((await loadCeilingExposure(top as never, 'room')).exposure).toBe('TOP');
    expect(top.$queryRaw).not.toHaveBeenCalled(); // no geometry query for a top room
    // an upper level nobody scanned yet (no placed space on it) cannot be told from "top"
    expect((await loadCeilingExposure(db(self, [], [], [{ id: 'L1' }]) as never, 'room')).exposure).toBe('UNKNOWN');
    // a basement is never a roof host
    expect((await loadCeilingExposure(db({ ...self, level: { sortOrder: 0, elevation: -2.8 } }, [], [], []) as never, 'room')).exposure).toBe('UNKNOWN');
    expect((await loadCeilingExposure(db({ ...self, level: { sortOrder: 0, elevation: -2.8 } }, [{ roomId: 'up', levelId: 'L1', x: 0, z: 0, rotationY: 0, placed: true, level: { sortOrder: 1 } }], [geo('room', 5, 4), geo('up', 3, 3)], [{ id: 'L1' }]) as never, 'room')).exposure).toBe('COVERED');
  });
});

describe('loadStairCeilingRings (the same roomStairView the editor draws)', () => {
  const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
  const space = (id: string, levelId: string) => ({
    id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
  });
  const stair = { version: 1, type: 'STRAIGHT', origin: [1, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
  const home = { levels, spaces: [space('a', 'L0'), space('b', 'L1')], connections: [{ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: stair }] };
  const handle = (spaceId: string) => ({ spaceId, homeId: 'h', userId: 'u' });

  it('a stair whose lower space is the room cuts its ceiling; the upper room has none', async () => {
    const homes = { get: vi.fn(async () => home) };
    expect(await loadStairCeilingRings(homes as never, handle('a'))).toHaveLength(1);
    expect(await loadStairCeilingRings(homes as never, handle('b'))).toEqual([]);
    expect(homes.get).toHaveBeenCalledWith('u', 'h');
  });
  it('a home that is gone (404) means no rings; other errors surface', async () => {
    expect(await loadStairCeilingRings({ get: async () => { throw Object.assign(new Error('x'), { getStatus: () => 404 }); } } as never, handle('a'))).toEqual([]);
    await expect(loadStairCeilingRings({ get: async () => { throw new Error('db down'); } } as never, handle('a'))).rejects.toThrow('db down');
    // a read (GET, check) degrades to no rings instead of a 500
    expect(await loadStairCeilingRings({ get: async () => { throw new Error('db down'); } } as never, handle('a'), false)).toEqual([]);
  });
});
