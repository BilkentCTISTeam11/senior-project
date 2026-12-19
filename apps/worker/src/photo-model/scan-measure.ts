/**
 * OC-11 (rules 17, 18) — a scan too poor to keep, read as a measurement of the frame under the seat.
 *
 * The phone scan of a thin-legged product melts its surfaces, but the legs and rails below the seat survive as thin
 * geometry. This reads them: the scan is normalised as the pipeline does (floor at 0, centred), turned about the up
 * axis until it is mirror-symmetric with its tallest part at the back (a seat's back is its highest edge, so its opening
 * faces +Z), then
 *   - the floor contacts: what the scan's surface covers within `floorBand` of the floor, joined into connected patches;
 *     a patch no wider than `footMax` is a foot, a wider one is a base (a plinth, a box standing on its bottom);
 *   - slices: at the given heights, the connected patches of where the surface crosses that level (centres and sizes).
 * Everything is reported in the blueprint's millimetres: x from the left face, y up, z from the back face, with the
 * scan's own bounds centred in the declared box (the scan is not scaled; the size mismatch is reported).
 *
 * OC-10a part 3a (D4, review B6) — the same reading for any product, not one chair:
 *   - size is compared without naming an axis: height, and the long and short side of the smallest rectangle around the
 *     footprint, against the declared height and the sorted declared width and depth (`footprintRectangle`,
 *     `compareSize`). A scan that arrives turned by any angle, or with width and depth swapped, compares the same;
 *   - `alignment.trusted` says the turn about the up axis can be believed: the mirror share reaches `SYMMETRY_TRUSTED`
 *     and the turned width and depth do not contradict the declared ones. It says nothing about front and back
 *     (`alignment.facing`) or about the size (`size.verdict`);
 *   - `landmarksUsable` is what a consumer of feet and slices asks: the turn is trusted, the facing is decided and the
 *     size is not a mismatch. When it is false the frame is `FRAME_UNMEASURED` and `landmarksBlockedBy` says why;
 *   - slices are cut at the heights the caller gives (from the draft: up to the underside of its lowest part that is
 *     not frame), `DEFAULT_SLICE_TOP` when it gives none;
 *   - geometry far from the product (a stray piece of the room) is left out before anything is measured (`dropStrays`).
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

/** The triangles all of whose nine numbers are finite (a NaN corner would empty every bound taken after it). The same array when all are. */
export function finiteTriangles(triangles: Float32Array): Float32Array {
  const whole = triangles.length - (triangles.length % 9);
  let clean = whole === triangles.length;
  for (let i = 0; clean && i < whole; i++) if (!Number.isFinite(triangles[i]!)) clean = false;
  if (clean) return triangles;
  const out = new Float32Array(whole);
  let n = 0;
  for (let t = 0; t < whole; t += 9) {
    let finite = true;
    for (let i = t; i < t + 9; i++) if (!Number.isFinite(triangles[i]!)) { finite = false; break; }
    if (finite) { out.set(triangles.subarray(t, t + 9), n); n += 9; }
  }
  return out.slice(0, n);
}

/** How far (metres) a separate piece may lie from the rest and still belong to the product. */
export const STRAY_GAP = 0.15;

/**
 * The scan without its strays. Triangles that share a corner form a piece; the piece with the largest surface is the
 * product, and every other piece is kept while its bounding box lies within `gap` of the box around what is already
 * kept (a leg the scan cut loose from its seat stays; a piece of the room 0.9 m away goes). One stray triangle must not
 * decide the footprint or the height.
 */
