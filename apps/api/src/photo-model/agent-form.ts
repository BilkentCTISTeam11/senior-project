/**
 * OC-27 §5.0c C (`sc-4c`, architect review of 5.0b/5.0c item 7): each part declared curved or soft (`declaresForm`) read from
 * the build's GLB against the shape its table row gives, product-neutral. Lines, never part of a build passing; a value the
 * code cannot read is "not read" (a doubtful reading is never reported as a difference). OC-27 §5.0f: a clear difference in a
 * declared crown or rounded edge (`formHeld`) is listed as must-fix and refuses `finish` once (the loop's `form` gate).
 *
 *  - `sliceAlong(mesh, point, normal)`: the mesh cut by any plane, as closed loops with their centres. Horizontal cuts merge
 *    a C-shaped leg's two arms into one cut; a cut across the axis keeps each arm a loop of its own.
 *  - Axis: at seven points along the declared axis (10-90 % of its length), the cut across the axis's direction; the loop
 *    nearest the point is the part there, and its centre's distance from the point is the deviation. Tolerance max(5 mm,
 *    10 % of the loop's size). Fewer than five cuts read: not read.
 *  - Crown: the face's height at its middle against its height at four points just inside its edges (3 mm past the
 *    declared radius, at least 2 % of the face: where a photo shows the top line before it rolls over), read on lines
 *    through the material; a rim point on a slope steeper than the crown's own (an edge rounded more than the table says)
 *    is not read. Tolerance max(3 mm, 30 %).
 *  - Edge radius: in the cut through the part's middle (along x for front, back and top, along y for sides), the two faces'
 *    tangent lines (read just past the declared radius) meet at a virtual corner; the distance δ from it to the surface along
 *    their bisector gives the radius of a round edge, r = δ / (1/sin(θ/2) − 1) (θ the angle between the faces). Read again
 *    one step further in and with the faces read further out; a reading that moves with where it is read (faces that are
 *    not straight there) is not read, and neither is a section of more than one loop (a hollow part, overlapping pieces).
 *    Tolerance max(3 mm, 30 %).
 *  - Flat-area share (research4 `flat.py`): the share of the part's area on planes (normals binned at 1/40, offsets at
 *    1/200 of its size) that each hold at least 4 % of it. A log line only.
 *
 * A row naming a piece (`<part>_<k>`) is read on that piece; any other row on the part as its pieces make it up. Pure: no I/O.
 *
 * Helper notes (§5.0c B, item 3): a build run with the prelude (`prelude: 'p1'`, or `'p2'`, §5.0f) writes `# p1 soft_block <name> crown.<face>=<used>/
 * <asked> edge.<k>=<used>/<asked> ...` above a part whose crown or edge radius the helper's silent limits changed (`helperNotes`
 * reads them from the build's `script.forma`). A note lists every value; one the helper changed (used ≠ asked) is checked against
 * what the helper used (an unchanged one is checked against the table, like any other): when the build matches it, the
 * check passes with `helperMm` and a line tells the agent the helper limited its value (`SC4C_TEXT.formLimited`); when neither the
 * helper's nor the table's value can be read there, the same line replaces "not read"; when the build reads but does not match the
 * note (the part was changed after the helper), the note is not trusted and the table's value is checked as before. The notes are the
 * agent's program's output, so only exact lines are read, at most `HELPER_NOTES_MAX`, and only for the build's own part names; a
 * part built without named() has no note and is checked against the table.
 */
import { SC4C_TEXT } from './agent-prompts';
import { hitsAlong, type PartMesh } from './agent-thickness';
import { declaresForm, EDGE_KEYS, type CrownFace, type EdgeKey, type PartShape, type Point3 } from './agent-shape';

type Vec3 = [number, number, number];
type Vec2 = [number, number];

export interface SliceLoop {
  /** The loop's centre: its area centroid in the plane (the mean of its points when it encloses no area), mm. */
  centre: Vec3;
  /** False for a chain that does not close (an open mesh, a cut along an edge): its centre is not a section's. */
  closed: boolean;
  /** The loop's points in order, mm. */
  points: Vec3[];
  /** The loop's larger extent in the plane, mm. */
  extent: number;
  /** The area it encloses, mm² (0 for an open chain). */
  area: number;
}

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const tenth = (value: number): number => Math.round(value * 10) / 10 + 0;
/** The least and the largest of many numbers (no spread: a long loop has more points than a call takes arguments). */
function range(values: readonly number[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const value of values) { if (value < lo) lo = value; if (value > hi) hi = value; }
  return [lo, hi];
}
const extentOf = (mesh: PartMesh): number => Math.max(mesh.max[0] - mesh.min[0], mesh.max[1] - mesh.min[1], mesh.max[2] - mesh.min[2]);

