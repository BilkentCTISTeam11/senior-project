import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  contiguousOrder,
  dbErrorKind,
  etagMatches,
  FOOTPRINT_ETAG_VERSION,
  footprintEtag,
  insertIndexByElevation,
  isPermutation,
  mappingProblem,
  MASSING_ETAG_VERSION,
  massingEtag,
  monotoneViolation,
  placementBatchCheck,
  placementColumns,
  unitsBrokenByOrder,
} from './buildings.rules';

describe('isPermutation (level order, §4)', () => {
  it('accepts any order of exactly the same ids', () => {
    expect(isPermutation(['a', 'b', 'c'], ['c', 'a', 'b'])).toBe(true);
    expect(isPermutation([], [])).toBe(true);
  });
  it('refuses a missing, extra, repeated or foreign id', () => {
    expect(isPermutation(['a', 'b'], ['a'])).toBe(false);
    expect(isPermutation(['a', 'b'], ['a', 'b', 'c'])).toBe(false);
    expect(isPermutation(['a', 'b'], ['a', 'a'])).toBe(false);
    expect(isPermutation(['a', 'b'], ['a', 'x'])).toBe(false);
  });
  it('writes the whole order as 0..n-1', () => {
    expect(contiguousOrder(['x', 'y', 'z'])).toEqual([{ id: 'x', sortOrder: 0 }, { id: 'y', sortOrder: 1 }, { id: 'z', sortOrder: 2 }]);
  });
});

describe('insertIndexByElevation', () => {
  const levels = [{ elevation: -3 }, { elevation: 0 }, { elevation: 3 }];
  it('puts a level after the ones that are not higher', () => {
    expect(insertIndexByElevation(levels, -6)).toBe(0);
    expect(insertIndexByElevation(levels, 0)).toBe(2);
    expect(insertIndexByElevation(levels, 1.5)).toBe(2);
    expect(insertIndexByElevation(levels, 9)).toBe(3);
    expect(insertIndexByElevation([], 1)).toBe(0);
  });
});

describe('mapping rules (§4: many-to-one, monotone)', () => {
  const home = [{ id: 'h0', sortOrder: 0 }, { id: 'h1', sortOrder: 1 }, { id: 'h2', sortOrder: 2 }];
  const building = [{ id: 'b0', sortOrder: 0 }, { id: 'b1', sortOrder: 1 }, { id: 'b2', sortOrder: 2 }];
  it('allows several home levels on one building level (split levels, mezzanine) and an empty mapping', () => {
    expect(mappingProblem([{ homeLevelId: 'h0', buildingLevelId: 'b1' }, { homeLevelId: 'h1', buildingLevelId: 'b1' }], home, building)).toBeNull();
    expect(mappingProblem([], home, building)).toBeNull();
  });
  it('refuses a mapping that goes down while the home goes up', () => {
    const p = mappingProblem([{ homeLevelId: 'h0', buildingLevelId: 'b2' }, { homeLevelId: 'h1', buildingLevelId: 'b0' }], home, building);
    expect(p?.code).toBe('MAPPING_INVALID');
    expect(p?.details).toEqual({ homeLevelIds: ['h0', 'h1'] });
  });
  it('refuses a home level twice, a home level of another home and a building level of another building', () => {
    expect(mappingProblem([{ homeLevelId: 'h0', buildingLevelId: 'b0' }, { homeLevelId: 'h0', buildingLevelId: 'b1' }], home, building)?.message).toMatch(/once/);
    expect(mappingProblem([{ homeLevelId: 'other', buildingLevelId: 'b0' }], home, building)?.message).toMatch(/home level/);
    expect(mappingProblem([{ homeLevelId: 'h0', buildingLevelId: 'elsewhere' }], home, building)?.message).toMatch(/building level/);
  });
  it('home levels with the same sortOrder impose no order between themselves', () => {
    const tie = new Map([['h0', 0], ['h1', 0]]);
    expect(monotoneViolation([{ homeLevelId: 'h0', buildingLevelId: 'b2' }, { homeLevelId: 'h1', buildingLevelId: 'b0' }], tie, new Map([['b0', 0], ['b2', 2]]))).toBeNull();
  });
  it('finds the units a new level order would break', () => {
    const units = [
      { homeId: 'u1', mappings: [{ homeLevelId: 'h0', buildingLevelId: 'b0', homeSortOrder: 0 }, { homeLevelId: 'h1', buildingLevelId: 'b1', homeSortOrder: 1 }] },
      { homeId: 'u2', mappings: [{ homeLevelId: 'h0', buildingLevelId: 'b2', homeSortOrder: 0 }] },
    ];
    expect(unitsBrokenByOrder(['b0', 'b1', 'b2'], units)).toEqual([]);
    expect(unitsBrokenByOrder(['b1', 'b0', 'b2'], units)).toEqual(['u1']);
  });
});

