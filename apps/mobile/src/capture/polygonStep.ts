import { deriveSplitRegion, ensureCounterClockwise, pointInPolygon, polygonArea, validatePolygon, validateRaisedAreas } from '@keyif/scene-engine';
import type { RaisedArea, Vec2 } from '@keyif/scene-schema';

/**
 * LV-3 Rev 3 (§14): the raised side of a step as ONE free polygon: the room as the server stores it (1 mm), cut by the step edge's line and, at an end that
 * stops on an obstacle, by the line through that end perpendicular to the edge; one simple ring, 1 mm vertices, validated exactly as the server will.
 * Pure TypeScript, memory only.
 */
export const polygonLimits = {
  /** Shortest polygon edge the validator keeps (`MIN_EDGE`), and the vertex cap (`OUTLINE_MAX_VERTICES`). */
  minEdge: 0.02,
  maxVertices: 64,
  minArea: 0.05,
  /** A vertex this close to the room outline is nudged inward when the validator calls it outside (1 mm steps, twice). */
  nudgeReach: 0.0025,
  /** An obstacle face at least this far from the edge's direction is perpendicular and cut along its own line (§14.3). */
  perpendicularDegrees: 87,
  /** A room corner within this distance of a polygon vertex is never dropped by `finalizePolygon` (1 mm). */
  cornerKeep: 0.001,
} as const;

/** The step line and its obstacle ends in the room frame; `side` is the keep side of `a -> b` (sign of cross(b - a, p - a)). */
export interface StepBuild {
  a: Vec2;
  b: Vec2;
  side: 1 | -1;
  /** Edge end points that stop on an obstacle (each is `a` or `b`). */
  ends: Vec2[];
  /** The obstacle faces those ends stop on: a swapped side that holds one is refused. */
  faces?: [Vec2, Vec2][];
}

const mm = (n: number) => Math.round(n * 1000) / 1000;
export const roundRoom = (polygon: readonly Vec2[]): Vec2[] => polygon.map(([x, z]) => [mm(x), mm(z)] as Vec2);
const dist = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Distance from a point to a segment. */
export function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]);
}
export const boundaryDistance = (p: Vec2, ring: readonly Vec2[]) =>
  Math.min(...ring.map((q, i) => segmentDistance(p, q, ring[(i + 1) % ring.length]!)));

/** The raised side (or, flipped, the other side) of the step line; null when the cuts do not leave one simple piece. */
export function buildStepPolygon(roomMm: readonly Vec2[], build: StepBuild, flipped = false): Vec2[] | null {
  const side = (flipped ? -build.side : build.side) as 1 | -1;
  const first = deriveSplitRegion(roomMm, { a: build.a, b: build.b, side });
  if (!first.ok) return null;
  let polygon = first.polygon;
  const len = dist(build.a, build.b);
  if (!(len > 1e-6)) return null;
  const d: Vec2 = [(build.b[0] - build.a[0]) / len, (build.b[1] - build.a[1]) / len];
  const n: Vec2 = [-d[1], d[0]];
  for (const [index, p] of build.ends.entries()) {
    const other = dist(p, build.a) <= dist(p, build.b) ? build.b : build.a;
    let cut: ReturnType<typeof deriveSplitRegion> | null = null;
    // A face perpendicular to the edge (>= 87 degrees) is cut along its OWN line: the end may lie up to 10 cm off the face.
    const face = build.faces?.[index];
    const faceLen = face ? dist(face[0], face[1]) : 0;
    const perpendicular = face && faceLen > 1e-6
      && Math.acos(Math.min(1, Math.abs(((face[1][0] - face[0][0]) * d[0] + (face[1][1] - face[0][1]) * d[1]) / faceLen))) * 180 / Math.PI >= polygonLimits.perpendicularDegrees - 1e-9;
    if (perpendicular && face) {
      const keep: 1 | -1 = cross(face[0], face[1], other) >= 0 ? 1 : -1;
      const tried = deriveSplitRegion(polygon, { a: face[0], b: face[1], side: keep });
      if (tried.ok) cut = tried;
    } else {
      // Collinear stub: the perpendicular through the end; its probe points sit on whichever side of the edge the kept piece lies.
      for (const s of [1, -1]) {
        const a2: Vec2 = [p[0] + n[0] * 0.05 * s, p[1] + n[1] * 0.05 * s];
        const b2: Vec2 = [p[0] + n[0] * 0.15 * s, p[1] + n[1] * 0.15 * s];
        const keep: 1 | -1 = cross(a2, b2, other) >= 0 ? 1 : -1;
        const tried = deriveSplitRegion(polygon, { a: a2, b: b2, side: keep });
        if (tried.ok) { cut = tried; break; }
      }
    }
    if (!cut || !cut.ok) return null;
    polygon = cut.polygon;
  }
  return polygon;
}

