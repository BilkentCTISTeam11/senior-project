import type { Vec2 } from '@keyif/scene-schema';
import { distancePointToSegment } from './geometry';
import { pointInPolygon } from './polygon';

/** Small pure 2D helpers of the home walk (home frame, metres). Not exported from the package index. */

export const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const scale = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
export const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const unit = (a: Vec2): Vec2 | null => {
  const l = Math.hypot(a[0], a[1]);
  return l < 1e-12 ? null : [a[0] / l, a[1] / l];
};

export interface Box {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export const boxOf = (pts: readonly Vec2[]): Box => {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < z0) z0 = p[1];
    if (p[1] > z1) z1 = p[1];
  }
  return { x0, z0, x1, z1 };
};

export const inBox = (b: Box, p: Vec2, pad = 0): boolean => p[0] >= b.x0 - pad && p[0] <= b.x1 + pad && p[1] >= b.z0 - pad && p[1] <= b.z1 + pad;

/** Distance from `p` to the nearest edge of the closed ring. */
export function ringEdgeDistance(p: Vec2, ring: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const d = distancePointToSegment(p, ring[i]!, ring[(i + 1) % ring.length]!);
    if (d < best) best = d;
  }
  return best;
}

/** Inside or on the boundary (a hair of tolerance so seams of touching pieces leave no gap). */
export function insideRing(p: Vec2, ring: readonly Vec2[], tol = 1e-3): boolean {
  return pointInPolygon(p, ring) || ringEdgeDistance(p, ring) <= tol;
}

/** Strictly inside: on the boundary (within `tol`) does not count. */
export function strictlyInsideRing(p: Vec2, ring: readonly Vec2[], tol = 1e-6): boolean {
  return pointInPolygon(p, ring) && ringEdgeDistance(p, ring) > tol;
}

/**
 * The parts of segment a-b outside the convex counter-clockwise polygon `quad` (Cyrus-Beck against its edges). The segment itself comes back
 * when it misses the quad.
 */
export function segmentOutsideConvex(a: Vec2, b: Vec2, quad: readonly Vec2[]): [Vec2, Vec2][] {
  let t0 = 0;
  let t1 = 1;
  const d = sub(b, a);
  for (let i = 0; i < quad.length; i++) {
    const p = quad[i]!;
    const q = quad[(i + 1) % quad.length]!;
    // Inside is to the left of p -> q (counter-clockwise): cross(q - p, x - p) >= 0.
    const ex = q[0] - p[0];
    const ez = q[1] - p[1];
    const num = ex * (a[1] - p[1]) - ez * (a[0] - p[0]);
    const den = ex * d[1] - ez * d[0];
    if (Math.abs(den) < 1e-12) {
      if (num < -1e-9) return [[a, b]];
      continue;
    }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 >= t1) return [[a, b]];
  }
  if (t1 - t0 < 1e-9) return [[a, b]];
  const out: [Vec2, Vec2][] = [];
  if (t0 > 1e-9) out.push([a, [a[0] + d[0] * t0, a[1] + d[1] * t0]]);
  if (t1 < 1 - 1e-9) out.push([[a[0] + d[0] * t1, a[1] + d[1] * t1], b]);
  return out;
}

/** Proper crossing of two segments (touching ends do not count). */
export function segmentsCross(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(b1, b2, a1);
  const d2 = o(b1, b2, a2);
  const d3 = o(a1, a2, b1);
  const d4 = o(a1, a2, b2);
  const e = 1e-9;
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

/**
 * Distance along the ray `origin + t * dir` (unit `dir`) to the polygon: 0 when the origin is inside, else the nearest boundary crossing,
 * or null when the ray never meets it within `maxT`.
 */
export function rayToPolygon(origin: Vec2, dir: Vec2, polygon: readonly Vec2[], maxT: number): number | null {
  if (pointInPolygon(origin, polygon)) return 0;
  let best: number | null = null;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    const e = sub(q, p);
    const den = dir[0] * e[1] - dir[1] * e[0];
    if (Math.abs(den) < 1e-12) continue;
    const w = sub(p, origin);
    const t = (w[0] * e[1] - w[1] * e[0]) / den;
    const s = (w[0] * dir[1] - w[1] * dir[0]) / den;
    if (t < -1e-9 || t > maxT + 1e-9 || s < -1e-9 || s > 1 + 1e-9) continue;
    if (best === null || t < best) best = Math.max(0, t);
  }
  return best;
}

/**
 * The parts of segment a-b that are NOT inside `poly` by at least `depth` (the pieces within `depth` of its boundary, on it or outside it stay). The
 * segment is cut where it crosses the polygon's edges and each piece is judged by its middle. Works for any simple polygon.
 */
export function segmentOutsidePolygonDeep(a: Vec2, b: Vec2, poly: readonly Vec2[], depth: number): [Vec2, Vec2][] {
  const d = sub(b, a);
  const ts = [0, 1];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const e = sub(q, p);
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < 1e-12) continue;
    const w = sub(p, a);
    const t = (w[0] * e[1] - w[1] * e[0]) / den;
    const s = (w[0] * d[1] - w[1] * d[0]) / den;
    if (t > 1e-9 && t < 1 - 1e-9 && s >= -1e-9 && s <= 1 + 1e-9) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  const out: [Vec2, Vec2][] = [];
  for (let i = 1; i < ts.length; i++) {
    const t0 = ts[i - 1]!;
    const t1 = ts[i]!;
    if (t1 - t0 < 1e-9) continue;
    const pa: Vec2 = [a[0] + d[0] * t0, a[1] + d[1] * t0];
    const pb: Vec2 = [a[0] + d[0] * t1, a[1] + d[1] * t1];
    const mid = lerp(pa, pb, 0.5);
    if (pointInPolygon(mid, poly) && ringEdgeDistance(mid, poly) >= depth) continue;
    const last = out[out.length - 1];
    if (last && Math.hypot(last[1][0] - pa[0], last[1][1] - pa[1]) < 1e-9) last[1] = pb;
    else out.push([pa, pb]);
  }
  return out;
}

/** Segment a-b meets segment c-d (closed, with `tol` of slack along c-d, in metres). */
export function segmentTouchesSegment(a: Vec2, b: Vec2, c: Vec2, d: Vec2, tol = 1e-6): boolean {
  const e = sub(d, c);
  const el = Math.hypot(e[0], e[1]);
  if (el < 1e-12) return false;
  const o1 = (e[0] * (a[1] - c[1]) - e[1] * (a[0] - c[0])) / el;
  const o2 = (e[0] * (b[1] - c[1]) - e[1] * (b[0] - c[0])) / el;
  if ((o1 > tol && o2 > tol) || (o1 < -tol && o2 < -tol)) return false;
  const denom = o1 - o2;
  const t = Math.abs(denom) < 1e-12 ? 0 : o1 / denom;
  const hit: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const u = dot(sub(hit, c), e) / (el * el);
  return u >= -tol / el && u <= 1 + tol / el;
}
