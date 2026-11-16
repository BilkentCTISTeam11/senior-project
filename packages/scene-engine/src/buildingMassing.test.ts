import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import {
  buildingChecks,
  buildingLevelOutline,
  buildingMassing,
  buildingMeshes,
  buildingStoreys,
  combineLevelHeights,
  effectiveNorthAngle,
  growOutline,
  northDirection,
  outlineCentroid,
  placeOutline,
  prismTriangleCount,
  roomSummary,
  syntheticBuilding,
  unitAtFace,
  unitLevelChecks,
  unitLevelHeights,
  unitLevelPrism,
  unitOverlaps,
  CLEAR_HEIGHT_SLAB,
  ELEVATION_TOLERANCE,
  OVERLAP_MIN_AREA,
  SLAB_THICKNESS,
  type BuildingLevelInput,
  type BuildingMeshData,
  type MassingUnit,
  type UnitPlacement,
  type UnitWarning,
} from './buildingMassing';
import { homeViewAngle, ringsViewAngle } from './homeView';
import { homeFramePolygons } from './homeFootprint';
import { multiArea, offsetMulti, unionMulti, type MultiPoly2 } from './offsetRing';
import { WALL_THICKNESS } from './extrude';
import type { HomePlanInput } from './homePlan';

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const mp = (...rings: Vec2[][]): MultiPoly2 => rings.map((r) => [r]);
const at = (bx: number, bz = 0, bRotationY = 0): UnitPlacement => ({ bx, bz, bRotationY });
const LEVELS: BuildingLevelInput[] = [
  { id: 'L0', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'L1', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
  { id: 'L2', kind: 'NORMAL', sortOrder: 2, elevation: 6 },
];
function unit(homeId: string, placement: UnitPlacement | null, levels: MassingUnit['levels'], extra: Partial<MassingUnit> = {}): MassingUnit {
  return { homeId, kind: 'FLAT', placement, by: 0, levels, ...extra };
}
const lv = (levelId: string, outline: MultiPoly2, floorY = 0, maxCeiling = 2.7) => ({ levelId, outline, floorY, maxCeiling });
const codes = (w: UnitWarning[]) => w.map((x) => x.code);

// ───────────────────────────── storeys and heights ─────────────────────────────

describe('buildingStoreys', () => {
  it('orders bottom to top and derives the storey from the next level (top and non-ascending give null)', () => {
    const s = buildingStoreys([
      { id: 'c', kind: 'NORMAL', sortOrder: 2, elevation: 6.3 },
      { id: 'a', kind: 'GROUND', sortOrder: 0, elevation: 0 },
      { id: 'b', kind: 'NORMAL', sortOrder: 1, elevation: 3.1 },
    ]);
    expect(s.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(s[0]!.storey).toBeCloseTo(3.1, 9);
    expect(s[1]!.storey).toBeCloseTo(3.2, 9);
    expect(s[2]!.storey).toBeNull();
    expect(s[0]!.nextId).toBe('b');
    expect(s[2]!.nextId).toBeNull();
    const flat = buildingStoreys([{ id: 'a', kind: 'NORMAL', sortOrder: 0, elevation: 3 }, { id: 'b', kind: 'NORMAL', sortOrder: 1, elevation: 3 }]);
    expect(flat[0]!.storey).toBeNull();
  });
  it('breaks sortOrder ties by elevation then id, and drops a non-finite elevation', () => {
    const s = buildingStoreys([
      { id: 'z', kind: 'NORMAL', sortOrder: 0, elevation: 3 },
      { id: 'y', kind: 'NORMAL', sortOrder: 0, elevation: 0 },
      { id: 'x', kind: 'NORMAL', sortOrder: 0, elevation: Number.NaN },
    ]);
    expect(s.map((x) => x.id)).toEqual(['y', 'z']);
  });
});

describe('unitLevelHeights (floorY = lower median, STAIR_HALL excluded) and combineLevelHeights', () => {
  it('takes the lower median of the room floors, never the mean of two', () => {
    expect(unitLevelHeights([{ floor: 0, ceilingHeight: 2.6 }, { floor: 0.1, ceilingHeight: 2.7 }, { floor: 0.2, ceilingHeight: 2.65 }, { floor: 0.3, ceilingHeight: 2.6 }]))
      .toEqual({ floorY: 0.1, maxCeiling: 2.7 });
  });
  it('lets a STAIR_HALL set neither the floor nor the clear height', () => {
    const h = unitLevelHeights([
      { floor: 0, ceilingHeight: 2.6 },
      { floor: 0, ceilingHeight: 2.6 },
      { floor: 1.4, ceilingHeight: 5.2, kind: 'STAIR_HALL' },
    ]);
    expect(h).toEqual({ floorY: 0, maxCeiling: 2.6 });
    // Only stair halls: they are all there is (as homeShellMeshes does).
    expect(unitLevelHeights([{ floor: 1.4, ceilingHeight: 5.2, kind: 'STAIR_HALL' }])).toEqual({ floorY: 1.4, maxCeiling: 5.2 });
  });
  it('ignores non-finite or non-positive entries and returns null for nothing usable', () => {
    expect(unitLevelHeights([])).toBeNull();
    expect(unitLevelHeights([{ floor: Number.NaN, ceilingHeight: 2.6 }, { floor: 0, ceilingHeight: 0 }])).toBeNull();
    expect(unitLevelHeights([{ floor: Number.NaN, ceilingHeight: 2.6 }, { floor: 0.2, ceilingHeight: 2.5 }])).toEqual({ floorY: 0.2, maxCeiling: 2.5 });
  });
  it('combines home levels mapped to one building level: lowest floor to highest top', () => {
    const c = combineLevelHeights([{ floorY: 0, maxCeiling: 2.7 }, { floorY: 1.2, maxCeiling: 2.7 }])!;
    expect(c.floorY).toBe(0);
    expect(c.maxCeiling).toBeCloseTo(3.9, 12);
    expect(combineLevelHeights([])).toBeNull();
  });
});

describe('unitLevelPrism (floor and top at the unit\'s own height)', () => {
  const outline = mp(rect(0, 0, 4, 3));
  it('spans by + floorY to by + floorY + maxCeiling, not the building level', () => {
    const p = unitLevelPrism(unit('h', at(10, 20), [], { by: 0.5 }), lv('L1', outline, 2.4, 2.7))!;
    expect(p.y0).toBeCloseTo(2.9, 12);
    expect(p.y1).toBeCloseTo(5.6, 12);
  });
  it('puts the INNER outline in the building frame and extrudes the outline grown by WALL_THICKNESS', () => {
    const p = unitLevelPrism(unit('h', at(10, 20), []), lv('L0', outline))!;
    expect(p.outline[0]![0]).toEqual(rect(10, 20, 14, 23));
    const xs = p.grown[0]![0]!.map((v) => v[0]);
    const zs = p.grown[0]![0]!.map((v) => v[1]);
    expect(Math.min(...xs)).toBeCloseTo(10 - WALL_THICKNESS, 9);
    expect(Math.max(...xs)).toBeCloseTo(14 + WALL_THICKNESS, 9);
    expect(Math.min(...zs)).toBeCloseTo(20 - WALL_THICKNESS, 9);
    expect(Math.max(...zs)).toBeCloseTo(23 + WALL_THICKNESS, 9);
  });
  it('is null for an unplaced unit, no outline, a non-finite pose or height, or a non-positive ceiling', () => {
    expect(unitLevelPrism(unit('h', null, []), lv('L0', outline))).toBeNull();
    expect(unitLevelPrism(unit('h', at(0), []), lv('L0', []))).toBeNull();
    expect(unitLevelPrism(unit('h', { bx: Number.NaN, bz: 0, bRotationY: 0 }, []), lv('L0', outline))).toBeNull();
    expect(unitLevelPrism(unit('h', at(0), [], { by: Number.NaN }), lv('L0', outline))).toBeNull();
    expect(unitLevelPrism(unit('h', at(0), []), lv('L0', outline, 0, 0))).toBeNull();
  });
});

// ───────────────────────────── the 0.20 m party wall ─────────────────────────────

describe('party wall: units 0.20 m apart touch after the 0.10 grow', () => {
  const a = unit('a', at(0), [lv('L0', mp(rect(0, 0, 4, 3)))]);
  const b = unit('b', at(4.2), [lv('L0', mp(rect(0, 0, 4, 3)))]);
  it('the two grown prisms meet at the middle of the gap', () => {
    const pa = unitLevelPrism(a, a.levels[0]!)!;
    const pb = unitLevelPrism(b, b.levels[0]!)!;
    const maxA = Math.max(...pa.grown[0]![0]!.map((v) => v[0]));
    const minB = Math.min(...pb.grown[0]![0]!.map((v) => v[0]));
    expect(maxA).toBeCloseTo(4.1, 9);
    expect(minB).toBeCloseTo(4.1, 9);
    expect(Math.abs(maxA - minB)).toBeLessThan(1e-9);
  });
  it('the level outline is ONE closed block (no slit) and so is the grown shell; a 0.6 m gap stays two', () => {
    const m = buildingMassing({ levels: LEVELS, units: [a, b] });
    expect(m.levels[0]!.outline.outline).toHaveLength(1);
    expect(m.levels[0]!.outline.outline[0]).toHaveLength(1);
    expect(m.levels[0]!.shell).toHaveLength(1);
    expect(multiArea(m.levels[0]!.shell)).toBeGreaterThan((4 + 4.2 + 0.2) * (3 + 0.2) - 1e-6);
    const far = buildingMassing({ levels: LEVELS, units: [a, unit('c', at(4.6), [lv('L0', mp(rect(0, 0, 4, 3)))])] });
    expect(far.levels[0]!.outline.outline).toHaveLength(2);
  });
});

describe('buildingLevelOutline', () => {
  it('unions two units in the building frame (closed, capped, tagged UNITS)', () => {
    const r = buildingLevelOutline([mp(rect(0, 0, 4, 3)), mp(rect(4.2, 0, 8, 3))]);
    expect(r.source).toBe('UNITS');
    expect(r.fallback).toBe(false);
    expect(r.outline).toHaveLength(1);
    expect(multiArea(r.outline)).toBeGreaterThan(4 * 3 + 3.8 * 3);
  });
  it('is empty for no units, keeps a hole (a courtyard) and honours close = 0', () => {
    expect(buildingLevelOutline([])).toEqual({ outline: [], source: 'UNITS', fallback: false });
    const ring = buildingLevelOutline([mp(rect(0, 0, 10, 1)), mp(rect(0, 9, 10, 10)), mp(rect(0, 1, 1, 9)), mp(rect(9, 1, 10, 9))]);
    expect(ring.outline).toHaveLength(1);
    expect(ring.outline[0]).toHaveLength(2); // outer ring + the courtyard
    const open = buildingLevelOutline([mp(rect(0, 0, 4, 3)), mp(rect(4.2, 0, 8, 3))], { close: 0 });
    expect(open.outline).toHaveLength(2); // without closing the 0.2 m gap stays
  });
  it('caps the vertex count', () => {
    const circle = Array.from({ length: 400 }, (_, i) => [10 * Math.cos((i / 400) * 2 * Math.PI), 10 * Math.sin((i / 400) * 2 * Math.PI)] as Vec2);
    const r = buildingLevelOutline([mp(circle)]);
    expect(r.outline[0]![0]!.length).toBeLessThanOrEqual(32);
    expect(buildingLevelOutline([mp(circle)], { vertexCap: 64 }).outline[0]![0]!.length).toBeLessThanOrEqual(64);
  });
});

// ───────────────────────────── massing value ─────────────────────────────

describe('buildingMassing', () => {
  const rectOutline = mp(rect(0, 0, 4, 3));
  const units = [
    unit('b', at(10), [lv('L0', rectOutline), lv('L1', rectOutline, 3, 2.7)]),
    unit('a', at(0), [lv('L0', rectOutline)]),
    unit('free', null, [lv('L0', rectOutline)]),
    unit('ghost', at(20), [lv('NOPE', rectOutline)]),
  ];
  const m = buildingMassing({ levels: LEVELS, units });
  it('lists levels bottom to top with slabs, storey ranges and one roof slab on the highest level with a footprint', () => {
    expect(m.levels.map((l) => l.id)).toEqual(['L0', 'L1', 'L2']);
    expect(m.levels[0]!.slab).toEqual({ y0: -SLAB_THICKNESS, y1: 0 });
    expect(m.levels[1]!.slab).toEqual({ y0: 3 - SLAB_THICKNESS, y1: 3 });
    expect([m.levels[0]!.y0, m.levels[0]!.y1]).toEqual([0, 3]);
    expect(m.levels[0]!.roof).toBeNull();
    // The top level has no unit here, so no outline: the roof sits on the highest level that has a footprint (L1, see roofEmptyTopLevel.test.ts).
    expect(m.levels[1]!.roof).toEqual({ y0: 5.7, y1: 5.7 + SLAB_THICKNESS });
    expect(m.levels[2]!.roof).toBeNull();
    const withTop = buildingMassing({ levels: LEVELS, units: [unit('t', at(0), [lv('L2', rectOutline, 6, 2.7)])] });
    expect(withTop.levels[2]!.roof).toEqual({ y0: 8.7, y1: 8.7 + SLAB_THICKNESS });
    expect(withTop.levels[2]!.y1).toBeCloseTo(8.7, 12); // storey unknown on top: the highest prism top
  });
  it('keeps only placed units on known levels, sorted by home id (input order does not matter)', () => {
    expect(m.levels[0]!.prisms.map((p) => p.homeId)).toEqual(['a', 'b']);
    expect(m.levels[1]!.prisms.map((p) => p.homeId)).toEqual(['b']);
    const reversed = buildingMassing({ levels: [...LEVELS].reverse(), units: [...units].reverse() });
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(m));
  });
  it('shows a height mismatch instead of snapping: the prism keeps by + floorY', () => {
    const off = buildingMassing({ levels: LEVELS, units: [unit('o', at(0), [lv('L1', rectOutline, 2.5, 2.7)], { by: 0.2 })] });
    expect(off.levels[1]!.prisms[0]!.y0).toBeCloseTo(2.7, 12);
  });
  it('is deterministic', () => {
    expect(JSON.stringify(buildingMassing({ levels: LEVELS, units }))).toBe(JSON.stringify(m));
  });
});

// ───────────────────────────── warnings ─────────────────────────────

describe('unitLevelChecks: ELEVATION_MISMATCH at the 0.10 boundary', () => {
  const oneLevel = (by: number, floorY: number) => unitLevelChecks(unit('h', at(0), [lv('L1', mp(rect(0, 0, 4, 3)), floorY, 2.6)], { by }), LEVELS);
  it('0.10 itself is silent (also as a sum that carries float noise), 0.11 warns, either direction', () => {
    expect(codes(oneLevel(0, 2.9))).toEqual([]); // 2.9 - 3 = -0.10000000000000009
    expect(codes(oneLevel(2.7, 0.4))).toEqual([]); // 3.1 - 3
    expect(codes(oneLevel(0, 3))).toEqual([]);
    const low = oneLevel(0, 2.89);
    expect(codes(low)).toEqual(['ELEVATION_MISMATCH']);
    expect(low[0]!.value).toBeCloseTo(-0.11, 9);
    expect(low[0]!.limit).toBe(ELEVATION_TOLERANCE);
    expect(codes(oneLevel(0, 3.11))).toEqual(['ELEVATION_MISMATCH']);
    expect(codes(oneLevel(0.11, 3))).toEqual(['ELEVATION_MISMATCH']);
  });
  it('uses `by + floorY`, so a unit lifted by `by` is judged at its real height', () => {
    expect(codes(oneLevel(3, 0))).toEqual([]);
    expect(codes(oneLevel(3.2, 0))).toEqual(['ELEVATION_MISMATCH']);
  });
});

describe('unitLevelChecks: CLEAR_HEIGHT (storey - 0.20)', () => {
  const check = (ceiling: number, levels: BuildingLevelInput[] = LEVELS, levelId = 'L0') =>
    unitLevelChecks(unit('h', at(0), [lv(levelId, mp(rect(0, 0, 4, 3)), levels.find((l) => l.id === levelId)!.elevation, ceiling)]), levels);
  it('2.80 on a 3.00 storey is silent, 2.85 warns, with value and limit', () => {
    expect(codes(check(2.8))).toEqual([]);
    const w = check(2.85);
    expect(codes(w)).toEqual(['CLEAR_HEIGHT']);
    expect(w[0]).toMatchObject({ levelId: 'L0', value: 2.85 });
    expect(w[0]!.limit).toBeCloseTo(3 - CLEAR_HEIGHT_SLAB, 12);
  });
  it('the limit stays silent when the storey is a sum with float noise (4.1 - 1.1)', () => {
    const noisy: BuildingLevelInput[] = [{ id: 'A', kind: 'NORMAL', sortOrder: 0, elevation: 1.1 }, { id: 'B', kind: 'NORMAL', sortOrder: 1, elevation: 4.1 }];
    expect(4.1 - 1.1).not.toBe(3);
    expect(4.1 - 1.1 - CLEAR_HEIGHT_SLAB).toBeLessThan(2.8); // without the slack 2.80 would warn
    expect(codes(check(2.8, noisy, 'A'))).toEqual([]);
    expect(codes(check(2.81, noisy, 'A'))).toEqual(['CLEAR_HEIGHT']);
  });
  it('is skipped on the top level and when the next level is a MEZZANINE', () => {
    expect(codes(check(9, LEVELS, 'L2'))).toEqual([]);
    const mezz: BuildingLevelInput[] = [LEVELS[0]!, { id: 'M', kind: 'MEZZANINE', sortOrder: 1, elevation: 2.2 }, { id: 'L2', kind: 'NORMAL', sortOrder: 2, elevation: 5 }];
    expect(codes(check(2.95, mezz, 'L0'))).toEqual([]);
    // The mezzanine's own storey (2.2 -> 5.0 = 2.8) is checked as usual.
    expect(codes(check(2.7, mezz, 'M'))).toEqual(['CLEAR_HEIGHT']);
  });
});

describe('unitLevelChecks: UNMAPPED_LEVEL', () => {
  it('flags home levels without a mapping and mappings to a building level that does not exist', () => {
    const w = unitLevelChecks(unit('h', at(0), [lv('GONE', mp(rect(0, 0, 4, 3)))], { unmappedHomeLevelIds: ['hl-9'] }), LEVELS);
    expect(w).toEqual([{ code: 'UNMAPPED_LEVEL', levelId: 'GONE' }, { code: 'UNMAPPED_LEVEL', homeLevelId: 'hl-9' }]);
    expect(unitLevelChecks(unit('h', at(0), [lv('L0', mp(rect(0, 0, 4, 3)))]), LEVELS)).toEqual([]);
  });
});

describe('unitOverlaps and OVERLAP in buildingChecks', () => {
  const item = (homeId: string, levelId: string, x0: number, z0: number, x1: number, z1: number) => ({ homeId, levelId, outline: mp(rect(x0, z0, x1, z1)) });
  it('a sliver under 0.05 m2 is silent, exactly 0.05 is silent, 0.06 warns', () => {
    expect(unitOverlaps([item('a', 'L0', 0, 0, 4, 3), item('b', 'L0', 3.8, 2.8, 8, 6)])).toEqual([]); // 0.2 x 0.2 = 0.04
    expect(unitOverlaps([item('a', 'L0', 0, 0, 4, 3), item('b', 'L0', 3.75, 2.8, 8, 6)])).toEqual([]); // 0.25 x 0.2 = 0.05
    const six = unitOverlaps([item('a', 'L0', 0, 0, 4, 3), item('b', 'L0', 3.7, 2.8, 8, 6)]);
    expect(six).toHaveLength(1);
    expect(six[0]!.area).toBeCloseTo(0.06, 9);
    expect(OVERLAP_MIN_AREA).toBe(0.05);
  });
  it('gives the right area for a real overlap and ignores other levels and the same home', () => {
    const o = unitOverlaps([item('a', 'L0', 0, 0, 4, 3), item('b', 'L0', 3, 1, 7, 4), item('c', 'L1', 0, 0, 4, 3)]);
    expect(unitOverlaps([item('a', 'L0', 0, 0, 4, 3), item('a', 'L0', 0, 0, 4, 3)])).toEqual([]);
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ levelId: 'L0', a: 'a', b: 'b' });
    expect(o[0]!.area).toBeCloseTo(2, 9); // x 3-4, z 1-3
  });
  it('units 0.20 m apart (the party wall) do not overlap', () => {
    expect(unitOverlaps([item('a', 'L0', 0, 0, 4, 3), item('b', 'L0', 4.2, 0, 8, 3)])).toEqual([]);
  });
  const stackedPair = (ceilingBelow: number) => {
    const tall = unit('tall', at(0), [lv('L0', mp(rect(0, 0, 4, 4)), 0, ceilingBelow)]);
    const b = unit('b', at(0), [lv('L1', mp(rect(0, 0, 3, 3)), 3, 2.7)]);
    const c = unit('c', at(0), [lv('L1', mp(rect(1, 1, 4, 4)), 3, 2.7)]);
    return buildingChecks({ levels: LEVELS, units: [tall, b, c] }).byUnit;
  };
  it('a double-height unit voids its footprint on the level above (no OVERLAP there); a normal one does not', () => {
    const normal = stackedPair(2.7);
    expect(codes(normal.b!)).toContain('OVERLAP');
    expect(codes(normal.c!)).toContain('OVERLAP');
    const dbl = stackedPair(5.6);
    expect(codes(dbl.b!)).not.toContain('OVERLAP');
    expect(codes(dbl.c!)).not.toContain('OVERLAP');
    // Top only slightly above the next floor (within the 0.10 tolerance) is not a double height.
    expect(codes(stackedPair(3.1).b!)).toContain('OVERLAP');
    expect(codes(stackedPair(3.11).b!)).not.toContain('OVERLAP');
  });
  it('an overlap outside the void still warns, and both units carry the warning with the other id', () => {
    const tall = unit('tall', at(0), [lv('L0', mp(rect(0, 0, 2, 2)), 0, 5.6)]);
    const b = unit('b', at(0), [lv('L1', mp(rect(0, 0, 6, 3)), 3, 2.7)]);
    const c = unit('c', at(0), [lv('L1', mp(rect(1, 1, 7, 4)), 3, 2.7)]);
    const w = buildingChecks({ levels: LEVELS, units: [tall, b, c] }).byUnit;
    const ob = w.b!.find((x) => x.code === 'OVERLAP')!;
    expect(ob.otherHomeId).toBe('c');
    expect(w.c!.find((x) => x.code === 'OVERLAP')!.otherHomeId).toBe('b');
    expect(ob.value).toBeCloseTo(5 * 2 - 1 * 1, 9); // overlap x1-6, z1-3 = 10, minus the void x1-2, z1-2
    expect(codes(w.tall!)).not.toContain('OVERLAP');
    // A double-height unit is also asked to "check the figure" (CLEAR_HEIGHT), as the spec's rule reads.
    expect(codes(w.tall!)).toEqual(['CLEAR_HEIGHT']);
  });
  it('unplaced units never overlap; every unit has an entry', () => {
    const w = buildingChecks({ levels: LEVELS, units: [unit('a', null, [lv('L0', mp(rect(0, 0, 4, 3)))]), unit('b', at(0), [lv('L0', mp(rect(0, 0, 4, 3)))])] }).byUnit;
    expect(w).toEqual({ a: [], b: [] });
  });
});

