import pc from 'polygon-clipping';
import type { Vec2 } from '@keyif/scene-schema';
import { offsetPolygon } from './offset';
import { signedArea } from './polygon';

/**
 * P3-3e C1: robust ring offsets and morphological closing for the home shell (pure).
 *
 * Shapes are multi-polygons in the XZ plane. A `Poly2` is `[outer, ...holes]` with OPEN rings (the first point is not
 * repeated); results come back with the outer ring counter-clockwise and the holes clockwise, so the region always lies
 * to the LEFT of every edge and the outward normal of the region is the RIGHT normal `[dz, -dx]`.
 *
 * Why not just `offsetPolygon`: its mitre vertices self-intersect at notches narrower than twice the distance (growing)
 * and at necks (shrinking), and an even-odd cleaning of such a ring would fill the inverted loops. Here the offset is
 * built from pieces that are valid on their own (one quad per edge, one mitre wedge per corner) and combined with a
 * union (grow) or a difference (shrink), which is exact for any simple input in either orientation. The mitre
 * vertices come from `offsetPolygon` (so the corners and the 2x mitre cap match the extruded walls).
 */
export type Ring2 = Vec2[];
export type Poly2 = Ring2[];
export type MultiPoly2 = Poly2[];

type PcRing = [number, number][];
type PcPoly = PcRing[];
type PcMulti = PcPoly[];

const MIN_EDGE = 1e-9;

/** Removes consecutive duplicates (including a repeated closing point). */
function dedupe(ring: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > MIN_EDGE) out.push([p[0], p[1]]);
  }
  while (out.length > 1 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) <= MIN_EDGE) out.pop();
  return out;
}

/** Removes vertices that lie on the straight line between their neighbours (a union leaves three per mitred corner). */
function dropCollinear(ring: Vec2[]): Vec2[] {
  let cur = ring;
  for (let pass = 0; pass < 2; pass++) {
    const n = cur.length;
    if (n < 4) return cur;
    const keep = cur.filter((p, i) => {
      const a = cur[(i + n - 1) % n]!, b = cur[(i + 1) % n]!;
      const ux = p[0] - a[0], uz = p[1] - a[1], vx = b[0] - p[0], vz = b[1] - p[1];
      const lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz);
      if (lu < MIN_EDGE || lv < MIN_EDGE) return true;
      // Straight on (not a spike back): sine of the turn ~ 0 and the direction unchanged.
      return !(Math.abs(ux * vz - uz * vx) / (lu * lv) < 1e-9 && ux * vx + uz * vz > 0);
    });
    if (keep.length === n || keep.length < 3) break;
    cur = keep;
  }
  return cur;
}

/** Outer ring counter-clockwise, holes clockwise, rings open and deduplicated; degenerate rings dropped. */
export function normalisePoly(poly: Poly2): Poly2 {
  const out: Poly2 = [];
  poly.forEach((r, i) => {
    const ring = dropCollinear(dedupe(r));
    if (ring.length < 3 || Math.abs(signedArea(ring)) < 1e-12) return;
    const ccw = signedArea(ring) > 0;
    out.push(i === 0 ? (ccw ? ring : ring.slice().reverse()) : ccw ? ring.slice().reverse() : ring);
  });
  return out.length > 0 ? out : [];
}

/** Area of a polygon with holes (m2). */
export function polyArea(poly: Poly2): number {
  return poly.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * Math.abs(signedArea(r)), 0);
}
export function multiArea(mp: MultiPoly2): number {
  return mp.reduce((s, p) => s + polyArea(p), 0);
}

const toPc = (poly: Poly2): PcPoly => poly.map((r) => [...r, r[0]!].map((p) => [p[0], p[1]] as [number, number]));
const toPcMulti = (mp: MultiPoly2): PcMulti => mp.map(toPc);
const fromPc = (mp: PcMulti): MultiPoly2 =>
  mp.map((poly) => normalisePoly(poly.map((r) => r.slice(0, -1).map((p) => [p[0], p[1]] as Vec2)))).filter((p) => p.length > 0 && polyArea(p) > 1e-9);

const snapMulti = (g: PcMulti, q: number): PcMulti => {
  const snap = (r: PcRing): PcRing => r.map(([x, z]) => [Math.round(x / q) * q, Math.round(z / q) * q] as [number, number]);
  return g.map((poly) => poly.map(snap));
};

/**
 * Runs a polygon-clipping operation; on a throw (near-coincident edges of rotated rooms can break it) retries on a coarse
 * grid of 0.1 then 1 micrometre, the pattern of `stairwell.ts`. Rethrows the first error when every grid fails.
 */
