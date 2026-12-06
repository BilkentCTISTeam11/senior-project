/** Exact 2D geometry helpers of the S4.5 policy (own implementation; plan view, x/z). */
import type { Vec2 } from '@keyif/scene-schema';

export const polyArea = (p: readonly Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]!; a += p[i]![0] * q[1] - q[0] * p[i]![1]; }
  return a / 2;
};
export const isConvex = (p: readonly Vec2[]): boolean => {
  let sign = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!, c = p[(i + 2) % p.length]!;
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-12) continue;
    if (sign === 0) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) return false;
  }
  return true;
};
export function distPointSegment(px: number, pz: number, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / l2));
  return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz));
}
export function pointInPoly(px: number, pz: number, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!;
    if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
/** Distance from a point to a polygon region: 0 inside, otherwise to the nearest edge. */
export function distPointPolygon(px: number, pz: number, poly: readonly Vec2[]): number {
  if (pointInPoly(px, pz, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, distPointSegment(px, pz, poly[i]!, poly[(i + 1) % poly.length]!));
  return best;
}
const cross = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)) && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0;
}
/** Exact minimum distance between two simple polygons (0 when they overlap or touch). Used for pinch evidence between footprints and walls. */
export function polygonGap(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (pointInPoly(a[0]![0], a[0]![1], b) || pointInPoly(b[0]![0], b[0]![1], a)) return 0;
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]!, a1 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j]!, b1 = b[(j + 1) % b.length]!;
      if (segmentsIntersect(a0, a1, b0, b1)) return 0;
      best = Math.min(best, distPointSegment(a0[0], a0[1], b0, b1), distPointSegment(a1[0], a1[1], b0, b1), distPointSegment(b0[0], b0[1], a0, a1), distPointSegment(b1[0], b1[1], a0, a1));
    }
  }
  return best;
}
/** Penetration depth of two CONVEX polygons (minimum translation distance by SAT); 0 when they are apart or only touch. */
export function convexPenetration(a: readonly Vec2[], b: readonly Vec2[]): number {
  let best = Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const nx = q[1] - p[1], nz = p[0] - q[0], len = Math.hypot(nx, nz);
      if (len === 0) continue;
      const ux = nx / len, uz = nz / len;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (const v of a) { const d = v[0] * ux + v[1] * uz; amin = Math.min(amin, d); amax = Math.max(amax, d); }
      for (const v of b) { const d = v[0] * ux + v[1] * uz; bmin = Math.min(bmin, d); bmax = Math.max(bmax, d); }
      const overlap = Math.min(amax, bmax) - Math.max(amin, bmin);
      if (overlap <= 0) return 0;
      best = Math.min(best, overlap);
    }
  }
  return Number.isFinite(best) ? best : 0;
}
/** True when every vertex of `inner` lies inside the CONVEX `outer` (or within `tol` outside it). */
export function convexContains(outer: readonly Vec2[], inner: readonly Vec2[], tol: number): boolean {
  const sign = polyArea(outer) >= 0 ? 1 : -1;
  return inner.every((p) => outer.every((a, i) => {
    const b = outer[(i + 1) % outer.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return len === 0 || (sign * cross(a, b, p)) / len >= -tol;
  }));
}
/** True when the closed axis-aligned square intersects the closed convex polygon (SAT; touching counts). */
export function squareIntersectsConvex(x0: number, z0: number, s: number, poly: readonly Vec2[]): boolean {
  let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
  for (const [x, z] of poly) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); minz = Math.min(minz, z); maxz = Math.max(maxz, z); }
  const t = 1e-12;
  if (x0 + s < minx - t || x0 > maxx + t || z0 + s < minz - t || z0 > maxz + t) return false;
  const sq: Vec2[] = [[x0, z0], [x0 + s, z0], [x0 + s, z0 + s], [x0, z0 + s]];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const nx = q[1] - p[1], nz = p[0] - q[0], len = Math.hypot(nx, nz);
    if (len === 0) continue;
    const ux = nx / len, uz = nz / len;
    let pmin = Infinity, pmax = -Infinity, smin = Infinity, smax = -Infinity;
    for (const v of poly) { const d = v[0] * ux + v[1] * uz; pmin = Math.min(pmin, d); pmax = Math.max(pmax, d); }
    for (const v of sq) { const d = v[0] * ux + v[1] * uz; smin = Math.min(smin, d); smax = Math.max(smax, d); }
    if (smax < pmin - t || smin > pmax + t) return false;
  }
  return true;
}
