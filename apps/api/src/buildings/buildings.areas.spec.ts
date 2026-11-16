import { describe, expect, it, vi } from 'vitest';
import { homeAreaTable, type HomePlanInput } from '@keyif/scene-engine';
import {
  HOME_AREA_CACHE_MAX,
  HomeAreaCache,
  homeAreaEntry,
  slimHomePlanInput,
  type AreaConnectionRow,
  type AreaLevelRow,
  type AreaSpaceRow,
} from './buildings.areas';

const rect = (w: number, d: number, x0 = 0, z0 = 0): [number, number][] => [[x0, z0], [x0 + w, z0], [x0 + w, z0 + d], [x0, z0 + d]];
const HOME = 'home-1';
const levels: AreaLevelRow[] = [
  { id: 'l0', homeId: HOME, name: 'Zemin', sortOrder: 0, elevation: 0 },
  { id: 'l1', homeId: HOME, name: '1. kat', sortOrder: 1, elevation: 2.8 },
];
const column = { id: 'c1', kind: 'COLUMN', shape: 'RECT', x: 2, z: 2, width: 0.4, depth: 0.4, rotationY: 0 };
const space = (over: Partial<AreaSpaceRow> & { id: string }): AreaSpaceRow => ({
  homeId: HOME, levelId: 'l0', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, roomId: `room-${over.id}`, name: over.id,
  floorPolygon: rect(4, 3), ceilingHeight: 2.6, structures: null, ...over,
});
const stairParams = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };

/**
 * One home with everything the unit schedule must treat as the home's own table does: a stair opening in the room above (stair void), a
 * tall room under a bigger upper room (gallery void), a room overlapping a bigger one, a room wholly inside another (nested), an
 * unplaced room, a balcony (open area) and a column inside a room.
 */
function fixture() {
  const spaces: AreaSpaceRow[] = [
    space({ id: 'A', kind: 'STAIR_HALL', roomType: null, floorPolygon: rect(24, 8), structures: [column] }),
    space({ id: 'B', levelId: 'l1', elevation: 0, floorPolygon: rect(24, 8) }),
    space({ id: 'C', roomType: 'BEDROOM', floorPolygon: rect(6, 4), x: 20, z: 2 }), // sticks out of A: overlap with A (4 x 4 = 16 m2... counted once)
    space({ id: 'D', roomType: 'KITCHEN', floorPolygon: rect(2, 2), x: 8, z: 3 }), // wholly inside A: nested
    space({ id: 'E', roomType: 'BEDROOM', placed: false, floorPolygon: rect(3, 3) }),
    space({ id: 'F', kind: 'OUTDOOR', roomType: 'OUTDOOR', floorPolygon: rect(5, 2), x: 0, z: 10 }),
    space({ id: 'G', roomType: 'LIVING', floorPolygon: rect(6, 6), x: 30, z: 0, ceilingHeight: 5.6 }), // tall: opens a gallery in H
    space({ id: 'H', levelId: 'l1', roomType: 'KIDS', floorPolygon: rect(14, 6), x: 30, z: 0 }),
  ];
  const connections: AreaConnectionRow[] = [{ id: 'k1', homeId: HOME, spaceAId: 'A', spaceBId: 'B', params: stairParams }];
  return { spaces, connections };
}