export function dropStrays(triangles: Float32Array, gap = STRAY_GAP): { kept: Float32Array; dropped: { triangles: number; pieces: number } } {
  const none = { kept: triangles, dropped: { triangles: 0, pieces: 0 } };
  const corners = Math.floor(triangles.length / 9) * 3;
  if (corners <= 3) return none;
  // Corners with the same position (bit for bit) are one vertex: an open-addressed table over the float bits.
  const bits = new Uint32Array(triangles.buffer, triangles.byteOffset, corners * 3);
  let size = 1;
  while (size < corners * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const parent = new Int32Array(corners);
  const find = (i: number): number => {
    let root = i;
    while (parent[root]! !== root) root = parent[root]!;
    while (parent[i]! !== root) { const next = parent[i]!; parent[i] = root; i = next; }
    return root;
  };
  for (let c = 0; c < corners; c++) {
    const [bx, by, bz] = [bits[c * 3]!, bits[c * 3 + 1]!, bits[c * 3 + 2]!];
    let slot = ((Math.imul(bx, 73856093) ^ Math.imul(by, 19349663) ^ Math.imul(bz, 83492791)) >>> 0) & (size - 1);
    for (;;) {
      const other = table[slot]!;
      if (other === -1) { table[slot] = c; parent[c] = c; break; }
      if (bits[other * 3]! === bx && bits[other * 3 + 1]! === by && bits[other * 3 + 2]! === bz) { parent[c] = other; break; }
      slot = (slot + 1) & (size - 1);
    }
  }
  for (let c = 0; c < corners; c += 3) {
    const a = find(c);
    for (const other of [find(c + 1), find(c + 2)]) if (other !== a) parent[other] = a;
  }
  // Per piece: its surface and its bounding box.
  const pieces = new Map<number, { area: number; triangles: number; box: number[] }>();
  const root = new Int32Array(corners / 3);
  for (let c = 0; c < corners; c += 3) {
    const r = find(c);
    root[c / 3] = r;
    let piece = pieces.get(r);
    if (!piece) pieces.set(r, (piece = { area: 0, triangles: 0, box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] }));
    const p = c * 3;
    const [ux, uy, uz] = [triangles[p + 3]! - triangles[p]!, triangles[p + 4]! - triangles[p + 1]!, triangles[p + 5]! - triangles[p + 2]!];
    const [vx, vy, vz] = [triangles[p + 6]! - triangles[p]!, triangles[p + 7]! - triangles[p + 1]!, triangles[p + 8]! - triangles[p + 2]!];
    piece.area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    piece.triangles++;
    for (let i = p; i < p + 9; i++) {
      const k = (i - p) % 3;
      if (triangles[i]! < piece.box[k]!) piece.box[k] = triangles[i]!;
      if (triangles[i]! > piece.box[k + 3]!) piece.box[k + 3] = triangles[i]!;
    }
  }
  if (pieces.size === 1) return none;
  const list = [...pieces.entries()].sort((a, b) => b[1].area - a[1].area || b[1].triangles - a[1].triangles);
  const kept = new Set<number>([list[0]![0]]);
  const around = [...list[0]![1].box];
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, piece] of list) {
      if (kept.has(id)) continue;
      let far = 0;
      for (let k = 0; k < 3; k++) far += Math.max(0, piece.box[k]! - around[k + 3]!, around[k]! - piece.box[k + 3]!) ** 2;
      if (Math.sqrt(far) > gap) continue;
      kept.add(id);
      for (let k = 0; k < 3; k++) { around[k] = Math.min(around[k]!, piece.box[k]!); around[k + 3] = Math.max(around[k + 3]!, piece.box[k + 3]!); }
      changed = true;
    }
  }
  if (kept.size === pieces.size) return none;
  let left = 0;
  for (const id of kept) left += pieces.get(id)!.triangles;
  const out = new Float32Array(left * 9);
  let n = 0;
  for (let t = 0; t < root.length; t++) if (kept.has(root[t]!)) { out.set(triangles.subarray(t * 9, t * 9 + 9), n); n += 9; }
  return { kept: out, dropped: { triangles: root.length - left, pieces: pieces.size - kept.size } };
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

/** Voxel indices packed into one number: each index offset into 0..8191 (a product within ±80 m at 20 mm voxels). */
const VOXEL_OFFSET = 4096;
const VOXEL_SPAN = 8192;
const voxelKey = (i: number, j: number, k: number) => ((i + VOXEL_OFFSET) * VOXEL_SPAN + (j + VOXEL_OFFSET)) * VOXEL_SPAN + (k + VOXEL_OFFSET);

/**
 * How mirror-symmetric the positions are about the plane x = (min x + max x) / 2: the share of occupied voxels (edge
 * `cell` metres) whose mirror image is occupied too. 1 for a perfectly symmetric shape. Across the plane the voxel
 * index is rounded away from zero on both sides, so a point and its exact mirror image never land in voxels that are
 * not mirror images of each other.
 */
