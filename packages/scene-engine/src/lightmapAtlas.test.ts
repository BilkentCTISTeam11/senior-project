import { describe, expect, it } from 'vitest';
import {
  generateBoxUv1,
  generatePlanarUv1,
  planItemsAtlas,
  planLightmapAtlas,
  planShellAtlas,
} from './lightmapAtlas';

describe('S7-03 lightmapAtlas (shared UV2 planner)', () => {
  it('packs Salon room shell surfaces with zero overlaps, 2px gutters, power-of-two bounds, and determinism', () => {
    const surfaces = [
      { key: 'floor', widthM: 5.2, heightM: 4.1 },
      { key: 'ceiling', widthM: 5.2, heightM: 4.1 },
      { key: 'wall:0', widthM: 5.2, heightM: 2.7 },
      { key: 'wall:1', widthM: 4.1, heightM: 2.7 },
      { key: 'wall:2', widthM: 5.2, heightM: 2.7 },
      { key: 'wall:3', widthM: 4.1, heightM: 2.7 },
    ];

    const planA = planShellAtlas(surfaces, 1024);
    const planB = planShellAtlas([...surfaces].reverse(), 1024);

    // Identical regardless of input order
    expect(planA).toEqual(planB);
    expect(planA.width).toBeLessThanOrEqual(1024);
    expect(planA.height).toBe(planA.width);
    expect(Math.log2(planA.width) % 1).toBe(0);
    expect(planA.charts).toHaveLength(6);

    // Verify zero overlap and gutter separation between every pair of charts
    for (let i = 0; i < planA.charts.length; i++) {
      const a = planA.charts[i]!;
      expect(a.px).toBeGreaterThanOrEqual(planA.gutterPx);
      expect(a.py).toBeGreaterThanOrEqual(planA.gutterPx);
      expect(a.px + a.pw + planA.gutterPx).toBeLessThanOrEqual(planA.width);
      expect(a.py + a.ph + planA.gutterPx).toBeLessThanOrEqual(planA.height);
      expect(a.u0).toBeGreaterThan(0);
      expect(a.u1).toBeLessThan(1);

      for (let j = i + 1; j < planA.charts.length; j++) {
        const b = planA.charts[j]!;
        const separated =
          a.px + a.pw + planA.gutterPx <= b.px ||
          b.px + b.pw + planA.gutterPx <= a.px ||
          a.py + a.ph + planA.gutterPx <= b.py ||
          b.py + b.ph + planA.gutterPx <= a.py;
        expect(separated, `${a.key} vs ${b.key}`).toBe(true);
      }
    }
  });

  it('scales texel density down cleanly when many items exceed maxResolution', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({
      key: `item:i${i}:mesh:0`,
      widthM: 6,
      heightM: 5,
    }));
    const plan = planItemsAtlas(items, 512);
    expect(plan.width).toBe(512);
    expect(plan.texelsPerMetre).toBeLessThan(10);
    expect(plan.charts).toHaveLength(100);
  });

  it('generateBoxUv1 maps face triangles into non-overlapping sub-tiles without smearing smooth normals', () => {
    const positions = new Float32Array([
      // Triangle 0 (+X face normal: (0,1,0) x (0,0,1) = (1,0,0))
      1, 0, 0,  1, 1, 0,  1, 0, 1,
      // Triangle 1 (-X face normal: (0,0,1) x (0,1,0) = (-1,0,0))
      0, 0, 0,  0, 0, 1,  0, 1, 0,
      // Triangle 2 (+Y face normal: (0,0,1) x (1,0,0) = (0,1,0)) with conflicting smooth vertex normals
      0, 1, 0,  0, 1, 1,  1, 1, 0,
    ]);
    const normals = new Float32Array([
      1, 0, 0,  1, 0, 0,  1, 0, 0,
      -1, 0, 0, -1, 0, 0, -1, 0, 0,
      // Conflicting smooth vertex normals on triangle 2 (+X, +Y, +Z) must still map to ONE tile (+Y)
      1, 0, 0,  0, 1, 0,  0, 0, 1,
    ]);
    const chart = { u0: 0.1, v0: 0.2, u1: 0.7, v1: 0.8 };
    const uv1 = generateBoxUv1(positions, normals, chart);
    expect(uv1).toHaveLength(18);
    for (let i = 0; i < 9; i++) {
      expect(uv1[i * 2]).toBeGreaterThanOrEqual(chart.u0);
      expect(uv1[i * 2]).toBeLessThanOrEqual(chart.u1);
      expect(uv1[i * 2 + 1]).toBeGreaterThanOrEqual(chart.v0);
      expect(uv1[i * 2 + 1]).toBeLessThanOrEqual(chart.v1);
    }
    // +X (row 0) and -X (row 1) are separated in V
    expect(uv1[1]!).toBeLessThan(0.5);
    expect(uv1[7]!).toBeGreaterThan(0.5);
    // All 3 vertices of triangle 2 must share the exact same tile (col 1, row 0 -> u in [0.3, 0.5], v in [0.2, 0.5])
    for (const v of [6, 7, 8]) {
      expect(uv1[v * 2]!).toBeGreaterThanOrEqual(0.3);
      expect(uv1[v * 2]!).toBeLessThanOrEqual(0.5);
      expect(uv1[v * 2 + 1]!).toBeLessThan(0.5);
    }
  });

  it('generatePlanarUv1 maps planar vertices into the exact chart bounds', () => {
    const positions = new Float32Array([0, 0, 0, 5, 0, 0, 5, 0, 4, 0, 0, 4]);
    const chart = { u0: 0.25, v0: 0.5, u1: 0.75, v1: 1.0 };
    const uv1 = generatePlanarUv1(positions, chart, [1, 0, 0], [0, 0, 1]);
    expect(Array.from(uv1)).toEqual([0.25, 0.5, 0.75, 0.5, 0.75, 1.0, 0.25, 1.0]);
  });

  it('handles empty inputs gracefully', () => {
    const empty = planLightmapAtlas([], { maxResolution: 1024, targetTexelsPerMetre: 24 });
    expect(empty.charts).toEqual([]);
    expect(empty.width).toBe(256);
  });
});
