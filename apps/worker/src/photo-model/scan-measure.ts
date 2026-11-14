/**
 * OC-11 (rules 17, 18) — a scan too poor to keep, read as a measurement of the frame under the seat.
 *
 * The phone scan of a thin-legged product melts its surfaces, but the legs and rails below the seat survive as thin
 * geometry. This reads them: the scan is normalised as the pipeline does (floor at 0, centred), turned about the up
 * axis until it is mirror-symmetric with its tallest part at the back (a seat's back is its highest edge, so its opening
 * faces +Z), then
 *   - the floor contacts: clusters of vertices within `floorBand` of the floor, each cluster's centre a foot;
 *   - slices: at fixed heights, the clusters of vertices within `sliceBand` of that height (centres and sizes).
 * Everything is reported in the blueprint's millimetres: x from the left face, y up, z from the back face, with the
 * scan's own bounds centred in the declared box (the scan is not scaled; the size mismatch is reported).
 *
 * OC-10a part 3a (D4, review B6) — the same reading for any product, not one chair:
 *   - size is compared without naming an axis: height, and the long and short side of the smallest rectangle around the
 *     footprint, against the declared height and the sorted declared width and depth (`footprintRectangle`,
 *     `compareSize`). A scan that arrives turned by any angle, or with width and depth swapped, compares the same;
 *   - the turn that places feet and slices in the blueprint's frame is trusted only when the scan's mirror share reaches
 *     `SYMMETRY_TRUSTED` (`alignment.trusted`); below it the landmarks must not be used (`FRAME_UNMEASURED`). Where two
 *     mirror planes a quarter turn apart are equally good (a table, a shelf), the declared width and depth choose;
 *   - slices are cut at the heights the caller gives (from the draft: up to the underside of its lowest part that is
 *     not frame), `DEFAULT_SLICE_TOP` when it gives none.
 *
 * Pure functions over a flat array of world positions (metres, glTF frame: y up, +Z front), so they test without a file.
 */
import { type Document } from '@gltf-transform/core';

export type Vec3 = [number, number, number];

/**
 * Every triangle of every mesh of the default scene, in world space (node transforms applied), as a triangle soup:
 * nine numbers (three corners) per triangle. Only triangle lists are read; a scan exports nothing else.
 */
export function worldTriangles(doc: Document): Float32Array {
  const out: number[] = [];
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  scene?.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const m = node.getWorldMatrix();
    const v: number[] = [0, 0, 0];
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos || prim.getMode() !== 4) continue;
      const indices = prim.getIndices();
      const count = indices ? indices.getCount() : pos.getCount();
      for (let i = 0; i + 2 < count; i += 3) {
        for (let corner = 0; corner < 3; corner++) {
          pos.getElement(indices ? indices.getScalar(i + corner) : i + corner, v);
          const [x, y, z] = v as Vec3;
          out.push(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!);
        }
      }
    }
  });
  return new Float32Array(out);
}

/** The positions turned by `yaw` radians about +Y (right-handed: +X towards -Z for a positive angle). */
export function rotateYaw(positions: Float32Array, yaw: number): Float32Array {
  const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    out[i] = c * x + s * z;
    out[i + 1] = y;
    out[i + 2] = -s * x + c * z;
  }
  return out;
}

export function boundsOf(positions: Float32Array): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const value = positions[i + k]!;
      if (value < min[k]!) min[k] = value;
      if (value > max[k]!) max[k] = value;
    }
  }
  return { min, max };
}

/** Floor at 0, centred on X and Z by the bounds, as `normalizeGlb` does. */
export function normalisePositions(positions: Float32Array): Float32Array {
  const { min, max } = boundsOf(positions);
  const [cx, cz] = [(min[0] + max[0]) / 2, (min[2] + max[2]) / 2];
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = positions[i]! - cx;
    out[i + 1] = positions[i + 1]! - min[1];
    out[i + 2] = positions[i + 2]! - cz;
  }
  return out;
}