export function mirrorShare(positions: Float32Array, cell: number): number {
  const { min, max } = boundsOf(positions);
  const mid = (min[0] + max[0]) / 2;
  const occupied = new Set<number>();
  for (let p = 0; p < positions.length; p += 3) {
    const across = (positions[p]! - mid) / cell;
    occupied.add(voxelKey(Math.sign(across) * Math.round(Math.abs(across)), Math.round(positions[p + 1]! / cell), Math.round(positions[p + 2]! / cell)));
  }
  let both = 0;
  for (const key of occupied) {
    const k = key % VOXEL_SPAN;
    const j = ((key - k) / VOXEL_SPAN) % VOXEL_SPAN;
    const i = (key - k - j * VOXEL_SPAN) / (VOXEL_SPAN * VOXEL_SPAN) - VOXEL_OFFSET;
    if (occupied.has(voxelKey(-i, j - VOXEL_OFFSET, k - VOXEL_OFFSET))) both++;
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

/**
 * The floor-plan points that can be corners of the hull. Up to 20 000 vertices: all of them. Beyond that the plan is
 * cut into 2048 strips each way and only each strip's two extreme points are kept, which loses at most a strip's width
 * (under a millimetre for furniture) and spares sorting a million points.
 */
function hullCandidates(positions: Float32Array): [number, number][] {
  const count = Math.floor(positions.length / 3);
  const out: [number, number][] = [];
  if (count <= 20_000) {
    for (let i = 0; i < count; i++) out.push([positions[i * 3]!, positions[i * 3 + 2]!]);
    return out;
  }
  const STRIPS = 2048;
  const { min, max } = boundsOf(positions);
  const picked = new Set<number>();
  for (const [a, b] of [[0, 2], [2, 0]] as const) {
    const scale = STRIPS / Math.max(1e-9, max[a] - min[a]);
    const low = new Int32Array(STRIPS).fill(-1);
    const high = new Int32Array(STRIPS).fill(-1);
    for (let i = 0; i < count; i++) {
      const strip = Math.min(STRIPS - 1, Math.floor((positions[i * 3 + a]! - min[a]) * scale));
      const value = positions[i * 3 + b]!;
      if (low[strip]! === -1 || value < positions[low[strip]! * 3 + b]!) low[strip] = i;
      if (high[strip]! === -1 || value > positions[high[strip]! * 3 + b]!) high[strip] = i;
    }
    for (let s = 0; s < STRIPS; s++) if (low[s]! !== -1) { picked.add(low[s]!); picked.add(high[s]!); }
  }
  for (const i of picked) out.push([positions[i * 3]!, positions[i * 3 + 2]!]);
  return out;
}

export interface FootprintRectangle {
  /** The rectangle's long and short side, metres. */
  long: number;
  short: number;
  /** The direction of the long side on the floor plan, radians from +X towards +Z, in [0, π). Unstable for a square or round footprint; the sides are not. */
  angle: number;
}

/** Rectangles whose area is within this share of the smallest count as equally small (see `footprintRectangle`). */
const RECTANGLE_TIE = 0.03;

/**
 * The smallest rectangle (by area) around the footprint: every vertex dropped onto the floor plan. One side of that
 * rectangle lies along an edge of the convex hull, so each hull edge is tried. The result does not depend on how the
 * scan is turned about the up axis, which is the point: a per-axis extent of a turned box is not its size.
 *
 * Some footprints have several rectangles of the same area and different sides (a right triangle with 0.5 m legs fits
 * 0.5 × 0.5 and 0.71 × 0.35 alike), and which one wins would then hang on rounding, that is, on the turn. With
 * `declared` (metres), among the rectangles within 3 % of the smallest area the one whose sides are nearest the
 * declared long and short side is taken; without it, the one nearest a square.
 */
export function footprintRectangle(positions: Float32Array, declared?: { width: number; depth: number }): FootprintRectangle {
  const hull = convexHull(hullCandidates(positions));
  if (hull.length === 0) return { long: 0, short: 0, angle: 0 };
  const found: { area: number; long: number; short: number; angle: number }[] = [];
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
    const turn = Math.atan2(uz, ux) + (along >= across ? 0 : Math.PI / 2);
    found.push({ area: along * across, long: Math.max(along, across), short: Math.min(along, across), angle: ((turn % Math.PI) + Math.PI) % Math.PI });
  }
  if (found.length === 0) return { long: 0, short: 0, angle: 0 };
  const smallest = Math.min(...found.map((r) => r.area));
  const target = declared ? { long: Math.max(declared.width, declared.depth), short: Math.min(declared.width, declared.depth) } : null;
  const log = (a: number, b: number) => Math.abs(Math.log(Math.max(1e-6, a) / Math.max(1e-6, b)));
  const misfit = (r: { long: number; short: number }) => (target ? log(r.long, target.long) + log(r.short, target.short) : log(r.long, r.short));
  const best = found
    .filter((r) => r.area <= smallest * (1 + RECTANGLE_TIE) + 1e-12)
    .reduce((a, b) => (misfit(b) < misfit(a) - 1e-9 ? b : a));
  return { long: best.long, short: best.short, angle: best.angle };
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
  /** The largest of the three as larger-over-smaller (always at least 1), three decimals. The verdict is decided on this number as printed. */
  worst: number;
  worstDimension: 'long' | 'short' | 'height';
  thresholds: { record: number; ask: number };
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const round3 = (value: number) => Math.round(value * 1000) / 1000;
const apart = (a: number, b: number) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b));

/** Throws unless width, depth and height are finite and above zero: a size that is not a size must not compare as a match. */
export function assertDeclared(declared: { width: number; depth: number; height: number }): void {
  if (!declared || !positive(declared.width) || !positive(declared.depth) || !positive(declared.height)) {
    throw new Error('the declared width, depth and height must be finite numbers of metres above zero');
  }
}

/**
 * The scan's size against the declared one with no axis named: height against height, the footprint rectangle's long
 * side against the larger of width and depth, its short side against the smaller. All in metres. A quarter turn, or
 * width and depth entered the other way round, changes nothing here.
 *
 * Known limit: pairing sorted sides can understate a mismatch. A scan of 1.0 × 0.6 against a declared width 0.6 and
 * depth 1.0 reads as a match although, if the vendor's axes are right, both are 1.67 off. Without a trusted turn and
 * facing there is no telling which, and where there is one, `scanSize` against `declared` shows it.
 */
