import type { Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import type { SpaceVoid } from './homeVoids';
import { ensureCounterClockwise, pointInPolygon } from './polygon';
import { guardEdgeRails } from './stairRailings';

/**
 * P3-6q S3: the guard rail of a gallery void. It stands on the edge of the hole in the floor of an upper room, on the cut edges that lie INSIDE
 * that room (where its remaining floor meets the hole): the edges of a cut ring (`SpaceVoid.cuts[i].rings`) that are not on the room's own
 * polygon, which are walls or unknown. An open gallery edge that is on a room boundary cannot be told from a wall today and gets no guard.
 * Built with the same rail builder as the stairwell guard (`guardEdgeRails`): BAR style, set back from the hole edge onto the floor.
 */

/**
 * Metres, the top of the handrail over the floor. 1.10 is the stair edge default and the minimum `stairCompliance` checks (PAİY Md. 38). The
 * owner still has to confirm the figure for a gallery (the spec's 1.00 m rested on a wrong premise), so it is one constant here.
 */
export const VOID_GUARD_HEIGHT = 1.1;
/** A cut-ring piece within this of the room's polygon edge is that edge (a wall), not an edge inside the room. */
export const VOID_GUARD_EDGE_TOLERANCE = 0.02;
/** A run shorter than this (metres) is dropped. */
export const VOID_GUARD_MIN_RUN = 0.3;
/** The rail stands this far back from the hole edge, onto the remaining floor. */
export const VOID_GUARD_SETBACK = 0.05;

/** An upper room as the guard needs it: its home-frame floor polygon and the absolute y of its floor. */
export interface VoidGuardRoom {
  id: string;
  levelId: string;
  /** Home frame, [x, z] metres, any winding. */
  polygon: readonly Vec2[];
  floorY: number;
}

export interface VoidGuard {
  voidId: string;
  /** The upper room the guard stands in. */
  spaceId: string;
  levelId: string;
  /** Home-frame polylines on the hole edge (before the set-back), in the direction of the counter-clockwise cut ring; a closed loop repeats its first point. */
  runs: Vec2[][];
  /** All the runs' rails and posts, in the home frame (y absolute), as one mesh. */
  mesh: MeshData;
}

const EPS = 1e-9;
const roundMm = (v: number): number => Math.round(v * 1000) / 1000 + 0;

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

/** Parameters (0..1) on a-b where one of `polygons` (the room, the other cuts) touches or crosses it, so a piece never straddles a boundary. */
function splitParams(a: Vec2, b: Vec2, polygons: readonly (readonly Vec2[])[]): number[] {
  const ts = [0, 1];
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  for (const polygon of polygons) {
    for (let i = 0; i < polygon.length; i++) {
      const c = polygon[i]!;
      const d = polygon[(i + 1) % polygon.length]!;
      // A polygon vertex on (within the tolerance of) the edge.
      const t = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dz) / l2;
      if (t > EPS && t < 1 - EPS && distToSegment(c, a, b) <= VOID_GUARD_EDGE_TOLERANCE) ts.push(t);
      // A crossing of the polygon edge c-d.
      const ex = d[0] - c[0];
      const ez = d[1] - c[1];
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-12) continue;
      const tt = ((c[0] - a[0]) * ez - (c[1] - a[1]) * ex) / den;
      const u = ((c[0] - a[0]) * dz - (c[1] - a[1]) * dx) / den;
      if (tt > EPS && tt < 1 - EPS && u >= -EPS && u <= 1 + EPS) ts.push(tt);
    }
  }
  return ts.sort((x, y) => x - y).filter((t, i, all) => i === 0 || t - all[i - 1]! > EPS);
}

interface Piece {
  a: Vec2;
  b: Vec2;
  ok: boolean;
  /** The piece ends at a ring vertex (a corner), not part-way along a ring edge. */
  corner: boolean;
}

const lengthOf = (pts: readonly Vec2[]): number => pts.reduce((s, p, i) => (i === 0 ? 0 : s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1])), 0);

/** How far from a piece, toward the floor, the probe point that tells a floor edge from a seam between two holes lies. */
const FLOOR_PROBE = 0.01;

/**
 * The runs of one cut ring: stretches of its edges that are interior to the room, joined round the ring's corners. `holes` are all the cut
 * rings of this room (counter-clockwise, this one included): a piece with another hole just on its floor side is a seam between two holes
 * (the pieces of a cut with a hole in it, or two voids side by side), open on both sides, and is not guarded.
 */