describe('placementColumns (CHECK: all three or none)', () => {
  it('writes the triple or three nulls', () => {
    expect(placementColumns({ bx: 1, bz: 2, bRotationY: 0.5 })).toEqual({ bx: 1, bz: 2, bRotationY: 0.5 });
    expect(placementColumns(null)).toEqual({ bx: null, bz: null, bRotationY: null });
  });
});

describe('dbErrorKind', () => {
  it('reads Prisma codes, SQLSTATE and the adapter wrappers', () => {
    expect(dbErrorKind({ code: 'P2002' })).toBe('UNIQUE');
    expect(dbErrorKind({ code: 'P2003' })).toBe('FOREIGN_KEY');
    expect(dbErrorKind({ meta: { driverAdapterError: { cause: { originalCode: '23503' } } } })).toBe('FOREIGN_KEY');
    expect(dbErrorKind({ cause: { code: '23505' } })).toBe('UNIQUE');
    expect(dbErrorKind({ originalCode: '23514' })).toBe('CHECK');
    expect(dbErrorKind(new Error('boom'))).toBeNull();
    expect(dbErrorKind(null)).toBeNull();
  });
});

describe('footprint ETag and cache validators (§5.1)', () => {
  const unit = (over: Partial<Parameters<typeof footprintEtag>[1][number]> = {}) => ({
    homeId: 'h1', homeUpdatedAt: new Date(1000), unitUpdatedAt: new Date(2000), mappings: [{ homeLevelId: 'a', buildingLevelId: 'L' }], ...over,
  });
  const base = footprintEtag('L', [unit()]);
  it('is stable, quoted, independent of unit and mapping order', () => {
    expect(base).toMatch(/^"[0-9a-f]{32}"$/);
    expect(footprintEtag('L', [unit()])).toBe(base);
    const two = [unit(), unit({ homeId: 'h2', mappings: [{ homeLevelId: 'x', buildingLevelId: 'L' }, { homeLevelId: 'y', buildingLevelId: 'L' }] })];
    const flipped = [{ ...two[1]!, mappings: [...two[1]!.mappings].reverse() }, two[0]!];
    expect(footprintEtag('L', flipped)).toBe(footprintEtag('L', two));
  });
  it('changes with the level, the home version, the unit row version (a mappings-only PATCH) and the mapping', () => {
    expect(footprintEtag('M', [unit()])).not.toBe(base);
    expect(footprintEtag('L', [unit({ homeUpdatedAt: new Date(1001) })])).not.toBe(base);
    expect(footprintEtag('L', [unit({ unitUpdatedAt: new Date(2001) })])).not.toBe(base);
    expect(footprintEtag('L', [unit({ mappings: [{ homeLevelId: 'b', buildingLevelId: 'L' }] })])).not.toBe(base);
    expect(footprintEtag('L', [])).not.toBe(base);
  });
  it('carries a version so an algorithm change invalidates old tags', () => {
    expect(FOOTPRINT_ETAG_VERSION).toBe('v1');
    const legacy = createHash('sha256');
    legacy.update('level:L\n');
    legacy.update('h1|1000|2000|a>L\n');
    expect(base).not.toBe(`"${legacy.digest('hex').slice(0, 32)}"`);
  });
  it('matches If-None-Match lists, weak validators and *', () => {
    expect(etagMatches(base, base)).toBe(true);
    expect(etagMatches(`"zzz", W/${base}`, base)).toBe(true);
    expect(etagMatches('*', base)).toBe(true);
    expect(etagMatches('"other"', base)).toBe(false);
    expect(etagMatches(undefined, base)).toBe(false);
  });
});

