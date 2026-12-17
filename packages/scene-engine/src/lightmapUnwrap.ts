/**
 * S7-06c: deterministic lightmap chart unwrapper for placed items (interim until authored uv2 arrives, S7-06d).
 *
 * The 6-face box projection (`generateBoxUv1`) maps every +Z triangle of a cabinet (door front, inner back panel, shelf
 * fronts) onto the same texels. This unwrapper splits the mesh into charts of edge-connected triangles whose normals stay
 * within `CHART_MAX_ANGLE_DEG` of the chart's seed, projects each chart on its seed plane, and shelf-packs the charts into
 * the item's atlas rectangle with one uniform texel density and pixel gutters. Pure Float32Array math, no Three.js, so the
 * baker and the walkthrough binder produce byte-identical `uv1` for the same geometry.
 */
import { generateBoxUv1, type PackedAtlasChart } from './lightmapAtlas';

export const CHART_MAX_ANGLE_DEG = 30;
/**
 * cos(30°) as a literal: chart decisions must be byte-identical on every engine (the baker runs in Chrome, the binder in
 * any browser, Safari on iPhone included), so only + − × ÷, sqrt, round and ceil (IEEE-exact) decide charts: no cosine,
 * hypot or exponential, whose last bits may differ between engines.
 */
export const CHART_COS_MAX = 0.8660254037844386;
/** Every chart gets at least this many pixels per axis, so a thin board edge owns texel centres instead of inheriting a
 * neighbour's light through dilation. */
export const MIN_CHART_AXIS_PX = 2;
/** Above this many charts the smallest are merged into 26 direction buckets (they may overlap inside their bucket). */
export const MAX_UNWRAP_CHARTS = 768;
/** Above this many triangles the item falls back to the box projection (the binder unwraps on phones too). */
export const MAX_UNWRAP_TRIANGLES = 100_000;
/**
 * Version of the chart algorithm (thresholds, caps, gutters, ordering, axes). Recorded in v2 manifests: the binder recomputes
 * unwrapped charts with the current code, so a bake made by another version is not bound to `charts` / `mesh` receivers.
 * Bump on any change that alters `unwrapLightmapCharts` output.
 */
export const LIGHTMAP_UV_ALGO = 1;
/** Empty texels between charts (and at the rectangle border) so bilinear filtering and dilation never mix two charts. */
export const UNWRAP_GUTTER_PX = 2;
const WELD_EPS = 1e-5;
const DEGENERATE_AREA = 1e-12;

export interface UnwrapRect extends Pick<PackedAtlasChart, 'u0' | 'v0' | 'u1' | 'v1'> {
  /** The rectangle's size in atlas pixels (gutters are measured in these). */
  pw: number;
  ph: number;
}

export interface UnwrapResult {
  uv1: Float32Array;
  chartCount: number;
  /** Covered share of the rectangle (sum of triangle areas in pixels / rectangle pixels). */
  usedFraction: number;
  /** Texels per metre inside the rectangle (0 on fallback). */
  texelsPerMetre: number;
  /** True when the box projection was used (too many triangles, or the charts do not fit at one pixel each). */
  fallback: boolean;
}

type Vec3 = [number, number, number];

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6 || 0;
const len3 = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

/**
 * Deterministic in-plane axes for a unit normal: `axisV` is world up projected on the plane (world −Z for near-horizontal
 * planes), `axisU = axisV × n`. Components are rounded so float noise cannot flip a sign between two runs.
 */
export function planeAxes(n: Vec3): { axisU: Vec3; axisV: Vec3 } {
  const ref: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1];
  const d = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2];
  let vx = ref[0] - d * n[0];
  let vy = ref[1] - d * n[1];
  let vz = ref[2] - d * n[2];
  const vl = len3(vx, vy, vz) || 1;
  vx /= vl;
  vy /= vl;
  vz /= vl;
  // axisU = axisV × n
  let ux = vy * n[2] - vz * n[1];
  let uy = vz * n[0] - vx * n[2];
  let uz = vx * n[1] - vy * n[0];
  const ul = len3(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  return { axisU: [round6(ux), round6(uy), round6(uz)], axisV: [round6(vx), round6(vy), round6(vz)] };
}