export function compareSize(
  scan: { long: number; short: number; height: number },
  declared: { width: number; depth: number; height: number },
  thresholds: { record: number; ask: number } = SIZE_THRESHOLDS,
): SizeComparison {
  assertDeclared(declared);
  if (![scan.long, scan.short, scan.height].every((value) => Number.isFinite(value) && value >= 0)) throw new Error('the scan\'s long side, short side and height must be finite and not negative');
  if (!(positive(thresholds.record) && positive(thresholds.ask) && thresholds.record >= 1 && thresholds.ask >= thresholds.record)) throw new Error('size thresholds must be ratios: 1 ≤ record ≤ ask');
  const sorted = { long: Math.max(declared.width, declared.depth), short: Math.min(declared.width, declared.depth), height: declared.height };
  const mm = (value: number) => Math.round(value * 1000);
  const keys = ['long', 'short', 'height'] as const;
  const worstDimension = keys.reduce((a, b) => (apart(scan[b], sorted[b]) > apart(scan[a], sorted[a]) ? b : a));
  const worst = round3(apart(scan[worstDimension], sorted[worstDimension]));
  return {
    verdict: worst > thresholds.ask ? 'MISMATCH' : worst > thresholds.record ? 'RECORDED' : 'MATCH',
    scan: { long: mm(scan.long), short: mm(scan.short), height: mm(scan.height) },
    declared: { long: mm(sorted.long), short: mm(sorted.short), height: mm(sorted.height) },
    ratio: { long: round3(scan.long / sorted.long), short: round3(scan.short / sorted.short), height: round3(scan.height / sorted.height) },
    worst,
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
/** How much better (sum of the two log ratios) the quarter-turned extents must fit the declared width and depth to be taken over a more symmetric turn. */
const QUARTER_TURN_CLEAR = 0.1;

/**
 * What the declared width and depth said about the turn:
 *   - `single-plane`: the turn a quarter further is less symmetric and fits the declared size no better;
 *   - `by-declared-size`: two turns a quarter apart were candidates and the one that fits the declared size was taken;
 *   - `undecided`: two equally symmetric turns, and the declared footprint is square or both fit alike: the first is
 *     kept (for a shape with four-fold symmetry either is right);
 *   - `contradicts-declared-size`: the turned width and depth disagree with the declared ones although the footprint
 *     rectangle agrees, so the turn is a quarter off or oblique: `trusted` is false.
 */
export type QuarterTurn = 'single-plane' | 'by-declared-size' | 'undecided' | 'contradicts-declared-size';

export interface YawChoice {
  /** Radians about +Y applied to the normalised scan. */
  yaw: number;
  /** The mirror share at that yaw (0..1), left to right. */
  symmetry: number;
  /** The mirror share front to back at that yaw (that is, left to right a quarter turn further). */
  crossSymmetry: number;
  /** Where the highest vertices lie after turning: negative z means at the back, as a seat's back should be. */
  topZ: number;
  /** Only when a declared size was given. */
  quarterTurn?: QuarterTurn;
}

/** The mean z of the highest `topShare` of the vertices of a turned, normalised scan. */
function topCentreZ(turned: Float32Array, topShare: number): number {
  const heights = new Float32Array(Math.floor(turned.length / 3));
  for (let i = 0; i < heights.length; i++) heights[i] = turned[i * 3 + 1]!;
  heights.sort();
  const cut = heights[heights.length - Math.max(1, Math.floor(heights.length * topShare))] ?? 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 2 < turned.length; i += 3) if (turned[i + 1]! >= cut) { sum += turned[i + 2]!; n++; }
  return n === 0 ? 0 : sum / n;
}

/** What `chooseYaw` reports for a turn that was given rather than searched. */
export function describeYaw(positions: Float32Array, yaw: number, options: { cell?: number; topShare?: number } = {}): YawChoice {
  const cell = options.cell ?? 0.02;
  return {
    yaw,
    symmetry: mirrorShare(normalisePositions(rotateYaw(positions, yaw)), cell),
    crossSymmetry: mirrorShare(normalisePositions(rotateYaw(positions, yaw + Math.PI / 2)), cell),
    topZ: topCentreZ(normalisePositions(rotateYaw(positions, yaw)), options.topShare ?? 0.03),
  };
}

/**
 * The turn about the up axis that makes the scan mirror-symmetric left to right with its highest part at the back.
 * Angles are tried every `stepDeg` over half a turn; the better of the two facings of the best plane is the one whose
 * top (the highest `topShare` of vertices) lies behind the centre. Whether that facing means anything is the caller's
 * to judge from `topZ` and `crossSymmetry` (see `measureScan`).
 *
 * With `declared` (metres), the declared width (x) and depth (z) are always asked, not only on a tie: a product with
 * two mirror planes whose one side the scan damaged is most symmetric a quarter turn off. The turn a quarter further
 * is taken when its extents fit the declared ones better and either it is as symmetric (within 0.05), or it fits
 * clearly better and its own share reaches `trustShare`.
 */
export function chooseYaw(
  positions: Float32Array,
  options: { stepDeg?: number; cell?: number; topShare?: number; declared?: { width: number; depth: number }; trustShare?: number } = {},
): YawChoice {
  const step = options.stepDeg ?? 1;
  const cell = options.cell ?? 0.02;
  const share = (yaw: number) => mirrorShare(normalisePositions(rotateYaw(positions, yaw)), cell);
  let best = { yaw: 0, symmetry: -1 };
  for (let deg = 0; deg < 180; deg += step) {
    const yaw = (deg * Math.PI) / 180;
    const found = share(yaw);
    if (found > best.symmetry) best = { yaw, symmetry: found };
  }
  let cross = share(best.yaw + Math.PI / 2);
  let quarterTurn: QuarterTurn | undefined;
  if (options.declared) {
    const { width, depth } = options.declared;
    // How far the turned extents are from the declared width and depth, as the sum of the two log ratios.
    const misfit = (yaw: number) => {
      const { min, max } = boundsOf(rotateYaw(positions, yaw));
      return Math.abs(Math.log(Math.max(1e-6, max[0] - min[0]) / width)) + Math.abs(Math.log(Math.max(1e-6, max[2] - min[2]) / depth));
    };
    const [kept, turned] = [misfit(best.yaw), misfit(best.yaw + Math.PI / 2)];
    const tie = cross >= best.symmetry - QUARTER_TURN_TIE;
    const alike = Math.max(width, depth) / Math.min(width, depth) < 1.05 || Math.abs(kept - turned) < 0.05;
    const clear = turned < kept - QUARTER_TURN_CLEAR && cross >= (options.trustShare ?? SYMMETRY_TRUSTED);
    if (!alike && turned < kept && (tie || clear)) {
      [best, cross] = [{ yaw: best.yaw + Math.PI / 2, symmetry: cross }, best.symmetry];
      quarterTurn = 'by-declared-size';
    } else quarterTurn = !tie ? 'single-plane' : alike ? 'undecided' : 'by-declared-size';
  }
  const topShare = options.topShare ?? 0.03;
  const extra = quarterTurn ? { quarterTurn } : {};
  const forward = topCentreZ(normalisePositions(rotateYaw(positions, best.yaw)), topShare);
  if (forward <= 0) return { yaw: best.yaw, symmetry: best.symmetry, crossSymmetry: cross, topZ: forward, ...extra };
  const turned = best.yaw + Math.PI;
  return { yaw: turned, symmetry: best.symmetry, crossSymmetry: cross, topZ: topCentreZ(normalisePositions(rotateYaw(positions, turned)), topShare), ...extra };
}

export interface Cluster {
  /** Centre on the floor plane, metres: x, z. For a patch of surface: weighted by how much surface lies where. */
  centre: [number, number];
  /** Extent on x and z, metres. */
  size: [number, number];
  /** How many points it was made of (a crossing triangle gives two, a triangle lying in the floor band three). */
  count: number;
}

/**
 * Connected groups of points on the x-z plane: points fall into square cells of `cell` metres, and cells that touch
 * (eight neighbours) form one group. Groups of fewer than `minCount` points are dropped as noise. Largest first.
 */
export function clusters2d(points: readonly (readonly [number, number])[], cell: number, minCount = 1): Cluster[] {
  const grid = new Patches(cell);
  for (const [x, z] of points) grid.point(x, z);
  return grid.clusters(minCount);
}

/**
 * Surface dropped onto the floor plan and joined into patches. Unlike corners alone, a segment or a triangle marks
 * every cell it passes through, so a coarse mesh (a square leg of eight triangles, a box of twelve) is one patch and not
 * one per corner.
 */
class Patches {
  /** Per cell: weight, weight·x, weight·z, min x, max x, min z, max z, points. */
  private readonly cells = new Map<number, Float64Array>();
  constructor(private readonly cell: number) {}

  private mark(x: number, z: number, weight: number, points: number): void {
    const key = (Math.floor(x / this.cell) + 32768) * 65536 + (Math.floor(z / this.cell) + 32768);
    let acc = this.cells.get(key);
    if (!acc) this.cells.set(key, (acc = Float64Array.of(0, 0, 0, Infinity, -Infinity, Infinity, -Infinity, 0)));
    acc[0]! += weight; acc[1]! += weight * x; acc[2]! += weight * z;
    if (x < acc[3]!) acc[3] = x;
    if (x > acc[4]!) acc[4] = x;
    if (z < acc[5]!) acc[5] = z;
    if (z > acc[6]!) acc[6] = z;
    acc[7]! += points;
  }

  point(x: number, z: number): void {
    this.mark(x, z, 1e-6, 1);
  }

  /** A segment, sampled every half cell; it weighs its length and counts as two points. */
  segment(x0: number, z0: number, x1: number, z1: number): void {
    const length = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(length / (this.cell / 2)));
    const weight = Math.max(length, 1e-6) / (steps + 1);
    for (let s = 0; s <= steps; s++) this.mark(x0 + ((x1 - x0) * s) / steps, z0 + ((z1 - z0) * s) / steps, weight, s === 0 ? 2 : 0);
  }

  /** A triangle lying flat, filled every half cell (coarser for one larger than about 20 m²); it counts as three points. */
  triangle(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): void {
    const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
    const longest = Math.max(Math.hypot(bx - ax, bz - az), Math.hypot(cx - ax, cz - az), Math.hypot(cx - bx, cz - bz));
    const steps = Math.min(600, Math.max(1, Math.ceil(longest / (this.cell / 2))));
    const weight = Math.max(area / (this.cell / 2), 1e-6) / (((steps + 1) * (steps + 2)) / 2);
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const [u, v] = [i / steps, j / steps];
      this.mark(ax + (bx - ax) * u + (cx - ax) * v, az + (bz - az) * u + (cz - az) * v, weight, i === 0 && j === 0 ? 3 : 0);
    }
  }

  clusters(minCount: number): Cluster[] {
    const seen = new Set<number>();
    const out: Cluster[] = [];
    for (const start of this.cells.keys()) {
      if (seen.has(start)) continue;
      seen.add(start);
      const stack = [start];
      const sum = Float64Array.of(0, 0, 0, Infinity, -Infinity, Infinity, -Infinity, 0);
      while (stack.length > 0) {
        const key = stack.pop()!;
        const acc = this.cells.get(key)!;
        sum[0]! += acc[0]!; sum[1]! += acc[1]!; sum[2]! += acc[2]!; sum[7]! += acc[7]!;
        sum[3] = Math.min(sum[3]!, acc[3]!); sum[4] = Math.max(sum[4]!, acc[4]!); sum[5] = Math.min(sum[5]!, acc[5]!); sum[6] = Math.max(sum[6]!, acc[6]!);
        for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) {
          const next = key + di * 65536 + dk;
          if (!seen.has(next) && this.cells.has(next)) { seen.add(next); stack.push(next); }
        }
      }
      if (sum[7]! < minCount) continue;
      out.push({ centre: [sum[1]! / sum[0]!, sum[2]! / sum[0]!], size: [sum[4]! - sum[3]!, sum[6]! - sum[5]!], count: sum[7]! });
    }
    return out.sort((a, b) => b.count - a.count);
  }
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

