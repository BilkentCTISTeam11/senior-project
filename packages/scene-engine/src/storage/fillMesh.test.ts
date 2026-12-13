/**
 * CV3-09e §4.10 — the base geometries of the interior fill: triangle budgets and the unit-cube fit.
 */
import { describe, expect, it } from 'vitest';
import { FILL_BOX_MESH, FILL_GARMENT_MESH, FILL_GEOMETRIES, fillMeshTriangles } from './fillMesh';

describe('fill base geometries', () => {
  it('the box is 12 triangles and the garment (09r-8: neck, shoulders, hem) at most 28 (§7.5)', () => {
    expect(fillMeshTriangles(FILL_BOX_MESH)).toBe(12);
    expect(fillMeshTriangles(FILL_GARMENT_MESH)).toBeLessThanOrEqual(28);
    expect(Object.keys(FILL_GEOMETRIES)).toEqual(['BOX', 'GARMENT']);
  });

  it.each([['BOX', FILL_BOX_MESH], ['GARMENT', FILL_GARMENT_MESH]] as const)('%s is well formed and fits the unit cube', (_, m) => {
    expect(m.normals.length).toBe(m.positions.length);
    expect(m.uvs.length / 2).toBe(m.positions.length / 3);
    expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
    for (const v of m.positions) expect(Math.abs(v)).toBeLessThanOrEqual(0.5 + 1e-6);
    // It touches the cube on every axis, so a size scales it to the whole instance box.
    for (let a = 0; a < 3; a++) {
      const vals = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + a]!);
      expect(Math.min(...vals)).toBeCloseTo(-0.5, 5);
      expect(Math.max(...vals)).toBeCloseTo(0.5, 5);
    }
  });

  it('every normal is unit length and points away from the centre of its face (outward winding)', () => {
    for (const m of [FILL_BOX_MESH, FILL_GARMENT_MESH]) {
      for (let t = 0; t < m.indices.length; t += 3) {
        const p = [0, 1, 2].map((k) => Array.from({ length: 3 }, (_, a) => m.positions[m.indices[t + k]! * 3 + a]!));
        const e1 = p[1]!.map((v, a) => v - p[0]![a]!);
        const e2 = p[2]!.map((v, a) => v - p[0]![a]!);
        const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
        const centre = [0, 1, 2].map((a) => (p[0]![a]! + p[1]![a]! + p[2]![a]!) / 3);
        const declared = Array.from({ length: 3 }, (_, a) => m.normals[m.indices[t]! * 3 + a]!);
        expect(Math.hypot(...declared)).toBeCloseTo(1, 5);
        // Winding agrees with the declared normal.
        expect(n[0]! * declared[0]! + n[1]! * declared[1]! + n[2]! * declared[2]!).toBeGreaterThan(0);
        // Not pointing at the origin (the bar and frustum are convex around the x = z = 0 axis).
        expect(centre[0]! * declared[0]! + centre[2]! * declared[2]! + (centre[1]! > 0.44 || centre[1]! < -0.5 ? centre[1]! * declared[1]! : 0)).toBeGreaterThanOrEqual(-1e-6);
      }
    }
  });
});
