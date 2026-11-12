import { type CeilingSplit, type Vec2 } from '@keyif/scene-schema';
import { ensureCounterClockwise, pointInPolygon, polygonArea } from './polygon';

/** Two points closer than this (metres) are the same point. */
const POINT_EPS = 1e-7;
/** Offset of the probe point used to tell which side of the cut a piece lies on. */
const PROBE_OFFSET = 1e-4;

export type SplitRegionResult =
  | { ok: true; polygon: Vec2[]; restArea: number; cut: [Vec2, Vec2] }
  | { ok: false; reason: string };

const near = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < POINT_EPS;

function onBoundary(p: Vec2, polygon: readonly Vec2[]): boolean {
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    if (len2 === 0) continue;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
    if (Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]) < 1e-6) return true;
  }
  return false;
}

const strictlyInside = (p: Vec2, polygon: readonly Vec2[]) =>
  pointInPolygon(p, polygon) && !onBoundary(p, polygon);

/**
 * LV-5c: the dropped region of a straight ceiling step. Intersects the infinite line through
 * `split.a`/`split.b` with the floor polygon, keeps the maximal interior segment that contains the
 * midpoint of a-b (it ends where the line crosses a wall or touches a reflex vertex), cuts the room along that segment only, and returns the single piece on the
 * `side` sign (sign of cross(b - a, p - a)). Other pieces that the infinite line would also cut
 * in a non-convex room are untouched. The polygon is counter-clockwise. `restArea` is the area of
 * the other piece (the part that stays at full height).
 */
export function deriveSplitRegion(
  floorPolygon: readonly Vec2[],
  split: CeilingSplit,
): SplitRegionResult {
  const fail = (reason: string): SplitRegionResult => ({ ok: false, reason });
  const room = ensureCounterClockwise(floorPolygon);
  const n = room.length;
  if (n < 3) return fail('The room outline is degenerate.');
  const [ax, az] = split.a;
  const [bx, bz] = split.b;
  const dx = bx - ax;
  const dz = bz - az;
  const dLen = Math.hypot(dx, dz);
  if (!Number.isFinite(dLen) || dLen < 1e-6) return fail('The step line has no length.');
  const mid: Vec2 = [(ax + bx) / 2, (az + bz) / 2];
  if (!strictlyInside(mid, room)) return fail('The step line does not pass through the room.');

  // Parameters t of line(t) = mid + t·d at every crossing with a polygon edge.
  const hits: { t: number; edge: number }[] = [];
  for (let i = 0; i < n; i++) {
    const p = room[i]!;
    const q = room[(i + 1) % n]!;
    const ex = q[0] - p[0];
    const ez = q[1] - p[1];
    const denom = dx * ez - dz * ex;
    if (Math.abs(denom) < 1e-12 * dLen * Math.hypot(ex, ez)) continue; // parallel
    const t = ((p[0] - mid[0]) * ez - (p[1] - mid[1]) * ex) / denom;
    const u = ((p[0] - mid[0]) * dz - (p[1] - mid[1]) * dx) / denom;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    hits.push({ t, edge: i });
  }
  hits.sort((h1, h2) => h1.t - h2.t);
  // Dedupe crossings that coincide (a vertex hit by two edges).
  const ts: { t: number; edge: number }[] = [];
  for (const h of hits) {
    const last = ts[ts.length - 1];
    if (last && Math.abs(h.t - last.t) * dLen < POINT_EPS) continue;
    ts.push(h);
  }
  const at = (t: number): Vec2 => [mid[0] + dx * t, mid[1] + dz * t];
  const interior = (i: number) =>
    strictlyInside(at((ts[i]!.t + ts[i + 1]!.t) / 2), room);
  // The interval around t = 0.
  let k = -1;
  for (let i = 0; i + 1 < ts.length; i++) {
    if (ts[i]!.t < 0 && ts[i + 1]!.t > 0) k = i;
  }
  if (k < 0 || !interior(k)) return fail('The step line does not cross the room interior.');
  // Two interior intervals meeting at a breakpoint means the line only touches the outline there
  // (a reflex vertex whose edges lie on one side of the line); a real crossing flips inside/outside.
  // So the maximal interior run is just this interval, ending at the touching vertex.
  const lo = k;
  const hi = k + 1;
  const P = at(ts[lo]!.t);
  const Q = at(ts[hi]!.t);
  if (Math.hypot(Q[0] - P[0], Q[1] - P[1]) < 1e-6) return fail('The step line cut is empty.');

  // Insert P and Q into the boundary ring (skipping vertices they coincide with).
  const ring: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p = room[i]!;
    const q = room[(i + 1) % n]!;
    ring.push(p);
    const inserts: { pt: Vec2; u: number }[] = [];
    for (const [pt, h] of [[P, ts[lo]!], [Q, ts[hi]!]] as const) {
      if (h.edge !== i) continue;
      if (near(pt, p) || near(pt, q)) continue;
      const len2 = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      inserts.push({ pt, u: ((pt[0] - p[0]) * (q[0] - p[0]) + (pt[1] - p[1]) * (q[1] - p[1])) / len2 });
    }
    inserts.sort((s1, s2) => s1.u - s2.u);
    for (const s of inserts) ring.push(s.pt);
  }
  // A hit recorded on one of two edges meeting at a vertex may land on the vertex of the other edge.
  const iP = ring.findIndex((v) => near(v, P));
  const iQ = ring.findIndex((v) => near(v, Q));
  if (iP < 0 || iQ < 0 || iP === iQ) return fail('The step line cut could not be placed on the outline.');
  const m = ring.length;
  const walk = (from: number, to: number): Vec2[] => {
    const out: Vec2[] = [];
    for (let i = from; ; i = (i + 1) % m) {
      out.push(ring[i]!);
      if (i === to) break;
    }
    return out;
  };
  const pieces = [walk(iP, iQ), walk(iQ, iP)];

  // Probe a hair to the `side` of the cut midpoint.
  const cutMid: Vec2 = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2];
  const probe: Vec2 = [
    cutMid[0] + (-dz / dLen) * PROBE_OFFSET * split.side,
    cutMid[1] + (dx / dLen) * PROBE_OFFSET * split.side,
  ];
  const chosen = pieces.findIndex((piece) => strictlyInside(probe, piece));
  if (chosen < 0) return fail('The lower side of the step line could not be found.');
  const polygon = ensureCounterClockwise(pieces[chosen]!);
  const rest = pieces[1 - chosen]!;
  if (polygon.length < 3 || rest.length < 3) return fail('The step line does not split the room.');
  return {
    ok: true,
    polygon,
    restArea: polygonArea(rest),
    cut: [P, Q],
  };
}
