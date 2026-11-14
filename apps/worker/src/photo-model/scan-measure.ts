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

export interface YawChoice {
  /** Radians about +Y applied to the normalised scan. */
  yaw: number;
  /** The mirror share at that yaw (0..1), and the best share half a turn round the other way (a mirror plane is found twice). */
  symmetry: number;
  /** Where the highest vertices lie after turning: negative z means at the back, as a seat's back should be. */
  topZ: number;
}

/**
 * The turn about the up axis that makes the scan mirror-symmetric left to right with its highest part at the back.
 * Angles are tried every `stepDeg` over half a turn; the better of the two facings of the best plane is the one whose
 * top (the highest `topShare` of vertices) lies behind the centre.
 */
export function chooseYaw(positions: Float32Array, options: { stepDeg?: number; cell?: number; topShare?: number } = {}): YawChoice {
  const step = options.stepDeg ?? 1;
  const cell = options.cell ?? 0.02;
  let best = { yaw: 0, symmetry: -1 };
  for (let deg = 0; deg < 180; deg += step) {
    const yaw = (deg * Math.PI) / 180;
    const share = mirrorShare(normalisePositions(rotateYaw(positions, yaw)), cell);
    if (share > best.symmetry) best = { yaw, symmetry: share };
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
  if (forward <= 0) return { yaw: best.yaw, symmetry: best.symmetry, topZ: forward };
  const turned = best.yaw + Math.PI;
  return { yaw: turned, symmetry: best.symmetry, topZ: topZ(turned) };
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
  alignment: { yawDeg: number; symmetry: number; topZmm: number; method: string };
  /** The scan's size after turning, mm (x, y, z), and the declared size it is placed in. */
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
  options: { yawDeg?: number; sliceStep?: number; sliceTop?: number; stride?: number; floorBand?: number; minCount?: number } = {},
): { measure: ScanMeasure; aligned: Float32Array } {
  const normalised = normalisePositions(raw);
  const stride = options.stride ?? Math.max(1, Math.floor(normalised.length / 3 / 40_000));
  const choice = options.yawDeg === undefined
    ? chooseYaw(subsample(normalised, stride))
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
  const step = options.sliceStep ?? 0.04;
  const top = options.sliceTop ?? 0.44;
  const heights: number[] = [];
  for (let h = step; h <= top + 1e-9; h += step) heights.push(Math.round(h * 1000) / 1000);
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
          ? 'turned about up in 1° steps to the most mirror-symmetric left-right (20 mm voxels), then the facing whose highest 3 % of vertices lie behind the centre (the back of the hoop is its top)'
          : 'turned by the given yaw',
      },
      scanSize: { x: mm(max[0] - min[0]), y: mm(max[1] - min[1]), z: mm(max[2] - min[2]) },
      declared: { x: mm(declared.width), y: mm(declared.height), z: mm(declared.depth) },
      feet,
      slices: cut,
    },
  };
}
