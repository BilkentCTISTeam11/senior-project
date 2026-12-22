/** Exact 2D geometry helpers of the S4.5 policy (own implementation; plan view, x/z). */
import type { Vec2 } from '@keyif/scene-schema';
import { polygonIntersectionArea } from '../../../stairOverlap';
import { S45 } from './constants';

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

/**
 * Convex decomposition of a simple polygon: ear-clip triangulation followed by Hertel-Mehlhorn merging of triangles that share an edge
 * whenever the union stays convex. The vertices are the polygon's own vertices (no new points), so the parts tile it exactly. Returns
 * undefined when the polygon cannot be triangulated (self-intersecting, degenerate): callers must then fail closed (uncertain).
 */
export function convexParts(poly: readonly Vec2[]): Vec2[][] | undefined {
  if (poly.length < 3) return undefined;
  if (isConvex(poly)) return [poly.slice()];
  const ccw = polyArea(poly) >= 0;
  const pts: Vec2[] = ccw ? poly.slice() : poly.slice().reverse();
  const n = pts.length;
  const idx: number[] = pts.map((_, i) => i);
  const cr = (a: number, b: number, c: number) => cross(pts[a]!, pts[b]!, pts[c]!);
  const inTri = (p: number, a: number, b: number, c: number) => {
    const P = pts[p]!;
    return cross(pts[a]!, pts[b]!, P) >= -1e-12 && cross(pts[b]!, pts[c]!, P) >= -1e-12 && cross(pts[c]!, pts[a]!, P) >= -1e-12;
  };
  const tris: number[][] = [];
  let guard = 4 * n * n;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const a = idx[(k + idx.length - 1) % idx.length]!, b = idx[k]!, c = idx[(k + 1) % idx.length]!;
      const c2 = cr(a, b, c);
      if (Math.abs(c2) <= 1e-14) { idx.splice(k, 1); clipped = true; break; } // flat vertex: drop, no triangle
      if (c2 < 0) continue; // reflex
      if (idx.some((p) => p !== a && p !== b && p !== c && inTri(p, a, b, c))) continue;
      tris.push([a, b, c]); idx.splice(k, 1); clipped = true; break;
    }
    if (!clipped) return undefined;
  }
  if (idx.length === 3 && Math.abs(cr(idx[0]!, idx[1]!, idx[2]!)) > 1e-14) tris.push(idx.slice());
  if (!tris.length) return undefined;
  const parts = tris;
  const convexIdx = (ids: readonly number[]) => isConvex(ids.map((i) => pts[i]!));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      const A = parts[i]!, B = parts[j]!;
      for (let ia = 0; ia < A.length; ia++) {
        const u = A[ia]!, v = A[(ia + 1) % A.length]!;
        const ib = B.findIndex((x, k) => x === v && B[(k + 1) % B.length] === u);
        if (ib < 0) continue;
        // A: ... u v ...; B: ... v u ...; merged ring = A from v around to u, then B from u around to v (without repeating u, v)
        const ring: number[] = [];
        for (let k = 1; k <= A.length; k++) ring.push(A[(ia + k) % A.length]!); // v ... u
        for (let k = 2; k < B.length; k++) ring.push(B[(ib + k) % B.length]!); // vertices of B after u, before v
        if (convexIdx(ring)) { parts[i] = ring; parts.splice(j, 1); merged = true; break outer; }
      }
    }
  }
  return parts.map((p) => p.map((k) => pts[k]!));
}

/** Penetration depth of two simple polygons: the largest convex-part penetration over the convex decompositions (undefined when a decomposition fails). */
export function polygonPenetration(a: readonly Vec2[], b: readonly Vec2[]): number | undefined {
  const pa = convexParts(a), pb = convexParts(b);
  if (!pa || !pb) return undefined;
  let best = 0;
  for (const x of pa) for (const y of pb) best = Math.max(best, convexPenetration(x, y));
  return best;
}

/** Translate a polygon. */
export const shifted = (p: readonly Vec2[], dx: number, dz: number): Vec2[] => p.map((v) => [v[0] + dx, v[1] + dz] as Vec2);
export const polygonPerimeter = (p: readonly Vec2[]): number => p.reduce((s, v, i) => { const q = p[(i + 1) % p.length]!; return s + Math.hypot(q[0] - v[0], q[1] - v[1]); }, 0);

/**
 * True when two simple polygons overlap by MORE than eps (1 mm): a vertex of one lies deeper than eps inside the other, or the convex-part penetration depth
 * exceeds eps. Touching (a shared edge, float noise) and penetration <= eps are NOT overlaps: the contract treats them as zero-area contact.
 */
export function certainlyOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  const deepInside = (p: Vec2, poly: readonly Vec2[]) => pointInPoly(p[0], p[1], poly) && distPointPolygonBoundary(p, poly) > S45.epsM;
  if (a.some((p) => deepInside(p, b)) || b.some((p) => deepInside(p, a))) return true;
  return (polygonPenetration(a, b) ?? 0) > S45.epsM;
}
const distPointPolygonBoundary = (p: Vec2, poly: readonly Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, distPointSegment(p[0], p[1], poly[i]!, poly[(i + 1) % poly.length]!));
  return best;
};
/**
 * Intersection area, or undefined when the clipper failed. `polygonIntersectionArea` returns 0 both for "apart" and for "the clipper threw on both grids";
 * a 0 for polygons that certainly overlap is therefore the failure signal. Callers must treat undefined as uncertain, never as "no overlap".
 */
export function intersectionAreaChecked(a: readonly Vec2[], b: readonly Vec2[]): number | undefined {
  const area = polygonIntersectionArea(a, b);
  if (area > 0) return area;
  return certainlyOverlap(a, b) ? undefined : 0;
}
