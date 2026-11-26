/**
 * OC-12 S1 — the two primitives a fitted template is made of, with exact point distances. Coordinates are glTF metres:
 * y up, the product standing on y = 0, centred in x and z, its front facing +z (so its left, as seen from the front,
 * is −x, the same order as the blueprint's faces).
 *
 * - An axis-aligned box: `min`/`max` corners.
 * - A round tube along a polyline: every point within `radius` of the polyline. Its ends are round caps (a capsule per
 *   segment), so a tube reaches `radius` beyond its first and last polyline points.
 */

export interface FitVec3 {
  x: number;
  y: number;
  z: number;
}

export interface FitBox {
  min: FitVec3;
  max: FitVec3;
}

export interface FitTube {
  path: readonly FitVec3[];
  radius: number;
}

export type FitGeometry = { kind: 'box'; box: FitBox } | { kind: 'tube'; tube: FitTube };

export const fitVec3 =(x: number, y: number, z: number): FitVec3 => ({ x, y, z });

const sub = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: FitVec3, b: FitVec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const length = (a: FitVec3): number => Math.sqrt(dot(a, a));

/** Signed distance to a box: negative inside, zero on its surface, positive outside. */
export function boxSignedDistance(box: FitBox, p: FitVec3): number {
  const qx = Math.max(box.min.x - p.x, p.x - box.max.x);
  const qy = Math.max(box.min.y - p.y, p.y - box.max.y);
  const qz = Math.max(box.min.z - p.z, p.z - box.max.z);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  const oz = Math.max(qz, 0);
  const outside = Math.sqrt(ox * ox + oy * oy + oz * oz);
  return outside + Math.min(Math.max(qx, qy, qz), 0);
}

/** The closest point to `p` on the segment a–b. */
function closestOnSegment(a: FitVec3, b: FitVec3, p: FitVec3): FitVec3 {
  const ab = sub(b, a);
  const ab2 = dot(ab, ab);
  const t = ab2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / ab2));
  return { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t };
}

/** The closest point to `p` on the tube's centre polyline. */
function closestOnPath(tube: FitTube, p: FitVec3): FitVec3 {
  const first = tube.path[0];
  if (!first) throw new Error('A tube needs at least one path point');
  let best = first;
  let bestD2 = dot(sub(p, first), sub(p, first));
  for (let i = 0; i + 1 < tube.path.length; i++) {
    const c = closestOnSegment(tube.path[i] as FitVec3, tube.path[i + 1] as FitVec3, p);
    const d = sub(p, c);
    const d2 = dot(d, d);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = c;
    }
  }
  return best;
}

/** Signed distance to a tube: the distance to its centre polyline minus the radius. */
export function tubeSignedDistance(tube: FitTube, p: FitVec3): number {
  return length(sub(p, closestOnPath(tube, p))) - tube.radius;
}

export function signedDistance(geometry: FitGeometry, p: FitVec3): number {
  return geometry.kind === 'box' ? boxSignedDistance(geometry.box, p) : tubeSignedDistance(geometry.tube, p);
}

/** Distance to the part's surface (from inside or outside). */
export function surfaceDistance(geometry: FitGeometry, p: FitVec3): number {
  return Math.abs(signedDistance(geometry, p));
}

/**
 * The outward unit normal of the part's surface at the surface point nearest to `p`. For a box it is the normal of the
 * face that point lies on (from inside, the nearest face; from outside, the direction away from the box, which is a
 * face normal unless the point is off an edge or corner). For a tube it is the direction from the centre line to `p`.
 * A point exactly on a tube's centre line has no defined direction; +y is returned.
 */
export function outwardNormal(geometry: FitGeometry, p: FitVec3): FitVec3 {
  if (geometry.kind === 'tube') {
    const d = sub(p, closestOnPath(geometry.tube, p));
    const l = length(d);
    return l === 0 ? fitVec3(0, 1, 0) : fitVec3(d.x / l, d.y / l, d.z / l);
  }
  const { min, max } = geometry.box;
  const qx = Math.max(min.x - p.x, p.x - max.x);
  const qy = Math.max(min.y - p.y, p.y - max.y);
  const qz = Math.max(min.z - p.z, p.z - max.z);
  const sx = p.x < (min.x + max.x) / 2 ? -1 : 1;
  const sy = p.y < (min.y + max.y) / 2 ? -1 : 1;
  const sz = p.z < (min.z + max.z) / 2 ? -1 : 1;
  if (qx > 0 || qy > 0 || qz > 0) {
    const ox = Math.max(qx, 0) * sx;
    const oy = Math.max(qy, 0) * sy;
    const oz = Math.max(qz, 0) * sz;
    const l = Math.sqrt(ox * ox + oy * oy + oz * oz);
    return fitVec3(ox / l, oy / l, oz / l);
  }
  if (qx >= qy && qx >= qz) return fitVec3(sx, 0, 0);
  if (qy >= qz) return fitVec3(0, sy, 0);
  return fitVec3(0, 0, sz);
}

/** The part's axis-aligned bounds (a tube's include its radius and its round end caps). */
export function geometryBounds(geometry: FitGeometry): FitBox {
  if (geometry.kind === 'box') return { min: { ...geometry.box.min }, max: { ...geometry.box.max } };
  const { path, radius } = geometry.tube;
  const min = fitVec3(Infinity, Infinity, Infinity);
  const max = fitVec3(-Infinity, -Infinity, -Infinity);
  for (const q of path) {
    min.x = Math.min(min.x, q.x - radius);
    min.y = Math.min(min.y, q.y - radius);
    min.z = Math.min(min.z, q.z - radius);
    max.x = Math.max(max.x, q.x + radius);
    max.y = Math.max(max.y, q.y + radius);
    max.z = Math.max(max.z, q.z + radius);
  }
  return { min, max };
}

/** The union of several bounds. */
export function unionBounds(boxes: readonly FitBox[]): FitBox {
  const min = fitVec3(Infinity, Infinity, Infinity);
  const max = fitVec3(-Infinity, -Infinity, -Infinity);
  for (const b of boxes) {
    min.x = Math.min(min.x, b.min.x);
    min.y = Math.min(min.y, b.min.y);
    min.z = Math.min(min.z, b.min.z);
    max.x = Math.max(max.x, b.max.x);
    max.y = Math.max(max.y, b.max.y);
    max.z = Math.max(max.z, b.max.z);
  }
  return { min, max };
}