// ───────────────────────────── summaries ─────────────────────────────

describe('roomSummary', () => {
  it('3+1, 2+1, 1+0 (one bedroom, no living), KIDS counts as a room, STUDY and the rest are ignored', () => {
    expect(roomSummary(['BEDROOM', 'BEDROOM', 'KIDS', 'LIVING', 'KITCHEN', 'BATHROOM', 'WC', 'HALLWAY'])).toEqual({ rooms: 3, salons: 1, label: '3+1' });
    expect(roomSummary(['BEDROOM', 'KIDS', 'LIVING'])).toMatchObject({ label: '2+1' });
    expect(roomSummary(['BEDROOM'])).toMatchObject({ rooms: 1, salons: 0, label: '1+0' });
    expect(roomSummary(['KIDS', 'KIDS', 'LIVING'])).toMatchObject({ label: '2+1' });
    expect(roomSummary(['BEDROOM', 'LIVING', 'STUDY', 'STUDY'])).toMatchObject({ label: '1+1' });
  });
  it('is null when there is neither a room nor a salon; null and unknown types are ignored', () => {
    expect(roomSummary([])).toBeNull();
    expect(roomSummary(['KITCHEN', 'BATHROOM', 'STUDY', null, undefined, 'WEIRD'])).toBeNull();
    expect(roomSummary(['BEDROOM', null])).toMatchObject({ label: '1+0' });
  });
  it('a LIVING-only scan reads 0+1 (Q1: no studio inference, no override in v1)', () => {
    expect(roomSummary(['LIVING'])).toEqual({ rooms: 0, salons: 1, label: '0+1' });
  });
});