/** Two unit vectors spanning the plane of unit normal `n`, chosen the same way every time. */
function planeBasis(n: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(n[0]) <= Math.abs(n[1]) && Math.abs(n[0]) <= Math.abs(n[2]) ? [1, 0, 0] : Math.abs(n[1]) <= Math.abs(n[2]) ? [0, 1, 0] : [0, 0, 1];
  const u: Vec3 = [n[1] * helper[2] - n[2] * helper[1], n[2] * helper[0] - n[0] * helper[2], n[0] * helper[1] - n[1] * helper[0]];
  const ul = Math.hypot(...u);
  const uu: Vec3 = [u[0] / ul, u[1] / ul, u[2] / ul];
  return [uu, [n[1] * uu[2] - n[2] * uu[1], n[2] * uu[0] - n[0] * uu[2], n[0] * uu[1] - n[1] * uu[0]]];
}

/** Lexicographic order of two points, so the two triangles of an edge cut it at the very same point. */
const before = (t: Float64Array, a: number, b: number): boolean => t[a]! < t[b]! || (t[a] === t[b] && (t[a + 1]! < t[b + 1]! || (t[a + 1] === t[b + 1] && t[a + 2]! < t[b + 2]!)));
const keyOf = (p: Vec3): string => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)},${Math.round(p[2] * 1000)}`;

/** The mesh cut by the plane through `point` with normal `normal`: its loops (see `SliceLoop`). None when the plane misses it. */
export function sliceAlong(mesh: PartMesh, point: Vec3, normal: Vec3): SliceLoop[] {
  const length = Math.hypot(...normal);
  if (!(length > 0)) return [];
  const n: Vec3 = [normal[0] / length, normal[1] / length, normal[2] / length];
  const t = mesh.tri;
  // A vertex on the plane makes a cut that touches instead of crossing: nudge the plane off every vertex.
  const eps = 1e-6 * Math.max(1, extentOf(mesh));
  let d = dot(n, point);
  for (let tries = 0; tries < 8; tries++) {
    let touching = false;
    for (let i = 0; i < t.length; i += 3) if (Math.abs(n[0] * t[i]! + n[1] * t[i + 1]! + n[2] * t[i + 2]! - d) < eps) { touching = true; break; }
    if (!touching) break;
    d += 13 * eps * (tries + 1);
  }
  const side = (at: number): number => n[0] * t[at]! + n[1] * t[at + 1]! + n[2] * t[at + 2]! - d;
  const cut = (p: number, q: number): Vec3 => {
    const [a, b] = before(t, p, q) ? [p, q] : [q, p];
    const sa = side(a), sb = side(b);
    const s = sa / (sa - sb);
    return [t[a]! + s * (t[b]! - t[a]!), t[a + 1]! + s * (t[b + 1]! - t[a + 1]!), t[a + 2]! + s * (t[b + 2]! - t[a + 2]!)];
  };
  const segments: [Vec3, Vec3][] = [];
  for (let i = 0; i < t.length; i += 9) {
    const ends: Vec3[] = [];
    for (const [p, q] of [[0, 3], [3, 6], [6, 0]] as const) if (side(i + p) * side(i + q) < 0) ends.push(cut(i + p, i + q));
    // A cut through a triangle's corner can leave a segment of no length: it joins nothing.
    if (ends.length === 2 && keyOf(ends[0]!) !== keyOf(ends[1]!)) segments.push([ends[0]!, ends[1]!]);
  }
  if (segments.length === 0) return [];
  const byKey = new Map<string, number[]>();
  segments.forEach(([a, b], index) => {
    for (const key of [keyOf(a), keyOf(b)]) byKey.set(key, [...(byKey.get(key) ?? []), index]);
  });
  const used = new Uint8Array(segments.length);
  const [u, v] = planeBasis(n);
  const loops: SliceLoop[] = [];
  for (let start = 0; start < segments.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const points: Vec3[] = [segments[start]![0], segments[start]![1]];
    const first = keyOf(points[0]!);
    let current = keyOf(points[1]!);
    let closed = false;
    for (let guard = 0; guard < segments.length; guard++) {
      if (current === first) { closed = true; break; }
      const next = (byKey.get(current) ?? []).find((index) => !used[index]);
      if (next === undefined) break;
      used[next] = 1;
      const [a, b] = segments[next]!;
      const far = keyOf(a) === current ? b : a;
      points.push(far);
      current = keyOf(far);
    }
    if (closed) points.pop();
    if (points.length < 3) closed = false;
    // The loop in the plane's own coordinates: its area, centroid and extent.
    const flat = points.map((p): Vec2 => [dot(p, u), dot(p, v)]);
    let area = 0, cu = 0, cv = 0;
    if (closed) {
      for (let k = 0; k < flat.length; k++) {
        const [x0, y0] = flat[k]!, [x1, y1] = flat[(k + 1) % flat.length]!;
        const c = x0 * y1 - x1 * y0;
        area += c; cu += (x0 + x1) * c; cv += (y0 + y1) * c;
      }
      area /= 2;
    }
    if (Math.abs(area) > 1e-9) { cu /= 6 * area; cv /= 6 * area; }
    else { cu = flat.reduce((sum, p) => sum + p[0], 0) / flat.length; cv = flat.reduce((sum, p) => sum + p[1], 0) / flat.length; }
    const [u0, u1] = range(flat.map((p) => p[0])), [v0, v1] = range(flat.map((p) => p[1]));
    loops.push({
      centre: [d * n[0] + cu * u[0] + cv * v[0], d * n[1] + cu * u[1] + cv * v[1], d * n[2] + cu * u[2] + cv * v[2]], closed, points,
      extent: Math.max(u1 - u0, v1 - v0), area: Math.abs(area),
    });
  }
  return loops;
}

/** research4 `flat.py`: the share of the mesh's area on planes each holding at least 4 % of it (see the module's note); null without area. */
export function flatAreaShare(mesh: PartMesh): number | null {
  const t = mesh.tri;
  const scale = extentOf(mesh);
  if (!(scale > 0)) return null;
  const bins = new Map<string, number>();
  let total = 0;
  for (let i = 0; i < t.length; i += 9) {
    const ax = t[i + 3]! - t[i]!, ay = t[i + 4]! - t[i + 1]!, az = t[i + 5]! - t[i + 2]!;
    const bx = t[i + 6]! - t[i]!, by = t[i + 7]! - t[i + 1]!, bz = t[i + 8]! - t[i + 2]!;
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const twice = Math.hypot(cx, cy, cz);
    // flat.py skips triangles under 1e-12 m² (1e-6 mm²).
    if (!(twice / 2 > 1e-6)) continue;
    const nx = cx / twice, ny = cy / twice, nz = cz / twice;
    const offset = nx * t[i]! + ny * t[i + 1]! + nz * t[i + 2]!;
    const key = `${Math.round(nx * 40)},${Math.round(ny * 40)},${Math.round(nz * 40)},${Math.round((offset / scale) * 200)}`;
    bins.set(key, (bins.get(key) ?? 0) + twice / 2);
    total += twice / 2;
  }
  if (!(total > 0)) return null;
  let flat = 0;
  for (const area of bins.values()) if (area >= 0.04 * total) flat += area;
  return Math.round((flat / total) * 100) / 100;
}

// ------------------------------------------------------------------------------------------------------------ the checks

export type FormCheckKind = 'axis' | 'crown' | 'edge';
export interface FormCheck {
  check: FormCheckKind;
  /** The edge (`edge` checks) or the face (`crown`) read. */
  edge?: EdgeKey;
  face?: CrownFace;
  /** The table's value, mm (an axis has none: it is the line itself). */
  declaredMm: number | null;
  /** What the build shows, mm; null when it could not be read. An axis: the largest distance from it. */
  measuredMm: number | null;
  toleranceMm: number | null;
  /** Null: not read. */
  ok: boolean | null;
  /** An axis check: the height of its largest distance. */
  z?: number;
  /** A helper note's value the build was checked against (it differs from `declaredMm`, the table's), mm; absent without one. */
  helperMm?: number;
}
export interface PartForm {
  /** The table row's part, and the build's part (or piece) it was read on (null: none of that name). */
  part: string;
  mesh: string | null;
  flatShare: number | null;
  checks: FormCheck[];
}

/** The points along the axis that are read, as shares of its length (its ends are where it joins other parts). */
const AXIS_SHARES = [0.1, 0.233, 0.367, 0.5, 0.633, 0.767, 0.9] as const;
const AXIS_MIN_READ = 5;
const AXIS_TOLERANCE_MM = 5;
const AXIS_TOLERANCE_RATIO = 0.1;
const SHAPE_TOLERANCE_MM = 3;
const SHAPE_TOLERANCE_RATIO = 0.3;
const shapeTolerance = (declared: number): number => Math.max(SHAPE_TOLERANCE_MM, SHAPE_TOLERANCE_RATIO * declared);
/** At most this many rows are read on one build (each is up to a few dozen cuts). */
export const FORM_MAX_ROWS = 16;

/** Axis: the largest distance of the build's section centres from the declared axis (see the module's note). */
export function axisCheck(mesh: PartMesh, axis: readonly Point3[]): FormCheck {
  const lengths = [0];
  for (let i = 1; i < axis.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(axis[i]![0] - axis[i - 1]![0], axis[i]![1] - axis[i - 1]![1], axis[i]![2] - axis[i - 1]![2]));
  const total = lengths[lengths.length - 1]!;
  const notRead: FormCheck = { check: 'axis', declaredMm: null, measuredMm: null, toleranceMm: null, ok: null };
  if (!(total > 0)) return notRead;
  const read: { off: number; tolerance: number; z: number }[] = [];
  for (const share of AXIS_SHARES) {
    const target = share * total;
    let at = 0;
    while (at < axis.length - 2 && lengths[at + 1]! < target) at++;
    const span = lengths[at + 1]! - lengths[at]!;
    if (!(span > 0)) continue;
    const s = (target - lengths[at]!) / span;
    const a = axis[at]!, b = axis[at + 1]!;
    const point: Vec3 = [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), a[2] + s * (b[2] - a[2])];
    const loops = sliceAlong(mesh, point, [b[0] - a[0], b[1] - a[1], b[2] - a[2]]).filter((loop) => loop.closed && loop.area > 0);
    if (loops.length === 0) continue;
    const distance = (loop: SliceLoop) => Math.hypot(loop.centre[0] - point[0], loop.centre[1] - point[1], loop.centre[2] - point[2]);
    const nearest = loops.reduce((best, loop) => (distance(loop) < distance(best) ? loop : best));
    read.push({ off: distance(nearest), tolerance: Math.max(AXIS_TOLERANCE_MM, AXIS_TOLERANCE_RATIO * nearest.extent), z: point[2] });
  }
  if (read.length < AXIS_MIN_READ) return notRead;
  const worst = read.reduce((best, entry) => (entry.off / entry.tolerance > best.off / best.tolerance ? entry : best));
  return { check: 'axis', declaredMm: null, measuredMm: tenth(worst.off), toleranceMm: tenth(worst.tolerance), ok: read.every((entry) => entry.off <= entry.tolerance), z: tenth(worst.z) };
}

/** The faces a crown is read on: the axis across the face and the side it faces. */
const CROWN_SIDES: Readonly<Record<CrownFace, readonly { axis: 0 | 1 | 2; sign: 1 | -1 }[]>> = {
  top: [{ axis: 2, sign: 1 }], front: [{ axis: 1, sign: -1 }], back: [{ axis: 1, sign: 1 }], sides: [{ axis: 0, sign: -1 }, { axis: 0, sign: 1 }],
};

/** Crown: how far the face rises at its middle above four points set in from its edges (see the module's note). */
export function crownCheck(mesh: PartMesh, declared: number, face: CrownFace, edges: PartShape['edges']): FormCheck {
  const notRead: FormCheck = { check: 'crown', face, declaredMm: declared, measuredMm: null, toleranceMm: shapeTolerance(declared), ok: null };
  const radius = Math.max(0, ...Object.values(edges ?? {}));
  const rises: number[] = [];
  for (const { axis, sign } of CROWN_SIDES[face]) {
    const [a, b] = ([0, 1, 2] as const).filter((other) => other !== axis) as [0 | 1 | 2, 0 | 1 | 2];
    const extentA = mesh.max[a] - mesh.min[a], extentB = mesh.max[b] - mesh.min[b];
    const insetA = Math.max(radius, 0.02 * extentA) + 3, insetB = Math.max(radius, 0.02 * extentB) + 3;
    if (insetA > 0.4 * extentA || insetB > 0.4 * extentB) return notRead;
    const surface = (pa: number, pb: number): number | null => {
      const hits = hitsAlong(mesh, axis, a, b, pa, pb);
      return hits.length < 2 ? null : sign > 0 ? hits[hits.length - 1]! : hits[0]!;
    };
    const ca = (mesh.min[a] + mesh.max[a]) / 2, cb = (mesh.min[b] + mesh.max[b]) / 2;
    const middle = surface(ca, cb);
    // Each rim point, and one 5 mm further in: a rim point on a slope steeper than the declared crown's own there is on an
    // edge that rolls over (a radius the table does not give), not on the face.
    const rimPoints: [number, number, number, number, number, number][] = [
      [mesh.min[a] + insetA, cb, mesh.min[a] + insetA + 5, cb, extentA, insetA], [mesh.max[a] - insetA, cb, mesh.max[a] - insetA - 5, cb, extentA, insetA],
      [ca, mesh.min[b] + insetB, ca, mesh.min[b] + insetB + 5, extentB, insetB], [ca, mesh.max[b] - insetB, ca, mesh.max[b] - insetB - 5, extentB, insetB],
    ];
    const rim: number[] = [];
    for (const [pa, pb, qa, qb, extent, inset] of rimPoints) {
      const at = surface(pa, pb), inner = surface(qa, qb);
      if (at === null || inner === null) return notRead;
      const expected = (4 * declared * Math.max(0, 1 - (2 * inset) / extent)) / extent;
      if (Math.abs(inner - at) / 5 > Math.max(0.4, 2 * expected)) return notRead;
      rim.push(at);
    }
    if (middle === null) return notRead;
    rises.push(sign * (middle - rim.reduce((sum, value) => sum + value, 0) / rim.length));
  }
  const measured = tenth(rises.reduce((sum, value) => sum + value, 0) / rises.length);
  return { ...notRead, measuredMm: measured, ok: Math.abs(measured - declared) <= notRead.toleranceMm! };
}

/** Where a vertical (`vertical` true: x = at) or horizontal (y = at) line crosses the polygons' edges: the other coordinates. */
function crossings(polygons: readonly Vec2[][], at: number, vertical: boolean): number[] {
  const out: number[] = [];
  for (const polygon of polygons) {
    for (let k = 0; k < polygon.length; k++) {
      const p = polygon[k]!, q = polygon[(k + 1) % polygon.length]!;
      const [pa, pb, qa, qb] = vertical ? [p[0], p[1], q[0], q[1]] : [p[1], p[0], q[1], q[0]];
      if ((pa - at) * (qa - at) > 0 || pa === qa) continue;
      out.push(pb + ((at - pa) / (qa - pa)) * (qb - pb));
    }
  }
  return out;
}
/** The first distance along the ray from `origin` in unit direction `dir` at which it meets a polygon edge; null for none. */
function rayHit(polygons: readonly Vec2[][], origin: Vec2, dir: Vec2): number | null {
  let best: number | null = null;
  for (const polygon of polygons) {
    for (let k = 0; k < polygon.length; k++) {
      const p = polygon[k]!, q = polygon[(k + 1) % polygon.length]!;
      const ex = q[0] - p[0], ey = q[1] - p[1];
      const det = dir[0] * -ey - dir[1] * -ex;
      if (Math.abs(det) < 1e-12) continue;
      const rx = p[0] - origin[0], ry = p[1] - origin[1];
      const s = (rx * -ey - ry * -ex) / det;
      const w = (dir[0] * ry - dir[1] * rx) / det;
      if (s >= 0 && w >= 0 && w <= 1 && (best === null || s < best)) best = s;
    }
  }
  return best;
}
/** Whether a point lies inside the polygons (even-odd). */
function insidePolygons(polygons: readonly Vec2[][], point: Vec2): boolean {
  let inside = false;
  for (const polygon of polygons) {
    for (let k = 0, j = polygon.length - 1; k < polygon.length; j = k++) {
      const p = polygon[k]!, q = polygon[j]!;
      if ((p[1] > point[1]) !== (q[1] > point[1]) && point[0] < ((q[0] - p[0]) * (point[1] - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
    }
  }
  return inside;
}

/**
 * The radius of a section's top corner on side `side` (-1: its low h, +1: its high h), in polygons of (h, z): the two faces'
 * tangent lines read past the declared radius, their meeting point, and the distance from it to the surface along their
 * bisector (see the module's note). Null when it cannot be read.
 */
export function cornerRadius(polygons: readonly Vec2[][], side: -1 | 1, declared: number): number | null {
  const all = polygons.flat();
  if (all.length < 3) return null;
  const [minH, maxH] = range(all.map((p) => p[0])), [lowZ, topZ] = range(all.map((p) => p[1]));
  const extH = maxH - minH, extZ = topZ - lowZ;
  const small = Math.min(extH, extZ);
  // The faces' lines are read just past the declared radius, and only where that leaves room before the far corner.
  const a = Math.max(1.2 * declared + 3, 0.1 * small), step = Math.max(5, 0.05 * small);
  const room = (far: number) => far <= 0.7 * extH && far <= 0.7 * extZ;
  if (!room(a + step)) return null;
  const h0 = side < 0 ? minH : maxH;
  // The top face's line, read inward from the corner; the side face's line, read downward from the top.
  const topAt = (h: number) => { const found = crossings(polygons, h, true); return found.length > 0 ? range(found)[1] : null; };
  const sideAt = (z: number) => { const found = crossings(polygons, z, false); return found.length > 0 ? range(found)[side < 0 ? 0 : 1] : null; };
  const readAt = (near: number, far: number): number | null => {
    const h1 = h0 - side * near, h2 = h0 - side * far;
    const z1 = topAt(h1), z2 = topAt(h2);
    const v1 = topZ - near, v2 = topZ - far;
    const s1 = sideAt(v1), s2 = sideAt(v2);
    if (z1 === null || z2 === null || s1 === null || s2 === null) return null;
    const m = (z2 - z1) / (h2 - h1);
    const k = (s2 - s1) / (v2 - v1);
    if (Math.abs(1 - k * m) < 1e-9) return null;
    const ch = (s1 + k * (z1 - m * h1 - v1)) / (1 - k * m);
    const corner: Vec2 = [ch, z1 + m * (ch - h1)];
    const t1n = Math.hypot(1, m), t2n = Math.hypot(k, 1);
    const t1: Vec2 = [-side / t1n, (-side * m) / t1n];
    const t2: Vec2 = [-k / t2n, -1 / t2n];
    const theta = Math.acos(Math.max(-1, Math.min(1, t1[0] * t2[0] + t1[1] * t2[1])));
    if (theta < Math.PI / 6 || theta > (5 * Math.PI) / 6) return null;
    // A corner point inside the material: the edge is sharp (or stands proud of the faces' lines).
    if (insidePolygons(polygons, corner)) return 0;
    const w: Vec2 = [t1[0] + t2[0], t1[1] + t2[1]];
    const wn = Math.hypot(...w);
    const delta = rayHit(polygons, corner, [w[0] / wn, w[1] / wn]);
    if (delta === null || delta > 2 * far) return null;
    return Math.max(0, delta / (1 / Math.sin(theta / 2) - 1));
  };
  const first = readAt(a, a + step);
  if (first === null || !room(a + 2 * step)) return first;
  // Read again one step further in: faces that are not straight there (a sloped rim, a rounded far side) move the corner, and
  // a reading that moves with where it is read is not a radius.
  const second = readAt(a + step, a + 2 * step);
  return second !== null && Math.abs(second - first) <= Math.max(2, 0.15 * Math.max(first, declared)) ? first : null;
}

/** Which cut an edge is read in (along x: the y-z section; along y: the x-z section) and which of its top corners. */
const EDGE_READING: Readonly<Record<EdgeKey, { normal: 0 | 1; sides: readonly (-1 | 1)[] }>> = {
  front: { normal: 0, sides: [-1] }, back: { normal: 0, sides: [1] }, sides: { normal: 1, sides: [-1, 1] }, top: { normal: 0, sides: [-1, 1] },
};

/** Edge radius: the declared edge's corner in the cut through the part's middle (see the module's note); the mean of two corners where it has two. */
export function edgeCheck(mesh: PartMesh, edge: EdgeKey, declared: number): FormCheck {
  const reading = EDGE_READING[edge];
  const centre: Vec3 = [(mesh.min[0] + mesh.max[0]) / 2, (mesh.min[1] + mesh.max[1]) / 2, (mesh.min[2] + mesh.max[2]) / 2];
  const normal: Vec3 = reading.normal === 0 ? [1, 0, 0] : [0, 1, 0];
  const h = reading.normal === 0 ? 1 : 0;
  const polygons = sliceAlong(mesh, centre, normal).filter((loop) => loop.closed && loop.area > 0).map((loop) => loop.points.map((p): Vec2 => [p[h]!, p[2]]));
  // Read only a section that is one solid (a hollow or U-shaped part, or overlapping pieces, can put another wall in the way),
  // and only a radius that does not move when its faces are read further from the corner (as for a larger declared radius).
  const further = declared + Math.max(5, 0.5 * declared);
  const radiusAt = (side: -1 | 1): number | null => {
    const near = cornerRadius(polygons, side, declared);
    const far = near === null ? null : cornerRadius(polygons, side, further);
    return near !== null && far !== null && Math.abs(far - near) > Math.max(2, 0.1 * Math.max(near, declared)) ? null : near;
  };
  const radii = polygons.length === 1 ? reading.sides.map(radiusAt).filter((value): value is number => value !== null) : [];
  const tolerance = shapeTolerance(declared);
  if (radii.length === 0) return { check: 'edge', edge, declaredMm: declared, measuredMm: null, toleranceMm: tolerance, ok: null };
  const measured = tenth(radii.reduce((sum, value) => sum + value, 0) / radii.length);
  return { check: 'edge', edge, declaredMm: declared, measuredMm: measured, toleranceMm: tolerance, ok: Math.abs(measured - declared) <= tolerance };
}

/** A row of the table as the form checks read it. */
export type FormRow = { part: string } & PartShape;

/** What the helper used for a part (its note), per crown face and per edge, mm. */
export interface HelperNote {
  crown?: { face: CrownFace; usedMm: number; askedMm: number };
  edges: Partial<Record<EdgeKey, { usedMm: number; askedMm: number }>>;
}
/** At most this many notes are read from one script (a build has at most 128 parts). */
export const HELPER_NOTES_MAX = 128;
const VALUE = String.raw`\d{1,6}(?:\.\d{1,2})?`;
const NOTE_LINE = new RegExp(String.raw`^# p1 soft_block ([A-Za-z][A-Za-z0-9_]{0,63})((?: (?:crown\.(?:top|front|back|sides)|edge\.(?:front|back|sides|top))=${VALUE}/${VALUE}){1,5})$`);
const NOTE_FIELD = new RegExp(String.raw`(crown|edge)\.(\w+)=(${VALUE})/(${VALUE})`, 'g');

