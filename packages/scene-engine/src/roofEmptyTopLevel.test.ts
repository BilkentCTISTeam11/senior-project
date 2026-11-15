import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { home, movedHome, room } from './__fixtures__/envelopeHomes';
import { buildingMassing, buildingMeshes, SLAB_THICKNESS, type BuildingLevelInput, type MassingUnit, type UnitPlacement } from './buildingMassing';
import { buildEnvelope } from './envelopeFacade';
import { buildRoofs } from './envelopeRoof';
import type { MultiPoly2 } from './offsetRing';

/**
 * Review 2, section 6 (left open): a building (or a home) whose top level is EMPTY must still be roofed: the roof sits on the highest level that
 * has a footprint, and an empty level above it contributes nothing (no roof, no slab, no prism).
 */
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const mp = (...rings: Vec2[][]): MultiPoly2 => rings.map((r) => [r]);
const at = (bx: number, bz = 0, bRotationY = 0): UnitPlacement => ({ bx, bz, bRotationY });
const LEVELS: BuildingLevelInput[] = [
  { id: 'L0', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'L1', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
  { id: 'L2', kind: 'NORMAL', sortOrder: 2, elevation: 6 },
  { id: 'L3', kind: 'NORMAL', sortOrder: 3, elevation: 9 },
];
const lv = (levelId: string, outline: MultiPoly2, floorY: number, maxCeiling = 2.7) => ({ levelId, outline, floorY, maxCeiling });
const unit = (homeId: string, placement: UnitPlacement | null, levels: MassingUnit['levels']): MassingUnit => ({ homeId, kind: 'FLAT', placement, by: 0, levels });
const body = mp(rect(0, 0, 4, 3));

describe('buildingMassing: the roof sits on the highest level that has a footprint', () => {
  for (const [name, placement] of [['axis-aligned', at(2, 1)], ['rotated 0.7 rad', at(12.5, -4.2, 0.7)], ['rotated 2.9 rad', at(-30, 8, 2.9)]] as const) {
    it(`${name}: units on L0 and L1, L2 and L3 empty -> the roof is on L1 only, at the prism top`, () => {
      const m = buildingMassing({ levels: LEVELS, units: [unit('a', placement, [lv('L0', body, 0), lv('L1', body, 3)])] });
      expect(m.levels.map((l) => l.id)).toEqual(['L0', 'L1', 'L2', 'L3']);
      const roofs = m.levels.map((l) => l.roof);
      expect(roofs[0]).toBeNull();
      expect(roofs[1]).toEqual({ y0: 5.7, y1: 5.7 + SLAB_THICKNESS });
      expect(roofs[2]).toBeNull();
      expect(roofs[3]).toBeNull();
      // the empty levels above contribute nothing: no outline, no shell, no prism
      for (const l of m.levels.slice(2)) {
        expect(l.shell).toEqual([]);
        expect(l.prisms).toEqual([]);
      }
      // and the mesh really draws the roof slab on L1 (its top face at y1)
      const mesh = buildingMeshes(m).levels.find((l) => l.levelId === 'L1')!;
      const ys = new Set<number>();
      for (let i = 1; i < mesh.slab.positions.length; i += 3) ys.add(+mesh.slab.positions[i]!.toFixed(3));
      expect(ys.has(+(5.7 + SLAB_THICKNESS).toFixed(3))).toBe(true);
    });
  }
  it('a hole in the stack (L1 empty, L0 and L2 occupied) is not a roof: only the highest footprint is roofed', () => {
    const m = buildingMassing({ levels: LEVELS, units: [unit('a', at(0), [lv('L0', body, 0), lv('L2', body, 6)])] });
    expect(m.levels.map((l) => l.roof !== null)).toEqual([false, false, true, false]);
  });
  it('an unplaced unit on the top level gives it no footprint: the roof goes to the level below', () => {
    const m = buildingMassing({ levels: LEVELS, units: [unit('a', at(0), [lv('L0', body, 0), lv('L1', body, 3)]), unit('free', null, [lv('L3', body, 9)])] });
    expect(m.levels.map((l) => l.roof !== null)).toEqual([false, true, false, false]);
  });
  it('nothing placed at all: no roof anywhere; the top level occupied still gets its own roof', () => {
    expect(buildingMassing({ levels: LEVELS, units: [] }).levels.every((l) => l.roof === null)).toBe(true);
    const top = buildingMassing({ levels: LEVELS, units: [unit('t', at(0), [lv('L3', body, 9)])] });
    expect(top.levels.map((l) => l.roof !== null)).toEqual([false, false, false, true]);
  });
});

describe('the home envelope: the roof sits on the highest level that has rooms', () => {
  const upper = (rot: number, dx: number, dz: number) =>
    movedHome(
      {
        // L0 and L1 occupied; L2 exists with only an unplaced room and an invalid-footprint-free outdoor space (no indoor footprint); L3 has no space at all
        ...home([room({ id: 'g', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', elevation: 2.8, x: 0, z: 0, w: 8, d: 6 }), room({ id: 'x', levelId: 'L2', elevation: 5.6, x: 0, z: 0, w: 8, d: 6, placed: false })], 4),
      },
      rot,
      dx,
      dz,
    );
  for (const [rot, dx, dz] of [[0, 0, 0], [0.7, 13.7, -8.4], [2.9, -31, 17]] as const) {
    it(`rotation ${rot}: the default gable is built on L1 (a ROOF patch, no fallback); L2 and L3 give nothing`, () => {
      const env = buildEnvelope(upper(rot, dx, dz), { wallThickness: 0.3 });
      expect(env.levels.map((l) => l.levelId)).toEqual(['L0', 'L1']);
      expect(env.levels[1]!.aboveLevelId).toBeNull();
      const roofs = buildRoofs(env, null);
      expect(roofs.map((r) => r.levelId)).toEqual(['L1']);
      expect(roofs[0]!.type).toBe('GABLE');
      expect(roofs[0]!.fallback).toBe(false);
    });
  }
});