function clipRetry(op: (geoms: PcMulti[]) => PcMulti, geoms: PcMulti[]): PcMulti {
  try {
    return op(geoms);
  } catch (first) {
    for (const q of [1e-7, 1e-6]) {
      try {
        return op(geoms.map((g) => snapMulti(g, q)));
      } catch {
        /* next grid */
      }
    }
    throw first;
  }
}

/** Union of multi-polygons (each may be empty). Throws when polygon-clipping fails on every grid. */
export function unionMulti(parts: readonly MultiPoly2[]): MultiPoly2 {
  const geoms = parts.filter((p) => p.length > 0).map(toPcMulti);
  if (geoms.length === 0) return [];
  // A single part is cleaned too (pc.union of one geometry resolves its self-intersections).
  return fromPc(clipRetry((g) => pc.union(g[0]!, ...g.slice(1)), geoms));
}

/** `a` minus every `b`. Throws when polygon-clipping fails on every grid. */
export function differenceMulti(a: MultiPoly2, ...b: readonly MultiPoly2[]): MultiPoly2 {
  if (a.length === 0) return [];
  const clips = b.filter((p) => p.length > 0).map(toPcMulti);
  if (clips.length === 0) return a.map((p) => normalisePoly(p));
  return fromPc(clipRetry((g) => pc.difference(g[0]!, ...g.slice(1)), [toPcMulti(a), ...clips]));
}

/** Intersection of `a` with every `b` (P3-8a Rev 3: the overlap of two units' outlines). Empty when they do not meet. Throws when polygon-clipping fails on every grid. */
export function intersectMulti(a: MultiPoly2, ...b: readonly MultiPoly2[]): MultiPoly2 {
  if (a.length === 0 || b.some((p) => p.length === 0)) return [];
  if (b.length === 0) return a.map((p) => normalisePoly(p)).filter((p) => p.length > 0);
  return fromPc(clipRetry((g) => pc.intersection(g[0]!, ...g.slice(1)), [toPcMulti(a), ...b.map(toPcMulti)]));
}

const right = (dx: number, dz: number): Vec2 => [dz, -dx];

/** Rings with more vertices than this are simplified before an offset (the union of one quad per edge grows too slow). */
export const SIMPLIFY_ABOVE = 200;
/** Douglas-Peucker tolerance (m) of that simplification; far below the 0.15 m closing distance. */
export const SIMPLIFY_TOLERANCE = 0.02;

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

/** Douglas-Peucker on the open polyline `pts` (both end points are kept), iterative. */
function dpOpen(pts: readonly Vec2[], tol: number): Vec2[] {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    let worst = -1, at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToSegment(pts[i]!, pts[lo]!, pts[hi]!);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > tol) {
      keep[at] = 1;
      stack.push([lo, at], [at, hi]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/**
 * Douglas-Peucker simplification of a closed (open-listed) ring: no vertex of the input is farther than `tol` from the
 * result. Returns the input itself when it has at most `minVertices` points or when the result would degenerate.
 */
export function simplifyRing(ring: readonly Vec2[], tol = SIMPLIFY_TOLERANCE, minVertices = SIMPLIFY_ABOVE): Vec2[] {
  if (ring.length <= minVertices) return ring.map((p) => [p[0], p[1]] as Vec2);
  // Anchor on vertex 0 and the vertex farthest from it, simplify the two halves separately.
  let far = 0, best = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i]![0] - ring[0]![0], ring[i]![1] - ring[0]![1]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  if (far === 0) return ring.map((p) => [p[0], p[1]] as Vec2);
  const first = dpOpen(ring.slice(0, far + 1), tol);
  const second = dpOpen([...ring.slice(far), ring[0]!], tol);
  const out = [...first.slice(0, -1), ...second.slice(0, -1)].map((p) => [p[0], p[1]] as Vec2);
  return out.length >= 3 && Math.abs(signedArea(out)) > 1e-9 ? out : ring.map((p) => [p[0], p[1]] as Vec2);
}

/** Convex hull (counter-clockwise, open ring) of a point cloud by Andrew's monotone chain; fewer than 3 points come back as they are. */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts.map((p) => [p[0], p[1]] as Vec2);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const build = (list: Vec2[]): Vec2[] => {
    const h: Vec2[] = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...build(pts), ...build(pts.reverse())].map((p) => [p[0], p[1]] as Vec2);
}