describe('massing ETag (R3.4)', () => {
  const level = (over: Partial<Parameters<typeof massingEtag>[0][number]> = {}) => ({ id: 'L0', kind: 'GROUND', sortOrder: 0, elevation: 0, ...over });
  const unit = (over: Partial<Parameters<typeof massingEtag>[1][number]> = {}) => ({
    homeId: 'h1', homeUpdatedAt: new Date(1000), unitUpdatedAt: new Date(2000), mappings: [{ homeLevelId: 'a', buildingLevelId: 'L0' }], ...over,
  });
  const base = massingEtag([level()], [unit()]);
  it('is stable, strong and quoted, independent of the order of levels, units and mappings', () => {
    expect(base).toMatch(/^"[0-9a-f]{32}"$/);
    expect(massingEtag([level()], [unit()])).toBe(base);
    const levels = [level(), level({ id: 'L1', sortOrder: 1, elevation: 3 })];
    const units = [unit(), unit({ homeId: 'h2', mappings: [{ homeLevelId: 'x', buildingLevelId: 'L0' }, { homeLevelId: 'y', buildingLevelId: 'L1' }] })];
    const flipped = [{ ...units[1]!, mappings: [...units[1]!.mappings].reverse() }, units[0]!];
    expect(massingEtag([...levels].reverse(), flipped)).toBe(massingEtag(levels, units));
  });
  it('changes with every input the body depends on: a level’s elevation, kind and order, a home write, a unit write, a mapping, the set of units', () => {
    expect(massingEtag([level({ elevation: 0.1 })], [unit()])).not.toBe(base);
    expect(massingEtag([level({ kind: 'BASEMENT' })], [unit()])).not.toBe(base);
    expect(massingEtag([level({ sortOrder: 1 })], [unit()])).not.toBe(base);
    expect(massingEtag([level({ id: 'L9' })], [unit()])).not.toBe(base);
    expect(massingEtag([level(), level({ id: 'L1', sortOrder: 1, elevation: 3 })], [unit()])).not.toBe(base);
    expect(massingEtag([level()], [unit({ homeUpdatedAt: new Date(1001) })])).not.toBe(base);
    expect(massingEtag([level()], [unit({ unitUpdatedAt: new Date(2001) })])).not.toBe(base);
    expect(massingEtag([level()], [unit({ mappings: [{ homeLevelId: 'b', buildingLevelId: 'L0' }] })])).not.toBe(base);
    expect(massingEtag([level()], [])).not.toBe(base);
  });
  it('carries its own version and never equals a footprint tag over the same inputs', () => {
    expect(MASSING_ETAG_VERSION).toBe('v1');
    expect(massingEtag([level()], [unit()])).not.toBe(footprintEtag('L0', [unit()]));
  });
});

describe('placementBatchCheck (PATCH /buildings/:id/placements)', () => {
  const current = new Map([['h1', new Date(1000)], ['h2', new Date(2000)]]);
  it('is clean when every item names a unit of the building at its current version', () => {
    expect(placementBatchCheck([{ homeId: 'h1', baseUpdatedAt: new Date(1000) }, { homeId: 'h2', baseUpdatedAt: new Date(2000) }], current)).toEqual({ unknown: [], stale: [] });
  });
  it('names every stale unit and every home that is not a unit of this building, in the order of the items', () => {
    expect(placementBatchCheck([{ homeId: 'h2', baseUpdatedAt: new Date(1) }, { homeId: 'zz', baseUpdatedAt: new Date(1) }, { homeId: 'h1', baseUpdatedAt: new Date(999) }], current))
      .toEqual({ unknown: ['zz'], stale: ['h2', 'h1'] });
  });
});
