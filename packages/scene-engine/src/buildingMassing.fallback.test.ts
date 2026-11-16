import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type * as OffsetRing from './offsetRing';

/**
 * P3-8a Rev 3 R3-1: "a clipping failure falls back (like `closeFootprint`) and never throws". polygon-clipping itself is hard to make
 * throw on demand, so the four clipping entry points of `offsetRing` are switched to throwing here, one at a time.
 */
const failing = vi.hoisted(() => ({ union: false, close: false, offset: false, intersect: false, difference: false }));
vi.mock('./offsetRing', async (importOriginal) => {
  const orig = await importOriginal<typeof OffsetRing>();
  const guard = <A extends unknown[], R>(flag: keyof typeof failing, f: (...a: A) => R) => (...a: A): R => {
    if (failing[flag]) throw new Error(`forced ${flag} failure`);
    return f(...a);
  };
  return {
    ...orig,
    unionMulti: guard('union', orig.unionMulti),
    closeRings: guard('close', orig.closeRings),
    offsetMulti: guard('offset', orig.offsetMulti),
    intersectMulti: guard('intersect', orig.intersectMulti),
    differenceMulti: guard('difference', orig.differenceMulti),
  };
});

const { buildingChecks, buildingLevelOutline, buildingMassing, buildingMeshes, growOutline, unitLevelPrism, unitOverlaps } = await import('./buildingMassing');
const { closeFootprint } = await import('./homeFootprint');
type MultiPoly2 = OffsetRing.MultiPoly2;

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const mp = (...rings: Vec2[][]): MultiPoly2 => rings.map((r) => [r]);
const LEVELS = [{ id: 'L0', kind: 'GROUND', sortOrder: 0, elevation: 0 }, { id: 'L1', kind: 'NORMAL', sortOrder: 1, elevation: 3 }];
const lv = (levelId: string, outline: MultiPoly2, floorY = 0, maxCeiling = 2.7) => ({ levelId, outline, floorY, maxCeiling });
const holed: MultiPoly2 = [[rect(0, 0, 10, 8), rect(3, 3, 5, 5)]];

afterEach(() => {
  for (const k of Object.keys(failing) as (keyof typeof failing)[]) failing[k] = false;
});

describe('clipping failures fall back and never throw', () => {
  it('buildingLevelOutline: a failed union gives the raw outlines, capped, flagged', () => {
    failing.union = true;
    const r = buildingLevelOutline([mp(rect(0, 0, 4, 3)), mp(rect(4.2, 0, 8, 3))]);
    expect(r.fallback).toBe(true);
    expect(r.source).toBe('UNITS');
    expect(r.outline).toHaveLength(2);
  });
  it('buildingLevelOutline: a failed closing gives the union alone, flagged', () => {
    failing.close = true;
    const r = buildingLevelOutline([mp(rect(0, 0, 4, 3)), mp(rect(4.2, 0, 8, 3))]);
    expect(r.fallback).toBe(true);
    expect(r.outline).toHaveLength(2); // the 0.2 m gap was not closed
  });
  it('growOutline: a failed offset on a ring with a hole keeps the un-grown outline, flagged; a simple ring does not need the clipper', () => {
    failing.offset = true;
    const g = growOutline(holed);
    expect(g.fallback).toBe(true);
    expect(g.outline).toHaveLength(1);
    expect(g.outline[0]).toHaveLength(2);
    const simple = growOutline(mp(rect(0, 0, 4, 3)));
    expect(simple.fallback).toBe(false);
  });
  it('unitLevelPrism and buildingMassing still produce prisms, meshes and the fallback flag', () => {
    failing.offset = true;
    failing.union = true;
    const unit = { homeId: 'h', kind: 'FLAT', placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 0, levels: [lv('L0', holed)] };
    const p = unitLevelPrism(unit, unit.levels[0]!);
    expect(p).not.toBeNull();
    expect(p!.fallback).toBe(true);
    const m = buildingMassing({ levels: LEVELS, units: [unit, { ...unit, homeId: 'g', placement: { bx: 20, bz: 0, bRotationY: 0 } }] });
    expect(m.fallback).toBe(true);
    const meshes = buildingMeshes(m);
    expect(meshes.stats.triangles).toBeGreaterThan(0);
    expect(meshes.levels[0]!.ranges.map((r) => r.homeId)).toEqual(['g', 'h']);
  });
  it('unitOverlaps: a pair whose intersection throws is skipped; so is a failed void subtraction', () => {
    const items = [{ homeId: 'a', levelId: 'L0', outline: mp(rect(0, 0, 4, 3)) }, { homeId: 'b', levelId: 'L0', outline: mp(rect(2, 0, 6, 3)) }];
    expect(unitOverlaps(items)).toHaveLength(1);
    failing.intersect = true;
    expect(unitOverlaps(items)).toEqual([]);
    failing.intersect = false;
    failing.difference = true;
    expect(unitOverlaps(items, new Map([['L0', mp(rect(0, 0, 1, 1))]]))).toEqual([]);
  });
  it('buildingChecks survives a failing clipper (no warnings it cannot prove)', () => {
    failing.intersect = true;
    failing.union = true;
    const units = [
      { homeId: 'a', kind: 'FLAT', placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 0, levels: [lv('L0', mp(rect(0, 0, 4, 3)), 0, 5.6)] },
      { homeId: 'b', kind: 'FLAT', placement: { bx: 2, bz: 0, bRotationY: 0 }, by: 0, levels: [lv('L1', mp(rect(0, 0, 4, 3)), 3, 2.7)] },
    ];
    expect(() => buildingChecks({ levels: LEVELS, units })).not.toThrow();
  });
  it('closeFootprint (moved code): a failed union gives the raw polygons, a failed closing the union, both flagged', () => {
    failing.union = true;
    const raw = closeFootprint([rect(0, 0, 4, 3), rect(4.2, 0, 8, 3)]);
    expect(raw.fallback).toBe(true);
    expect(raw.outline).toHaveLength(2);
    failing.union = false;
    failing.close = true;
    const open = closeFootprint([rect(0, 0, 4, 3), rect(4.2, 0, 8, 3)]);
    expect(open.fallback).toBe(true);
    expect(open.outline).toHaveLength(2);
  });
});
