import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { buildingChecks, type BuildingLevelInput, type MassingUnit, type UnitPlacement, type UnitWarning } from './buildingMassing';
import type { MultiPoly2 } from './offsetRing';

/**
 * Review 2, section 6 (left open): the double-height suppression of the overlap check voided the WHOLE footprint of a tall unit on the level
 * above, so a duplex (one unit on two levels, a double-height living room below) had no OVERLAP with a neighbour anywhere over its own
 * ground-floor footprint, including over its own upstairs floor. Only the part of the footprint where the unit has NO floor of its own upstairs
 * is a void; a unit that stands over a double-height room of another unit (or has no upper level) still voids its whole footprint (spec P3-8a §4).
 */
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const mp = (...rings: Vec2[][]): MultiPoly2 => rings.map((r) => [r]);
const LEVELS: BuildingLevelInput[] = [
  { id: 'L0', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'L1', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
  { id: 'L2', kind: 'NORMAL', sortOrder: 2, elevation: 6 },
];
const lv = (levelId: string, outline: MultiPoly2, floorY: number, maxCeiling = 2.7) => ({ levelId, outline, floorY, maxCeiling });
const unit = (homeId: string, placement: UnitPlacement, levels: MassingUnit['levels']): MassingUnit => ({ homeId, kind: 'FLAT', placement, by: 0, levels });
const overlaps = (w: UnitWarning[] | undefined) => (w ?? []).filter((x) => x.code === 'OVERLAP');

describe('double-height suppression of the unit overlap check', () => {
  // The duplex A: ground floor 6 x 4 with a 5.6 m living room, upstairs only the west half (x 0..3), the east half is the gallery void.
  // B (a neighbour on L1, x 2..5): overlaps A's upstairs floor over x 2..3 (4 m2, GENUINE) and sits over the gallery over x 3..5 (void).
  const duplex = (placement: UnitPlacement) => unit('A', placement, [lv('L0', mp(rect(0, 0, 6, 4)), 0, 5.6), lv('L1', mp(rect(0, 0, 3, 4)), 3, 2.7)]);
  const neighbour = (placement: UnitPlacement) => unit('B', placement, [lv('L1', mp(rect(2, 0, 5, 4)), 3, 2.7)]);
  const poses: UnitPlacement[] = [
    { bx: 0, bz: 0, bRotationY: 0 },
    { bx: 10, bz: -3, bRotationY: Math.PI / 2 },
    ...Array.from({ length: 14 }, (_, k) => ({ bx: 7.3 * k - 20, bz: 31 - 5.1 * k, bRotationY: 0.37 + (k * 2 * Math.PI) / 14 })),
  ];

  it('an overlap over the duplex\'s OWN upstairs floor is reported, the part over its gallery is not (area 4 of the 12 m2 of the pair), in 16 poses', () => {
    for (const p of poses) {
      const w = buildingChecks({ levels: LEVELS, units: [duplex(p), neighbour(p)] }).byUnit;
      const a = overlaps(w.A), b = overlaps(w.B);
      expect(a, `A at ${JSON.stringify(p)}`).toHaveLength(1);
      expect(b, `B at ${JSON.stringify(p)}`).toHaveLength(1);
      expect(a[0]!.otherHomeId).toBe('B');
      expect(a[0]!.levelId).toBe('L1');
      expect(a[0]!.value!, `A's overlap area at ${JSON.stringify(p)}`).toBeCloseTo(4, 3);
      expect(b[0]!.value!).toBeCloseTo(4, 3);
    }
  });

  it('a neighbour wholly over the gallery (x 3.2..5.8) still has no OVERLAP with the duplex, in 16 poses', () => {
    for (const p of poses) {
      const over = unit('B', p, [lv('L1', mp(rect(3.2, 0, 5.8, 4)), 3, 2.7)]);
      const w = buildingChecks({ levels: LEVELS, units: [duplex(p), over] }).byUnit;
      expect(overlaps(w.A), `A at ${JSON.stringify(p)}`).toEqual([]);
      expect(overlaps(w.B), `B at ${JSON.stringify(p)}`).toEqual([]);
    }
  });

  it('two OTHER units overlapping each other over the gallery are still exempt; over the duplex\'s own upstairs floor they are not', () => {
    for (const p of poses) {
      const c = unit('C', p, [lv('L1', mp(rect(3.2, 0, 5.8, 4)), 3, 2.7)]);
      const d = unit('D', p, [lv('L1', mp(rect(4, 1, 5.9, 3)), 3, 2.7)]);
      expect(overlaps(buildingChecks({ levels: LEVELS, units: [duplex(p), c, d] }).byUnit.C), `gallery, ${JSON.stringify(p)}`).toEqual([]);
      const e = unit('E', p, [lv('L1', mp(rect(0.2, 0.2, 2.8, 3.8)), 3, 2.7)]);
      const f = unit('F', p, [lv('L1', mp(rect(1, 1, 2, 3)), 3, 2.7)]);
      const w = buildingChecks({ levels: LEVELS, units: [duplex(p), e, f] }).byUnit;
      expect(overlaps(w.E).map((x) => x.otherHomeId).sort(), `upstairs floor, ${JSON.stringify(p)}`).toEqual(['A', 'F']);
    }
  });

  it('a unit with no upper level of its own voids its whole footprint, as before (spec P3-8a section 4)', () => {
    const p = poses[3]!;
    const tall = unit('tall', p, [lv('L0', mp(rect(0, 0, 4, 4)), 0, 5.6)]);
    const b = unit('b', p, [lv('L1', mp(rect(0, 0, 3, 3)), 3, 2.7)]);
    const c = unit('c', p, [lv('L1', mp(rect(1, 1, 4, 4)), 3, 2.7)]);
    const w = buildingChecks({ levels: LEVELS, units: [tall, b, c] }).byUnit;
    expect(overlaps(w.b)).toEqual([]);
    expect(overlaps(w.c)).toEqual([]);
  });
});