// ───────────────────────────── view angle, centroid, north ─────────────────────────────

describe('ringsViewAngle equals homeViewAngle for the same home', () => {
  const room = (id: string, poly: Vec2[], x: number, z: number, rotationY: number) => ({
    id, levelId: 'l1', kind: 'ROOM', roomType: null, x, z, rotationY, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: poly, openings: [], structureOpenings: [], structures: [], invalid: false },
  });
  const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
  for (const turn of [0, 0.3, -0.27, 0.9, 1.4, 3.1]) {
    it(`rotationY ${turn}`, () => {
      const spaces = [room('a', rect(0, 0, 5, 4), 2, 1, turn), room('b', L, -7, 3, turn)];
      const input: HomePlanInput = { levels: [{ id: 'l1', sortOrder: 0, elevation: 0 }], spaces, connections: [] };
      const rows = spaces.map((s) => ({ floorPolygon: s.room.floorPolygon, x: s.x, z: s.z, rotationY: s.rotationY }));
      expect(ringsViewAngle(homeFramePolygons(rows))).toBe(homeViewAngle(input));
      expect(Math.abs(homeViewAngle(input))).toBeLessThanOrEqual(Math.PI / 4);
    });
  }
  it('skips rings that are too short or not finite, and gives 0 for nothing', () => {
    expect(ringsViewAngle([])).toBe(0);
    expect(ringsViewAngle([[[0, 0], [1, 1]], [[0, 0], [Number.NaN, 1], [1, 1]]])).toBe(0);
  });
});

