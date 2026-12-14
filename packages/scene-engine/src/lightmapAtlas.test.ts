import { describe, expect, it } from 'vitest';
import {
  analyzeLightmapSurface,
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

  it('S7-06b analyzeLightmapSurface: stacked parallel layers in one mesh are not planar (they would share texels)', () => {
    const quad = (y: number) => [0, y, 0, 1, y, 1, 1, y, 0, 0, y, 0, 0, y, 1, 1, y, 1];
    expect(analyzeLightmapSurface(new Float32Array(quad(0))).planar).toBe(true);
    expect(analyzeLightmapSurface(new Float32Array([...quad(0), ...quad(0.3)])).planar).toBe(false);
  });

  it('S7-06b analyzeLightmapSurface: a wall quad is planar with world-up V axis and true extents; a box is not', () => {
    // Wall in the XY plane facing +Z, 4 m long, 2.7 m high (two triangles, non-indexed).
    const wall = new Float32Array([0, 0, 0, 4, 0, 0, 4, 2.7, 0, 0, 0, 0, 4, 2.7, 0, 0, 2.7, 0]);
    const a = analyzeLightmapSurface(wall);
    expect(a.planar).toBe(true);
    expect(a.axisV).toEqual([0, 1, 0]);
    expect(Math.abs(a.axisU[0])).toBe(1);
    expect(a.spanU).toBeCloseTo(4, 6);
    expect(a.spanV).toBeCloseTo(2.7, 6);
    expect(a.area).toBeCloseTo(10.8, 6);

    // Floor facing up: V axis is world -Z projected.
    const floor = new Float32Array([0, 0, 0, 0, 0, 3, 5, 0, 3, 0, 0, 0, 5, 0, 3, 5, 0, 0]);
    const f = analyzeLightmapSurface(floor);
    expect(f.planar).toBe(true);
    expect(f.axisV).toEqual([0, 0, -1]);
    expect(f.spanU).toBeCloseTo(5, 6);
    expect(f.spanV).toBeCloseTo(3, 6);

    // An L of two perpendicular quads is not planar.
    const l = new Float32Array([...wall, 0, 0, 0, 0, 0, 1, 0, 2.7, 1, 0, 0, 0, 0, 2.7, 1, 0, 2.7, 0]);
    expect(analyzeLightmapSurface(l).planar).toBe(false);
    expect(analyzeLightmapSurface(new Float32Array(0)).planar).toBe(false);
  });

  it('S7-06b per-input texelsPerMetre: classes keep their densities, and keep their ratio when scaled down', () => {
    const inputs = [
      { key: 'room', widthM: 4, heightM: 2.5, texelsPerMetre: 56 },
      { key: 'hidden', widthM: 4, heightM: 2.5, texelsPerMetre: 6 },
    ];
    const plan = planLightmapAtlas(inputs, { maxResolution: 1024, targetTexelsPerMetre: 56 });
    const room = plan.charts.find((c) => c.key === 'room')!;
    const hidden = plan.charts.find((c) => c.key === 'hidden')!;
    expect(room.pw).toBe(224);
    expect(hidden.pw).toBe(24);
    expect(plan.width).toBe(256);

    // Force overflow at 256: both scale by the same factor.
    const big = planLightmapAtlas(
      [
        { key: 'room', widthM: 10, heightM: 10, texelsPerMetre: 56 },
        { key: 'hidden', widthM: 10, heightM: 10, texelsPerMetre: 14 },
      ],
      { maxResolution: 256, targetTexelsPerMetre: 56 },
    );
    const r = big.charts.find((c) => c.key === 'room')!;
    const h = big.charts.find((c) => c.key === 'hidden')!;
    expect(big.width).toBe(256);
    expect(r.pw / h.pw).toBeCloseTo(4, 0);
    expect(big.texelsPerMetre).toBeLessThan(56);
  });
});