/** The helper notes of a build's script (see the module's note), by part name; a later note of a name replaces an earlier one. */
export function helperNotes(script: string): Map<string, HelperNote> {
  const notes = new Map<string, HelperNote>();
  let read = 0;
  for (const line of script.split('\n')) {
    if (line.length > 400 || !line.startsWith('# p1 soft_block ')) continue;
    const found = NOTE_LINE.exec(line);
    if (!found) continue;
    const note: HelperNote = { edges: {} };
    for (const [, kind, key, used, asked] of found[2]!.matchAll(NOTE_FIELD)) {
      const value = { usedMm: Number(used), askedMm: Number(asked) };
      if (kind === 'crown') note.crown = { face: key as CrownFace, ...value };
      else note.edges[key as EdgeKey] = value;
    }
    notes.set(found[1]!, note);
    if (++read >= HELPER_NOTES_MAX) break;
  }
  return notes;
}

/**
 * The check against the helper's value `used` when a note gives one that differs from the table's: kept when the build matches
 * it (the table's value stays `declaredMm`, the helper's is `helperMm`). When neither value can be read on the build, the table's
 * unread check carries `helperMm` (the note is all that is known). Otherwise, or without a note, the check against the table.
 */
function withHelper(table: () => FormCheck, declared: number, used: number | undefined, read: (value: number) => FormCheck): FormCheck {
  if (used === undefined || Math.abs(used - declared) <= 0.05) return table();
  const against = read(used);
  if (against.ok === true) return { ...against, declaredMm: declared, helperMm: used };
  const plain = table();
  return against.ok === null && plain.ok === null ? { ...plain, helperMm: used } : plain;
}

