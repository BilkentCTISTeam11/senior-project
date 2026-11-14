import { type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { ensureCounterClockwise, pointInPolygon, wallsOf } from './polygon';
import { raisedOutline, raisedHoles } from './raisedAreas';
import { pointInRegion, regionBox, type AreaRegion } from './areaRegion';
import { structureCorners } from './structures';
import { mergeIntervals, ON_LINE_TOLERANCE, wallCoveredIntervals } from './wallCoincidence';

export type FloorSpan =
  | { kind: 'FLAT'; s0: number; s1: number; y: number; sourceId?: string }
  /** Zero-length vertical jump at s; dy > 0 = up when walking from s = 0 towards s = length. */
  | { kind: 'STEP'; s: number; y0: number; y1: number; sourceId?: string }
  /** Ramp; slope = dy/ds. No source yet. */
  | { kind: 'SLOPE'; s0: number; s1: number; y0: number; y1: number; slope: number; sourceId?: string }
  /** Stair run along the line: treads are FLAT/STEP pairs inside; pitch line from first to last nosing. No source yet. */
  | {
      kind: 'STAIR';
      s0: number;
      s1: number;
      y0: number;
      y1: number;
      slope: number;
      treads: Array<{ s0: number; s1: number; y: number }>;
      sourceId?: string;
    }
  /** Floor not defined here (segment outside the room polygon): no skirting. */
  | { kind: 'UNKNOWN'; s0: number; s1: number };

export interface FloorProfile {
  length: number;
  /** Ordered by s, covering [0, length] without gaps; STEP spans sit between the spans they join. */
  spans: FloorSpan[];
}

export type FloorSourcesLike = Pick<RoomDocument, 'floorPolygon' | 'raisedAreas' | 'structures'>;

/** Sampling offset to the `inward` side, so a segment lying on a platform edge reads the platform it borders. */
const SAMPLE_OFFSET = 0.001;
const EPS = 1e-9;
const END_SLIVER = 0.005;

/** One free (not on a wall) piece of a raised area's riser: the edge from `start` along `dir`, `from`..`to` metres. */
export interface RaisedRiserSegment {
  start: Vec2;
  dir: Vec2;
  from: number;
  to: number;
  elevation: number;
  sourceId: string;
  /**
   * LV-8a: the level the riser starts from (the neighbour's elevation). Present ONLY on rooms with two or more raised
   * areas or any hole; absent means 0 (the base floor), exactly as before.
   */
  yLow?: number;
}

/**
 * The raised areas' riser pieces minus the parts lying on room walls. Shared by `extrudeRoom` (meshes) and
 * `stepEdges` (floor profile) so the two cannot drift apart.
 */
export function raisedRiserSegments(
  poly: readonly Vec2[],
  raisedAreas: readonly RaisedArea[],
): RaisedRiserSegment[] {
  if (raisedAreas.length >= 2 || raisedAreas.some((a) => (a.holes?.length ?? 0) > 0)) {
    return manyAreaRiserSegments(poly, raisedAreas);
  }
  const segments: RaisedRiserSegment[] = [];
  const walls = wallsOf(poly);
  for (const raised of raisedAreas) {
    const corners = raisedOutline(raised);
    for (let i = 0; i < corners.length; i++) {
      const start = corners[i]!;
      const end = corners[(i + 1) % corners.length]!;
      const dx = end[0] - start[0];
      const dz = end[1] - start[1];
      const length = Math.hypot(dx, dz);
      const dir: Vec2 = [dx / length, dz / length];
      const piece = (from: number, to: number) =>
        segments.push({ start, dir, from, to, elevation: raised.elevation, sourceId: raised.id });
      // Omit only the portions of this edge that coincide with a room wall.
      const covered = wallCoveredIntervals(walls, start, end);
      let cursor = 0;
      for (const interval of covered) {
        if (interval.from > cursor + 1e-6) piece(cursor, interval.from);
        cursor = Math.max(cursor, interval.to);
      }
      if (length > cursor + 1e-6) piece(cursor, length);
    }
  }
  return segments;
}

/** Breakpoints (metres along the edge, strictly inside) where another region's ring touches or crosses the edge. */
function edgeBreakpoints(start: Vec2, dir: Vec2, length: number, other: AreaRegion): number[] {
  const ts: number[] = [];
  const side = (w: Vec2) => (w[0] - start[0]) * dir[1] - (w[1] - start[1]) * dir[0];
  const along = (w: Vec2) => (w[0] - start[0]) * dir[0] + (w[1] - start[1]) * dir[1];
  for (const ring of [other.outline, ...other.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i]!;
      const v = ring[(i + 1) % ring.length]!;
      if (Math.abs(side(u)) <= 0.005) {
        const t = along(u);
        if (t > 1e-6 && t < length - 1e-6) ts.push(t);
      }
      // A proper crossing of the edge line by the ring edge u-v.
      const su = side(u);
      const sv = side(v);
      if ((su > 0.005 && sv < -0.005) || (su < -0.005 && sv > 0.005)) {
        const k = su / (su - sv);
        const t = along([u[0] + (v[0] - u[0]) * k, u[1] + (v[1] - u[1]) * k]);
        if (t > 1e-6 && t < length - 1e-6) ts.push(t);
      }
    }
  }
  return ts;
}