describe('outlineCentroid', () => {
  it('is the area centroid: rectangle, L shape, and a hole is subtracted; ring winding does not matter', () => {
    expect(outlineCentroid(mp(rect(0, 0, 4, 2)))).toEqual([2, 1]);
    expect(outlineCentroid(mp(rect(0, 0, 4, 2).reverse()))).toEqual([2, 1]);
    const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]]; // 6x2 + 3x3
    const c = outlineCentroid(mp(L))!;
    expect(c[0]).toBeCloseTo((12 * 3 + 9 * 1.5) / 21, 9);
    expect(c[1]).toBeCloseTo((12 * 1 + 9 * 3.5) / 21, 9);
    // 10x10 with a 2x2 hole at the +x end: the centroid moves to -x.
    const holed: MultiPoly2 = [[rect(0, 0, 10, 10), rect(7, 4, 9, 6)]];
    const h = outlineCentroid(holed)!;
    expect(h[0]).toBeCloseTo((100 * 5 - 4 * 8) / 96, 9);
    expect(h[1]).toBeCloseTo(5, 9);
  });
  it('is null for no area', () => {
    expect(outlineCentroid([])).toBeNull();
    expect(outlineCentroid(mp([[0, 0], [1, 1], [2, 2]]))).toBeNull();
  });
});

