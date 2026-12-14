import { describe, expect, it } from 'vitest';
import {
  analyzeLightmapSurface,
  generateBoxUv1,
  generatePlanarUv1,
  planItemsAtlas,
  planLightmapAtlas,
  planLightmapAtlasWithProbe,
  planShellAtlas,
  PROBE_MAX_DENSITY_LOSS,
  probeFaceSizesFor,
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


describe('S7-07b probe block reservation (§8 B4)', () => {
  type Rect = { px: number; py: number; pw: number; ph: number };
  const intersects = (a: Rect, b: Rect) => a.px < b.px + b.pw && b.px < a.px + a.pw && a.py < b.py + b.ph && b.py < a.py + a.ph;
  const grow = (r: Rect, m: number): Rect => ({ px: r.px - m, py: r.py - m, pw: r.pw + 2 * m, ph: r.ph + 2 * m });
  /** A room-like shell: floor, ceiling, four walls and a few small reveal/edge charts. */
  const shell = (w: number, d: number, h = 2.7) => [
    { key: 'floor', widthM: w, heightM: d },
    { key: 'ceiling', widthM: w, heightM: d },
    { key: 'wall:0', widthM: w, heightM: h },
    { key: 'wall:1', widthM: d, heightM: h },
    { key: 'wall:2', widthM: w, heightM: h },
    { key: 'wall:3', widthM: d, heightM: h },
    ...Array.from({ length: 12 }, (_, i) => ({ key: `edge:${i}`, widthM: 1.2, heightM: 0.2, texelsPerMetre: 6 })),
  ];

  const expectClear = (result: ReturnType<typeof planLightmapAtlasWithProbe>) => {
    const { plan, probe } = result;
    expect(probe).not.toBeNull();
    const block = { px: probe!.x, py: probe!.y, pw: 3 * probe!.face, ph: 2 * probe!.face };
    expect(block.px).toBeGreaterThanOrEqual(0);
    expect(block.py).toBeGreaterThanOrEqual(0);
    expect(block.px + block.pw).toBeLessThanOrEqual(plan.width);
    expect(block.py + block.ph).toBeLessThanOrEqual(plan.height);
    // No chart, nor its 4 px dilation ring, touches the block.
    for (const c of plan.charts) expect(intersects(grow(c, 4), block), c.key).toBe(false);
    expect(result.densityLoss).toBeGreaterThanOrEqual(0);
    expect(result.densityLoss).toBeLessThanOrEqual(PROBE_MAX_DENSITY_LOSS + 1e-12);
    expect(plan.width).toBe(result.base.width);
    expect(plan.charts.map((c) => c.key).sort()).toEqual(result.base.charts.map((c) => c.key).sort());
  };

  it('face sizes per atlas: 128 then 64 on 1024 and 2048, 64 on 512, none on 256', () => {
    expect(probeFaceSizesFor(2048)).toEqual([128, 64]);
    expect(probeFaceSizesFor(1024)).toEqual([128, 64]);
    expect(probeFaceSizesFor(512)).toEqual([64]);
    expect(probeFaceSizesFor(256)).toEqual([]);
  });

  it('a room with room to spare keeps its density and gets P = 128, clear of every chart and its dilation', () => {
    const inputs = shell(5, 4);
    const result = planLightmapAtlasWithProbe(inputs, { maxResolution: 1024, targetTexelsPerMetre: 56 });
    expect(result.base.width).toBe(1024);
    expect(result.probe!.face).toBe(128);
    expectClear(result);
    // Deterministic and independent of input order.
    expect(planLightmapAtlasWithProbe([...inputs].reverse(), { maxResolution: 1024, targetTexelsPerMetre: 56 })).toEqual(result);
  });

  it('a full atlas gives up at most 5 % density, then falls back to P = 64, then to no probe; the atlas never grows', () => {
    // Densities chosen so the no-probe plan fills the 1024 atlas more and more.
    const outcomes: { tpm: number; face: number | null; loss: number }[] = [];
    for (const tpm of [60, 70, 76, 80, 84, 90, 100]) {
      const result = planLightmapAtlasWithProbe(shell(5, 4), { maxResolution: 1024, targetTexelsPerMetre: tpm });
      expect(result.plan.width).toBe(result.base.width);
      expect(result.plan.width).toBeLessThanOrEqual(1024);
      if (result.probe) expectClear(result);
      else expect(result.plan).toBe(result.base);
      outcomes.push({ tpm, face: result.probe?.face ?? null, loss: result.densityLoss });
    }
    // Monotone: a fuller atlas never gets a larger face back.
    const rank = (f: number | null) => (f === 128 ? 2 : f === 64 ? 1 : 0);
    for (let i = 1; i < outcomes.length; i++) expect(rank(outcomes[i]!.face)).toBeLessThanOrEqual(rank(outcomes[i - 1]!.face));
    expect(outcomes[0]!.face).toBe(128);
    // The fixture spans all three regimes: no loss, some loss (≤ 5 %), and the fallback to 64.
    expect(outcomes.some((o) => o.face === 128 && o.loss === 0)).toBe(true);
    expect(outcomes.some((o) => o.face === 128 && o.loss > 0)).toBe(true);
    expect(outcomes.some((o) => o.face === 64)).toBe(true);
  });

  it('a 512 plan gets P = 64 or no probe and is never promoted to 1024', () => {
    const small = planLightmapAtlasWithProbe(shell(3, 2.5), { maxResolution: 512, targetTexelsPerMetre: 40 });
    expect(small.base.width).toBeLessThanOrEqual(512);
    expect(small.plan.width).toBe(small.base.width);
    if (small.base.width === 512) {
      expect(small.probe === null || small.probe.face === 64).toBe(true);
      if (small.probe) expectClear(small);
    }
    // A room that fits 512 at full density under a 1024 cap stays at 512 with the probe (64 or none).
    const fits512 = planLightmapAtlasWithProbe(shell(2.5, 2, 2.4), { maxResolution: 1024, targetTexelsPerMetre: 40 });
    expect(fits512.base.width).toBe(512);
    expect(fits512.plan.width).toBe(512);
    expect(fits512.probe === null || fits512.probe.face === 64).toBe(true);
    // A 512 atlas packed to the brim: no probe, plan unchanged.
    const brim = planLightmapAtlasWithProbe(shell(6, 5), { maxResolution: 512, targetTexelsPerMetre: 84 });
    expect(brim.base.width).toBe(512);
    expect(brim.probe).toBeNull();
    expect(brim.plan).toBe(brim.base);
  });

  it('a 256 plan never gets a probe; faceSizes can switch the probe off', () => {
    const tiny = planLightmapAtlasWithProbe(shell(1, 1, 1), { maxResolution: 1024, targetTexelsPerMetre: 20 });
    expect(tiny.base.width).toBe(256);
    expect(tiny.probe).toBeNull();
    const off = planLightmapAtlasWithProbe(shell(5, 4), { maxResolution: 1024, targetTexelsPerMetre: 56, faceSizes: [] });
    expect(off.probe).toBeNull();
    const only64 = planLightmapAtlasWithProbe(shell(5, 4), { maxResolution: 1024, targetTexelsPerMetre: 56, faceSizes: [64] });
    expect(only64.probe!.face).toBe(64);
    expect(planLightmapAtlasWithProbe([], { maxResolution: 1024, targetTexelsPerMetre: 56 }).probe).toBeNull();
  });
});
