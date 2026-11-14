import earcut from 'earcut';
import { type Vec2 } from '@keyif/scene-schema';
import { distanceToBoundary } from './geometry';
import { isCounterClockwise, pointInPolygon, polygonArea } from './polygon';

/**
 * LV-8a: a planar region = a counter-clockwise outline minus holes. Holes are stored in either winding by the client and
 * normalised to CLOCKWISE here, so that walking any ring (outline CCW, hole CW) keeps the region on the LEFT and its
 * outside on the RIGHT: the riser of a ring edge faces `[dir.z, -dir.x]` for outlines and holes alike.
 */
export interface AreaRegion {
  outline: Vec2[];
  holes: Vec2[][];
}

/** The holes of an area, each clockwise (copies). Either input winding is accepted. */
export function normalizeHoleWinding(holes: readonly (readonly Vec2[])[] | undefined): Vec2[][] {
  if (!holes || holes.length === 0) return [];
  return holes.map((h) => {
    const copy = h.map(([x, z]) => [x, z] as Vec2);
    return isCounterClockwise(copy) ? copy.reverse() : copy;
  });
}

/** A point strictly inside a ring (boundary excluded, 1e-9 tolerance). */
export function strictlyInsideRing(p: Vec2, ring: readonly Vec2[]): boolean {
  return pointInPolygon(p, ring) && distanceToBoundary(p, ring) > 1e-9;
}

/** `p` belongs to the region: inside or on the outline, and not strictly inside a hole (a hole's edge belongs to the area). */
export function pointInRegion(p: Vec2, region: AreaRegion): boolean {
  if (!pointInPolygon(p, region.outline)) return false;
  for (const h of region.holes) if (strictlyInsideRing(p, h)) return false;
  return true;
}

export function regionArea(region: AreaRegion): number {
  let a = polygonArea(region.outline);
  for (const h of region.holes) a -= polygonArea(h);
  return a;
}

export function regionVertexCount(region: AreaRegion): number {
  return region.outline.length + region.holes.reduce((s, h) => s + h.length, 0);
}

export function regionBox(region: AreaRegion): { minX: number; minZ: number; maxX: number; maxZ: number } {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of region.outline) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}

/** Counter-clockwise triangles of the region (earcut with holes). Triangulation only, never stored. */
export function regionTriangles(region: AreaRegion): Vec2[][] {
  const flat: number[] = [];
  const pts: Vec2[] = [];
  const holeStarts: number[] = [];
  for (const p of region.outline) {
    flat.push(p[0], p[1]);
    pts.push(p);
  }
  for (const h of region.holes) {
    holeStarts.push(pts.length);
    for (const p of h) {
      flat.push(p[0], p[1]);
      pts.push(p);
    }
  }
  const idx = earcut(flat, holeStarts.length ? holeStarts : undefined, 2);
  const out: Vec2[][] = [];
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = pts[idx[i]!]!;
    const b = pts[idx[i + 1]!]!;
    const c = pts[idx[i + 2]!]!;
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    out.push(cross >= 0 ? [a, b, c] : [a, c, b]);
  }
  return out;
}

const triCache = new WeakMap<object, Vec2[][]>();
/** `regionTriangles` memoised per key object (an area or a face; its outline is never mutated). */
export function cachedTriangles(key: object, region: () => AreaRegion): Vec2[][] {
  let t = triCache.get(key);
  if (!t) triCache.set(key, (t = regionTriangles(region())));
  return t;
}

/** Sutherland-Hodgman: `subject` clipped by the convex counter-clockwise `clip`. */
export function clipToConvex(subject: readonly Vec2[], clip: readonly Vec2[]): Vec2[] {
  let ring: Vec2[] = subject.map(([x, z]) => [x, z] as Vec2);
  for (let i = 0; i < clip.length && ring.length > 0; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const side = (p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const next: Vec2[] = [];
    for (let j = 0; j < ring.length; j++) {
      const p = ring[j]!;
      const q = ring[(j + 1) % ring.length]!;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) next.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        next.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    ring = next;
  }
  return ring;
}

/** Overlap pieces (convex, positive area) of two triangle lists. */
export function overlapPieces(ta: readonly Vec2[][], tb: readonly Vec2[][]): Vec2[][] {
  const out: Vec2[][] = [];
  for (const x of ta) {
    for (const y of tb) {
      const piece = clipToConvex(x, y);
      if (piece.length >= 3 && polygonArea(piece) > 1e-9) out.push(piece);
    }
  }
  return out;
}

/** How deep (metres) a piece's centroid lies from the two outlines' boundaries. */
function pieceDepth(piece: readonly Vec2[], rings: readonly (readonly Vec2[])[]): number {
  const c: Vec2 = [
    piece.reduce((s, p) => s + p[0], 0) / piece.length,
    piece.reduce((s, p) => s + p[1], 0) / piece.length,
  ];
  let d = Infinity;
  for (const ring of rings) d = Math.min(d, distanceToBoundary(c, ring));
  return d;
}

/** Depth beyond which two regions count as overlapping (shared edges and rounding slivers up to ~1 cm do not). */
export const OVERLAP_TOLERANCE = 0.005;

/**
 * Two regions overlap with positive area: some overlap piece has its centroid more than 5 mm (half the 1 cm tolerance)
 * from every outline and hole boundary involved. A shared edge or point, or a sliver thinner than about 1 cm, is allowed.
 * `ta`/`tb` are the regions' triangle lists.
 */
export function regionsOverlapDeep(a: AreaRegion, ta: readonly Vec2[][], b: AreaRegion, tb: readonly Vec2[][]): boolean {
  const rings = [a.outline, ...a.holes, b.outline, ...b.holes];
  for (const piece of overlapPieces(ta, tb)) if (pieceDepth(piece, rings) > OVERLAP_TOLERANCE) return true;
  return false;
}

/** Rings (outline and holes) of a region as closed edge lists. */
function ringsOf(r: AreaRegion): Vec2[][] {
  return [r.outline, ...r.holes];
}

/**
 * Total length (metres) over which a ring edge of `a` runs along a ring edge of `b`: parallel, within 5 mm sideways,
 * overlapping lengthwise. Used for "areas sharing an edge" (a shared riser) with a 1 cm minimum by the caller.
 */
export function sharedEdgeLength(a: AreaRegion, b: AreaRegion): number {
  let total = 0;
  for (const ra of ringsOf(a)) {
    for (let i = 0; i < ra.length; i++) {
      const p = ra[i]!;
      const q = ra[(i + 1) % ra.length]!;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len < 1e-9) continue;
      const dx = (q[0] - p[0]) / len;
      const dz = (q[1] - p[1]) / len;
      for (const rb of ringsOf(b)) {
        for (let j = 0; j < rb.length; j++) {
          const u = rb[j]!;
          const v = rb[(j + 1) % rb.length]!;
          const side = (w: Vec2) => (w[0] - p[0]) * dz - (w[1] - p[1]) * dx;
          if (Math.abs(side(u)) > 0.005 || Math.abs(side(v)) > 0.005) continue;
          const t0 = (u[0] - p[0]) * dx + (u[1] - p[1]) * dz;
          const t1 = (v[0] - p[0]) * dx + (v[1] - p[1]) * dz;
          const from = Math.max(0, Math.min(t0, t1));
          const to = Math.min(len, Math.max(t0, t1));
          if (to > from) total += to - from;
        }
      }
    }
  }
  return total;
}