/** The pieces whose union (grow) or subtraction (shrink) makes the offset of one region-oriented ring. */
function bandPieces(ring: readonly Vec2[], d: number): MultiPoly2 {
  const n = ring.length;
  const mitres = offsetPolygon(ring, d);
  const dirs = ring.map((p, i) => {
    const q = ring[(i + 1) % n]!;
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return l < MIN_EDGE ? null : ([(q[0] - p[0]) / l, (q[1] - p[1]) / l] as Vec2);
  });
  const pieces: MultiPoly2 = [];
  for (let i = 0; i < n; i++) {
    const dir = dirs[i];
    if (!dir) continue;
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    const r = right(dir[0], dir[1]);
    pieces.push([[a, b, [b[0] + r[0] * d, b[1] + r[1] * d], [a[0] + r[0] * d, a[1] + r[1] * d]]]);
    // Corner wedge at vertex i between the previous edge and this one: only where the offset side opens up
    // (grow: a convex corner of the region = left turn; shrink: a reflex corner = right turn).
    const prev = dirs[(i + n - 1) % n];
    if (!prev) continue;
    const turn = prev[0] * dir[1] - prev[1] * dir[0];
    if (Math.abs(turn) < 1e-9 || (d > 0 ? turn < 0 : turn > 0)) continue;
    const rp = right(prev[0], prev[1]);
    pieces.push([[a, [a[0] + rp[0] * d, a[1] + rp[1] * d], mitres[i]!, [a[0] + r[0] * d, a[1] + r[1] * d]]]);
  }
  return pieces.map((p) => normalisePoly(p)).filter((p) => p.length > 0);
}

/**
 * Grows (`d > 0`) or shrinks (`d < 0`) a multi-polygon by `|d|` with mitre corners (capped at twice the distance as in
 * `offsetPolygon`). Holes move the other way (a grown region's holes shrink). The result is cleaned by the union /
 * difference and may split into several polygons or vanish (empty array). Rings with more than `SIMPLIFY_ABOVE` vertices are
 * first simplified to `SIMPLIFY_TOLERANCE` (the cost of the union grows with edges x edges). Throws only when polygon-clipping fails on
 * every grid; callers fall back (see `levelOutline`).
 */
export function offsetMulti(mp: MultiPoly2, d: number): MultiPoly2 {
  const base = mp.map((p) => normalisePoly(p.map((r) => simplifyRing(r)))).filter((p) => p.length > 0);
  if (d === 0 || base.length === 0) return base;
  const pieces: MultiPoly2 = [];
  for (const poly of base) for (const ring of poly) pieces.push(...bandPieces(ring, d));
  return d > 0 ? unionMulti([base, pieces]) : differenceMulti(base, pieces);
}

/**
 * One ring offset by `d` metres: positive grows, negative shrinks; the ring may be clockwise or counter-clockwise (it is
 * the boundary of the simple polygon it encloses). Returns a multi-polygon because a shrink can split a dumbbell in two
 * (or remove the ring) and a grow can close a notch into a hole. Self-intersections of the plain mitre offset never
 * appear: see the module note.
 */
export function offsetRing(ring: readonly Vec2[], d: number): MultiPoly2 {
  return offsetMulti([[ring.map((p) => [p[0], p[1]] as Vec2)]], d);
}

/** Morphological closing: grow by `d`, union (inside `offsetMulti`), shrink by `d`. Gaps narrower than `2d` fill in. */
export function closeRings(mp: MultiPoly2, d: number): MultiPoly2 {
  return offsetMulti(offsetMulti(mp, d), -d);
}

/** The polygons of `mp` without the holes smaller than `minArea` m2. */
export function dropSmallHoles(mp: MultiPoly2, minArea: number): MultiPoly2 {
  return mp.map((poly) => poly.filter((r, i) => i === 0 || Math.abs(signedArea(r)) >= minArea));
}

export interface ClosedOutline {
  /** The input, cleaned. */
  outline: MultiPoly2;
  /** The input closed over gaps narrower than `2 * close`, with holes under `minHoleArea` filled. Contains `outline`. */
  closed: MultiPoly2;
  /** `closed - outline` (slivers under 1 cm2 dropped). */
  gaps: MultiPoly2;
}

/**
 * The closing and the gap helper of the home shell: `closed = closeRings(outline, close)` without holes under
 * `minHoleArea` (default 2 m2), united with the outline again (a closing must contain its input), and `gaps = closed -
 * outline`. Throws when polygon-clipping fails; `levelOutline` catches and falls back to the outline alone.
 */
export function closeWithGaps(outline: MultiPoly2, close: number, minHoleArea = 2): ClosedOutline {
  const clean = outline.map((p) => normalisePoly(p)).filter((p) => p.length > 0);
  const closed = unionMulti([dropSmallHoles(closeRings(clean, close), minHoleArea), dropSmallHoles(clean, minHoleArea)]);
  const gaps = differenceMulti(closed, clean).filter((p) => polyArea(p) > 1e-4);
  return { outline: clean, closed, gaps };
}