/** Collinear points and edges under 2 cm dropped, vertices at 1 mm; null unless one simple ring of at most 64 vertices and 0.05 m2 remains. */
export function finalizePolygon(polygon: readonly Vec2[], roomCorners: readonly Vec2[] = []): Vec2[] | null {
  // A vertex on a room corner (within 1 mm) is never dropped: it is what keeps the outline against the wall; any other may go (the result is revalidated).
  const corner = (p: Vec2) => roomCorners.some((c) => dist(p, c) <= polygonLimits.cornerKeep + 1e-9);
  let ring = polygon.map(([x, z]) => [mm(x), mm(z)] as Vec2);
  for (let pass = 0; pass < 4; pass++) {
    const before = ring.length;
    ring = ring.filter((p, i) => corner(p) || dist(p, ring[(i + ring.length - 1) % ring.length]!) > 1e-9);
    // an edge under 2 cm: its start vertex goes (the neighbour keeps the shape)
    ring = ring.filter((p, i) => ring.length <= 3 || corner(p) || dist(p, ring[(i + 1) % ring.length]!) >= polygonLimits.minEdge - 1e-9);
    ring = ring.filter((p, i) => {
      if (ring.length <= 3 || corner(p)) return true;
      const a = ring[(i + ring.length - 1) % ring.length]!, b = ring[(i + 1) % ring.length]!;
      return Math.abs(cross(a, p, b)) > 1e-7 * Math.max(1, dist(a, b));
    });
    if (ring.length === before) break;
  }
  if (ring.length < 3 || ring.length > polygonLimits.maxVertices) return null;
  if (validatePolygon(ring).length > 0 || polygonArea(ring) < polygonLimits.minArea) return null;
  if (ring.some((p, i) => dist(p, ring[(i + 1) % ring.length]!) < polygonLimits.minEdge - 1e-9)) return null;
  return ensureCounterClockwise(ring);
}

export function polygonBounds(polygon: readonly Vec2[]) {
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  const x = Math.min(...xs), z = Math.min(...zs);
  return { x, z, width: mm(Math.max(...xs) - x), depth: mm(Math.max(...zs) - z) };
}

/** One inward step of `by` metres: along the interior angle bisector at a room vertex, along the inward normal on an edge. */
function nudgeInward(p: Vec2, room: readonly Vec2[], by: number): Vec2 {
  const inside = (q: Vec2) => pointInPolygon(q, room) && boundaryDistance(q, room) > 1e-7;
  const vertex = room.findIndex((q) => dist(p, q) <= polygonLimits.nudgeReach);
  let dir: Vec2 | null = null;
  if (vertex >= 0) {
    const q = room[vertex]!;
    const prev = room[(vertex + room.length - 1) % room.length]!, next = room[(vertex + 1) % room.length]!;
    const u = (r: Vec2): Vec2 => { const l = dist(r, q) || 1; return [(r[0] - q[0]) / l, (r[1] - q[1]) / l]; };
    const a = u(prev), b = u(next);
    const sum: Vec2 = [a[0] + b[0], a[1] + b[1]];
    const l = Math.hypot(sum[0], sum[1]);
    // the bisector of the two edge directions points into the interior of a convex corner and out of a reflex one: try both
    if (l > 1e-9) for (const s of [1, -1]) { const c: Vec2 = [s * sum[0] / l, s * sum[1] / l]; if (inside([q[0] + c[0] * by, q[1] + c[1] * by])) { dir = c; break; } }
  }
  if (!dir) {
    let best = Infinity, edge: [Vec2, Vec2] | null = null;
    room.forEach((q, i) => { const e = room[(i + 1) % room.length]!; const dd = segmentDistance(p, q, e); if (dd < best) { best = dd; edge = [q, e]; } });
    if (edge && best <= polygonLimits.nudgeReach) {
      const [q, e] = edge as [Vec2, Vec2];
      const l = dist(q, e) || 1;
      const nrm: Vec2 = [-(e[1] - q[1]) / l, (e[0] - q[0]) / l];
      for (const s of [1, -1]) { const c: Vec2 = [s * nrm[0], s * nrm[1]]; if (inside([p[0] + c[0] * by, p[1] + c[1] * by])) { dir = c; break; } }
    }
  }
  return dir ? [mm(p[0] + dir[0] * by), mm(p[1] + dir[1] * by)] : p;
}

export type PolygonIssueCode = 'outside' | 'height' | 'headroom' | 'shape';

/**
 * The area exactly as it would be sent, validated by the engine validator against the 1 mm room: when only `RAISED_AREA_OUTSIDE` is raised the near-wall
 * vertices move 1 mm inward (twice at most) and x/z/width/depth are recomputed from the final ring. Null when no valid ring remains.
 */
export function validatedPolygonArea(roomMm: readonly Vec2[], ceilingHeight: number, polygon: readonly Vec2[], elevation: number):
  { area: RaisedArea; polygon: Vec2[]; issue?: PolygonIssueCode } | null {
  let ring = finalizePolygon(polygon, roomMm);
  if (!ring) return null;
  const make = (r: Vec2[]): RaisedArea => ({ id: 'r-0', ...polygonBounds(r), elevation, polygon: r });
  const check = (r: Vec2[]) => validateRaisedAreas({ floorPolygon: roomMm as Vec2[], ceilingHeight, raisedAreas: [make(r)] });
  let issues = check(ring);
  for (let attempt = 1; attempt <= 2 && issues.some((i) => i.code === 'RAISED_AREA_OUTSIDE'); attempt++) {
    const moved = ring.map((p) => boundaryDistance(p, roomMm) <= polygonLimits.nudgeReach || !pointInPolygon(p, roomMm) ? nudgeInward(p, roomMm, 0.001) : p);
    const again = finalizePolygon(moved, roomMm);
    if (!again) return null;
    ring = again;
    issues = check(ring);
  }
  const code = issues[0]?.code;
  const issue: PolygonIssueCode | undefined = !code ? undefined : code === 'RAISED_AREA_OUTSIDE' ? 'outside' : code === 'RAISED_HEADROOM' ? 'headroom'
    : code === 'RAISED_ELEVATION_RANGE' ? 'height' : 'shape';
  return { area: make(ring), polygon: ring, ...(issue ? { issue } : {}) };
}