/**
 * How mirror-symmetric the positions are about the plane x = (min x + max x) / 2: the share of occupied voxels (edge
 * `cell` metres) whose mirror image is occupied too. 1 for a perfectly symmetric shape.
 */
export function mirrorShare(positions: Float32Array, cell: number): number {
  const { min, max } = boundsOf(positions);
  const mid = (min[0] + max[0]) / 2;
  const key = (i: number, j: number, k: number) => `${i},${j},${k}`;
  const occupied = new Set<string>();
  for (let p = 0; p < positions.length; p += 3) {
    occupied.add(key(Math.round((positions[p]! - mid) / cell), Math.round(positions[p + 1]! / cell), Math.round(positions[p + 2]! / cell)));
  }
  let both = 0;
  for (const item of occupied) {
    const [i, j, k] = item.split(',').map(Number) as Vec3;
    if (occupied.has(key(-i, j, k))) both++;
  }
  return occupied.size === 0 ? 0 : both / occupied.size;
}

/** Every `stride`-th vertex: enough to judge symmetry, quick to turn many times. */
export function subsample(positions: Float32Array, stride: number): Float32Array {
  if (stride <= 1) return positions;
  const out: number[] = [];
  for (let i = 0; i < positions.length; i += 3 * stride) out.push(positions[i]!, positions[i + 1]!, positions[i + 2]!);
  return new Float32Array(out);
}

/** The convex hull of points on the floor plan (x, z), counter-clockwise, without repeating the first point. */
export function convexHull(points: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted.map(([x, z]) => [x, z]);
  const cross = (o: readonly [number, number], a: readonly [number, number], b: readonly [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: readonly (readonly [number, number])[]) => {
    const out: (readonly [number, number])[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())].map(([x, z]) => [x, z]);
}

export interface FootprintRectangle {
  /** The rectangle's long and short side, metres. */
  long: number;
  short: number;
  /** The direction of the long side on the floor plan, radians from +X towards +Z, in [0, π). Unstable for a square or round footprint; the sides are not. */
  angle: number;
}

/**
 * The smallest rectangle (by area) around the footprint: every vertex dropped onto the floor plan. One side of that
 * rectangle lies along an edge of the convex hull, so each hull edge is tried. The result does not depend on how the
 * scan is turned about the up axis, which is the point: a per-axis extent of a turned box is not its size.
 */
export function footprintRectangle(positions: Float32Array): FootprintRectangle {
  const points: [number, number][] = [];
  for (let i = 0; i + 2 < positions.length; i += 3) points.push([positions[i]!, positions[i + 2]!]);
  const hull = convexHull(points);
  if (hull.length === 0) return { long: 0, short: 0, angle: 0 };
  let best = { area: Infinity, along: 0, across: 0, angle: 0 };
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i]!, hull[(i + 1) % hull.length]!];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-12 && hull.length > 1) continue;
    const [ux, uz] = length < 1e-12 ? [1, 0] : [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, z] of hull) {
      const [u, v] = [x * ux + z * uz, -x * uz + z * ux];
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const [along, across] = [u1 - u0, v1 - v0];
    if (along * across < best.area) best = { area: along * across, along, across, angle: Math.atan2(uz, ux) };
  }
  const turn = best.along >= best.across ? best.angle : best.angle + Math.PI / 2;
  return { long: Math.max(best.along, best.across), short: Math.min(best.along, best.across), angle: ((turn % Math.PI) + Math.PI) % Math.PI };
}

/** D4's starting values: beyond `ask` the vendor is asked (the pipeline's own tolerance, `validateGlb`); beyond `record` it is only written down. */
export const SIZE_THRESHOLDS = { record: 1.15, ask: 1.35 } as const;

/** `MATCH`: within `record`. `RECORDED`: beyond `record`, not beyond `ask`. `MISMATCH`: beyond `ask` (check code `SIZE_MISMATCH`). */
export type SizeVerdict = 'MATCH' | 'RECORDED' | 'MISMATCH';

