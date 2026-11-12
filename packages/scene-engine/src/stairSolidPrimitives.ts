import pc from 'polygon-clipping';
import type { Vec2 } from '@keyif/scene-schema';

/** Numerical model contact tolerance, metres. It is not a measurement uncertainty. */
export const STAIR_SOLID_EPSILON = 0.001;
export interface SolidBounds { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }
/** A closed convex polygon extruded over a constant vertical interval. */
export interface SolidPrism { polygon: readonly Vec2[]; minY: number; maxY: number }
export type SolidWitness = [number, number, number];

export function solidPrismBounds(p: SolidPrism): SolidBounds | null {
  if (p.polygon.length < 3 || !Number.isFinite(p.minY) || !Number.isFinite(p.maxY) || p.maxY <= p.minY || p.polygon.some(([x, z]) => !Number.isFinite(x) || !Number.isFinite(z))) return null;
  return { minX: Math.min(...p.polygon.map(([x]) => x)), maxX: Math.max(...p.polygon.map(([x]) => x)), minZ: Math.min(...p.polygon.map(([, z]) => z)), maxZ: Math.max(...p.polygon.map(([, z]) => z)), minY: p.minY, maxY: p.maxY };
}
/** Conservative broad phase: a sub-epsilon overlap cannot be a confirmed collision. */
export function solidBoundsOverlap(a: SolidBounds, b: SolidBounds): boolean {
  return Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > STAIR_SOLID_EPSILON &&
    Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > STAIR_SOLID_EPSILON &&
    Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ) > STAIR_SOLID_EPSILON;
}

/**
 * Convex prism collision. SAT tests linear penetration on all face normals; clipping gives an actual common-volume witness.
 * Returns null at contact or penetration <= 1 mm. Callers must establish convexity and reject malformed geometry first.
 */
export function intersectSolidPrisms(a: SolidPrism, b: SolidPrism): SolidWitness | null {
  const ba = solidPrismBounds(a), bb = solidPrismBounds(b);
  if (!ba || !bb || !solidBoundsOverlap(ba, bb)) return null;
  for (const ring of [a.polygon, b.polygon]) for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
    const dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
    if (len < 1e-10) continue;
    const axis: Vec2 = [-dz / len, dx / len];
    const extent = (poly: readonly Vec2[]) => {
      const values = poly.map((v) => v[0] * axis[0] + v[1] * axis[1]);
      return [Math.min(...values), Math.max(...values)] as const;
    };
    const x = extent(a.polygon), y = extent(b.polygon);
    if (Math.min(x[1], y[1]) - Math.max(x[0], y[0]) <= STAIR_SOLID_EPSILON) return null;
  }
  try {
    const ring = (p: readonly Vec2[]): [number, number][] => p.map(([x, z]) => [x, z]);
    const intersection = pc.intersection([ring(a.polygon)], [ring(b.polygon)]);
    const vertices = intersection[0]?.[0];
    if (!vertices || vertices.length < 4) return null;
    const points = vertices.slice(0, -1);
    return [points.reduce((sum, p) => sum + p[0], 0) / points.length, (Math.max(a.minY, b.minY) + Math.min(a.maxY, b.maxY)) / 2, points.reduce((sum, p) => sum + p[1], 0) / points.length];
  } catch {
    // A failure must be surfaced by the caller as unresolved, never treated as proof of clearance.
    throw new Error('SOLID_CLIP_UNRESOLVED');
  }
}

/** True for a simple-or-not polygon whose turns all go the same way (collinear vertices ignored). */
export function polygonIsConvex(polygon: readonly Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!, c = polygon[(i + 2) % polygon.length]!;
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-10) continue;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return sign !== 0;
}

const area2 = (p: readonly Vec2[]): number => p.reduce((sum, a, i) => { const b = p[(i + 1) % p.length]!; return sum + a[0] * b[1] - b[0] * a[1]; }, 0);

/** Proper crossing of segments pq and rs (interior points only), or null. */
function crossing(p: Vec2, q: Vec2, r: Vec2, s: Vec2): Vec2 | null {
  const d = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0]);
  if (Math.abs(d) < 1e-14) return null;
  const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / d;
  const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d;
  const e = 1e-9;
  return t > e && t < 1 - e && u > e && u < 1 - e ? [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])] : null;
}

/**
 * Convex pieces (all counter-clockwise, no sliver below `minArea`) that cover a polygon: the polygon itself when it is convex; a
 * self-intersecting outline (the mitre trapezoid of a short edge between two reflex corners, a niche narrower than twice the wall
 * thickness) is split at its crossing into its lobes; a simple concave outline is ear-clipped. Pure; never throws.
 */
export function convexPieces(polygon: readonly Vec2[], minArea = 1e-9, depth = 0): Vec2[][] {
  const p = polygon.filter((v, i) => i === 0 || Math.hypot(v[0] - polygon[i - 1]![0], v[1] - polygon[i - 1]![1]) > 1e-12);
  if (p.length >= 2 && Math.hypot(p[0]![0] - p[p.length - 1]![0], p[0]![1] - p[p.length - 1]![1]) <= 1e-12) p.pop();
  if (p.length < 3) return [];
  const ccw = (q: Vec2[]): Vec2[] => (area2(q) < 0 ? [...q].reverse() : q);
  if (polygonIsConvex(p)) return Math.abs(area2(p)) / 2 < minArea ? [] : [depth === 0 ? p : ccw(p)];
  const n = p.length;
  if (depth < 8) {
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const x = crossing(p[i]!, p[(i + 1) % n]!, p[j]!, p[(j + 1) % n]!);
      if (!x) continue;
      const a: Vec2[] = [x, ...p.slice(i + 1, j + 1)], b: Vec2[] = [x, ...p.slice(j + 1), ...p.slice(0, i + 1)];
      return [...convexPieces(a, minArea, depth + 1), ...convexPieces(b, minArea, depth + 1)];
    }
  }
  const q = ccw(p);
  if (polygonIsConvex(q)) return Math.abs(area2(q)) / 2 < minArea ? [] : [q];
  // Simple concave outline: ear clipping.
  const rest = q.map((_, i) => i);
  const out: Vec2[][] = [];
  let guard = 0;
  while (rest.length > 3 && guard++ < 200) {
    let clipped = false;
    for (let k = 0; k < rest.length; k++) {
      const ia = rest[(k + rest.length - 1) % rest.length]!, ib = rest[k]!, ic = rest[(k + 1) % rest.length]!;
      const a = q[ia]!, b = q[ib]!, c = q[ic]!;
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) <= 1e-12) continue;
      const inside = rest.some((m) => {
        if (m === ia || m === ib || m === ic) return false;
        const v = q[m]!;
        const s1 = (b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]);
        const s2 = (c[0] - b[0]) * (v[1] - b[1]) - (c[1] - b[1]) * (v[0] - b[0]);
        const s3 = (a[0] - c[0]) * (v[1] - c[1]) - (a[1] - c[1]) * (v[0] - c[0]);
        return s1 >= -1e-12 && s2 >= -1e-12 && s3 >= -1e-12;
      });
      if (inside) continue;
      out.push([a, b, c]);
      rest.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (rest.length === 3) out.push([q[rest[0]!]!, q[rest[1]!]!, q[rest[2]!]!]);
  return out.filter((t) => Math.abs(area2(t)) / 2 >= minArea);
}