function runsOfRing(ring: readonly Vec2[], polygon: readonly Vec2[], holes: readonly (readonly Vec2[])[]): { pts: Vec2[]; closed: boolean }[] {
  const n = ring.length;
  if (n < 3) return [];
  const pieces: Piece[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < EPS) continue;
    const ts = splitParams(a, b, [polygon, ...holes.filter((h) => h !== ring)]);
    const at = (t: number): Vec2 => (t === 0 ? a : t === 1 ? b : [roundMm(a[0] + t * (b[0] - a[0])), roundMm(a[1] + t * (b[1] - a[1]))]);
    for (let k = 0; k + 1 < ts.length; k++) {
      const p0 = at(ts[k]!);
      const p1 = at(ts[k + 1]!);
      const mid: Vec2 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      // The floor side of a counter-clockwise ring is the right of its direction.
      const probe: Vec2 = [mid[0] + ((p1[1] - p0[1]) / len) * FLOOR_PROBE, mid[1] - ((p1[0] - p0[0]) / len) * FLOOR_PROBE];
      const ok =
        polygon.every((c, j) => distToSegment(mid, c, polygon[(j + 1) % polygon.length]!) > VOID_GUARD_EDGE_TOLERANCE) &&
        !holes.some((h) => pointInPolygon(probe, h));
      pieces.push({ a: p0, b: p1, ok, corner: k + 2 === ts.length });
    }
  }
  const m = pieces.length;
  if (m === 0) return [];
  if (pieces.every((p) => p.ok)) {
    const loop = pieces.filter((p) => p.corner).map((p): Vec2 => [p.b[0], p.b[1]]);
    return loop.length >= 3 ? [{ pts: [...loop, [loop[0]![0], loop[0]![1]]], closed: true }] : [];
  }
  const start = pieces.findIndex((p, i) => !p.ok && pieces[(i + 1) % m]!.ok);
  if (start < 0) return [];
  const out: { pts: Vec2[]; closed: boolean }[] = [];
  let cur: Piece[] = [];
  const flush = (): void => {
    if (cur.length === 0) return;
    const pts: Vec2[] = [[cur[0]!.a[0], cur[0]!.a[1]]];
    cur.forEach((p, i) => {
      if (p.corner || i === cur.length - 1) pts.push([p.b[0], p.b[1]]);
    });
    out.push({ pts, closed: false });
    cur = [];
  };
  for (let k = 1; k <= m; k++) {
    const p = pieces[(start + k) % m]!;
    if (p.ok) cur.push(p);
    else flush();
  }
  flush();
  return out;
}

/**
 * The gallery guards of `voids`, one per (void, upper room) that has a run: for each cut of a void whose room is in `rooms` (same id and
 * level), the runs along the edges of its rings that are farther than `VOID_GUARD_EDGE_TOLERANCE` from every edge of the room's polygon, at
 * least `VOID_GUARD_MIN_RUN` long, with their rail mesh at the room's floor y. Ordered as `voids`, then their cuts, then the rings; the
 * result does not depend on the order of `rooms`. Pure.
 */
export function voidGuards(voids: readonly SpaceVoid[], rooms: readonly VoidGuardRoom[], options: { height?: number } = {}): VoidGuard[] {
  const height = options.height ?? VOID_GUARD_HEIGHT;
  const byId = new Map(rooms.map((r) => [r.id, r]));
  // Every cut ring of a room, from every void, counter-clockwise (one array per ring, so a ring is told from the others by identity).
  const holes = new Map<string, Vec2[][]>();
  const ccw = new Map<readonly Vec2[], Vec2[]>();
  for (const v of voids) {
    for (const cut of v.cuts) {
      const room = byId.get(cut.spaceId);
      if (!room || room.levelId !== v.levelId) continue;
      const list = holes.get(room.id) ?? [];
      for (const ring of cut.rings) {
        if (ring.length < 3) continue;
        const own = ensureCounterClockwise(ring.map((p): Vec2 => [p[0], p[1]]));
        ccw.set(ring, own);
        list.push(own);
      }
      holes.set(room.id, list);
    }
  }
  const out: VoidGuard[] = [];
  for (const v of voids) {
    for (const cut of v.cuts) {
      const room = byId.get(cut.spaceId);
      if (!room || room.levelId !== v.levelId || room.polygon.length < 3) continue;
      const runs: { pts: Vec2[]; closed: boolean }[] = [];
      for (const ring of cut.rings) {
        const own = ccw.get(ring);
        if (!own) continue;
        for (const run of runsOfRing(own, room.polygon, holes.get(room.id) ?? [])) {
          if (lengthOf(run.pts) >= VOID_GUARD_MIN_RUN - EPS) runs.push(run);
        }
      }
      if (runs.length === 0) continue;
      const { mesh } = guardEdgeRails(
        runs.map((r) => ({ pts: r.closed ? r.pts.slice(0, -1) : r.pts, closed: r.closed })),
        room.floorY,
        height,
        { setback: VOID_GUARD_SETBACK, style: 'BAR' },
      );
      if (!mesh || !mesh.positions.every(Number.isFinite)) continue;
      out.push({ voidId: v.id, spaceId: room.id, levelId: v.levelId, runs: runs.map((r) => r.pts), mesh });
    }
  }
  return out;
}