export interface SizeComparison {
  verdict: SizeVerdict;
  /** Millimetres. `long` and `short` are the footprint rectangle's sides for the scan, the larger and smaller of width and depth for the declared size. */
  scan: { long: number; short: number; height: number };
  declared: { long: number; short: number; height: number };
  /** Scan over declared per dimension (above 1: the scan is larger), three decimals. */
  ratio: { long: number; short: number; height: number };
  /** The largest of the three as larger-over-smaller (always at least 1): what the thresholds are applied to. */
  worst: number;
  worstDimension: 'long' | 'short' | 'height';
  thresholds: { record: number; ask: number };
}

/**
 * The scan's size against the declared one with no axis named: height against height, the footprint rectangle's long
 * side against the larger of width and depth, its short side against the smaller. All in metres. A quarter turn, or
 * width and depth entered the other way round, changes nothing here.
 */
export function compareSize(
  scan: { long: number; short: number; height: number },
  declared: { width: number; depth: number; height: number },
  thresholds: { record: number; ask: number } = SIZE_THRESHOLDS,
): SizeComparison {
  const sorted = { long: Math.max(declared.width, declared.depth), short: Math.min(declared.width, declared.depth), height: declared.height };
  const mm = (value: number) => Math.round(value * 1000);
  const keys = ['long', 'short', 'height'] as const;
  const signed = (k: (typeof keys)[number]) => scan[k] / Math.max(1e-6, sorted[k]);
  const apart = (k: (typeof keys)[number]) => Math.max(scan[k], sorted[k]) / Math.max(1e-6, Math.min(scan[k], sorted[k]));
  const worstDimension = keys.reduce((a, b) => (apart(b) > apart(a) ? b : a));
  const worst = apart(worstDimension);
  const round3 = (value: number) => Math.round(value * 1000) / 1000;
  return {
    verdict: worst > thresholds.ask ? 'MISMATCH' : worst > thresholds.record ? 'RECORDED' : 'MATCH',
    scan: { long: mm(scan.long), short: mm(scan.short), height: mm(scan.height) },
    declared: { long: mm(sorted.long), short: mm(sorted.short), height: mm(sorted.height) },
    ratio: { long: round3(signed('long')), short: round3(signed('short')), height: round3(signed('height')) },
    worst: round3(worst),
    worstDimension,
    thresholds: { record: thresholds.record, ask: thresholds.ask },
  };
}

/**
 * The mirror share (see `mirrorShare`, 20 mm voxels) from which the chosen turn is trusted to place landmarks in the
 * blueprint's frame. Set in part 3a from what was at hand on 2026-11-14, which is two scans of the owner's:
 *   - the Corta chair's phone scan, whose turn (2°) the spike's frame run used and the owner's review bore out: 0.50;
 *   - the mirrored wardrobe's photogrammetry, which holds the room and not the product: 0.217.
 * Reconstructions of catalogue models from one side (half orbit) and a ghosted one read 0.40 to 0.53 with the right
 * turn. The value sits under the one known-good scan, not midway, because a wrong trust spends a paid frame call on
 * wrong landmarks while a wrong distrust only flags the frame. Two scans are not a calibration: part 6 revisits it.
 * The share also depends on the product's size against the 20 mm voxel (the same shape at 40 % scale read 0.89
 * instead of 0.53), so it is compared only on scans at their real size.
 */
export const SYMMETRY_TRUSTED = 0.45;

/** Two mirror planes a quarter turn apart count as equally good when their shares differ by at most this. */
const QUARTER_TURN_TIE = 0.05;

/**
 * Which of two equally symmetric turns a quarter apart was taken: `single-plane` (there was no second one),
 * `by-declared-size` (the one whose width and depth fit the declared ones), `undecided` (the declared footprint is
 * square, or both fit alike: the first is kept; for a shape with four-fold symmetry either is right).
 */
export type QuarterTurn = 'single-plane' | 'by-declared-size' | 'undecided';