describe('effectiveNorthAngle', () => {
  it('building.northAngle wins, then the home\'s, then null (non-finite counts as unset)', () => {
    expect(effectiveNorthAngle({ northAngle: 0.5 }, { northAngle: 1 })).toBe(0.5);
    expect(effectiveNorthAngle({ northAngle: 0 }, { northAngle: 1 })).toBe(0);
    expect(effectiveNorthAngle({ northAngle: null }, { northAngle: 1 })).toBe(1);
    expect(effectiveNorthAngle(null, { northAngle: 1 })).toBe(1);
    expect(effectiveNorthAngle(undefined, null)).toBeNull();
    expect(effectiveNorthAngle({ northAngle: Number.NaN }, { northAngle: Number.POSITIVE_INFINITY })).toBeNull();
  });
  it('northDirection: 0 is plan-up (-z), a positive angle turns counter-clockwise on screen (towards -x)', () => {
    const [x0, z0] = northDirection(0);
    expect(x0).toBeCloseTo(0, 12);
    expect(z0).toBeCloseTo(-1, 12);
    const [x1, z1] = northDirection(Math.PI / 2);
    expect(x1).toBeCloseTo(-1, 12);
    expect(z1).toBeCloseTo(0, 12);
  });
  it('for a home-frame sheet the building angle is turned back by the unit\'s rotation (sign pinned with vectors)', () => {
    for (const rot of [0, 0.4, -1.1, 2.9, Math.PI / 2]) {
      for (const north of [0, 0.7, -2.2, 3]) {
        const homeAngle = effectiveNorthAngle({ northAngle: north }, null, { unitRotationY: rot })!;
        // Independent route: north in the building frame, moved into the home frame by the inverse of the placement.
        const inBuilding = northDirection(north);
        const inHome = rotateY(inBuilding, -rot);
        const drawn = northDirection(homeAngle);
        expect(drawn[0]).toBeCloseTo(inHome[0], 9);
        expect(drawn[1]).toBeCloseTo(inHome[1], 9);
        expect(homeAngle).toBeGreaterThan(-Math.PI - 1e-12);
        expect(homeAngle).toBeLessThanOrEqual(Math.PI + 1e-12);
      }
    }
    // The home's own angle is already in its frame.
    expect(effectiveNorthAngle({ northAngle: null }, { northAngle: 0.3 }, { unitRotationY: 1 })).toBe(0.3);
  });
});

// ───────────────────────────── meshes ─────────────────────────────

type V3 = [number, number, number];
const verts = (m: BuildingMeshData, t: number): V3[] => [0, 1, 2].map((k) => {
  const i = m.indices[t * 3 + k]! * 3;
  return [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!] as V3;
});
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalOf = (m: BuildingMeshData, t: number): V3 => {
  const [a, b, c] = verts(m, t);
  const n = cross3(sub3(b!, a!), sub3(c!, a!));
  const l = Math.hypot(...n);
  return [n[0] / l, n[1] / l, n[2] / l];
};

