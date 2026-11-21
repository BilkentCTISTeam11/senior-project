import { describe, expect, it } from 'vitest';
import { nestedPairs, nestedPairsOfPolygons, NESTED_OVERLAP_SHARE } from './nestedPairs';
import type { HomePlanInput, HomePlanSpace } from './homePlan';
import evim from './__fixtures__/evimStairHome.json';

const home = evim as unknown as HomePlanInput;
const CORRIDOR = '01a1920d-d4da-7049-985c-eb1502e2907f';
const STAIRS = '01a1920f-01f1-720c-b3bb-57c5ca524e8a';

const space = (id: string, x: number, size: number, levelId = 'L0'): HomePlanSpace => ({
  id, levelId, kind: 'ROOM', roomType: null, x, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: [[0, 0], [size, 0], [size, size], [0, size]], openings: [], structureOpenings: [], structures: [], invalid: false },
});
const level = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 3 }];

describe('nestedPairs', () => {
  it('finds the Evim Corridor / Stairs pair at about 96 %', () => {
    const pairs = nestedPairs(home);
    const p = pairs.find((q) => [q.aId, q.bId].includes(CORRIDOR) && [q.aId, q.bId].includes(STAIRS));
    expect(p).toBeDefined();
    expect(p!.aId < p!.bId).toBe(true);
    expect(p!.share).toBeGreaterThan(0.94);
    expect(p!.share).toBeLessThan(0.98);
    expect(p!.share).toBeGreaterThan(NESTED_OVERLAP_SHARE);
  });

  it('a pair below the threshold is not nested; above it is, with the share', () => {
    const base = { levels: level, connections: [] };
    // 2x2 rooms, the second shifted by 1.5 m: overlap 0.5 x 2 = 1 of 4 m² = 25 %.
    expect(nestedPairs({ ...base, spaces: [space('a', 0, 2), space('b', 1.5, 2)] })).toEqual([]);
    // shifted by 1.0 m: 50 %.
    const hit = nestedPairs({ ...base, spaces: [space('b', 1, 2), space('a', 0, 2)] });
    expect(hit).toHaveLength(1);
    expect(hit[0]!.aId).toBe('a');
    expect(hit[0]!.bId).toBe('b');
    expect(hit[0]!.share).toBeCloseTo(0.5, 6);
  });

  it('share is relative to the smaller room; other levels and unplaced rooms never pair', () => {
    const base = { levels: level, connections: [] };
    const big = space('big', 0, 4), small = space('small', 1, 1);
    expect(nestedPairs({ ...base, spaces: [big, small] })[0]!.share).toBeCloseTo(1, 6);
    expect(nestedPairs({ ...base, spaces: [big, space('up', 1, 1, 'L1')] })).toEqual([]);
    expect(nestedPairs({ ...base, spaces: [big, { ...small, placed: false }] })).toEqual([]);
  });

  it('nestedPairsOfPolygons keeps the input order', () => {
    const sq = (x: number): [number, number][] => [[x, 0], [x + 2, 0], [x + 2, 2], [x, 2]];
    const r = nestedPairsOfPolygons([{ id: 'z', levelId: 'L', poly: sq(0) }, { id: 'a', levelId: 'L', poly: sq(0.5) }]);
    expect(r.map((p) => `${p.aId}|${p.bId}`)).toEqual(['z|a']);
  });
});