interface Chart {
  faces: number[];
  axisU: Vec3;
  axisV: Vec3;
  minU: number;
  minV: number;
  w: number;
  h: number;
  area: number;
}

function bucketOf(n: Vec3): number {
  const q = (v: number) => (v > 0.38 ? 2 : v < -0.38 ? 0 : 1);
  return q(n[0]) * 9 + q(n[1]) * 3 + q(n[2]);
}

function bucketNormal(bucket: number): Vec3 {
  const x = Math.floor(bucket / 9) - 1;
  const y = (Math.floor(bucket / 3) % 3) - 1;
  const z = (bucket % 3) - 1;
  const l = len3(x, y, z) || 1;
  return x === 0 && y === 0 && z === 0 ? [0, 1, 0] : [x / l, y / l, z / l];
}

/** Shelf-packs integer boxes (gutter on every side); returns positions or null when they do not fit. */
function shelfPack(boxes: readonly { w: number; h: number }[], order: readonly number[], W: number, H: number, g: number): Int32Array | null {
  const pos = new Int32Array(boxes.length * 2);
  let x = g;
  let y = g;
  let shelf = 0;
  for (const i of order) {
    const b = boxes[i]!;
    if (b.w + 2 * g > W || b.h + 2 * g > H) return null;
    if (x + b.w + g > W) {
      x = g;
      y += shelf + g;
      shelf = 0;
    }
    if (y + b.h + g > H) return null;
    pos[i * 2] = x;
    pos[i * 2 + 1] = y;
    x += b.w + g;
    if (b.h > shelf) shelf = b.h;
  }
  return pos;
}

/**
 * Unwraps a non-indexed triangle list (`positions`, 9 floats per triangle) into `rect`. Deterministic for a given input.
 */
