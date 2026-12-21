/**
 * OC-30 step 4 (`sc-5a`, V1 "twin identity"): parts that are mirror images of each other across the build's centre plane
 * (x = 0) must match. Twins are found by name (`left_arm` and `right_arm`, `leg_back_left` and `leg_back_right`) or by position
 * (two parts with the same triangle count and box sizes, each where the other's mirror image lies, and no third such part
 * within reach: a row or ring of like parts is not a set of twins), then one is reflected
 * across x = 0 and both surfaces are compared at sampled points: the largest distance from a point of either to the other's
 * surface. Twins built by one call (a loop over both sides, or one half mirrored) match to the float; a twin moved, widened or
 * reshaped on its own does not. Lines only. A pair too large to read is left out (never a line).
 *
 * Axes are the script's (mm, X width with the centre at 0, Y depth, Z up). Pure: no I/O.
 */
import type { PartMesh } from './agent-thickness';

/** Twins may differ by max(3 mm, 0.5 % of the pair's box diagonal). */
export const TWIN_TOLERANCE_MM = 3;
export const TWIN_TOLERANCE_RATIO = 0.005;
/** A part with more triangles is not compared (the build is held to 50 000). */
export const TWIN_MAX_TRIANGLES = 20_000;
/** At most this many pairs are compared in one build. */
export const TWIN_MAX_PAIRS = 12;
/** Points sampled on each part of a pair. */
const SAMPLES = 400;
/** A part on the centre plane (its box centre within this of x = 0, mm) has no twin by position. */
const CENTRE_MM = 5;
/** Position twins: box sizes within this share of each other, and the mirrored centres within max(50 mm, half the part's size). */
const SIZE_SHARE = 0.5;
const CENTRE_REACH_MM = 50;

export interface TwinPair {
  a: string;
  b: string;
  /** How the pair was found. */
  by: 'name' | 'position';
  /** The largest distance between the mirrored surfaces, mm (0.1), and where on `a` (its point, mm). */
  worstMm: number;
  at: [number, number, number];
  toleranceMm: number;
  ok: boolean;
}

const tenth = (value: number): number => Math.round(value * 10) / 10 + 0;

/** Name tokens: `leg_back_left` → leg, back, left; `leftArm` → left, arm. */
const tokens = (name: string): string[] => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 0);
const SWAP: Record<string, string> = { left: 'right', right: 'left', l: 'r', r: 'l' };
/** The name's twin key: its tokens with left/right swapped; null when it names no side. */
function mirroredName(name: string): string | null {
  const list = tokens(name);
  if (!list.some((token) => token in SWAP)) return null;
  return list.map((token) => SWAP[token] ?? token).join('_');
}

/** A part reflected across x = 0 (triangles keep their order: only distances are read). */
function reflected(mesh: PartMesh): PartMesh {
  const tri = Float64Array.from(mesh.tri);
  for (let i = 0; i < tri.length; i += 3) tri[i] = -tri[i]!;
  return { name: mesh.name, tri, min: [-mesh.max[0], mesh.min[1], mesh.min[2]], max: [-mesh.min[0], mesh.max[1], mesh.max[2]] };
}

/** Deterministic points on a mesh's surface: each triangle's centroid and corners, thinned evenly to about `count`. */
function samples(mesh: PartMesh, count: number): [number, number, number][] {
  const t = mesh.tri;
  const all: [number, number, number][] = [];
  for (let i = 0; i < t.length; i += 9) {
    all.push([(t[i]! + t[i + 3]! + t[i + 6]!) / 3, (t[i + 1]! + t[i + 4]! + t[i + 7]!) / 3, (t[i + 2]! + t[i + 5]! + t[i + 8]!) / 3]);
    for (const k of [0, 3, 6]) all.push([t[i + k]!, t[i + k + 1]!, t[i + k + 2]!]);
  }
  if (all.length <= count) return all;
  const step = all.length / count;
  return Array.from({ length: count }, (_v, n) => all[Math.floor(n * step)]!);
}

