import { linearToSrgbByte, type EncodedLightmap, type RasterizeMeshInput } from './atlasRasterizer';

/**
 * Even with two pixels of padding a smooth fabric can have a different light level on either
 * side of a UV cut. Match the two bilinear samples that WebGL will actually show. The sparse
 * constraints are shared by day and night. Nothing about them is needed by the viewer.
 */
const MAX_TRIANGLES = 40_000;
const PER_MESH = 8192;
const MAX_SAMPLES = 16_384;
const next = (v: number) => v % 3 === 2 ? v - 2 : v + 1;

interface Constraint {
  /** Indices in the compact list of touched texels and signed bilinear coefficients. */
  ids: number[];
  weights: number[];
}

interface SeamPlan {
  pixels: number[];
  pairs: Constraint[];
}

/** Only automatically unwrapped, individually packed islands. No box fallback or imported UVs. */
export function planItemSeams(meshes: readonly RasterizeMeshInput[], width: number, height: number): SeamPlan {
  const pixels: number[] = [];
  const pairs: Constraint[] = [];
  const slots = new Map<number, number>();
  const slot = (pixel: number) => {
    let id = slots.get(pixel);
    if (id === undefined) {
      id = pixels.length;
      slots.set(pixel, id);
      pixels.push(pixel);
    }
    return id;
  };
  const taps = (x: number, y: number, sign: number, pair: Constraint) => {
    const left = Math.floor(x);
    const top = Math.floor(y);
    const dx = x - left;
    const dy = y - top;
    const o = top * width + left;
    pair.ids.push(slot(o), slot(o + 1), slot(o + width), slot(o + width + 1));
    pair.weights.push(sign * (1 - dx) * (1 - dy), sign * dx * (1 - dy), sign * (1 - dx) * dy, sign * dx * dy);
  };
  let remaining = MAX_TRIANGLES;
  for (const { worldPositions: p, worldNormals: n, uv1, indices } of meshes) {
    const vertices = p.length / 3;
    if (indices || vertices % 3 || vertices > Math.min(PER_MESH, remaining) * 3) continue;
    if (pairs.length >= MAX_SAMPLES) break;
    remaining -= vertices / 3;
    const weld = new Map<string, number>();
    const ids = new Int32Array(vertices);
    const x = (v: number) => uv1[2 * v]! * width - 0.5;
    const y = (v: number) => uv1[2 * v + 1]! * height - 0.5;
    const distance = (a: number, b: number) => Math.hypot(x(a) - x(b), y(a) - y(b));
    const smooth = (a: number, b: number) =>
      n[3 * a]! * n[3 * b]! + n[3 * a + 1]! * n[3 * b + 1]! + n[3 * a + 2]! * n[3 * b + 2]! > 0.99999;
    for (let v = 0; v < vertices; v++) {
      const i = 3 * v;
      const key = Math.round(p[i]! * 1e5) + ',' + Math.round(p[i + 1]! * 1e5) + ',' + Math.round(p[i + 2]! * 1e5);
      const id = weld.get(key) ?? weld.size;
      ids[v] = id;
      weld.set(key, id);
    }
    // A usable cut is a shared edge with exactly two incident faces of opposite winding.
    const edges = new Map<number, number>();
    const twins = new Int32Array(vertices).fill(-1);
    for (let v = 0; v < vertices; v += 3) {
      const area = (x(v + 1) - x(v)) * (y(v + 2) - y(v)) - (x(v + 2) - x(v)) * (y(v + 1) - y(v));
      if (!(Math.abs(area) > 1e-7)) continue;
      for (let a = v; a < v + 3; a++) {
        const from = ids[a]!;
        const to = ids[next(a)]!;
        if (from === to) continue;
        const key = Math.min(from, to) * vertices + Math.max(from, to);
        const first = edges.get(key);
        if (first === undefined) edges.set(key, a);
        else twins[first] = twins[first] === -1 && ids[first] === to ? a : -2;
      }
    }
    const ends = new Set<string>();
    for (const a of edges.values()) {
      const d = twins[a]!;
      if (d < 0) continue;
      const b = next(a);
      const c = next(d);
      if (!smooth(a, c) || !smooth(b, d) || distance(a, c) < 1 || distance(b, d) < 1) continue;
      const count = Math.ceil(Math.max(distance(a, b), distance(c, d)));
      if (!count || count > MAX_SAMPLES - pairs.length - 1) continue;
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const ax = x(a) + t * (x(b) - x(a));
        const ay = y(a) + t * (y(b) - y(a));
        const bx = x(c) + t * (x(d) - x(c));
        const by = y(c) + t * (y(d) - y(c));
        if (Math.min(ax, ay, bx, by) < 0 || Math.max(ax, bx) >= width - 1 || Math.max(ay, by) >= height - 1) continue;
        if (i === 0 || i === count) {
          const l = (i === 0 ? a : b) * 2;
          const r = (i === 0 ? c : d) * 2;
          const key = [uv1[l] + ',' + uv1[l + 1], uv1[r] + ',' + uv1[r + 1]].sort().join('/');
          if (ends.has(key)) continue;
          ends.add(key);
        }
        const pair: Constraint = { ids: [], weights: [] };
        taps(ax, ay, 1, pair);
        taps(bx, by, -1, pair);
        pairs.push(pair);
      }
    }
  }
  return { pixels, pairs };
}

