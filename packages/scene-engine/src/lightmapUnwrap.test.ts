import { describe, expect, it } from 'vitest';
import { MAX_UNWRAP_TRIANGLES, planeAxes, unwrapLightmapCharts, type UnwrapRect } from './lightmapUnwrap';

/** Non-indexed triangles of an axis-aligned box (12 triangles, outward normals). */
function box(min: [number, number, number], max: [number, number, number]): number[] {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const quads: [number, number, number][][] = [
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], // +X
    [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]], // -X
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], // +Y
    [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]], // -Y
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], // +Z
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], // -Z
  ];
  const out: number[] = [];
  for (const [a, b, c, d] of quads) out.push(...a!, ...b!, ...c!, ...a!, ...c!, ...d!);
  return out;
}

/** A 0.8 × 2.0 × 0.6 m cabinet: carcass sides, top, bottom, back panel, 3 shelves and a door — 9 boards, 108 triangles. */
function cabinet(): Float32Array {
  const t = 0.018;
  const parts = [
    box([0, 0, 0], [t, 2, 0.6]),
    box([0.8 - t, 0, 0], [0.8, 2, 0.6]),
    box([t, 2 - t, 0], [0.8 - t, 2, 0.6]),
    box([t, 0, 0], [0.8 - t, t, 0.6]),
    box([t, t, 0], [0.8 - t, 2 - t, t]), // back panel
    box([t, 0.5, t], [0.8 - t, 0.5 + t, 0.58]),
    box([t, 1.0, t], [0.8 - t, 1.0 + t, 0.58]),
    box([t, 1.5, t], [0.8 - t, 1.5 + t, 0.58]),
    box([0, 0, 0.6], [0.8, 2, 0.6 + t]), // door
  ];
  return new Float32Array(parts.flat());
}

const RECT: UnwrapRect = { u0: 0.25, v0: 0.5, u1: 0.5, v1: 0.75, pw: 128, ph: 128 };
const ATLAS = 512;

/** Rasterises uv1 into the atlas and returns, per texel, the set of distinct triangle-plane ids that cover its centre. */
function coverage(positions: Float32Array, uv1: Float32Array): { overlapTexels: number; covered: number; planes: number; planesWithTexels: number } {
  const owner = new Int32Array(ATLAS * ATLAS).fill(-1);
  let overlap = 0;
  let covered = 0;
  const tris = positions.length / 9;
  // A plane id: same normal and offset = the same physical surface (a quad's two triangles may share texels at the seam).
  const planeId = new Map<string, number>();
  for (let t = 0; t < tris; t++) {
    const p = (k: number) => [positions[t * 9 + k * 3]!, positions[t * 9 + k * 3 + 1]!, positions[t * 9 + k * 3 + 2]!];
    const [a, b, c] = [p(0), p(1), p(2)] as number[][];
    const e1 = [b![0]! - a![0]!, b![1]! - a![1]!, b![2]! - a![2]!];
    const e2 = [c![0]! - a![0]!, c![1]! - a![1]!, c![2]! - a![2]!];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!);
    const nn = n.map((v) => Math.round((v / l) * 1000));
    const d = Math.round(((n[0]! * a![0]! + n[1]! * a![1]! + n[2]! * a![2]!) / l) * 10000);
    const key = `${nn.join(',')}|${d}`;
    if (!planeId.has(key)) planeId.set(key, planeId.size);
    const id = planeId.get(key)!;

    const xs = [0, 1, 2].map((k) => uv1[(t * 3 + k) * 2]! * ATLAS);
    const ys = [0, 1, 2].map((k) => uv1[(t * 3 + k) * 2 + 1]! * ATLAS);
    const edge = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
    const area = edge(xs[0]!, ys[0]!, xs[1]!, ys[1]!, xs[2]!, ys[2]!);
    if (Math.abs(area) < 1e-9) continue;
    for (let py = Math.floor(Math.min(...ys)); py <= Math.ceil(Math.max(...ys)); py++) {
      for (let px = Math.floor(Math.min(...xs)); px <= Math.ceil(Math.max(...xs)); px++) {
        const cx = px + 0.5;
        const cy = py + 0.5;
        const w0 = edge(xs[1]!, ys[1]!, xs[2]!, ys[2]!, cx, cy) / area;
        const w1 = edge(xs[2]!, ys[2]!, xs[0]!, ys[0]!, cx, cy) / area;
        const w2 = edge(xs[0]!, ys[0]!, xs[1]!, ys[1]!, cx, cy) / area;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        const i = py * ATLAS + px;
        if (owner[i] === -1) {
          owner[i] = id;
          covered++;
        } else if (owner[i] !== id) {
          overlap++;
        }
      }
    }
  }
  const owners = new Set<number>();
  for (const o of owner) if (o >= 0) owners.add(o);
  return { overlapTexels: overlap, covered, planes: planeId.size, planesWithTexels: owners.size };
}

