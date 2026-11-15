import { createLevelIndex, raisedAreaAt, stepEdges } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import type { PlacementHint } from './editor.store';

/** LV-8h §10: the accent colour (`--color-accent-500`) of the held-edge line, in the plan and in 3D. */
export const PLACEMENT_HINT_COLOR = '#c9643a';
/** 3D: how far above the riser's top edge the line floats (avoids z-fighting with the platform cap). */
export const PLACEMENT_HINT_LIFT = 0.004;
/** How far outside an edge the neighbouring level is probed (the engine's riser probe, 6 mm). */
const PROBE = 0.006;
/** A riser piece counts as lying on the edge when both its ends are within this distance of the edge's line (the engine's collinearity tolerance). */
const ON_LINE = 0.005;
const MIN_PIECE = 1e-6;

export interface PlacementHintSegment {
  /** The whole ring edge, plan endpoints [x, z] (metres). */
  a: Vec2;
  b: Vec2;
  /** The stretches of the edge that are real step edges (wall-covered stretches left out), each `[from, to]`; these are what is drawn. */
  pieces: [Vec2, Vec2][];
  /** The riser's top edge: the higher of the two levels on either side of the edge (before any lift). */
  y: number;
}

/** The hint's edge as primitives (what the render components select, so a held drag does not re-render per move). */
export interface PlacementHintEdgeKey {
  areaId: string;
  ring: number;
  index: number;
}

/**
 * LV-8h §10: the edge a `magnet` hint holds, as plan endpoints, the drawn stretches and the height of the riser's top. The hint's `edge` is the
 * engine's area-ring edge (`areaId`, `ring`, `index`), not an index into `stepEdges` (which has no ids and omits equal-height seams), so the
 * edge is read from the level index; the stretches that are real step edges are then taken from `stepEdges` (it already leaves out the stretches
 * covered by a wall, where the wall holds the item). An equal-height seam has no riser at all and is drawn whole. `room` must be the room as
 * designed (`effectiveRoom`), the one the placement was resolved against. Null for any other hint kind, a hint without an edge, an edge the room
 * no longer has (a stale hint after a room edit) or an edge that lies wholly against a wall.
 */
export function placementHintSegment(
  room: Pick<RoomDocument, 'raisedAreas' | 'floorPolygon' | 'structures'>,
  hint: Pick<PlacementHint, 'kind'> & { edge?: PlacementHintEdgeKey },
  /** Step edges of the room when the caller already has them (one computation per hint change, not per move). */
  steps?: ReturnType<typeof stepEdges>,
): PlacementHintSegment | null {
  if (hint.kind !== 'magnet' || !hint.edge) return null;
  const { areaId, ring, index } = hint.edge;
  const { levels } = createLevelIndex(room);
  const level = levels.find((l) => l.id === areaId);
  const edge = level?.edges.find((e) => e.ring === ring && e.index === index);
  if (!level || !edge) return null;
  // The level beyond the edge (as the index probes it): the riser stands up to the higher of the two.
  const beyond =
    raisedAreaAt(
      levels.map((l) => l.area),
      (edge.a[0] + edge.b[0]) / 2 + edge.normal[0] * PROBE,
      (edge.a[1] + edge.b[1]) / 2 + edge.normal[1] * PROBE,
    )?.elevation ?? 0;
  const y = Math.max(level.elevation, beyond);
  if (!edge.riser) return { a: edge.a, b: edge.b, pieces: [[edge.a, edge.b]], y };
  const pieces: [Vec2, Vec2][] = [];
  const along = (p: Vec2) => (p[0] - edge.a[0]) * edge.dir[0] + (p[1] - edge.a[1]) * edge.dir[1];
  const across = (p: Vec2) => Math.abs((p[0] - edge.a[0]) * edge.normal[0] + (p[1] - edge.a[1]) * edge.normal[1]);
  for (const step of steps ?? stepEdges(room)) {
    if (across(step.a) > ON_LINE || across(step.b) > ON_LINE) continue;
    const t0 = Math.max(0, Math.min(along(step.a), along(step.b)));
    const t1 = Math.min(edge.length, Math.max(along(step.a), along(step.b)));
    if (t1 - t0 <= MIN_PIECE) continue;
    pieces.push([
      [edge.a[0] + edge.dir[0] * t0, edge.a[1] + edge.dir[1] * t0],
      [edge.a[0] + edge.dir[0] * t1, edge.a[1] + edge.dir[1] * t1],
    ]);
  }
  return pieces.length > 0 ? { a: edge.a, b: edge.b, pieces, y } : null;
}