export function unwrapLightmapCharts(
  positions: ArrayLike<number>,
  rect: UnwrapRect,
  options: { gutterPx?: number; maxCharts?: number; maxTriangles?: number } = {},
): UnwrapResult {
  const vertexCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(vertexCount / 3);
  const uv1 = new Float32Array(vertexCount * 2);
  const gutter = options.gutterPx ?? UNWRAP_GUTTER_PX;
  const maxCharts = Math.max(27, options.maxCharts ?? MAX_UNWRAP_CHARTS);
  const W = Math.max(1, Math.round(rect.pw));
  const H = Math.max(1, Math.round(rect.ph));

  const fallback = (): UnwrapResult => ({
    uv1: generateBoxUv1(positions, null, rect),
    chartCount: 0,
    usedFraction: 0,
    texelsPerMetre: 0,
    fallback: true,
  });
  if (triCount === 0) return { uv1, chartCount: 0, usedFraction: 0, texelsPerMetre: 0, fallback: false };
  if (triCount > (options.maxTriangles ?? MAX_UNWRAP_TRIANGLES) || vertexCount % 3 !== 0) return fallback();

  // 1. Face normals and areas.
  const fn = new Float64Array(triCount * 3);
  const fa = new Float64Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const ax = positions[o]!;
    const ay = positions[o + 1]!;
    const az = positions[o + 2]!;
    const e1x = positions[o + 3]! - ax;
    const e1y = positions[o + 4]! - ay;
    const e1z = positions[o + 5]! - az;
    const e2x = positions[o + 6]! - ax;
    const e2y = positions[o + 7]! - ay;
    const e2z = positions[o + 8]! - az;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const len = len3(cx, cy, cz);
    fa[t] = len / 2;
    if (len > 0) {
      fn[t * 3] = cx / len;
      fn[t * 3 + 1] = cy / len;
      fn[t * 3 + 2] = cz / len;
    }
  }

  // 2. Weld by quantised position -> vertex ids, then an edge -> faces map.
  const ids = new Int32Array(vertexCount);
  const weld = new Map<string, number>();
  for (let i = 0; i < vertexCount; i++) {
    const key = `${Math.round(positions[i * 3]! / WELD_EPS)},${Math.round(positions[i * 3 + 1]! / WELD_EPS)},${Math.round(positions[i * 3 + 2]! / WELD_EPS)}`;
    let id = weld.get(key);
    if (id === undefined) {
      id = weld.size;
      weld.set(key, id);
    }
    ids[i] = id;
  }
  const nV = weld.size;
  const edgeFaces = new Map<number, number[]>();
  const edgeKey = (a: number, b: number) => (a < b ? a * nV + b : b * nV + a);
  for (let t = 0; t < triCount; t++) {
    for (let e = 0; e < 3; e++) {
      const a = ids[t * 3 + e]!;
      const b = ids[t * 3 + ((e + 1) % 3)]!;
      if (a === b) continue;
      const k = edgeKey(a, b);
      const list = edgeFaces.get(k);
      if (list) list.push(t);
      else edgeFaces.set(k, [t]);
    }
  }

  // 3. Flood-fill charts in face order.
  const cosMax = CHART_COS_MAX;
  const chartOf = new Int32Array(triCount).fill(-1);
  const groups: { faces: number[]; seed: Vec3 }[] = [];
  const queue: number[] = [];
  for (let seed = 0; seed < triCount; seed++) {
    if (chartOf[seed] !== -1 || fa[seed]! < DEGENERATE_AREA) continue;
    const sn: Vec3 = [fn[seed * 3]!, fn[seed * 3 + 1]!, fn[seed * 3 + 2]!];
    const id = groups.length;
    const faces: number[] = [];
    chartOf[seed] = id;
    queue.length = 0;
    queue.push(seed);
    for (let qi = 0; qi < queue.length; qi++) {
      const t = queue[qi]!;
      faces.push(t);
      for (let e = 0; e < 3; e++) {
        const a = ids[t * 3 + e]!;
        const b = ids[t * 3 + ((e + 1) % 3)]!;
        if (a === b) continue;
        const list = edgeFaces.get(edgeKey(a, b))!;
        // A non-manifold edge (three or more faces) is a chart boundary: correct, and it keeps fans of thousands of faces
        // on one edge from costing O(k²) (review S7-06 #4).
        if (list.length > 2) continue;
        for (const g of list) {
          if (chartOf[g] !== -1 || fa[g]! < DEGENERATE_AREA) continue;
          if (fn[g * 3]! * sn[0] + fn[g * 3 + 1]! * sn[1] + fn[g * 3 + 2]! * sn[2] < cosMax) continue;
          chartOf[g] = id;
          queue.push(g);
        }
      }
    }
    groups.push({ faces, seed: sn });
  }

  // Guard: too many charts -> keep the largest, merge the rest into direction buckets.
  const areaOf = (faces: readonly number[]) => faces.reduce((s, f) => s + fa[f]!, 0);
  let finalGroups = groups.map((g) => ({ ...g, area: areaOf(g.faces) }));
  if (finalGroups.length > maxCharts) {
    const order = finalGroups.map((_, i) => i).sort((a, b) => finalGroups[b]!.area - finalGroups[a]!.area || a - b);
    const keep = new Set(order.slice(0, maxCharts - 27));
    const buckets = new Map<number, number[]>();
    finalGroups.forEach((g, i) => {
      if (keep.has(i)) return;
      const bucket = bucketOf(g.seed);
      const list = buckets.get(bucket);
      if (list) list.push(...g.faces);
      else buckets.set(bucket, [...g.faces]);
    });
    const kept = finalGroups.filter((_, i) => keep.has(i));
    const merged = [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([bucket, faces]) => {
        faces.sort((a, b) => a - b);
        return { faces, seed: bucketNormal(bucket), area: areaOf(faces) };
      });
    finalGroups = [...kept, ...merged];
  }

  // 4. Project every chart on its seed plane.
  const charts: Chart[] = finalGroups.map(({ faces, seed, area }) => {
    const { axisU, axisV } = planeAxes(seed);
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const f of faces) {
      for (let k = 0; k < 3; k++) {
        const i = (f * 3 + k) * 3;
        const x = positions[i]!;
        const y = positions[i + 1]!;
        const z = positions[i + 2]!;
        const u = x * axisU[0] + y * axisU[1] + z * axisU[2];
        const v = x * axisV[0] + y * axisV[1] + z * axisV[2];
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    return { faces, axisU, axisV, minU, minV, w: Math.max(0, maxU - minU), h: Math.max(0, maxV - minV), area };
  });

  // 5. One texel density for the whole item: the largest that shelf-packs inside the rectangle.
  const order = (boxes: { w: number; h: number }[]) =>
    charts.map((_, i) => i).sort((a, b) => boxes[b]!.h - boxes[a]!.h || boxes[b]!.w - boxes[a]!.w || charts[a]!.faces[0]! - charts[b]!.faces[0]! || a - b);
  const minPx = MIN_CHART_AXIS_PX;
  const boxesAt = (s: number) => charts.map((c) => ({ w: Math.max(minPx, Math.ceil(c.w * s)), h: Math.max(minPx, Math.ceil(c.h * s)) }));
  /** Per-axis scale: the common density, stretched so a chart thinner than `minPx` spans just under `minPx` pixels. */
  const axisScale = (extent: number, s: number) => (extent * s >= minPx ? s : extent > 1e-9 ? (minPx - 0.02) / extent : 0);
  const tryPack = (s: number) => {
    const boxes = boxesAt(s);
    const pos = shelfPack(boxes, order(boxes), W, H, gutter);
    return pos ? { boxes, pos } : null;
  };
  const bboxArea = charts.reduce((sum, c) => sum + Math.max(c.w, 1e-6) * Math.max(c.h, 1e-6), 0);
  let hi = Math.sqrt((W * H) / Math.max(bboxArea, 1e-12));
  let lo = 0;
  let best = tryPack(hi);
  let bestS = best ? hi : 0;
  if (!best) {
    for (let iter = 0; iter < 20; iter++) {
      const mid = (lo + hi) / 2;
      const packed = tryPack(mid);
      if (packed) {
        best = packed;
        bestS = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }
  if (!best || !(bestS > 0)) return fallback();

  // 6. Write uv1: each chart at its packed pixel origin, scaled by the common density.
  const du = rect.u1 - rect.u0;
  const dv = rect.v1 - rect.v0;
  let coveredPx = 0;
  charts.forEach((c, ci) => {
    const ox = best.pos[ci * 2]!;
    const oy = best.pos[ci * 2 + 1]!;
    const su = axisScale(c.w, bestS);
    const sv = axisScale(c.h, bestS);
    coveredPx += c.area * su * sv;
    for (const f of c.faces) {
      for (let k = 0; k < 3; k++) {
        const vi = f * 3 + k;
        const x = positions[vi * 3]!;
        const y = positions[vi * 3 + 1]!;
        const z = positions[vi * 3 + 2]!;
        const u = (x * c.axisU[0] + y * c.axisU[1] + z * c.axisU[2] - c.minU) * su;
        const v = (x * c.axisV[0] + y * c.axisV[1] + z * c.axisV[2] - c.minV) * sv;
        uv1[vi * 2] = rect.u0 + ((ox + u) / W) * du;
        uv1[vi * 2 + 1] = rect.v0 + ((oy + v) / H) * dv;
      }
    }
  });
  // Degenerate faces (no chart) collapse onto the rectangle's corner: zero area, never rasterised.
  for (let t = 0; t < triCount; t++) {
    if (chartOf[t] !== -1 || fa[t]! >= DEGENERATE_AREA) continue;
    for (let k = 0; k < 3; k++) {
      uv1[(t * 3 + k) * 2] = rect.u0;
      uv1[(t * 3 + k) * 2 + 1] = rect.v0;
    }
  }

  return {
    uv1,
    chartCount: charts.length,
    usedFraction: Math.min(1, coveredPx / (W * H)),
    texelsPerMetre: bestS,
    fallback: false,
  };
}
