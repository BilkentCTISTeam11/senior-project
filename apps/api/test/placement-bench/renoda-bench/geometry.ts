/*
 * RenodaBench geometry: independent measurements for targeted-command cases. Nothing here calls the scene-engine objective
 * (`evaluateDestination`, `destinationGap`, ...). A floor item is a rectangle `width x depth` centred on its position and turned by
 * rotationY with the scene-engine convention (local +x is (cos r, -sin r), local +z is (sin r, cos r)). Distances are metres.
 */
export type Vec2 = readonly [number, number];
export interface Pose { id: string; x: number; z: number; rotationY: number }
export interface Size { width: number; depth: number }

export const poseOfItem = (item: { id: string; position: { x: number; z: number }; rotationY: number }): Pose =>
  ({ id: item.id, x: item.position.x, z: item.position.z, rotationY: item.rotationY });

/** Corners of the item's footprint rectangle (counter-clockwise in the XZ plane). */
export function rectOf(pose: Pose, size: Size): Vec2[] {
  const c = Math.cos(pose.rotationY), s = Math.sin(pose.rotationY);
  const hw = size.width / 2, hd = size.depth / 2;
  return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as const)
    .map(([lx, lz]) => [pose.x + lx * c + lz * s, pose.z - lx * s + lz * c] as Vec2);
}

function pointToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

function insideConvex(p: Vec2, poly: readonly Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (Math.abs(cross) < 1e-12) continue;
    if (sign === 0) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/** Shortest distance between two convex polygons (0 when they touch or overlap). */
export function convexDistance(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (a.some(p => insideConvex(p, b)) || b.some(p => insideConvex(p, a))) return 0;
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i]!, a2 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j]!, b2 = b[(j + 1) % b.length]!;
      if (segmentsCross(a1, a2, b1, b2)) return 0;
      best = Math.min(best, pointToSegment(a1, b1, b2), pointToSegment(a2, b1, b2), pointToSegment(b1, a1, a2), pointToSegment(b2, a1, a2));
    }
  }
  return best;
}

/** Footprint-to-footprint gap of two items. */
export const footprintGap = (a: Pose, as: Size, b: Pose, bs: Size): number => convexDistance(rectOf(a, as), rectOf(b, bs));

export interface Displacement { total: number; dx: number; dz: number; along: number; lateral: number; axisLength: number }
/**
 * Movement of `from` -> `to` measured against the axis from the subject's START centre to the reference's START centre.
 * `along` is positive towards the reference, `lateral` is the absolute off-axis part.
 */
export function displacementAlong(from: Pose, to: Pose, referenceStart: Pose): Displacement {
  const dx = to.x - from.x, dz = to.z - from.z;
  const gx = referenceStart.x - from.x, gz = referenceStart.z - from.z;
  const axisLength = Math.hypot(gx, gz);
  const along = axisLength === 0 ? 0 : (dx * gx + dz * gz) / axisLength;
  const lateral = axisLength === 0 ? 0 : Math.abs(dx * gz - dz * gx) / axisLength;
  return { total: Math.hypot(dx, dz), dx, dz, along, lateral, axisLength };
}

export interface BetweenProjection { t: number; alongM: number; lateral: number; segmentLength: number }
/** Where `p` falls on the centre line A -> B: t in (0,1) is between the two, `lateral` the off-line distance. */
export function betweenProjection(p: Pose, a: Pose, b: Pose): BetweenProjection {
  const ax = b.x - a.x, az = b.z - a.z;
  const segmentLength = Math.hypot(ax, az);
  const px = p.x - a.x, pz = p.z - a.z;
  const alongM = segmentLength === 0 ? 0 : (px * ax + pz * az) / segmentLength;
  const lateral = segmentLength === 0 ? 0 : Math.abs(px * az - pz * ax) / segmentLength;
  return { t: segmentLength === 0 ? NaN : alongM / segmentLength, alongM, lateral, segmentLength };
}