/**
 * Every row declared curved or soft (at most `FORM_MAX_ROWS`), read on its mesh: `raw` are the build's parts and pieces as
 * built, `united` the same with each part's pieces as one (`unitePieces`); `kept` names a joined part's member's part. A row
 * that names a piece is read on that piece; a row whose part the build lacks reads nothing (the table's own line names it).
 */
export function formChecks(rows: readonly FormRow[], raw: readonly PartMesh[], united: readonly PartMesh[], kept: ReadonlyMap<string, string> = new Map(), loose: (a: string, b: string) => boolean = () => false,
  notes: ReadonlyMap<string, HelperNote> = new Map()): PartForm[] {
  const out: PartForm[] = [];
  for (const row of rows.filter(declaresForm).slice(0, FORM_MAX_ROWS)) {
    const mesh = raw.find((entry) => entry.name === row.part) ?? united.find((entry) => entry.name === row.part)
      ?? united.find((entry) => entry.name === kept.get(row.part)) ?? united.find((entry) => loose(entry.name, row.part));
    if (!mesh) { out.push({ part: row.part, mesh: null, flatShare: null, checks: [] }); continue; }
    const checks: FormCheck[] = [];
    // The helper's note of this part (by the name it was built under, else the row's), when the build ran with the prelude. A note
    // lists every value once any one was limited: only a value the helper changed (used differs from asked) replaces the table's.
    const note = notes.get(mesh.name) ?? notes.get(row.part);
    const changed = (entry: { usedMm: number; askedMm: number } | undefined): number | undefined =>
      (entry && Math.abs(entry.usedMm - entry.askedMm) > 0.05 ? entry.usedMm : undefined);
    if (row.axis) checks.push(axisCheck(mesh, row.axis));
    if (row.crownMm !== undefined) {
      const face = row.crownFace ?? 'top';
      const used = note?.crown?.face === face ? changed(note.crown) : undefined;
      const usedEdges = row.edges && note ? Object.fromEntries(Object.entries(row.edges).map(([key, value]) => [key, changed(note.edges[key as EdgeKey]) ?? value])) : row.edges;
      checks.push(withHelper(() => crownCheck(mesh, row.crownMm!, face, row.edges), row.crownMm, used, (value) => crownCheck(mesh, value, face, usedEdges)));
    }
    for (const edge of EDGE_KEYS) {
      const declared = row.edges?.[edge];
      if (declared !== undefined) checks.push(withHelper(() => edgeCheck(mesh, edge, declared), declared, changed(note?.edges[edge]), (value) => edgeCheck(mesh, edge, value)));
    }
    out.push({ part: row.part, mesh: mesh.name, flatShare: flatAreaShare(mesh), checks });
  }
  return out;
}