/**
 * LV-8a: riser pieces for a room with two or more raised areas or any hole. Every ring edge of an area (the outline and,
 * facing inward, each hole, wound so the outside is on the right) is cut where another area's ring meets it, and each piece
 * not lying on a room wall is classified by a probe 6 mm outside (beyond the 5 mm collinearity tolerance): the neighbour is the highest OTHER area covering the probe
 * (else the base floor, 0). A riser exists only where the neighbour is lower, from the neighbour's elevation up to this
 * area's, so a shared edge gets exactly ONE riser (from the higher area) and equal levels get none.
 */
function manyAreaRiserSegments(poly: readonly Vec2[], raisedAreas: readonly RaisedArea[]): RaisedRiserSegment[] {
  const segments: RaisedRiserSegment[] = [];
  const walls = wallsOf(poly);
  const regions: AreaRegion[] = raisedAreas.map((a) => ({ outline: raisedOutline(a), holes: raisedHoles(a) }));
  const boxes = regions.map(regionBox);
  raisedAreas.forEach((raised, ai) => {
    const own = regions[ai]!;
    for (const ring of [own.outline, ...own.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const start = ring[i]!;
        const end = ring[(i + 1) % ring.length]!;
        const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
        if (length < 1e-9) continue;
        const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
        const out: Vec2 = [dir[1], -dir[0]];
        const near: number[] = [];
        const ex0 = Math.min(start[0], end[0]) - 0.02;
        const ex1 = Math.max(start[0], end[0]) + 0.02;
        const ez0 = Math.min(start[1], end[1]) - 0.02;
        const ez1 = Math.max(start[1], end[1]) + 0.02;
        regions.forEach((_, bi) => {
          const b = boxes[bi]!;
          if (bi !== ai && b.minX <= ex1 && b.maxX >= ex0 && b.minZ <= ez1 && b.maxZ >= ez0) near.push(bi);
        });
        // The free pieces of this edge (not on a wall).
        const covered = wallCoveredIntervals(walls, start, end);
        const free: { from: number; to: number }[] = [];
        let cursor = 0;
        for (const interval of covered) {
          if (interval.from > cursor + 1e-6) free.push({ from: cursor, to: interval.from });
          cursor = Math.max(cursor, interval.to);
        }
        if (length > cursor + 1e-6) free.push({ from: cursor, to: length });
        for (const f of free) {
          const cuts = [f.from, f.to];
          for (const bi of near) for (const t of edgeBreakpoints(start, dir, length, regions[bi]!)) if (t > f.from && t < f.to) cuts.push(t);
          cuts.sort((x, y) => x - y);
          const ts = cuts.filter((t, k) => k === 0 || t - cuts[k - 1]! > 1e-6);
          if (ts[ts.length - 1]! < f.to - 1e-9) ts.push(f.to);
          for (let k = 0; k + 1 < ts.length; k++) {
            const t0 = ts[k]!;
            const t1 = ts[k + 1]!;
            const mid = (t0 + t1) / 2;
            const probe: Vec2 = [start[0] + dir[0] * mid + out[0] * 0.006, start[1] + dir[1] * mid + out[1] * 0.006];
            let level = 0;
            for (const bi of near) {
              const b = raisedAreas[bi]!;
              if (b.elevation > level && pointInRegion(probe, regions[bi]!)) level = b.elevation;
            }
            if (level >= raised.elevation - 1e-9) continue;
            const last = segments[segments.length - 1];
            if (last && last.sourceId === raised.id && last.start === start && last.yLow === level && Math.abs(last.to - t0) < 1e-9) {
              last.to = t1; // merge neighbouring pieces with the same neighbour level
            } else {
              segments.push({ start, dir, from: t0, to: t1, elevation: raised.elevation, sourceId: raised.id, yLow: level });
            }
          }
        }
      }
    }
  });
  return segments;
}