describe('prism meshes: triangle counts, winding and normals', () => {
  const ngon = (n: number, w = 10, h = 8): Vec2[] => Array.from({ length: n }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    return [w / 2 + (w / 2) * Math.cos(t), h / 2 + (h / 2) * Math.sin(t)] as Vec2;
  });
  for (const n of [4, 6, 12, 20, 32, 64]) {
    it(`a hole-free ${n}-vertex prism has 3n - 2 = ${3 * n - 2} triangles`, () => {
      const pts = n === 4 ? rect(0, 0, 4, 3) : ngon(n);
      const m = buildingMassing({ levels: LEVELS, units: [unit('a', at(0), [lv('L0', mp(pts))])] }, { close: 0 });
      const prism = m.levels[0]!.prisms[0]!;
      expect(prism.grown).toHaveLength(1);
      expect(prism.grown[0]).toHaveLength(1);
      const grownN = prism.grown[0]![0]!.length;
      const meshes = buildingMeshes(m);
      const range = meshes.levels[0]!.ranges[0]!;
      expect(range.triCount).toBe(3 * grownN - 2);
      expect(range.triCount).toBe(prismTriangleCount(prism.grown[0]!));
      expect(grownN).toBe(n); // the mitre grow keeps the vertex count of a convex ring
    });
  }
  it('with a hole: 2 * V side triangles (outer and hole walls) + V + 2h - 2 for the top', () => {
    const holed: MultiPoly2 = [[rect(0, 0, 10, 8), rect(3, 3, 5, 5)]];
    const m = buildingMassing({ levels: LEVELS, units: [unit('a', at(0), [lv('L0', holed)])] }, { close: 0 });
    const poly = m.levels[0]!.prisms[0]!.grown[0]!;
    expect(poly).toHaveLength(2);
    const total = poly.reduce((s, r) => s + r.length, 0);
    const meshes = buildingMeshes(m);
    expect(meshes.levels[0]!.ranges[0]!.triCount).toBe(2 * total + (total + 2 * 1 - 2));
    expect(prismTriangleCount(poly)).toBe(meshes.levels[0]!.ranges[0]!.triCount);
  });
  it('every triangle\'s winding matches its stored normal: tops +y, sides away from the prism, slab bottoms -y', () => {
    const m = buildingMassing({ levels: LEVELS, units: [
      unit('a', at(0), [lv('L0', mp(rect(0, 0, 4, 3)))]),
      unit('b', at(4.2), [lv('L0', [[rect(0, 0, 6, 6), rect(2, 2, 4, 4)]])]),
      unit('t', at(0), [lv('L2', mp(rect(0, 0, 4, 3)), 6, 2.7)]),
    ] });
    const meshes = buildingMeshes(m);
    for (const lm of meshes.levels) {
      for (const mesh of [lm.units, lm.slab]) {
        for (let t = 0; t < mesh.indices.length / 3; t++) {
          const g = normalOf(mesh, t);
          const [va] = verts(mesh, t);
          const i0 = mesh.indices[t * 3]! * 3;
          const stored: V3 = [mesh.normals[i0]!, mesh.normals[i0 + 1]!, mesh.normals[i0 + 2]!];
          expect(dot3(g, stored)).toBeGreaterThan(0.999);
          expect(va).toBeDefined();
        }
      }
    }
    // Sides of the solid prism 'a' (no hole): the normal points away from the prism's centre.
    const lm = meshes.levels[0]!;
    const r = lm.ranges.find((x) => x.homeId === 'a')!;
    const centre: V3 = [2, 1.35, 1.5];
    let sides = 0, tops = 0;
    for (let t = r.triStart; t < r.triStart + r.triCount; t++) {
      const g = normalOf(lm.units, t);
      const [p] = verts(lm.units, t);
      if (Math.abs(g[1]) > 0.99) {
        expect(g[1]).toBeGreaterThan(0);
        tops++;
      } else {
        expect(dot3(g, sub3(p!, centre))).toBeGreaterThan(0);
        sides++;
      }
    }
    expect([sides, tops]).toEqual([8, 2]);
    // The slab has up AND down caps.
    const ys = new Set<number>();
    for (let t = 0; t < lm.slab.indices.length / 3; t++) ys.add(Math.round(normalOf(lm.slab, t)[1]! * 10));
    expect([...ys].sort()).toEqual([-10, 0, 10]);
  });
  it('edge lines: a top and a bottom segment per ring edge', () => {
    const m = buildingMassing({ levels: LEVELS, units: [unit('a', at(0), [lv('L0', mp(rect(0, 0, 4, 3)))])] });
    expect(buildingMeshes(m).levels[0]!.edges.length).toBe(12 * 4);
  });
  it('colours the prisms by unit kind (one rgb per vertex) and gives unknown kinds the neutral colour', () => {
    const shop = unit('s', at(0), [lv('L0', mp(rect(0, 0, 4, 3)))], { kind: 'SHOP' });
    const odd = unit('o', at(10), [lv('L0', mp(rect(0, 0, 4, 3)))], { kind: 'WEIRD' });
    const meshes = buildingMeshes(buildingMassing({ levels: LEVELS, units: [shop, odd] }));
    const um = meshes.levels[0]!.units;
    expect(um.colors.length).toBe(um.positions.length);
    expect(new Set(Array.from(um.colors.slice(0, 3)))).not.toEqual(new Set(Array.from(um.colors.slice(um.colors.length - 3))));
  });
});

