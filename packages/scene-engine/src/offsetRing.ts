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

/** Outer ring counter-clockwise, holes clockwise, rings open and deduplicated; degenerate rings dropped. */
export function normalisePoly(poly: Poly2): Poly2 {
  const out: Poly2 = [];
  poly.forEach((r, i) => {
    const ring = dedupe(r);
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
  if (geoms.length === 1) return fromPc(geoms[0]!);
  return fromPc(clipRetry((g) => pc.union(g[0]!, ...g.slice(1)), geoms));
}

/** `a` minus every `b`. Throws when polygon-clipping fails on every grid. */
export function differenceMulti(a: MultiPoly2, ...b: readonly MultiPoly2[]): MultiPoly2 {
  if (a.length === 0) return [];
  const clips = b.filter((p) => p.length > 0).map(toPcMulti);
  if (clips.length === 0) return a.map((p) => normalisePoly(p));
  return fromPc(clipRetry((g) => pc.difference(g[0]!, ...g.slice(1)), [toPcMulti(a), ...clips]));
}

const right = (dx: number, dz: number): Vec2 => [dz, -dx];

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
 * difference and may split into several polygons or vanish (empty array). Throws only when polygon-clipping fails on
 * every grid; callers fall back (see `levelOutline`).
 */
export function offsetMulti(mp: MultiPoly2, d: number): MultiPoly2 {
  const base = mp.map((p) => normalisePoly(p)).filter((p) => p.length > 0);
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