/** Where one triangle (at offset `t` of the soup) crosses the level y = `height`: x0, z0, x1, z1, or null. */
function crossing(triangles: Float32Array, t: number, height: number): [number, number, number, number] | null {
  const out: number[] = [];
  for (let e = 0; e < 3; e++) {
    const a = t + e * 3;
    const b = t + ((e + 1) % 3) * 3;
    const [ya, yb] = [triangles[a + 1]! - height, triangles[b + 1]! - height];
    if ((ya < 0 && yb >= 0) || (ya >= 0 && yb < 0)) {
      const k = ya / (ya - yb);
      out.push(triangles[a]! + k * (triangles[b]! - triangles[a]!), triangles[a + 2]! + k * (triangles[b + 2]! - triangles[a + 2]!));
    }
  }
  return out.length === 4 ? (out as [number, number, number, number]) : null;
}

/**
 * Where a triangle soup crosses the level y = `height`: per crossing triangle the two points where its edges pass the
 * level, as x, z. Long thin triangles (a scanned leg has corners only at its ends) are found as well as small ones.
 */
export function section(triangles: Float32Array, height: number): [number, number][] {
  const out: [number, number][] = [];
  for (let t = 0; t + 8 < triangles.length; t += 9) {
    const cut = crossing(triangles, t, height);
    if (cut) out.push([cut[0], cut[1]], [cut[2], cut[3]]);
  }
  return out;
}