/** Centre of an axis-aligned rectangular zone polygon. */
export function rectZoneCentre(polygon: readonly Vec2[]): Vec2 {
  const xs = polygon.map(p => p[0]), zs = polygon.map(p => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
}
export const centreDistance = (p: Pose, c: Vec2): number => Math.hypot(p.x - c[0], p.z - c[1]);

/** Room diagonal of a polygon's bounding box. */
export function roomDiagonal(polygon: readonly Vec2[]): number {
  const xs = polygon.map(p => p[0]), zs = polygon.map(p => p[1]);
  return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
}

export const samePoseExactly = (a: { position: unknown; rotationY: number; anchor?: unknown; parentItemId?: unknown }, b: typeof a): boolean =>
  JSON.stringify([a.position, a.rotationY, a.anchor, a.parentItemId]) === JSON.stringify([b.position, b.rotationY, b.anchor, b.parentItemId]);

export const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Unit vector of a view-relative direction for a viewer whose floor-projected look direction is `heading` (forward = (sin h, cos h)).
 * Derived here independently of the engine: the plan is seen from above with north (-z) at the top, so the viewer's right hand is
 * the forward vector turned a quarter turn CLOCKWISE on the page, (x, z) -> (-z, x). Facing north (h = pi) right is east (+x).
 */
export function viewDirection(heading: number, direction: 'left' | 'right' | 'forward' | 'backward'): Vec2 {
  const f: Vec2 = [Math.sin(heading), Math.cos(heading)];
  const right: Vec2 = [-f[1], f[0]];
  return direction === 'forward' ? f : direction === 'backward' ? [-f[0], -f[1]] : direction === 'right' ? right : [-right[0], -right[1]];
}

/** The plan compass of the room summary: north is the top of the plan (-z), east is +x. */
export const worldDirection = (direction: 'north' | 'south' | 'east' | 'west'): Vec2 =>
  direction === 'north' ? [0, -1] : direction === 'south' ? [0, 1] : direction === 'east' ? [1, 0] : [-1, 0];

/** Movement of `from` -> `to` projected on unit vector `u`: `along` is signed, `lateral` the absolute off-axis part. */
export function movementAlong(from: Pose, to: Pose, u: Vec2): { along: number; lateral: number; total: number } {
  const dx = to.x - from.x, dz = to.z - from.z;
  return { along: dx * u[0] + dz * u[1], lateral: Math.abs(dx * u[1] - dz * u[0]), total: Math.hypot(dx, dz) };
}

// -- S2.2 additions (independent room containment and door swing) ----------------------------------------------------------------------------
const onSegment = (p: Vec2, a: Vec2, b: Vec2): boolean => pointToSegment(p, a, b) < 1e-9;

/** Point in a simple (possibly non-convex) polygon; the boundary counts as inside. */
export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (onSegment(p, a, b)) return true;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function properCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < -1e-12 && o(c, d, a) * o(c, d, b) < -1e-12;
}

/** True when a convex rectangle lies inside a simple polygon: corners inside, no proper edge crossing, no polygon vertex strictly inside it. */
export function rectInsidePolygon(corners: readonly Vec2[], poly: readonly Vec2[]): boolean {
  if (!corners.every(c => pointInPolygon(c, poly))) return false;
  for (let i = 0; i < corners.length; i++) {
    for (let j = 0; j < poly.length; j++) {
      if (properCross(corners[i]!, corners[(i + 1) % corners.length]!, poly[j]!, poly[(j + 1) % poly.length]!)) return false;
    }
  }
  const strictlyInside = (p: Vec2) => corners.every((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-9;
  });
  return !poly.some(strictlyInside);
}

export interface SwingOpening { wallIndex: number; offset: number; width: number; swing: string }
/** Floor sector (hinge + arc) swept by an INWARD door leaf; null for windows, outward and non-swinging openings. Wall i runs polygon[i] -> polygon[i+1]. */
export function doorSwingSector(poly: readonly Vec2[], o: SwingOpening, segments = 12): Vec2[] | null {
  if (!o.swing.startsWith('INWARD')) return null;
  const a = poly[o.wallIndex]!, b = poly[(o.wallIndex + 1) % poly.length]!;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dir: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const candidate: Vec2 = [-dir[1], dir[0]];
  const inward: Vec2 = pointInPolygon([mid[0] + candidate[0] * 0.05, mid[1] + candidate[1] * 0.05], poly) ? candidate : [-candidate[0], -candidate[1]];
  const hingeAtEnd = o.swing.endsWith('RIGHT');
  const along = hingeAtEnd ? o.offset + o.width : o.offset;
  const hinge: Vec2 = [a[0] + dir[0] * along, a[1] + dir[1] * along];
  const closed: Vec2 = hingeAtEnd ? [-dir[0], -dir[1]] : dir;
  const pts: Vec2[] = [hinge];
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * (Math.PI / 2);
    pts.push([hinge[0] + (closed[0] * Math.cos(t) + inward[0] * Math.sin(t)) * o.width, hinge[1] + (closed[1] * Math.cos(t) + inward[1] * Math.sin(t)) * o.width]);
  }
  return pts;
}