export interface YawChoice {
  /** Radians about +Y applied to the normalised scan. */
  yaw: number;
  /** The mirror share at that yaw (0..1), and the best share half a turn round the other way (a mirror plane is found twice). */
  symmetry: number;
  /** Where the highest vertices lie after turning: negative z means at the back, as a seat's back should be. */
  topZ: number;
  /** Only when a declared size was given: how a second mirror plane a quarter turn away was dealt with. */
  quarterTurn?: QuarterTurn;
}

/**
 * The turn about the up axis that makes the scan mirror-symmetric left to right with its highest part at the back.
 * Angles are tried every `stepDeg` over half a turn; the better of the two facings of the best plane is the one whose
 * top (the highest `topShare` of vertices) lies behind the centre (for a product that is the same front and back the
 * facing does not matter).
 *
 * With `declared` (metres), a product with two mirror planes is not left a quarter turn off: when the turn a quarter
 * further is as symmetric (within 0.05), the one whose extents fit the declared width (x) and depth (z) is taken.
 */
export function chooseYaw(
  positions: Float32Array,
  options: { stepDeg?: number; cell?: number; topShare?: number; declared?: { width: number; depth: number } } = {},
): YawChoice {
  const step = options.stepDeg ?? 1;
  const cell = options.cell ?? 0.02;
  let best = { yaw: 0, symmetry: -1 };
  for (let deg = 0; deg < 180; deg += step) {
    const yaw = (deg * Math.PI) / 180;
    const share = mirrorShare(normalisePositions(rotateYaw(positions, yaw)), cell);
    if (share > best.symmetry) best = { yaw, symmetry: share };
  }
  let quarterTurn: QuarterTurn | undefined;
  if (options.declared) {
    quarterTurn = 'single-plane';
    const { width, depth } = options.declared;
    const other = best.yaw + Math.PI / 2;
    const otherShare = mirrorShare(normalisePositions(rotateYaw(positions, other)), cell);
    if (otherShare >= best.symmetry - QUARTER_TURN_TIE) {
      // How far the turned extents are from the declared width and depth, as the sum of the two log ratios.
      const misfit = (yaw: number) => {
        const { min, max } = boundsOf(rotateYaw(positions, yaw));
        return Math.abs(Math.log(Math.max(1e-6, max[0] - min[0]) / width)) + Math.abs(Math.log(Math.max(1e-6, max[2] - min[2]) / depth));
      };
      const [kept, turned] = [misfit(best.yaw), misfit(other)];
      if (Math.max(width, depth) / Math.min(width, depth) < 1.05 || Math.abs(kept - turned) < 0.05) quarterTurn = 'undecided';
      else {
        quarterTurn = 'by-declared-size';
        if (turned < kept) best = { yaw: other, symmetry: otherShare };
      }
    }
  }
  const topZ = (yaw: number) => {
    const turned = normalisePositions(rotateYaw(positions, yaw));
    const heights: number[] = [];
    for (let i = 1; i < turned.length; i += 3) heights.push(turned[i]!);
    heights.sort((a, b) => b - a);
    const cut = heights[Math.max(0, Math.floor(heights.length * (options.topShare ?? 0.03)) - 1)] ?? 0;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < turned.length; i += 3) if (turned[i + 1]! >= cut) { sum += turned[i + 2]!; n++; }
    return n === 0 ? 0 : sum / n;
  };
  const forward = topZ(best.yaw);
  const extra = quarterTurn ? { quarterTurn } : {};
  if (forward <= 0) return { yaw: best.yaw, symmetry: best.symmetry, topZ: forward, ...extra };
  const turned = best.yaw + Math.PI;
  return { yaw: turned, symmetry: best.symmetry, topZ: topZ(turned), ...extra };
}

export interface Cluster {
  /** Centre (mean of its vertices) on the floor plane, metres: x, z. */
  centre: [number, number];
  /** Extent on x and z, metres. */
  size: [number, number];
  count: number;
}

/**
 * Connected groups of points on the x-z plane: points fall into square cells of `cell` metres, and cells that touch
 * (eight neighbours) form one group. Groups of fewer than `minCount` points are dropped as noise. Largest first.
 */
