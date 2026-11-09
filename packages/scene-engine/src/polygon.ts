import { type Vec2 } from '@keyif/scene-schema';

export type PolygonIssue =
  | { code: 'TOO_FEW_VERTICES'; message: string }
  | { code: 'DEGENERATE_EDGE'; message: string; edgeIndex: number }
  | { code: 'SELF_INTERSECTING'; message: string; edgeA: number; edgeB: number }
  | { code: 'ZERO_AREA'; message: string };

const EPS = 1e-6;

/** Signed area via the shoelace formula; positive = counter-clockwise on the XZ plane viewed from +Y. */
export function signedArea(polygon: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x1, z1] = polygon[i]!;
    const [x2, z2] = polygon[(i + 1) % polygon.length]!;
    sum += x1 * z2 - x2 * z1;
  }
  return sum / 2;
}

export function polygonArea(polygon: readonly Vec2[]): number {
  return Math.abs(signedArea(polygon));
}

export function isCounterClockwise(polygon: readonly Vec2[]): boolean {
  return signedArea(polygon) > 0;
}

/** Returns a CCW copy; the contract requires CCW so callers can rely on outward normals. */
export function ensureCounterClockwise(polygon: readonly Vec2[]): Vec2[] {
  const copy = polygon.map(([x, z]) => [x, z] as Vec2);
  return isCounterClockwise(copy) ? copy : copy.reverse();
}

function orient(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: Vec2, b: Vec2, p: Vec2): boolean {
  return (
    Math.min(a[0], b[0]) - EPS <= p[0] &&
    p[0] <= Math.max(a[0], b[0]) + EPS &&
    Math.min(a[1], b[1]) - EPS <= p[1] &&
    p[1] <= Math.max(a[1], b[1]) + EPS
  );
}

/** Proper or touching intersection of segments (a1,a2) and (b1,b2). */
export function segmentsIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const d1 = orient(b1, b2, a1);
  const d2 = orient(b1, b2, a2);
  const d3 = orient(a1, a2, b1);
  const d4 = orient(a1, a2, b2);
  if (
    ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
    ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
  ) {
    return true;
  }
  if (Math.abs(d1) <= EPS && onSegment(b1, b2, a1)) return true;
  if (Math.abs(d2) <= EPS && onSegment(b1, b2, a2)) return true;
  if (Math.abs(d3) <= EPS && onSegment(a1, a2, b1)) return true;
  if (Math.abs(d4) <= EPS && onSegment(a1, a2, b2)) return true;
  return false;
}

/**
 * FR-ROOM-02: a floor polygon must be closed, simple (no self-intersections) and
 * have positive area. Adjacent edges are allowed to touch at their shared vertex.
 */
export function validatePolygon(polygon: readonly Vec2[]): PolygonIssue[] {
  const issues: PolygonIssue[] = [];
  const n = polygon.length;
  if (n < 3) {
    issues.push({ code: 'TOO_FEW_VERTICES', message: 'A room needs at least three corners.' });
    return issues;
  }
  for (let i = 0; i < n; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % n]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3) {
      issues.push({
        code: 'DEGENERATE_EDGE',
        message: 'Two corners are on top of each other.',
        edgeIndex: i,
      });
    }
  }
  if (issues.length > 0) return issues;

  // A zero-width spike (A→B→A'): two consecutive edges fold back on each other.
  for (let i = 0; i < n; i++) {
    const a = polygon[(i + n - 1) % n]!;
    const b = polygon[i]!;
    const c = polygon[(i + 1) % n]!;
    const e1x = b[0] - a[0];
    const e1z = b[1] - a[1];
    const e2x = c[0] - b[0];
    const e2z = c[1] - b[1];
    const cross = e1x * e2z - e1z * e2x;
    const dot = e1x * e2x + e1z * e2z;
    if (dot < 0 && Math.abs(cross) <= 1e-9 * Math.hypot(e1x, e1z) * Math.hypot(e2x, e2z)) {
      issues.push({
        code: 'SELF_INTERSECTING',
        message: 'Two walls fold back on each other.',
        edgeA: (i + n - 1) % n,
        edgeB: i,
      });
    }
  }
  if (issues.length > 0) return issues;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Skip adjacent edges (they share a vertex by construction).
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (
        segmentsIntersect(polygon[i]!, polygon[(i + 1) % n]!, polygon[j]!, polygon[(j + 1) % n]!)
      ) {
        issues.push({
          code: 'SELF_INTERSECTING',
          message: 'Walls cross each other.',
          edgeA: i,
          edgeB: j,
        });
      }
    }
  }
  if (issues.length === 0 && polygonArea(polygon) < 0.01) {
    issues.push({ code: 'ZERO_AREA', message: 'The room has no floor area.' });
  }
  return issues;
}