/** What a check read, in the agent's words: "axis", "crown (top)", "front edge radius". */
const whatOf = (check: FormCheck): string => (check.check === 'axis' ? 'axis' : check.check === 'crown' ? `crown (${check.face})` : `${check.edge} edge radius`);

/**
 * OC-27 §5.0f (`sc-4c`, paid run 5e548f91: the seat declared crown 10 mm and built 0, its side edges 10 mm and built 21.9): the
 * declared curvature that `finish` refuses once when the build clearly lacks it. A crown of at least `FORM_HELD_MIN_CROWN_MM` or
 * an edge radius of at least `FORM_HELD_MIN_EDGE_MM` that the build reads outside its tolerance (`ok` false; never a value not
 * read, never one a helper limited and the build matches). Smaller values are lines only, as before.
 */
export const FORM_HELD_MIN_CROWN_MM = 5;
export const FORM_HELD_MIN_EDGE_MM = 8;
export interface FormHeld { part: string; what: string; measuredMm: number; declaredMm: number }
const isHeld = (check: FormCheck): boolean => check.ok === false && typeof check.measuredMm === 'number' && typeof check.declaredMm === 'number'
  && ((check.check === 'crown' && check.declaredMm >= FORM_HELD_MIN_CROWN_MM) || (check.check === 'edge' && check.declaredMm >= FORM_HELD_MIN_EDGE_MM));
