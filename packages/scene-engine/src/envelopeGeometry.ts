import type { Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS } from './extrude';
import { SHELL_CLOSE, SHELL_MIN_HOLE_AREA } from './homeShell';
import { offsetPolygon } from './offset';
import { closeWithGaps, intersectMulti, normalisePoly, offsetRing, polyArea, unionMulti, type MultiPoly2, type Poly2 } from './offsetRing';

/**
 * P3-9 S1: private helpers of the envelope files (NOT exported from the package index: names like `boundaryIntervals` would collide).
 *
 * `growRoom`, `levelOutlineAt`, `ringIsSimple`, `boundaryIntervals`, `subtractIntervals` and `edgesOf` are COPIES of the private
 * helpers of `homeShell.ts` (`grownRoom`, `outlineOf`, `ringIsSimple`, `boundaryIntervals`, `subtractIntervals`, `edgesOf`) with the growth
 * as a parameter instead of the constant `WALL_THICKNESS`, so the envelope at `t = 0.10` is the shell's outline (tested to 1e-6 m2; the room polygons are snapped to 1 nm, see `levelOutlineAt`).
 * They would be exported from `homeShell.ts` (with an optional growth for `grownRoom` / `roomInfo` / `outlineOf`) once that file may change.
 */

export const finite = (n: number): boolean => Number.isFinite(n);

/** Added to the closing distance so a gap of exactly `2 * SHELL_CLOSE` closes reliably (the shell's `CLOSE_MARGIN`). */
export const CLOSE_MARGIN = 0.002;

export type Edge = readonly [Vec2, Vec2];
export const edgesOf = (mp: MultiPoly2): Edge[] => mp.flatMap((poly) => poly.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!] as Edge)));

/** True when no two non-adjacent edges of the ring properly cross (O(n^2); the caller keeps n small). */
export function ringIsSimple(ring: readonly Vec2[]): boolean {
  const n = ring.length;
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const p = ring[i]!, q = ring[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const r = ring[j]!, t = ring[(j + 1) % n]!;
      if (side(p, q, r) * side(p, q, t) < 0 && side(r, t, p) * side(r, t, q) < 0) return false;
    }
  }
  return true;
}

/** One room's floor polygon grown by `t`, cleaned (the shell's `grownRoom` with a growth). Never throws. */
export function growRoom(poly: readonly Vec2[], t: number): MultiPoly2 {
  try {
    if (poly.length <= 120) {
      const mitre = offsetPolygon(poly, t);
      const n = poly.length;
      const forward = poly.every((p, i) => {
        const q = poly[(i + 1) % n]!, a = mitre[i]!, b = mitre[(i + 1) % n]!;
        return (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1]) > 1e-9;
      });
      if (forward && ringIsSimple(mitre) && mitre.every((v) => finite(v[0]) && finite(v[1]))) {
        const clean = normalisePoly([mitre]);
        if (clean.length > 0) return [clean];
      }
    }
    return offsetRing(poly, t);
  } catch {
    try {
      return [normalisePoly([offsetPolygon(poly, t)])].filter((p) => p.length > 0);
    } catch {
      return [];
    }
  }
}

export interface OutlineAt {
  outline: MultiPoly2;
  closed: MultiPoly2;
  fallback: boolean;
}

/**
 * P3-8e S1: the building's closing rule, off by default (`undefined` = the home shell's closing, so every home output stays byte-identical):
 * gaps narrower than `slotClose` (m) between grown units are closed and, with `fillHoles`, EVERY enclosed hole is filled (the unscanned common core).
 */
export interface OutlineClose {
  slotClose: number;
  fillHoles: boolean;
}

/** The union of the rooms' grown polygons and its closing (the shell's `outlineOf` with a growth). Never throws. */
export function levelOutlineAt(polys: readonly (readonly Vec2[])[], t: number, closeOpts?: OutlineClose): OutlineAt {
  if (polys.length === 0) return { outline: [], closed: [], fallback: false };
  // The room polygons are snapped to 1 nm: a home frame rotated by a multiple of 90 degrees leaves 1e-15 of noise on every vertex, and the
  // morphological closing of `offsetRing` then fails on a rectangle that is a hair off the axis (the closed outline grew by the closing
  // distance on one side and got a spike; found by the rigid-motion test). The shell has the same exposure; 1 nm changes no area.
  const snap = (v: number) => Math.round(v * 1e9) / 1e9;
  const parts = polys.map((p) => growRoom(p.map((q) => [snap(q[0]), snap(q[1])] as Vec2), t)).filter((p) => p.length > 0);
  if (parts.length === 0) return { outline: [], closed: [], fallback: false };
  let outline: MultiPoly2;
  try {
    outline = unionMulti(parts);
  } catch {
    const raw = parts.flat();
    const biggest = raw.reduce((a, b) => (polyArea(b) > polyArea(a) ? b : a));
    return { outline: raw, closed: [biggest], fallback: true };
  }
  try {
    const { closed } = closeOpts
      ? closeWithGaps(outline, closeOpts.slotClose / 2 + CLOSE_MARGIN, closeOpts.fillHoles ? Infinity : SHELL_MIN_HOLE_AREA)
      : closeWithGaps(outline, SHELL_CLOSE + CLOSE_MARGIN, SHELL_MIN_HOLE_AREA);
    return { outline, closed, fallback: false };
  } catch {
    return { outline, closed: outline, fallback: true };
  }
}