/** What `GET /homes/:id` hands the web: everything the slim loader leaves out is present here. */
function fullInput(spaces: readonly AreaSpaceRow[], connections: readonly AreaConnectionRow[]): HomePlanInput {
  return {
    levels,
    spaces: spaces.map((s) => ({
      id: s.id, levelId: s.levelId, kind: s.kind, roomType: s.roomType, x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation, placed: s.placed,
      room: {
        id: s.roomId, name: s.name, floorPolygon: s.floorPolygon as [number, number][], ceilingHeight: s.ceilingHeight,
        openings: [{ id: `o-${s.id}`, type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
        structureOpenings: [], structures: (s.structures ?? []) as never, raisedAreas: [], hasCapturedStairs: false, stairObjects: [], invalid: false,
      },
    })) as never,
    connections: connections.map((c) => ({ id: c.id, spaceAId: c.spaceAId, spaceBId: c.spaceBId, openingAId: null, openingBId: null, stale: false, kind: 'STAIR', params: c.params })),
  };
}

describe('slimHomePlanInput', () => {
  it('builds the engine input from rows: levels, spaces with their room slice, STAIR connections only; no openings are carried', () => {
    const { spaces, connections } = fixture();
    const input = slimHomePlanInput(levels, spaces, connections);
    expect(input.levels).toHaveLength(2);
    expect(input.spaces).toHaveLength(spaces.length);
    const a = input.spaces.find((s) => s.id === 'A')!;
    expect(a.room).toMatchObject({ id: 'room-A', name: 'A', ceilingHeight: 2.6, invalid: false, openings: [], structureOpenings: [] });
    expect(a.room.structures).toHaveLength(1);
    expect(input.connections).toEqual([expect.objectContaining({ id: 'k1', kind: 'STAIR', spaceAId: 'A', spaceBId: 'B', params: stairParams, stale: false })]);
  });
  it('a room with an unusable polygon is invalid (as in the home detail); a malformed structures array degrades to none, never fails', () => {
    const input = slimHomePlanInput(levels, [space({ id: 'X', floorPolygon: [[0, 0], [1, 1]] }), space({ id: 'Y', structures: [{ nonsense: true }] }), space({ id: 'Z', structures: 'x' })], []);
    expect(input.spaces.find((s) => s.id === 'X')!.room).toMatchObject({ invalid: true, floorPolygon: [] });
    expect(input.spaces.find((s) => s.id === 'Y')!.room).toMatchObject({ invalid: false, structures: [] });
    expect(input.spaces.find((s) => s.id === 'Z')!.room.structures).toEqual([]);
  });
});

describe('parity with the home’s own area table (R3.2 decision 11)', () => {
  const { spaces, connections } = fixture();
  const full = homeAreaTable(fullInput(spaces, connections));
  const entry = homeAreaEntry(slimHomePlanInput(levels, spaces, connections));

  it('the fixture really has a stair void, a gallery void, an overlap, a nested room and an unplaced room (else the parity proves nothing)', () => {
    const row = (id: string) => full.rows.find((r) => r.spaceId === id)!;
    expect(row('B').stairVoid).toBeGreaterThan(0);
    expect(row('H').galleryVoid).toBeGreaterThan(0);
    expect(row('C').overlapArea).toBeGreaterThan(0);
    expect(row('D').nested).toBe(true);
    expect(row('E').counted).toBe(false);
    expect(row('F').group).toBe('OUTDOOR');
  });
  it('the unit’s net area is the home table total, and the open area its OUTDOOR subtotal', () => {
    expect(entry.net).toBe(full.total);
    expect(entry.open).toBe(full.groups.find((g) => g.key === 'OUTDOOR')!.subtotal);
    expect(entry.net).toBeGreaterThan(0);
    expect(entry.open).toBe(10);
  });
  it('row by row: every room’s counted area equals the table row (overlap counted once, stair and gallery void off the upper room only)', () => {
    for (const r of full.rows) {
      const mine = entry.rows.find((x) => x.spaceId === r.spaceId)!;
      expect(mine).toMatchObject({ levelId: r.levelId, group: r.group, placed: r.placed, countedArea: r.countedArea, netArea: r.netArea, overlapArea: r.overlapArea, stairVoid: r.stairVoid, galleryVoid: r.galleryVoid });
    }
    expect(entry.rows.find((r) => r.spaceId === 'A')!.stairVoid).toBe(0);
    expect(entry.rows.find((r) => r.spaceId === 'B')!.stairVoid).toBeGreaterThan(0);
    const sum = entry.rows.filter((r) => r.group !== 'OUTDOOR').reduce((s, r) => s + r.countedArea, 0);
    expect(Math.round(sum * 100) / 100).toBe(entry.net);
  });
  it('an overlapping pair is counted once: the net is less than the sum of the room areas', () => {
    const naive = entry.rows.filter((r) => r.group !== 'OUTDOOR' && r.placed).reduce((s, r) => s + r.netArea, 0);
    expect(entry.net).toBeLessThan(naive);
  });
  it('the room summary counts every live room of the home, placed or not', () => {
    expect(entry.roomSummary).toMatchObject({ rooms: 3, salons: 2, label: '3+2' }); // bedrooms/kids: C, E (unplaced), H; living: B, G
  });
});

describe('HomeAreaCache', () => {
  it('keys by home and home.updatedAt; computes once per key; a new home.updatedAt (any home write) computes again', async () => {
    expect(HomeAreaCache.key('h', new Date(5))).toBe('h|5');
    const cache = new HomeAreaCache();
    const compute = vi.fn(async () => ({ rows: [], net: 1, open: 0, roomSummary: null, roomCount: 0 }));
    await cache.getOrCompute(HomeAreaCache.key('h', new Date(1)), compute);
    await cache.getOrCompute(HomeAreaCache.key('h', new Date(1)), compute);
    expect(compute).toHaveBeenCalledTimes(1);
    await cache.getOrCompute(HomeAreaCache.key('h', new Date(2)), compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });
  it('is size capped like the footprint cache', () => {
    expect(HOME_AREA_CACHE_MAX).toBeGreaterThanOrEqual(1000);
    const cache = new HomeAreaCache(2);
    const v = { rows: [], net: 0, open: 0, roomSummary: null, roomCount: 0 };
    cache.set('a', v);
    cache.set('b', v);
    cache.set('c', v);
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBeUndefined();
  });
});