/** The squared distance from p to a triangle (Ericson, Real-Time Collision Detection 5.1.5). */
function pointTriangle2(p: readonly number[], t: Float64Array, i: number): number {
  const ax = t[i]!, ay = t[i + 1]!, az = t[i + 2]!, bx = t[i + 3]!, by = t[i + 4]!, bz = t[i + 5]!, cx = t[i + 6]!, cy = t[i + 7]!, cz = t[i + 8]!;
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = p[0]! - ax, apy = p[1]! - ay, apz = p[2]! - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (x: number, y: number, z: number): number => (p[0]! - x) ** 2 + (p[1]! - y) ** 2 + (p[2]! - z) ** 2;
  if (d1 <= 0 && d2 <= 0) return at(ax, ay, az);
  const bpx = p[0]! - bx, bpy = p[1]! - by, bpz = p[2]! - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return at(ax + v * abx, ay + v * aby, az + v * abz); }
  const cpx = p[0]! - cx, cpy = p[1]! - cy, cpz = p[2]! - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return at(ax + w * acx, ay + w * acy, az + w * acz); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return at(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)); }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return at(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

/** A uniform grid of a mesh's triangles (by their boxes) for nearest-surface queries. */
function gridOf(mesh: PartMesh): (p: readonly number[]) => number {
  const lo = mesh.min, hi = mesh.max;
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1);
  const cell = span / 16;
  const dims = [0, 1, 2].map((k) => Math.max(1, Math.ceil((hi[k]! - lo[k]!) / cell) + 1));
  const cells = new Map<number, number[]>();
  const key = (i: number, j: number, k: number): number => (i * dims[1]! + j) * dims[2]! + k;
  const t = mesh.tri;
  for (let i = 0; i < t.length; i += 9) {
    const c0 = [0, 1, 2].map((k) => Math.floor((Math.min(t[i + k]!, t[i + 3 + k]!, t[i + 6 + k]!) - lo[k]!) / cell));
    const c1 = [0, 1, 2].map((k) => Math.floor((Math.max(t[i + k]!, t[i + 3 + k]!, t[i + 6 + k]!) - lo[k]!) / cell));
    for (let x = c0[0]!; x <= c1[0]!; x++) for (let y = c0[1]!; y <= c1[1]!; y++) for (let z = c0[2]!; z <= c1[2]!; z++) {
      const at = key(x, y, z);
      const list = cells.get(at);
      if (list) list.push(i); else cells.set(at, [i]);
    }
  }
  return (p) => {
    const c = [0, 1, 2].map((k) => Math.min(dims[k]! - 1, Math.max(0, Math.floor((p[k]! - lo[k]!) / cell))));
    // Distance from p to the grid's box: rings start there.
    const outside = Math.hypot(...[0, 1, 2].map((k) => Math.max(0, lo[k]! - p[k]!, p[k]! - hi[k]!)));
    let best = Infinity;
    const seen = new Set<number>();
    const maxRing = Math.max(...dims);
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let x = c[0]! - ring; x <= c[0]! + ring; x++) for (let y = c[1]! - ring; y <= c[1]! + ring; y++) for (let z = c[2]! - ring; z <= c[2]! + ring; z++) {
        if (Math.max(Math.abs(x - c[0]!), Math.abs(y - c[1]!), Math.abs(z - c[2]!)) !== ring) continue;
        if (x < 0 || y < 0 || z < 0 || x >= dims[0]! || y >= dims[1]! || z >= dims[2]!) continue;
        for (const i of cells.get(key(x, y, z)) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          best = Math.min(best, pointTriangle2(p, t, i));
        }
      }
      // Every triangle nearer than the rings searched so far has been seen.
      if (Math.sqrt(best) <= Math.max(outside, ring * cell)) break;
    }
    return Math.sqrt(best);
  };
}

/** The largest distance between two surfaces at sampled points, both ways, and the point of `a` (or of `b`) where it is. */
function surfaceGap(a: PartMesh, b: PartMesh): { worst: number; at: [number, number, number] } {
  const nearA = gridOf(a), nearB = gridOf(b);
  let worst = 0;
  let at: [number, number, number] = [0, 0, 0];
  for (const p of samples(a, SAMPLES)) { const d = nearB(p); if (d > worst) { worst = d; at = p; } }
  for (const p of samples(b, SAMPLES)) { const d = nearA(p); if (d > worst) { worst = d; at = p; } }
  return { worst, at };
}

const centreX = (mesh: PartMesh): number => (mesh.min[0] + mesh.max[0]) / 2;
const sizes = (mesh: PartMesh): number[] => [0, 1, 2].map((k) => mesh.max[k]! - mesh.min[k]!);

/** A build whose box centre lies this far off x = 0, mm, is not read for twins (they are mirrored about x = 0). */
export const TWIN_CENTRE_MM = 10;
/**
 * Whether two named parts are alike enough to be twins: box sizes within `SIZE_SHARE` (or `NAME_SIZE_SLACK_MM`, a thin leg made
 * wider) of each other on every axis (a name pair that
 * is not, a chaise on one side or unequal doors, is not compared: architect review).
 */