/** A floor contact wider than this (metres, on either axis) is a base, not a foot. */
export const FOOT_MAX = 0.12;

/**
 * What touches the floor (y = 0), as patches: where the surface crosses the level halfway up `floorBand`, every
 * triangle lying wholly within the band (the underside of a plinth or a box, filled), and any other corner within it.
 * A patch at most `footMax` across is a foot; a wider one is a base, on which a product stands without legs.
 *
 * Noise: a foot needs `minCount` points, and in a dense scan, where a crumb has that many, at least 2 % of the points
 * of the largest foot.
 */
export function floorContacts(
  triangles: Float32Array,
  options: { floorBand?: number; cell?: number; minCount?: number; footMax?: number } = {},
): { feet: Cluster[]; bases: Cluster[] } {
  const floorBand = options.floorBand ?? 0.015;
  const footMax = options.footMax ?? FOOT_MAX;
  const grid = new Patches(options.cell ?? 0.02);
  for (let t = 0; t + 8 < triangles.length; t += 9) {
    const inBand = [triangles[t + 1]! <= floorBand, triangles[t + 4]! <= floorBand, triangles[t + 7]! <= floorBand];
    if (inBand[0] && inBand[1] && inBand[2]) {
      grid.triangle(triangles[t]!, triangles[t + 2]!, triangles[t + 3]!, triangles[t + 5]!, triangles[t + 6]!, triangles[t + 8]!);
      continue;
    }
    const cut = crossing(triangles, t, floorBand / 2);
    if (cut) grid.segment(cut[0], cut[1], cut[2], cut[3]);
    else for (let c = 0; c < 3; c++) if (inBand[c]) grid.point(triangles[t + c * 3]!, triangles[t + c * 3 + 2]!);
  }
  const all = grid.clusters(options.minCount ?? 3);
  const thin = (c: Cluster) => Math.max(c.size[0], c.size[1]) <= footMax;
  const needed = 0.02 * Math.max(0, ...all.filter(thin).map((c) => c.count));
  return { feet: all.filter((c) => thin(c) && c.count >= needed), bases: all.filter((c) => !thin(c)) };
}

/** The feet alone (see `floorContacts`). */
export const floorFeet = (triangles: Float32Array, options: { floorBand?: number; cell?: number; minCount?: number; footMax?: number } = {}): Cluster[] =>
  floorContacts(triangles, options).feet;

export interface Slice { height: number; clusters: Cluster[] }

/** Cross-sections: at each height, the patches of where the triangles cross that level. */
export const slices = (triangles: Float32Array, heights: readonly number[], options: { cell?: number; minCount?: number } = {}): Slice[] =>
  heights.map((height) => {
    const grid = new Patches(options.cell ?? 0.02);
    for (let t = 0; t + 8 < triangles.length; t += 9) {
      const cut = crossing(triangles, t, height);
      if (cut) grid.segment(cut[0], cut[1], cut[2], cut[3]);
    }
    return { height, clusters: grid.clusters(options.minCount ?? 2) };
  });

/** D4: where the slices stop when the draft has no part that is not frame, metres. */
export const DEFAULT_SLICE_TOP = 0.44;
const MAX_SLICES = 64;
/** No product this slice is cut for is taller. */
const MAX_SLICE_HEIGHT = 3;

/**
 * The heights to slice at, metres: every `step` from the floor up to and including `top` (the underside of the lowest
 * part of the draft that is not frame). Nothing when `top` is below one step; at most 64 levels (the step widens).
 */
export function sliceHeightsTo(top: number = DEFAULT_SLICE_TOP, step = 0.04): number[] {
  if (!(Number.isFinite(top) && Number.isFinite(step) && step > 0)) throw new Error('slice top and step must be finite, the step positive');
  if (top > MAX_SLICE_HEIGHT) throw new Error(`a slice top above ${MAX_SLICE_HEIGHT} m is not a product's`);
  const count = Math.floor(top / step + 1e-9);
  const stride = Math.max(1, Math.ceil(count / MAX_SLICES));
  const out: number[] = [];
  for (let n = stride; n <= count; n += stride) out.push(Math.round(n * step * 1000) / 1000);
  return out;
}

/**
 * A caller's list of slice heights (metres) made usable: to the millimetre, ascending, once each. Throws on a height
 * that is not a number, not above the floor (after rounding) or above 3 m, and on more than 64 different heights.
 */
export function cleanSliceHeights(heights: readonly number[]): number[] {
  if (heights.some((h) => typeof h !== 'number' || !Number.isFinite(h))) throw new Error('slice heights must be numbers of metres');
  const out = [...new Set(heights.map((h) => Math.round(h * 1000) / 1000))].sort((a, b) => a - b);
  if (out.some((h) => h <= 0 || h > MAX_SLICE_HEIGHT)) throw new Error(`slice heights must lie above the floor and at most ${MAX_SLICE_HEIGHT} m up`);
  if (out.length > MAX_SLICES) throw new Error(`at most ${MAX_SLICES} slice heights`);
  return out;
}