export function clusters2d(points: readonly (readonly [number, number])[], cell: number, minCount = 1): Cluster[] {
  const cells = new Map<string, number[]>();
  points.forEach(([x, z], i) => {
    const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    const list = cells.get(key);
    if (list) list.push(i);
    else cells.set(key, [i]);
  });
  const seen = new Set<string>();
  const out: Cluster[] = [];
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [start];
    const members: number[] = [];
    while (stack.length > 0) {
      const key = stack.pop()!;
      members.push(...cells.get(key)!);
      const [i, k] = key.split(',').map(Number) as [number, number];
      for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) {
        const next = `${i + di},${k + dk}`;
        if (!seen.has(next) && cells.has(next)) { seen.add(next); stack.push(next); }
      }
    }
    if (members.length < minCount) continue;
    let [sx, sz] = [0, 0];
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const m of members) {
      const [x, z] = points[m]!;
      sx += x; sz += z;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    out.push({ centre: [sx / members.length, sz / members.length], size: [x1 - x0, z1 - z0], count: members.length });
  }
  return out.sort((a, b) => b.count - a.count);
}

/** The x, z of every vertex whose height lies in [low, high]. */
export function band(positions: Float32Array, low: number, high: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1]!;
    if (y >= low && y <= high) out.push([positions[i]!, positions[i + 2]!]);
  }
  return out;
}

/**
 * Where a triangle soup crosses the level y = `height`: per crossing triangle the two points where its edges pass the
 * level, as x, z. Long thin triangles (a scanned leg has corners only at its ends) are found as well as small ones.
 */
export function section(triangles: Float32Array, height: number): [number, number][] {
  const out: [number, number][] = [];
  for (let t = 0; t + 8 < triangles.length; t += 9) {
    for (let e = 0; e < 3; e++) {
      const a = t + e * 3;
      const b = t + ((e + 1) % 3) * 3;
      const [ya, yb] = [triangles[a + 1]! - height, triangles[b + 1]! - height];
      if ((ya < 0 && yb >= 0) || (ya >= 0 && yb < 0)) {
        const k = ya / (ya - yb);
        out.push([triangles[a]! + k * (triangles[b]! - triangles[a]!), triangles[a + 2]! + k * (triangles[b + 2]! - triangles[a + 2]!)]);
      }
    }
  }
  return out;
}

/**
 * The feet: clusters of what touches the floor (y = 0): the corners within `floorBand` of it and the level halfway up
 * that band. Groups of fewer than `minCount` points are noise.
 */
export const floorFeet = (triangles: Float32Array, options: { floorBand?: number; cell?: number; minCount?: number } = {}): Cluster[] => {
  const floorBand = options.floorBand ?? 0.015;
  return clusters2d([...band(triangles, -1, floorBand), ...section(triangles, floorBand / 2)], options.cell ?? 0.02, options.minCount ?? 3);
};

export interface Slice { height: number; clusters: Cluster[] }

/** Cross-sections: at each height, the clusters of where the triangles cross that level. */
export const slices = (triangles: Float32Array, heights: readonly number[], options: { cell?: number; minCount?: number } = {}): Slice[] =>
  heights.map((height) => ({ height, clusters: clusters2d(section(triangles, height), options.cell ?? 0.02, options.minCount ?? 2) }));

/** D4: where the slices stop when the draft has no part that is not frame, metres. */
export const DEFAULT_SLICE_TOP = 0.44;
const MAX_SLICES = 64;

/**
 * The heights to slice at, metres: every `step` from the floor up to and including `top` (the underside of the lowest
 * part of the draft that is not frame). Nothing when `top` is below one step; at most 64 levels (the step widens).
 */
export function sliceHeightsTo(top: number = DEFAULT_SLICE_TOP, step = 0.04): number[] {
  if (!(Number.isFinite(top) && Number.isFinite(step) && step > 0)) throw new Error('slice top and step must be finite, the step positive');
  const count = Math.floor(top / step + 1e-9);
  const stride = Math.max(1, Math.ceil(count / MAX_SLICES));
  const out: number[] = [];
  for (let n = stride; n <= count; n += stride) out.push(Math.round(n * step * 1000) / 1000);
  return out;
}