const NAME_SIZE_SLACK_MM = 25;
function alike(a: PartMesh, b: PartMesh): boolean {
  const p = sizes(a), q = sizes(b);
  return p.every((value, k) => Math.abs(value - q[k]!) <= Math.max(SIZE_SHARE * Math.max(value, q[k]!), NAME_SIZE_SLACK_MM));
}

/**
 * The build's twins (see the module's note), each compared; `{ offCentreMm }` when the build's box is not centred on x = 0
 * (architect review: mirroring about x = 0 assumes the prompt's centring; an off-centre build would line every pair).
 */
export function twinRead(meshes: readonly PartMesh[], deadline = Infinity): TwinPair[] | { offCentreMm: number } {
  let lo = Infinity, hi = -Infinity;
  for (const mesh of meshes) { lo = Math.min(lo, mesh.min[0]); hi = Math.max(hi, mesh.max[0]); }
  const centre = (lo + hi) / 2;
  if (Math.abs(centre) > TWIN_CENTRE_MM) return { offCentreMm: tenth(centre) };
  return twinPairs(meshes, deadline);
}

/** The build's twins (see the module's note), each compared. */
export function twinPairs(meshes: readonly PartMesh[], deadline = Infinity): TwinPair[] {
  const pairs: { a: PartMesh; b: PartMesh; by: TwinPair['by'] }[] = [];
  const used = new Set<string>();
  // By name first: the part on the left (−x) is `a`.
  const byKey = new Map(meshes.map((mesh) => [tokens(mesh.name).join('_'), mesh]));
  for (const mesh of meshes) {
    if (used.has(mesh.name)) continue;
    const key = mirroredName(mesh.name);
    const other = key ? byKey.get(key) : undefined;
    if (!other || other === mesh || used.has(other.name) || !alike(mesh, other)) continue;
    used.add(mesh.name); used.add(other.name);
    const [a, b] = centreX(mesh) <= centreX(other) ? [mesh, other] : [other, mesh];
    pairs.push({ a, b, by: 'name' });
  }
  // By position: same triangle count, box sizes within SIZE_SHARE, the mirrored centre nearest and within reach.
  for (const mesh of meshes) {
    if (used.has(mesh.name) || centreX(mesh) >= -CENTRE_MM) continue;
    const size = sizes(mesh);
    const reach = Math.max(CENTRE_REACH_MM, Math.max(...size) / 2);
    const centre = [-centreX(mesh), (mesh.min[1] + mesh.max[1]) / 2, (mesh.min[2] + mesh.max[2]) / 2];
    let best: { other: PartMesh; d: number } | null = null;
    let candidates = 0;
    for (const other of meshes) {
      if (other === mesh || used.has(other.name) || centreX(other) <= CENTRE_MM || other.tri.length !== mesh.tri.length) continue;
      const otherSize = sizes(other);
      if (!size.every((value, k) => Math.abs(value - otherSize[k]!) <= SIZE_SHARE * Math.max(value, otherSize[k]!, 1))) continue;
      const d = Math.hypot(centre[0]! - centreX(other), centre[1]! - (other.min[1] + other.max[1]) / 2, centre[2]! - (other.min[2] + other.max[2]) / 2);
      if (d > reach) continue;
      candidates += 1;
      if (!best || d < best.d) best = { other, d };
    }
    // One candidate only: in a row or a ring of like parts (ribs, slats, rods round a base) the mirror image is not one part's.
    if (!best || candidates > 1) continue;
    used.add(mesh.name); used.add(best.other.name);
    pairs.push({ a: mesh, b: best.other, by: 'position' });
  }
  const out: TwinPair[] = [];
  for (const { a, b, by } of pairs) {
    // Code review: past the deadline the pairs left are not compared (never a line).
    if (out.length >= TWIN_MAX_PAIRS || Date.now() > deadline) break;
    if (a.tri.length / 9 > TWIN_MAX_TRIANGLES || b.tri.length / 9 > TWIN_MAX_TRIANGLES) continue;
    const mirrored = reflected(b);
    const diagonal = Math.hypot(...[0, 1, 2].map((k) => Math.max(a.max[k]!, mirrored.max[k]!) - Math.min(a.min[k]!, mirrored.min[k]!)));
    const toleranceMm = Math.max(TWIN_TOLERANCE_MM, TWIN_TOLERANCE_RATIO * diagonal);
    const { worst, at } = surfaceGap(a, mirrored);
    out.push({ a: a.name, b: b.name, by, worstMm: tenth(worst), at: [tenth(at[0]), tenth(at[1]), tenth(at[2])], toleranceMm: tenth(toleranceMm), ok: worst <= toleranceMm });
  }
  return out;
}