/** A foot is carried down from the slices only when the lowest slice is this near the floor (metres). */
export const EXTRAPOLATE_FROM = 0.06;

/**
 * Legs whose tip the scan lost: a thin cluster of the lowest slice is followed to the nearest thin cluster of the next
 * slice, and that line is carried down to the floor. Nothing is carried down when a contact is already there: a foot
 * within `near` of the slice's cluster or of the point the line reaches, or a base under that point. And nothing at all
 * unless the lowest slice is within `maxLow` of the floor: from higher up the line is a guess, and a caller's slice
 * heights (0.3 m, 0.4 m) would invent a second foot beside every splayed leg.
 */
export function extrapolatedFeet(
  feet: readonly Cluster[],
  low: Slice,
  next: Slice,
  options: { near?: number; thin?: number; reach?: number; maxLow?: number; bases?: readonly Cluster[] } = {},
): Cluster[] {
  const near = options.near ?? 0.06;
  const thin = options.thin ?? 0.05;
  const reach = options.reach ?? 0.08;
  if (!(low.height <= (options.maxLow ?? EXTRAPOLATE_FROM) + 1e-9) || !(next.height > low.height)) return [];
  const isThin = (c: Cluster) => Math.max(c.size[0], c.size[1]) <= thin;
  const distance = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const onBase = (p: readonly [number, number]) =>
    (options.bases ?? []).some((b) => Math.abs(p[0] - b.centre[0]) <= b.size[0] / 2 + near && Math.abs(p[1] - b.centre[1]) <= b.size[1] / 2 + near);
  const out: Cluster[] = [];
  for (const end of low.clusters.filter(isThin)) {
    if (feet.some((foot) => distance(foot.centre, end.centre) <= near)) continue;
    const above = next.clusters.filter(isThin).sort((a, b) => distance(a.centre, end.centre) - distance(b.centre, end.centre))[0];
    if (!above || distance(above.centre, end.centre) > reach) continue;
    const k = low.height / (next.height - low.height);
    const centre: [number, number] = [end.centre[0] + (end.centre[0] - above.centre[0]) * k, end.centre[1] + (end.centre[1] - above.centre[1]) * k];
    if (onBase(centre) || [...feet, ...out].some((foot) => distance(foot.centre, centre) <= near)) continue;
    out.push({ centre, size: [0, 0], count: 0 });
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

/**
 * Front and back:
 *   - `top-at-back`: the centre of the highest 3 % of vertices lies behind the centre by at least 5 % of the depth
 *     (20 mm at least), as a seat's back does. A product whose highest part is at its front reads the wrong way round;
 *     nothing in a scan says otherwise;
 *   - `symmetric`: the top is level and the scan is as mirror-symmetric front to back as left to right (within 0.05,
 *     and at least the trust threshold), so either facing is the same product;
 *   - `undecided`: a level top and a front that differs from the back. Which is which would be decided by rounding.
 */
export type Facing = 'top-at-back' | 'symmetric' | 'undecided';

export type LandmarkBlock = 'YAW_UNTRUSTED' | 'FACING_UNDECIDED' | 'SIZE_MISMATCH';

export interface ScanMeasure {
  /** Degrees about +Y applied to the normalised scan; how symmetric it is then; where its top lies (mm, negative = back). */
  alignment: {
    yawDeg: number;
    symmetry: number;
    topZmm: number;
    method: string;
    /**
     * The turn about the up axis is believed: `symmetry` (as printed) reaches `symmetryThreshold` and the turned width
     * and depth do not contradict the declared ones. Nothing more: not the facing, not the size. See `landmarksUsable`.
     */
    trusted: boolean;
    symmetryThreshold: number;
    /** Absent when the yaw was given and nothing contradicts it. */
    quarterTurn?: QuarterTurn;
    /** The mirror share front to back at the chosen turn. */
    frontBackSymmetry: number;
    facing: Facing;
  };
  /** The smallest rectangle around the footprint, mm, and its long side's direction in the scan as it arrived (degrees from +X towards +Z, 0 up to 180). Does not depend on the turn. */
  footprint: { long: number; short: number; angleDeg: number };
  /** The yaw-free size comparison (D4, D5 `SIZE_MISMATCH`). */
  size: SizeComparison;
  /**
   * Whether `feet`, `bases` and `slices` may be used as landmarks in the blueprint's frame: the turn is trusted, the
   * facing is not undecided and the size is not a mismatch (a scan at the wrong scale has its feet in the wrong
   * places). False: the frame is `FRAME_UNMEASURED`; `landmarksBlockedBy` lists every reason.
   */
  landmarksUsable: boolean;
  landmarksBlockedBy: LandmarkBlock[];
  /** The scan's size after turning, mm (x, y, z), and the declared size it is placed in. Per-axis: meaningful only when `alignment.trusted`. */
  scanSize: { x: number; y: number; z: number };
  declared: { x: number; y: number; z: number };
  /** F1.. by size; the centre of each floor contact at most `FOOT_MAX` across. */
  feet: MmCluster[];
  /** B1.. by size; floor contacts wider than a foot (a plinth, a box on its bottom): their centre and extent. */
  bases: MmCluster[];
  /** Per height, S<height>.<n> by size. */
  slices: { y: number; clusters: MmCluster[] }[];
  /** Geometry left out before measuring because it lies apart from the product (see `dropStrays`). */
  stray: { triangles: number; pieces: number };
}

/**
 * The whole reading of one scan. `declared` is metres (width x, depth z, height y). The scan's turned bounds are centred
 * in the declared box on x and z; heights are kept. Throws when the declared size is not three positive numbers or the
 * scan holds no triangle with finite corners.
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
    /** See `dropStrays`; 0 keeps only what touches nothing else's box, Infinity keeps everything. */
    strayGap?: number;
  } = {},
): { measure: ScanMeasure; aligned: Float32Array } {
  assertDeclared(declared);
  const finite = finiteTriangles(raw);
  if (finite.length < 9) throw new Error('the scan holds no triangle with finite corners');
  const { kept, dropped } = options.strayGap === Infinity ? { kept: finite, dropped: { triangles: 0, pieces: 0 } } : dropStrays(finite, options.strayGap ?? STRAY_GAP);
  const normalised = normalisePositions(kept);
  const stride = options.stride ?? Math.max(1, Math.floor(normalised.length / 3 / 40_000));
  const threshold = options.symmetryThreshold ?? SYMMETRY_TRUSTED;
  const sizeThresholds = options.sizeThresholds ?? SIZE_THRESHOLDS;
  const rectangle = footprintRectangle(normalised, declared);
  const sample = subsample(normalised, stride);
  const choice: YawChoice = options.yawDeg === undefined
    ? chooseYaw(sample, { declared: { width: declared.width, depth: declared.depth }, trustShare: threshold })
    : describeYaw(sample, (options.yawDeg * Math.PI) / 180);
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
  const heights = options.sliceHeights ? cleanSliceHeights(options.sliceHeights) : sliceHeightsTo(options.sliceTop ?? DEFAULT_SLICE_TOP, options.sliceStep ?? 0.04);
  const cuts = slices(aligned, heights, { minCount: 2 });
  const contacts = floorContacts(aligned, { floorBand: options.floorBand ?? 0.015, minCount: options.minCount ?? 3 });
  const lost = cuts.length >= 2 ? extrapolatedFeet(contacts.feet, cuts[0]!, cuts[1]!, { bases: contacts.bases }) : [];
  const feet = [...contacts.feet, ...lost].map(toMm('F', 0)).map((foot, i) => (i >= contacts.feet.length ? { ...foot, extrapolated: true as const } : foot));
  const cut = cuts.map((slice) => ({
    y: mm(slice.height),
    clusters: slice.clusters.map(toMm(`S${mm(slice.height)}.`, slice.height)),
  }));

  // Every decision below is taken on the number as it is printed, so the file never shows 0.45 beside "not trusted".
  const symmetry = round3(choice.symmetry);
  const frontBackSymmetry = round3(choice.crossSymmetry);
  const size = compareSize({ long: rectangle.long, short: rectangle.short, height: max[1] - min[1] }, declared, sizeThresholds);
  // The turn against the declared width and depth: the rectangle (no axis named) agrees, the turned axes do not.
  const [sx, sz] = [max[0] - min[0], max[2] - min[2]];
  const rectangleWorst = Math.max(apart(rectangle.long, Math.max(declared.width, declared.depth)), apart(rectangle.short, Math.min(declared.width, declared.depth)));
  const contradicts = rectangleWorst <= sizeThresholds.ask && Math.max(apart(sx, declared.width), apart(sz, declared.depth)) > sizeThresholds.ask;
  const quarterTurn: QuarterTurn | undefined = contradicts ? 'contradicts-declared-size' : choice.quarterTurn;
  const trusted = symmetry >= threshold && !contradicts;
  const topZmm = mm(choice.topZ);
  const facing: Facing = Math.abs(topZmm) >= Math.max(20, mm(0.05 * sz)) ? 'top-at-back' : frontBackSymmetry >= threshold && frontBackSymmetry >= symmetry - QUARTER_TURN_TIE ? 'symmetric' : 'undecided';
  const landmarksBlockedBy: LandmarkBlock[] = [
    ...(trusted ? [] : ['YAW_UNTRUSTED' as const]),
    ...(facing === 'undecided' ? ['FACING_UNDECIDED' as const] : []),
    ...(size.verdict === 'MISMATCH' ? ['SIZE_MISMATCH' as const] : []),
  ];
  const angleDeg = Math.round(((rectangle.angle * 180) / Math.PI) * 10) / 10;
  return {
    aligned,
    measure: {
      alignment: {
        yawDeg: Math.round(((choice.yaw * 180) / Math.PI) * 10) / 10,
        symmetry,
        topZmm,
        method: options.yawDeg === undefined
          ? 'turned about up in 1° steps to the most mirror-symmetric left-right (20 mm voxels); of that turn and the one a quarter further, the one that fits the declared width and depth when it is as symmetric or clearly fits better; then the facing whose highest 3 % of vertices lie behind the centre'
          : 'turned by the given yaw',
        trusted,
        symmetryThreshold: threshold,
        ...(quarterTurn ? { quarterTurn } : {}),
        frontBackSymmetry,
        facing,
      },
      footprint: { long: mm(rectangle.long), short: mm(rectangle.short), angleDeg: angleDeg >= 180 ? 0 : angleDeg },
      size,
      landmarksUsable: landmarksBlockedBy.length === 0,
      landmarksBlockedBy,
      scanSize: { x: mm(sx), y: mm(max[1] - min[1]), z: mm(sz) },
      declared: { x: mm(declared.width), y: mm(declared.height), z: mm(declared.depth) },
      feet,
      bases: contacts.bases.map(toMm('B', 0)),
      slices: cut,
      stray: dropped,
    },
  };
}