/** A caller's list of slice heights (metres) made usable: finite, above the floor, to the millimetre, ascending, no repeats. */
export function cleanSliceHeights(heights: readonly number[]): number[] {
  if (heights.some((h) => !Number.isFinite(h) || h <= 0)) throw new Error('slice heights must be positive numbers of metres');
  if (heights.length > MAX_SLICES) throw new Error(`at most ${MAX_SLICES} slice heights`);
  return [...new Set(heights.map((h) => Math.round(h * 1000) / 1000))].filter((h) => h > 0).sort((a, b) => a - b);
}

/**
 * Legs whose tip the scan lost: a thin cluster of the lowest slice with no foot below it (within `near` on the floor
 * plan) is followed to the nearest thin cluster of the next slice, and that line is carried down to the floor.
 */
export function extrapolatedFeet(feet: readonly Cluster[], low: Slice, next: Slice, options: { near?: number; thin?: number; reach?: number } = {}): Cluster[] {
  const near = options.near ?? 0.06;
  const thin = options.thin ?? 0.05;
  const reach = options.reach ?? 0.08;
  const isThin = (c: Cluster) => Math.max(c.size[0], c.size[1]) <= thin;
  const distance = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const out: Cluster[] = [];
  for (const end of low.clusters.filter(isThin)) {
    if (feet.some((foot) => distance(foot.centre, end.centre) <= near)) continue;
    const above = next.clusters.filter(isThin).sort((a, b) => distance(a.centre, end.centre) - distance(b.centre, end.centre))[0];
    if (!above || distance(above.centre, end.centre) > reach || !(next.height > low.height)) continue;
    const k = low.height / (next.height - low.height);
    out.push({ centre: [end.centre[0] + (end.centre[0] - above.centre[0]) * k, end.centre[1] + (end.centre[1] - above.centre[1]) * k], size: [0, 0], count: 0 });
  }
  return out;
}

export interface MmCluster {
  id: string;
  x: number;
  y: number;
  z: number;
  sizeX: number;
  sizeZ: number;
  count: number;
  /** A foot the scan lost, carried down from the two lowest slices (see `extrapolatedFeet`). */
  extrapolated?: true;
}

export interface ScanMeasure {
  /** Degrees about +Y applied to the normalised scan; how symmetric it is then; where its top lies (mm, negative = back). */
  alignment: {
    yawDeg: number;
    symmetry: number;
    topZmm: number;
    method: string;
    /** D4: the turn may place landmarks only when `symmetry` reaches `symmetryThreshold`; otherwise the frame is `FRAME_UNMEASURED`. */
    trusted: boolean;
    symmetryThreshold: number;
    /** Absent when the yaw was given. */
    quarterTurn?: QuarterTurn;
  };
  /** The smallest rectangle around the footprint, mm, and its long side's direction in the scan as it arrived (degrees from +X towards +Z, 0..180). Does not depend on the turn. */
  footprint: { long: number; short: number; angleDeg: number };
  /** The yaw-free size comparison (D4, D5 `SIZE_MISMATCH`). */
  size: SizeComparison;
  /** The scan's size after turning, mm (x, y, z), and the declared size it is placed in. Per-axis: meaningful only when `alignment.trusted`. */
  scanSize: { x: number; y: number; z: number };
  declared: { x: number; y: number; z: number };
  /** F1.. by size; the centre of each floor contact. */
  feet: MmCluster[];
  /** Per height, S<height>.<n> by size. */
  slices: { y: number; clusters: MmCluster[] }[];
}

/**
 * The whole reading of one scan. `declared` is metres (width x, depth z, height y). The scan's turned bounds are centred
 * in the declared box on x and z; heights are kept.
 */