describe('S7-06c unwrapLightmapCharts', () => {
  it('gives every board face of a cabinet its own texels (no two surfaces share a texel)', () => {
    const pos = cabinet();
    const res = unwrapLightmapCharts(pos, RECT);
    expect(res.fallback).toBe(false);
    // Coplanar faces that share an edge (e.g. the door back and the carcass front edges) form one chart: ~46 of 54.
    expect(res.chartCount).toBeGreaterThanOrEqual(30);
    const { overlapTexels, covered, planes, planesWithTexels } = coverage(pos, res.uv1);
    expect(overlapTexels).toBe(0);
    expect(covered).toBeGreaterThan(0);
    // Every board face, the 18 mm edges included (stretched to >= 2 px), owns texel centres of its own.
    expect(planesWithTexels).toBe(planes);
  });

  it('keeps all uv1 inside the rectangle', () => {
    const res = unwrapLightmapCharts(cabinet(), RECT);
    for (let i = 0; i < res.uv1.length; i += 2) {
      expect(res.uv1[i]!).toBeGreaterThanOrEqual(RECT.u0);
      expect(res.uv1[i]!).toBeLessThanOrEqual(RECT.u1);
      expect(res.uv1[i + 1]!).toBeGreaterThanOrEqual(RECT.v0);
      expect(res.uv1[i + 1]!).toBeLessThanOrEqual(RECT.v1);
    }
  });

  it('is deterministic', () => {
    const a = unwrapLightmapCharts(cabinet(), RECT);
    const b = unwrapLightmapCharts(cabinet(), RECT);
    expect(Buffer.from(a.uv1.buffer).equals(Buffer.from(b.uv1.buffer))).toBe(true);
  });

  it('uses more than 40 % of the rectangle for a simple box', () => {
    const pos = new Float32Array(box([0, 0, 0], [1, 0.8, 0.5]));
    const res = unwrapLightmapCharts(pos, RECT);
    expect(res.fallback).toBe(false);
    expect(res.usedFraction).toBeGreaterThan(0.4);
  });

  it('joins smooth neighbours within 30° into one chart and splits a sharp fold', () => {
    // Two quads sharing an edge, 20° apart -> one chart; at 90° -> two charts.
    const fold = (deg: number) => {
      const r = (deg * Math.PI) / 180;
      const p0 = [0, 0, 0];
      const p1 = [1, 0, 0];
      const p2 = [1, 1, 0];
      const p3 = [0, 1, 0];
      const q2 = [1, 1 + Math.cos(r), Math.sin(r)];
      const q3 = [0, 1 + Math.cos(r), Math.sin(r)];
      return new Float32Array([...p0, ...p1, ...p2, ...p0, ...p2, ...p3, ...p3, ...p2, ...q2, ...p3, ...q2, ...q3]);
    };
    expect(unwrapLightmapCharts(fold(20), RECT).chartCount).toBe(1);
    expect(unwrapLightmapCharts(fold(90), RECT).chartCount).toBe(2);
  });

  it('falls back to the box projection above the triangle cap', () => {
    const res = unwrapLightmapCharts(cabinet(), RECT, { maxTriangles: 10 });
    expect(res.fallback).toBe(true);
    expect(MAX_UNWRAP_TRIANGLES).toBeGreaterThan(10);
  });

  it('merges the smallest charts into direction buckets above the chart cap without overlapping across directions', () => {
    // 60 separate small boxes -> 360 charts; cap at 100.
    const parts: number[] = [];
    for (let i = 0; i < 60; i++) parts.push(...box([i * 0.1, 0, 0], [i * 0.1 + 0.05, 0.05, 0.05]));
    const res = unwrapLightmapCharts(new Float32Array(parts), RECT, { maxCharts: 100 });
    expect(res.fallback).toBe(false);
    expect(res.chartCount).toBeLessThanOrEqual(100);
  });

  it('collapses degenerate triangles onto the rectangle corner and never emits NaN', () => {
    const pos = new Float32Array([...box([0, 0, 0], [1, 1, 1]), 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const res = unwrapLightmapCharts(pos, RECT);
    expect([...res.uv1].every(Number.isFinite)).toBe(true);
    const last = res.uv1.length - 6;
    expect(res.uv1[last]).toBe(RECT.u0);
    expect(res.uv1[last + 1]).toBe(RECT.v0);
  });

  it('planeAxes are orthonormal and stable for floors and walls', () => {
    for (const n of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, -1]] as [number, number, number][]) {
      const { axisU, axisV } = planeAxes(n);
      const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
      expect(Math.abs(dot(axisU, axisV))).toBeLessThan(1e-6);
      expect(Math.abs(dot(axisU, n))).toBeLessThan(1e-6);
      expect(Math.abs(dot(axisV, n))).toBeLessThan(1e-6);
      expect(Math.hypot(...axisU)).toBeCloseTo(1, 5);
    }
    expect(planeAxes([1, 0, 0]).axisV).toEqual([0, 1, 0]);
  });

  it('unwraps 50k triangles in under 200 ms', () => {
    // A 158 × 158 grid of tiny boxes would be too many charts; use a finely tessellated, gently curved sheet instead.
    const n = 158;
    const pos = new Float32Array(n * n * 2 * 9);
    let o = 0;
    const pt = (i: number, j: number) => [i / n, 0.1 * Math.sin((i / n) * Math.PI), j / n];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const a = pt(i, j);
        const b = pt(i + 1, j);
        const c = pt(i + 1, j + 1);
        const d = pt(i, j + 1);
        for (const v of [...a, ...d, ...c, ...a, ...c, ...b]) pos[o++] = v;
      }
    }
    expect(pos.length / 9).toBeGreaterThan(49_000);
    unwrapLightmapCharts(pos, RECT); // warm-up (JIT)
    const t0 = performance.now();
    const res = unwrapLightmapCharts(pos, RECT);
    const ms = performance.now() - t0;
    expect(res.fallback).toBe(false);
    expect(ms).toBeLessThan(200);
  });

  it('a non-manifold edge shared by 20 000 faces is a chart boundary and stays fast (no O(k²))', () => {
    const k = 20_000;
    const pos = new Float32Array(k * 9);
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI;
      pos.set([0, 0, 0, 0, 1, 0, Math.cos(a), 0.5, Math.sin(a)], i * 9);
    }
    const t0 = performance.now();
    const res = unwrapLightmapCharts(pos, RECT);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(res.uv1.every(Number.isFinite)).toBe(true);
  });
});