/** The parts `[s0, s1]` (metres from `a`) of the segment `a`-`b` that lie on the given edges (within `tol` at both ends), merged and sorted. */
export function boundaryIntervals(a: Vec2, b: Vec2, edges: readonly Edge[], tol: number): [number, number][] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-6) return [];
  const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
  const out: [number, number][] = [];
  const minX = Math.min(a[0], b[0]) - tol, maxX = Math.max(a[0], b[0]) + tol;
  const minZ = Math.min(a[1], b[1]) - tol, maxZ = Math.max(a[1], b[1]) + tol;
  for (const [c, d] of edges) {
    if (Math.max(c[0], d[0]) < minX || Math.min(c[0], d[0]) > maxX || Math.max(c[1], d[1]) < minZ || Math.min(c[1], d[1]) > maxZ) continue;
    const pc = ux * (c[1] - a[1]) - uz * (c[0] - a[0]);
    const pd = ux * (d[1] - a[1]) - uz * (d[0] - a[0]);
    if (Math.abs(pc) > tol || Math.abs(pd) > tol) continue;
    const sc = ux * (c[0] - a[0]) + uz * (c[1] - a[1]);
    const sd = ux * (d[0] - a[0]) + uz * (d[1] - a[1]);
    const lo = Math.max(0, Math.min(sc, sd));
    const hi = Math.min(len, Math.max(sc, sd));
    if (hi - lo > 1e-4) out.push([lo, hi]);
  }
  out.sort((p, q) => p[0] - q[0]);
  const merged: [number, number][] = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 1e-3) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  return merged;
}

/** The parts of the sorted, disjoint intervals `a` that no interval of `b` covers. */
export function subtractIntervals(a: readonly [number, number][], b: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [lo, hi] of a) {
    let at = lo;
    for (const [c, d] of b) {
      if (d <= at + 1e-4) continue;
      if (c >= hi - 1e-4) break;
      if (c > at + 1e-4) out.push([at, c]);
      at = Math.max(at, d);
    }
    if (hi - at > 1e-4) out.push([at, hi]);
  }
  return out;
}

export const along = (a: Vec2, b: Vec2, s: number): Vec2 => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [a[0] + ((b[0] - a[0]) / l) * s, a[1] + ((b[1] - a[1]) / l) * s];
};

/** The right normal of `a -> b` (outward for the outer rings of a region, which run counter-clockwise, and for holes, which run clockwise). */
export const rightNormal = (a: Vec2, b: Vec2): Vec2 => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
};

/** Point-in-region test (outer ring in, holes out); boundary points count either way. */
export function pointInPoly(p: Vec2, poly: Poly2): boolean {
  const inRing = (ring: readonly Vec2[]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!, b = ring[j]!;
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  };
  return inRing(poly[0]!) && !poly.slice(1).some(inRing);
}
export const pointInMulti = (p: Vec2, mp: MultiPoly2): boolean => mp.some((poly) => pointInPoly(p, poly));

/** `2 * area / perimeter` of a polygon with holes: the mean width of a strip (m). */
export function meanWidth(poly: Poly2): number {
  const per = poly.reduce((s, r) => s + r.reduce((t, p, i) => t + Math.hypot(r[(i + 1) % r.length]![0] - p[0], r[(i + 1) % r.length]![1] - p[1]), 0), 0);
  return per > 0 ? (2 * polyArea(poly)) / per : 0;
}

/** The slab under a floor (m): the shell's `baseY` is the lowest room floor minus this. */
export const SLAB_UNDER_FLOOR = WALL_THICKNESS;

/** Merges and sorts `[a, b]` ranges. */
export function mergeRanges(r: readonly [number, number][]): [number, number][] {
  const s = [...r].sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

/**
 * The parts of the segment `a`-`b` (metres from `a`, `length` long, outward normal `normal`) that `other` stands over: a thin strip just inside
 * the face (1-3 cm) meets the other outline. Used for "the next level stands over this edge" (flush or overhanging). Never throws.
 */
export function coveredRanges(a: Vec2, b: Vec2, length: number, normal: Vec2, other: MultiPoly2 | null | undefined): [number, number][] {
  if (!other || other.length === 0 || !(length > 1e-9)) return [];
  const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length;
  const p = (u: number, d: number): Vec2 => [a[0] + dx * u - normal[0] * d, a[1] + dz * u - normal[1] * d];
  const strip: Vec2[] = [p(0, 0.01), p(length, 0.01), p(length, 0.03), p(0, 0.03)];
  try {
    const hit = intersectMulti([[strip]], other);
    return mergeRanges(
      hit.flatMap((poly) => {
        const us = poly[0]!.map((q) => dx * (q[0] - a[0]) + dz * (q[1] - a[1]));
        return us.length > 0 ? [[Math.max(0, Math.min(...us)), Math.min(length, Math.max(...us))] as [number, number]] : [];
      }),
    ).filter(([x, y]) => y - x > 1e-6);
  } catch {
    return [];
  }
}