describe('the face-range table', () => {
  const sb = syntheticBuilding(50, 8, 3);
  const massing = buildingMassing(sb);
  const meshes = buildingMeshes(massing);
  it('partitions every level\'s triangles with no gap and no overlap, in prism order', () => {
    for (const lm of meshes.levels) {
      let next = 0;
      for (const r of lm.ranges) {
        expect(r.triStart).toBe(next);
        expect(r.triCount).toBeGreaterThan(0);
        next += r.triCount;
      }
      expect(next).toBe(lm.units.indices.length / 3);
      expect(unitAtFace(lm.ranges, next)).toBeNull();
      expect(unitAtFace(lm.ranges, -1)).toBeNull();
      expect(unitAtFace(lm.ranges, 1.5)).toBeNull();
    }
  });
  it('maps EVERY face to the right unit: all its vertices lie inside that unit\'s grown prism', () => {
    let faces = 0;
    meshes.levels.forEach((lm, li) => {
      const prisms = new Map(massing.levels[li]!.prisms.map((p) => [p.homeId, p]));
      for (let t = 0; t < lm.units.indices.length / 3; t++) {
        const owner = unitAtFace(lm.ranges, t);
        expect(owner).not.toBeNull();
        const prism = prisms.get(owner!)!;
        const xs = prism.grown.flatMap((p) => p[0]!.map((v) => v[0]));
        const zs = prism.grown.flatMap((p) => p[0]!.map((v) => v[1]));
        for (const [x, y, z] of verts(lm.units, t)) {
          expect(x).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-3);
          expect(x).toBeLessThanOrEqual(Math.max(...xs) + 1e-3);
          expect(z).toBeGreaterThanOrEqual(Math.min(...zs) - 1e-3);
          expect(z).toBeLessThanOrEqual(Math.max(...zs) + 1e-3);
          expect(y).toBeGreaterThanOrEqual(prism.y0 - 1e-3);
          expect(y).toBeLessThanOrEqual(prism.y1 + 1e-3);
        }
        faces++;
      }
    });
    expect(faces).toBeGreaterThan(1000);
  });
  it('two neighbouring units never share a range: each face belongs to the unit whose box holds its centroid', () => {
    for (const lm of meshes.levels) {
      for (const r of lm.ranges) {
        const owners = new Set<string>();
        for (let t = r.triStart; t < r.triStart + r.triCount; t++) owners.add(unitAtFace(lm.ranges, t)!);
        expect([...owners]).toEqual([r.homeId]);
      }
    }
  });
});

describe('a rigid move of a unit\'s placement moves its prism congruently', () => {
  const holed: MultiPoly2 = [[[[0, 0], [10, 0], [10, 8], [5, 8], [5, 5], [0, 5]], [[2, 1.5], [2, 3.5], [4, 3.5], [4, 1.5]]]];
  const base = at(3, -2, 0.4);
  const turn = 0.7, t: Vec2 = [5, -3], pivot: Vec2 = [1, 2];
  // T(b) = R(turn)(b - pivot) + pivot + t in the building frame, as a pose update: rotation adds, position rotates about the pivot.
  const T = (p: Vec2): Vec2 => {
    const [x, z] = rotateY([p[0] - pivot[0], p[1] - pivot[1]], turn);
    return [x + pivot[0] + t[0], z + pivot[1] + t[1]];
  };
  const [px, pz] = rotateY([base.bx - pivot[0], base.bz - pivot[1]], turn);
  const moved: UnitPlacement = { bx: px + pivot[0] + t[0], bz: pz + pivot[1] + t[1], bRotationY: base.bRotationY + turn };
  const prismOf = (pl: UnitPlacement) => unitLevelPrism(unit('h', pl, []), lv('L1', holed, 3, 2.7))!;
  const a = prismOf(base), b = prismOf(moved);
  it('every vertex of the moved prism is the rigid image of the original (same order, 1e-9)', () => {
    expect(b.grown.length).toBe(a.grown.length);
    a.grown.forEach((poly, i) => poly.forEach((ring, r) => ring.forEach((v, k) => {
      const w = T(v);
      expect(b.grown[i]![r]![k]![0]).toBeCloseTo(w[0], 9);
      expect(b.grown[i]![r]![k]![1]).toBeCloseTo(w[1], 9);
    })));
    expect(b.y0).toBe(a.y0);
    expect(b.y1).toBe(a.y1);
    expect(multiArea(b.grown)).toBeCloseTo(multiArea(a.grown), 9);
    expect(multiArea(b.outline)).toBeCloseTo(multiArea(a.outline), 9);
  });
  it('the merged mesh has the same triangle count and the same vertex set under the same rigid motion (Float32 tolerance)', () => {
    const mk = (pl: UnitPlacement) => buildingMeshes(buildingMassing({ levels: LEVELS, units: [unit('h', pl, [lv('L1', holed, 3, 2.7)])] }, { close: 0 })).levels[1]!;
    const m1 = mk(base), m2 = mk(moved);
    expect(m2.units.indices.length).toBe(m1.units.indices.length);
    expect(m2.ranges).toEqual(m1.ranges);
    // Prisms are identical in the home frame, so the vertex ORDER is the same too: compare index by index.
    const n = m1.units.positions.length / 3;
    for (let i = 0; i < n; i++) {
      const w = T([m1.units.positions[i * 3]!, m1.units.positions[i * 3 + 2]!]);
      expect(m2.units.positions[i * 3]!).toBeCloseTo(w[0], 3);
      expect(m2.units.positions[i * 3 + 1]!).toBeCloseTo(m1.units.positions[i * 3 + 1]!, 5);
      expect(m2.units.positions[i * 3 + 2]!).toBeCloseTo(w[1], 3);
    }
    expect(Array.from(m2.units.indices)).toEqual(Array.from(m1.units.indices));
  });
  it('a pure translation moves every vertex by exactly the offset', () => {
    const a2 = prismOf(at(0, 0, 0.9)), b2 = prismOf(at(7, -4, 0.9));
    a2.grown.forEach((poly, i) => poly.forEach((ring, r) => ring.forEach((v, k) => {
      expect(b2.grown[i]![r]![k]![0]).toBeCloseTo(v[0] + 7, 12);
      expect(b2.grown[i]![r]![k]![1]).toBeCloseTo(v[1] - 4, 12);
    })));
  });
  it('placeOutline keeps the orientation of every ring', () => {
    const placed = placeOutline(mp(rect(0, 0, 4, 3)), at(1, 2, 2.2));
    const ring = placed[0]![0]!;
    let s = 0;
    for (let i = 0; i < ring.length; i++) { const p = ring[i]!, q = ring[(i + 1) % ring.length]!; s += p[0] * q[1] - q[0] * p[1]; }
    expect(s).toBeGreaterThan(0);
  });
});