/** Ray-casting point-in-polygon; points on the boundary count as inside. */
export function pointInPolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  const [px, pz] = point;
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, zi] = polygon[i]!;
    const [xj, zj] = polygon[j]!;
    // boundary check
    if (
      Math.abs(orient(polygon[j]!, polygon[i]!, point)) <= EPS &&
      onSegment(polygon[j]!, polygon[i]!, point)
    ) {
      return true;
    }
    const intersects = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export interface WallSegment {
  index: number;
  start: Vec2;
  end: Vec2;
  length: number;
  /** Unit direction along the wall (start → end). */
  dir: Vec2;
  /** Unit normal pointing INTO the room (valid for CCW polygons). */
  inwardNormal: Vec2;
}

export function wallsOf(polygon: readonly Vec2[]): WallSegment[] {
  const n = polygon.length;
  const walls: WallSegment[] = [];
  for (let i = 0; i < n; i++) {
    const start = polygon[i]!;
    const end = polygon[(i + 1) % n]!;
    const dx = end[0] - start[0];
    const dz = end[1] - start[1];
    const length = Math.hypot(dx, dz);
    const dir: Vec2 = [dx / length, dz / length];
    // The contract fixes orientation as "positive signed area in (x, z)". For that
    // winding the interior lies to the LEFT of each edge, i.e. rotate the
    // direction (dx, dz) by +90°: (−dz, dx).
    const inwardNormal: Vec2 = [-dir[1], dir[0]];
    walls.push({ index: i, start, end, length, dir, inwardNormal });
  }
  return walls;
}

export interface MinAreaRect {
  centre: Vec2;
  /** Direction of the long axis in plan (atan2(dz, dx)), in (-π/2, π/2]. */
  angle: number;
  /** Extent along the long axis (>= width). */
  length: number;
  width: number;
}

function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Long-axis angle in (-π/2, π/2]; a square (|e1 - e2| < 1e-9) takes whichever of its two axes is closest to 0. */
function longAxisAngle(ux: number, uz: number, e1: number, e2: number): number {
  const norm = (a: number) => {
    let r = a;
    if (r > Math.PI / 2 + 1e-12) r -= Math.PI;
    else if (r <= -Math.PI / 2 + 1e-12) r += Math.PI;
    return Math.abs(r) < 1e-12 ? 0 : r;
  };
  const au = norm(Math.atan2(uz, ux));
  const av = norm(Math.atan2(ux, -uz));
  if (Math.abs(e1 - e2) < 1e-9) return Math.abs(au) <= Math.abs(av) ? au : av;
  return e1 > e2 ? au : av;
}

/**
 * Minimum-area bounding rectangle (rotating-edge method over the convex hull; one side lies on a hull edge). Works for
 * concave polygons too (the hull bounds them). Degenerate input (fewer than 3 distinct points) gives a zero-size rect.
 */
export function minAreaRect(polygon: readonly Vec2[]): MinAreaRect {
  const hull = convexHull(polygon);
  if (hull.length < 3) {
    const p = hull[0] ?? [0, 0];
    return { centre: [p[0], p[1]], angle: 0, length: 0, width: 0 };
  }
  let best: { dev: number; area: number; ux: number; uz: number; e1: number; e2: number; centre: Vec2 } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-12) continue;
    const ux = (b[0] - a[0]) / len;
    const uz = (b[1] - a[1]) / len;
    const vx = -uz;
    const vz = ux;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const pu = p[0] * ux + p[1] * uz;
      const pv = p[0] * vx + p[1] * vz;
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }
    const e1 = maxU - minU;
    const e2 = maxV - minV;
    const area = e1 * e2;
    // Tie (e.g. a square, or the same rectangle from another edge): prefer the axis closest to angle 0.
    const dev = Math.abs(longAxisAngle(ux, uz, e1, e2));
    const tie = best !== null && Math.abs(area - best.area) <= 1e-12 && dev < best.dev - 1e-9;
    if (best === null || area < best.area - 1e-12 || tie) {
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = { dev, area, ux, uz, e1, e2, centre: [cu * ux + cv * vx, cu * uz + cv * vz] };
    }
  }
  if (best === null) return { centre: [hull[0]![0], hull[0]![1]], angle: 0, length: 0, width: 0 };
  const angle = longAxisAngle(best.ux, best.uz, best.e1, best.e2);
  return { centre: best.centre, angle, length: Math.max(best.e1, best.e2), width: Math.min(best.e1, best.e2) };
}