/** One wall-covered (merged) piece of a raised area's outline, `from`..`to` metres along the edge from `start`. */
export interface RaisedWallCapSegment {
  start: Vec2;
  dir: Vec2;
  from: number;
  to: number;
  elevation: number;
  sourceId: string;
}

/**
 * LV-8c: the complement of `raisedRiserSegments` on each outline edge: the wall-covered intervals (merged, from the same
 * `wallCoveredIntervals` list) where a platform meets a wall and no riser is drawn. `extrudeRoom` closes them with
 * `raisedWallCaps`; `stepEdges` and the floor profile keep the omitted-interval semantics and never read this.
 */
export function raisedWallCapSegments(
  poly: readonly Vec2[],
  raisedAreas: readonly RaisedArea[],
): RaisedWallCapSegment[] {
  const segments: RaisedWallCapSegment[] = [];
  const walls = wallsOf(poly);
  for (const raised of raisedAreas) {
    const corners = raisedOutline(raised);
    for (let i = 0; i < corners.length; i++) {
      const start = corners[i]!;
      const end = corners[(i + 1) % corners.length]!;
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      if (length < 1e-9) continue;
      const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
      for (const interval of mergeIntervals(wallCoveredIntervals(walls, start, end))) {
        segments.push({ start, dir, from: interval.from, to: interval.to, elevation: raised.elevation, sourceId: raised.id });
      }
    }
  }
  return segments;
}

/** Free riser edges of raised areas (not on a wall): the same pieces `extrudeRoom` draws as `raisedRisers`. */
export function stepEdges(
  room: FloorSourcesLike,
): Array<{ a: Vec2; b: Vec2; yLow: number; yHigh: number; sourceId: string }> {
  return raisedRiserSegments(ensureCounterClockwise(room.floorPolygon), room.raisedAreas ?? []).map((r) => ({
    a: [r.start[0] + r.dir[0] * r.from, r.start[1] + r.dir[1] * r.from],
    b: [r.start[0] + r.dir[0] * r.to, r.start[1] + r.dir[1] * r.to],
    yLow: r.yLow ?? 0,
    yHigh: r.elevation,
    sourceId: r.sourceId,
  }));
}

/** Floor-raising outlines. One helper so LV-4 polygon areas slot in here (rectangles and LV-4m split regions). */
function floorOutlines(
  room: FloorSourcesLike,
): Array<{ outline: Vec2[]; y: number; sourceId: string; holes: Vec2[][] }> {
  return (room.raisedAreas ?? []).map((a) => ({
    outline: raisedOutline(a),
    y: a.elevation,
    sourceId: a.id,
    holes: raisedHoles(a),
  }));
}

/** Parameters t (metres along a→b) where the line a→b crosses an edge of `outline` (exact ends excluded). */
function crossings(a: Vec2, dir: Vec2, length: number, outline: readonly Vec2[]): number[] {
  const ts: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]!;
    const q = outline[(i + 1) % outline.length]!;
    const edgeLength = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (edgeLength < EPS) continue;
    const ex = (q[0] - p[0]) / edgeLength;
    const ez = (q[1] - p[1]) / edgeLength;
    const denom = dir[0] * ez - dir[1] * ex;
    if (Math.abs(denom) < EPS) continue; // parallel: handled by the midpoint tests
    const wx = p[0] - a[0];
    const wz = p[1] - a[1];
    const t = (wx * ez - wz * ex) / denom;
    const u = (wx * dir[1] - wz * dir[0]) / denom / edgeLength;
    // A region snapped to 1e-6 ends a hair short of or past the line: allow ON_LINE_TOLERANCE along the edge.
    const slack = Math.max(EPS, ON_LINE_TOLERANCE / edgeLength);
    if (u >= -slack && u <= 1 + slack && t > EPS && t < length - EPS) ts.push(t);
  }
  return ts;
}

/**
 * Core: floor height along the plan segment a→b, sampled just on the `inward` side (1 mm).
 * Breakpoints come from the exact a→b line; the offset only classifies each piece's midpoint. An UNKNOWN
 * piece under 5 mm at either end is an acute-corner artefact and joins its neighbour. Degenerate input
 * (a = b) returns `{ length: 0, spans: [] }`; a zero `inward` throws RangeError.
 */