describe('growOutline', () => {
  const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
  const turned = (poly: Vec2[], a: number): Vec2[] => poly.map((p) => rotateY(p, a) as Vec2);
  it('the fast path (plain mitre offset) gives the same region as the exact offsetMulti on rectangles, L shapes and turned rooms', () => {
    for (const ring of [rect(0, 0, 4, 3), L, turned(L, 0.37), turned(rect(0, 0, 5, 2), 1.1)]) {
      const g = growOutline(mp(ring));
      expect(g.fallback).toBe(false);
      expect(multiArea(g.outline)).toBeCloseTo(multiArea(offsetMulti(mp(ring), WALL_THICKNESS)), 9);
      expect(g.outline).toHaveLength(1);
    }
  });
  it('goes through offsetMulti for a ring with a hole (the hole shrinks) and for a slot narrower than twice the grow', () => {
    const holed: MultiPoly2 = [[rect(0, 0, 10, 8), rect(3, 3, 5, 5)]];
    const g = growOutline(holed);
    expect(g.outline).toHaveLength(1);
    expect(g.outline[0]).toHaveLength(2);
    expect(multiArea(g.outline)).toBeCloseTo(multiArea(offsetMulti(holed, WALL_THICKNESS)), 9);
    const notched: Vec2[] = [[0, 0], [6, 0], [6, 4], [3.1, 4], [3.1, 1], [2.9, 1], [2.9, 4], [0, 4]]; // a 0.2 m slot closes under a 0.10 grow
    const n = growOutline(mp(notched));
    expect(n.fallback).toBe(false);
    expect(multiArea(n.outline)).toBeCloseTo(multiArea(offsetMulti(mp(notched), WALL_THICKNESS)), 9);
  });
  it('d = 0 and empty input return the cleaned outline', () => {
    expect(growOutline([]).outline).toEqual([]);
    expect(growOutline(mp(rect(0, 0, 4, 3)), 0).outline).toEqual(mp(rect(0, 0, 4, 3)));
  });
});

// ───────────────────────────── budgets ─────────────────────────────

describe('mesh budget on the synthetic building (hard proxies of R3.7)', () => {
  const MAX_DRAWS = 30, MAX_TRIS = 90_000;
  // Ground and compass are the view's own two draws on top of the merged level meshes.
  const VIEW_EXTRA_DRAWS = 2;

  const profile = (name: string, build: () => ReturnType<typeof syntheticBuilding>, opts: { vertexCap?: number } = {}) => {
    it(`${name}: draws <= ${MAX_DRAWS}, triangles <= ${MAX_TRIS}`, () => {
      const sb = build();
      const meshes = buildingMeshes(buildingMassing(sb, opts));
      console.info(`[budget] ${name}: ${meshes.stats.triangles} triangles, ${meshes.stats.meshes} meshes, ${meshes.stats.vertices} vertices, ${(meshes.stats.bytes / 1e6).toFixed(2)} MB`);
      expect(meshes.stats.meshes + VIEW_EXTRA_DRAWS).toBeLessThanOrEqual(MAX_DRAWS);
      expect(meshes.stats.triangles).toBeLessThanOrEqual(MAX_TRIS);
      expect(meshes.stats.triangles).toBeGreaterThan(0);
    });
  };
  profile('50 units x 8 levels (5-7 per level, 12-20 vertices, L shapes with a courtyard)', () => syntheticBuilding(50, 8, 1));
  profile('50 units x 8 levels, 32 vertices', () => syntheticBuilding(50, 8, 1, { vertices: 32 }));
  profile('worst case: 400 unit-levels (every unit on every level) at the 32-vertex cap', () => syntheticBuilding(50, 8, 1, { vertices: 32, stacked: true }));
  profile('worst case: 400 unit-levels at the endpoint\'s own 64-vertex cap', () => syntheticBuilding(50, 8, 1, { vertices: 64, stacked: true }), { vertexCap: 64 });

  it('the default profile has 50 unit-levels, 5-7 per level; the stacked one has 400', () => {
    const d = syntheticBuilding(50, 8, 1);
    const perLevel = LEVELS.length && Array.from({ length: 8 }, (_, i) => d.units.filter((u) => u.levels.some((l) => l.levelId === `L${i}`)).length);
    expect(perLevel).toEqual([7, 7, 6, 6, 6, 6, 6, 6]);
    expect(syntheticBuilding(50, 8, 1, { stacked: true }).units.reduce((s, u) => s + u.levels.length, 0)).toBe(400);
  });

  it('the synthetic building has no warnings and no overlaps (party walls are 0.20 m)', () => {
    const checks = buildingChecks(syntheticBuilding(50, 8, 2));
    expect(Object.values(checks.byUnit).flat()).toEqual([]);
    expect(buildingChecks(syntheticBuilding(50, 8, 2, { stacked: true })).byUnit).toBeDefined();
  });

  it('builds the 50 x 8 massing and meshes within 450 ms (150 ms with the 3x CI allowance), best of three after a warm-up', () => {
    const sb = syntheticBuilding(50, 8, 1);
    buildingMeshes(buildingMassing(sb));
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      buildingMeshes(buildingMassing(sb));
      times.push(performance.now() - t0);
    }
    const best = Math.min(...times);
    console.info(`[budget] build 50x8: best ${best.toFixed(1)} ms of ${times.map((x) => x.toFixed(1)).join(', ')}`);
    expect(best).toBeLessThanOrEqual(450);
  });

  it('is deterministic: the same building gives byte-identical meshes, also with the units in another order', () => {
    const sb = syntheticBuilding(50, 8, 5);
    const a = buildingMeshes(buildingMassing(sb));
    const b = buildingMeshes(buildingMassing({ levels: sb.levels, units: [...sb.units].reverse() }));
    const flat = (m: ReturnType<typeof buildingMeshes>) => m.levels.map((l) => [Array.from(l.units.positions), Array.from(l.units.indices), Array.from(l.slab.positions), Array.from(l.edges), l.ranges]);
    expect(flat(b)).toEqual(flat(a));
    expect(syntheticBuilding(50, 8, 5)).toEqual(sb);
    expect(syntheticBuilding(50, 8, 6)).not.toEqual(sb);
  });

  it('union of the unit outlines of a level equals the level outline up to closing (sanity: nothing is lost)', () => {
    const m = buildingMassing(syntheticBuilding(50, 8, 1));
    for (const l of m.levels) {
      const u = unionMulti(l.prisms.map((p) => p.outline));
      expect(multiArea(l.outline.outline)).toBeGreaterThan(multiArea(u) * 0.97);
    }
  });
});