const srgbToLinear = Float32Array.from({ length: 256 }, (_, i) => {
  const x = i / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
});

/**
 * Project the difference towards zero in linear display space after highlight compression.
 * Only the eight taps of each cut participate. Prefer moving padding over measured texels,
 * and anchor the latter to their original values each sweep so gradients cannot drift freely.
 */
export function stitchItemSeams(plan: SeamPlan, encoded: EncodedLightmap, valid: Uint8Array): void {
  const { pairs, pixels } = plan;
  if (!pairs.length) return;
  const rgba = encoded.srgbRgba;
  const values = new Float32Array(3 * pixels.length);
  const mobility = new Float32Array(pixels.length);
  for (let i = 0; i < pixels.length; i++) {
    const pixel = pixels[i]!;
    mobility[i] = valid[pixel] ? 0.4 : 1;
    for (let k = 0; k < 3; k++) values[3 * i + k] = srgbToLinear[rgba[pixel * 4 + k]!]!;
  }
  const original = values.slice();
  for (let pass = 0; pass < 5; pass++) {
    for (let j = 0; j < pairs.length; j++) {
      const { ids, weights } = pairs[pass % 2 ? pairs.length - j - 1 : j]!;
      let r = 0, g = 0, b = 0, denom = 0;
      for (let i = 0; i < 8; i++) {
        const id = ids[i]!;
        const w = weights[i]!;
        denom += w * w * mobility[id]!;
        r += w * values[3 * id]!;
        g += w * values[3 * id + 1]!;
        b += w * values[3 * id + 2]!;
      }
      for (let i = 0; i < 8; i++) {
        const id = ids[i]!;
        const scale = (0.75 * weights[i]! * mobility[id]!) / denom;
        values[3 * id] = Math.max(0, values[3 * id]! - scale * r);
        values[3 * id + 1] = Math.max(0, values[3 * id + 1]! - scale * g);
        values[3 * id + 2] = Math.max(0, values[3 * id + 2]! - scale * b);
      }
    }
    for (let i = 0; i < pixels.length; i++) {
      if (mobility[i] === 1) continue;
      for (let j = i * 3; j < i * 3 + 3; j++) values[j] = 0.97 * values[j]! + 0.03 * original[j]!;
    }
  }
  for (let i = 0; i < pixels.length; i++) {
    for (let k = 0; k < 3; k++) rgba[4 * pixels[i]! + k] = linearToSrgbByte(values[3 * i + k]!);
  }
}