export function floorProfileAlong(room: FloorSourcesLike, a: Vec2, b: Vec2, inward: Vec2): FloorProfile {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < EPS) return { length: 0, spans: [] };
  const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const inLen = Math.hypot(inward[0], inward[1]);
  if (inLen < EPS) throw new RangeError('inward must be a non-zero vector');
  const origin: Vec2 = [
    a[0] + (inward[0] / inLen) * SAMPLE_OFFSET,
    a[1] + (inward[1] / inLen) * SAMPLE_OFFSET,
  ];
  const sources = floorOutlines(room);
  const ts = [0, length];
  for (const outline of [room.floorPolygon, ...sources.flatMap((s) => [s.outline, ...s.holes])]) {
    ts.push(...crossings(a, dir, length, outline));
  }
  ts.sort((x, y) => x - y);
  // Crossings within ON_LINE_TOLERANCE of each other (one vertex hit by two snapped edges) are one breakpoint.
  for (let i = ts.length - 2; i > 0; i--) {
    if (ts[i]! - ts[i - 1]! < ON_LINE_TOLERANCE || ts[i + 1]! - ts[i]! < ON_LINE_TOLERANCE) ts.splice(i, 1);
  }

  type Piece = { s0: number; s1: number; unknown: boolean; y: number; sourceId?: string };
  const pieces: Piece[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const s0 = ts[i]!;
    const s1 = ts[i + 1]!;
    if (s1 - s0 < EPS) continue;
    const mid = (s0 + s1) / 2;
    const p: Vec2 = [origin[0] + dir[0] * mid, origin[1] + dir[1] * mid];
    if (!pointInPolygon(p, room.floorPolygon)) {
      pieces.push({ s0, s1, unknown: true, y: 0 });
      continue;
    }
    // Overlapping sources take the highest y, as floorElevationAt does for a single area.
    let best: { y: number; sourceId: string } | undefined;
    for (const src of sources) {
      if (pointInRegion(p, src) && (!best || src.y > best.y)) best = src;
    }
    pieces.push({ s0, s1, unknown: false, y: best?.y ?? 0, sourceId: best?.sourceId });
  }

  // Acute corners push the offset line out of the polygon for a few mm at a segment end.
  if (pieces.length > 1) {
    const first = pieces[0]!;
    if (first.unknown && first.s1 - first.s0 < END_SLIVER) {
      pieces[1]!.s0 = first.s0;
      pieces.shift();
    }
  }
  if (pieces.length > 1) {
    const last = pieces[pieces.length - 1]!;
    if (last.unknown && last.s1 - last.s0 < END_SLIVER) {
      pieces[pieces.length - 2]!.s1 = last.s1;
      pieces.pop();
    }
  }

  // Merge neighbours with the same state, then put a STEP between differing FLAT spans.
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.unknown === piece.unknown && Math.abs(last.y - piece.y) < EPS) last.s1 = piece.s1;
    else merged.push({ ...piece });
  }
  const spans: FloorSpan[] = [];
  merged.forEach((piece, i) => {
    const prev = merged[i - 1];
    if (!piece.unknown && prev && !prev.unknown) {
      spans.push({
        kind: 'STEP',
        s: piece.s0,
        y0: prev.y,
        y1: piece.y,
        ...((piece.y > prev.y ? piece.sourceId : prev.sourceId) !== undefined && {
          sourceId: piece.y > prev.y ? piece.sourceId : prev.sourceId,
        }),
      });
    }
    spans.push(
      piece.unknown
        ? { kind: 'UNKNOWN', s0: piece.s0, s1: piece.s1 }
        : { kind: 'FLAT', s0: piece.s0, s1: piece.s1, y: piece.y, ...(piece.sourceId && { sourceId: piece.sourceId }) },
    );
  });
  return { length, spans };
}

/** Room wall i, inner face. */
export function wallFloorProfile(room: FloorSourcesLike, wallIndex: number): FloorProfile {
  const wall = wallsOf(ensureCounterClockwise(room.floorPolygon))[wallIndex];
  if (!wall) throw new RangeError(`No wall ${wallIndex}`);
  return floorProfileAlong(room, wall.start, wall.end, wall.inwardNormal);
}

/** One face of a structure outline (column / interior wall), outer side, same face order as structureBaseboards. */
export function structureFaceFloorProfile(
  room: FloorSourcesLike,
  structureId: string,
  faceIndex: number,
): FloorProfile {
  const structure = (room.structures ?? []).find((s) => s.id === structureId);
  if (!structure) throw new RangeError(`No structure ${structureId}`);
  const inner = structureCorners(structure);
  if (faceIndex < 0 || faceIndex >= inner.length) throw new RangeError(`No face ${faceIndex}`);
  const a = inner[faceIndex]!;
  const b = inner[(faceIndex + 1) % inner.length]!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < EPS) return { length: 0, spans: [] };
  return floorProfileAlong(room, a, b, [(b[1] - a[1]) / length, -(b[0] - a[0]) / length]);
}