export function measureScan(
  raw: Float32Array,
  declared: { width: number; depth: number; height: number },
  options: {
    yawDeg?: number;
    /** Slice heights in metres (from the draft). Takes precedence over `sliceStep` and `sliceTop`. */
    sliceHeights?: readonly number[];
    sliceStep?: number;
    sliceTop?: number;
    stride?: number;
    floorBand?: number;
    minCount?: number;
    symmetryThreshold?: number;
    sizeThresholds?: { record: number; ask: number };
  } = {},
): { measure: ScanMeasure; aligned: Float32Array } {
  const normalised = normalisePositions(raw);
  const stride = options.stride ?? Math.max(1, Math.floor(normalised.length / 3 / 40_000));
  const rectangle = footprintRectangle(normalised);
  const choice: YawChoice = options.yawDeg === undefined
    ? chooseYaw(subsample(normalised, stride), { declared: { width: declared.width, depth: declared.depth } })
    : { yaw: (options.yawDeg * Math.PI) / 180, symmetry: mirrorShare(normalisePositions(rotateYaw(subsample(normalised, stride), (options.yawDeg * Math.PI) / 180)), 0.02), topZ: Number.NaN };
  const aligned = normalisePositions(rotateYaw(normalised, choice.yaw));
  const { min, max } = boundsOf(aligned);
  const mm = (value: number) => Math.round(value * 1000);
  const toMm = (prefix: string, height: number) => (cluster: Cluster, i: number): MmCluster => ({
    id: `${prefix}${i + 1}`,
    x: mm(declared.width / 2 + cluster.centre[0]),
    y: mm(height),
    z: mm(declared.depth / 2 + cluster.centre[1]),
    sizeX: mm(cluster.size[0]),
    sizeZ: mm(cluster.size[1]),
    count: cluster.count,
  });
  const minCount = options.minCount ?? 3;
  const heights = options.sliceHeights ? cleanSliceHeights(options.sliceHeights) : sliceHeightsTo(options.sliceTop ?? DEFAULT_SLICE_TOP, options.sliceStep ?? 0.04);
  const threshold = options.symmetryThreshold ?? SYMMETRY_TRUSTED;
  const cuts = slices(aligned, heights, { minCount: 2 });
  const found = floorFeet(aligned, { floorBand: options.floorBand ?? 0.015, minCount });
  const lost = cuts.length >= 2 ? extrapolatedFeet(found, cuts[0]!, cuts[1]!) : [];
  const feet = [...found, ...lost].map(toMm('F', 0)).map((foot, i) => (i >= found.length ? { ...foot, extrapolated: true as const } : foot));
  const cut = cuts.map((slice) => ({
    y: mm(slice.height),
    clusters: slice.clusters.map(toMm(`S${mm(slice.height)}.`, slice.height)),
  }));
  return {
    aligned,
    measure: {
      alignment: {
        yawDeg: Math.round(((choice.yaw * 180) / Math.PI) * 10) / 10,
        symmetry: Math.round(choice.symmetry * 1000) / 1000,
        topZmm: Number.isFinite(choice.topZ) ? mm(choice.topZ) : Number.NaN,
        method: options.yawDeg === undefined
          ? 'turned about up in 1° steps to the most mirror-symmetric left-right (20 mm voxels); of two such turns a quarter apart, the one that fits the declared width and depth; then the facing whose highest 3 % of vertices lie behind the centre'
          : 'turned by the given yaw',
        trusted: choice.symmetry >= threshold,
        symmetryThreshold: threshold,
        ...(choice.quarterTurn ? { quarterTurn: choice.quarterTurn } : {}),
      },
      footprint: { long: mm(rectangle.long), short: mm(rectangle.short), angleDeg: Math.round(((rectangle.angle * 180) / Math.PI) * 10) / 10 },
      size: compareSize({ long: rectangle.long, short: rectangle.short, height: max[1] - min[1] }, declared, options.sizeThresholds),
      scanSize: { x: mm(max[0] - min[0]), y: mm(max[1] - min[1]), z: mm(max[2] - min[2]) },
      declared: { x: mm(declared.width), y: mm(declared.height), z: mm(declared.depth) },
      feet,
      slices: cut,
    },
  };
}