/**
 * The held differences of a build's form checks (`isHeld`), in table order, at most `FORM_HELD_MAX`. `forms` may come from a
 * stored build entry, so anything that is not a form check is skipped.
 */
export const FORM_HELD_MAX = 8;
export function formHeld(forms: unknown): FormHeld[] {
  if (!Array.isArray(forms)) return [];
  const out: FormHeld[] = [];
  for (const form of forms as Partial<PartForm>[]) {
    if (!form || typeof form.part !== 'string' || !Array.isArray(form.checks)) continue;
    for (const check of form.checks) {
      if (check && isHeld(check) && out.length < FORM_HELD_MAX) out.push({ part: form.part, what: whatOf(check), measuredMm: check.measuredMm!, declaredMm: check.declaredMm! });
    }
  }
  return out;
}

/**
 * The agent's lines of a build's form checks: each difference and each value not read, then how many matched. None when no
 * row was read (no row declares a form, or the build has none of their parts). OC-27 §5.0f (`sc-4c`): `held` leaves out the
 * differences `formHeld` holds (they are listed under "Must be fixed before finish" instead).
 */
export function formLines(forms: readonly PartForm[], held = false): string[] {
  const lines: string[] = [];
  let ok = 0;
  for (const form of forms) {
    for (const check of form.checks) {
      if (held && isHeld(check)) continue;
      // A value the helper limited (matched on the build, or not readable either way): the agent hears its table's value was not built.
      const limited = check.helperMm !== undefined && check.declaredMm !== null && check.ok !== false && Math.abs(check.helperMm - check.declaredMm) > shapeTolerance(check.declaredMm);
      if (limited) lines.push(SC4C_TEXT.formLimited(form.part, whatOf(check), check.helperMm!, check.declaredMm!));
      else if (check.ok === true) ok += 1;
      else if (check.ok === null || check.measuredMm === null) lines.push(SC4C_TEXT.formNotRead(form.part, whatOf(check)));
      else if (check.check === 'axis') lines.push(SC4C_TEXT.formAxis(form.part, check.measuredMm, check.z ?? 0, check.toleranceMm ?? 0));
      else if (check.check === 'crown') lines.push(SC4C_TEXT.formCrown(form.part, check.face ?? 'top', check.measuredMm, check.declaredMm ?? 0));
      else lines.push(SC4C_TEXT.formEdge(form.part, check.edge ?? 'front', check.measuredMm, check.declaredMm ?? 0));
    }
  }
  // `SC4C_TEXT.form` shows 12 lines: the count of matches stays the last.
  return lines.length + ok > 0 ? [...lines.slice(0, ok > 0 ? 11 : 12), ...(ok > 0 ? [SC4C_TEXT.formOk(ok)] : [])] : [];
}
