import { DESIGN_ID_PREFIX, isDesignZoneOfKind, type ElectricalPoint, type ElectricalWallRef, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../effectiveRoom';
import { polygonsOverlapArea } from '../geometry';
import { wallsOf, type WallSegment } from '../polygon';
import { interiorWallFaces } from '../structureOpenings';
import { structureBottom, structureCorners } from '../structures';

/**
 * PRO-V2-12 §4 and §7: where an electrical point stands. A point is on one face of a room wall or an interior wall, `along` metres from the start
 * of the segment that `resolveWall` gives for it, on both sides of an interior wall. Everything here reads the room as designed
 * (`effectiveRoom`), and nothing here decides whether a design can be saved.
 */
type ElectricalScene = Pick<SceneDocument, 'designZones'>;

/** A hole in the wall, in the measure of `along` and of the height. */
interface Hole { id: string; from: number; to: number; bottom: number; top: number }
export interface ElectricalFace {
  on: ElectricalWallRef;
  segment: WallSegment;
  /** Where the wall is: from `bottom` (above 0 for a hanging wall) to `top`. */
  bottom: number;
  top: number;
  openings: readonly Hole[];
}

const holeOf = (o: { id: string; offset: number; width: number; sillHeight: number; height: number }): Hole =>
  ({ id: o.id, from: o.offset, to: o.offset + o.width, bottom: o.sillHeight, top: o.sillHeight + o.height });

/** A lining from floor to ceiling is a structure `dz:<zone>` of the kind WALL in the effective room, but a point on it names the room wall behind it. */
function liningIds(scene: ElectricalScene): ReadonlySet<string> {
  return new Set((scene.designZones ?? []).filter((zone) => isDesignZoneOfKind(zone, 'WALL_ZONE')).map((zone) => `${DESIGN_ID_PREFIX}${zone.id}`));
}

/** Every face a point can stand on: the room walls in their order, then side A and side B of each interior wall. */
export function electricalFaces(roomIn: RoomDocument, scene: ElectricalScene): ElectricalFace[] {
  const room = effectiveRoom(roomIn, scene);
  const top = room.ceilingHeight;
  const faces: ElectricalFace[] = [];
  if (room.walls?.length === room.floorPolygon.length)
    for (const segment of wallsOf(room.floorPolygon))
      faces.push({ on: { wallId: room.walls[segment.index]!.id }, segment, bottom: 0, top, openings: room.openings.filter((o) => o.wallIndex === segment.index).map(holeOf) });
  const linings = liningIds(scene);
  for (const [key, wall] of (room.structures ?? []).filter((s) => s.kind === 'WALL').entries()) {
    if (linings.has(wall.id)) continue;
    const openings = (room.structureOpenings ?? []).filter((o) => o.structureId === wall.id).map(holeOf);
    interiorWallFaces(wall, key).forEach((segment, side) =>
      faces.push({ on: { structureId: wall.id, side: side === 0 ? 'A' : 'B' }, segment, bottom: structureBottom(wall, top), top, openings }));
  }
  return faces;
}

export const sameElectricalWall = (a: ElectricalWallRef, b: ElectricalWallRef): boolean =>
  'wallId' in a ? 'wallId' in b && a.wallId === b.wallId : 'structureId' in b && a.structureId === b.structureId && a.side === b.side;
const faceOf = (faces: readonly ElectricalFace[], on: ElectricalWallRef): ElectricalFace | null => faces.find((face) => sameElectricalWall(face.on, on)) ?? null;
/** The face a point stands on, or null when its wall is gone (or is only a lining). */
export const electricalFace = (room: RoomDocument, scene: ElectricalScene, on: ElectricalWallRef): ElectricalFace | null => faceOf(electricalFaces(room, scene), on);

/** The place on the floor plan of `along` on a face. */
export const pointOnFace = ({ segment }: ElectricalFace, along: number): Vec2 =>
  [segment.start[0] + segment.dir[0] * along, segment.start[1] + segment.dir[1] * along];

const mm = (metres: number): number => Math.round(metres * 1000) / 1000;
/** Whole millimetres, never past the end of a wall whose length is not a whole number of them. */
const within = (along: number, length: number): number => Math.min(length, Math.max(0, mm(along)));

/**
 * The nearest wall face to a place in the plan, and how far along it. On an interior wall the side the place is on wins; null without any wall,
 * or when the nearest one is further than `reach`.
 */
export function placeOnWall(room: RoomDocument, scene: ElectricalScene, at: Vec2, reach = Infinity): Pick<ElectricalPoint, 'on' | 'along'> | null {
  let best: { face: ElectricalFace; along: number; distance: number; front: boolean } | null = null;
  for (const face of electricalFaces(room, scene)) {
    const { start, dir, inwardNormal, length } = face.segment;
    const [x, z] = [at[0] - start[0], at[1] - start[1]];
    const along = Math.min(length, Math.max(0, x * dir[0] + z * dir[1]));
    const distance = Math.hypot(x - dir[0] * along, z - dir[1] * along);
    const front = x * inwardNormal[0] + z * inwardNormal[1] >= 0;
    if (distance <= reach && (!best || distance < best.distance - 1e-9 || (distance < best.distance + 1e-9 && front && !best.front))) best = { face, along, distance, front };
  }
  return best && { on: best.face.on, along: within(best.along, best.face.segment.length) };
}

/** A thousandth of a millimetre: a stored length without the noise of a subtraction. */
export const storedLength = (metres: number): number => Math.round(metres * 1e6) / 1e6;
/** The point moved along its wall by `by` metres from where it is, stopped at its ends; the same point when its wall is gone. */
export function moveAlongWall(room: RoomDocument, scene: ElectricalScene, point: ElectricalPoint, by: number): ElectricalPoint {
  const face = electricalFace(room, scene, point.on);
  return face ? { ...point, along: Math.min(face.segment.length, Math.max(0, storedLength(point.along + by))) } : point;
}

/** Two plates in one frame are this far apart. */
export const PLATE_SPACING = 0.071;
/** Half the width of a plate. */
export const PLATE_HALF = 0.04;
const EPS = 1e-6;

/** `NO_WALL` and `PAST_END`: the point has no place and is not drawn. `CLOSE` is a warning; with the others a step in the editor is refused. */
export type ElectricalPointFinding = 'NO_WALL' | 'PAST_END' | 'OUT_OF_HEIGHT' | 'NO_WALL_HERE' | 'IN_OPENING' | 'IN_CORNER' | 'CLOSE';

/** What the places of points are held against: the faces, and the walls and columns that a plate cannot be inside. */
function surroundings(roomIn: RoomDocument, scene: ElectricalScene) {
  const room = effectiveRoom(roomIn, scene), linings = liningIds(scene);
  const solids = (room.structures ?? []).filter((s) => !linings.has(s.id)).map((s) => ({ id: s.id, corners: structureCorners(s), bottom: s.kind === 'WALL' ? structureBottom(s, room.ceilingHeight) : 0 }));
  return { faces: electricalFaces(room, scene), solids };
}

/** What is wrong with the place of one point by itself, and what makes it so: the wall, the opening, the other wall or the column. */
function obstacles({ faces, solids }: ReturnType<typeof surroundings>, { on, along, height }: ElectricalPoint): { finding: ElectricalPointFinding; by: string }[] {
  const face = faceOf(faces, on), wall = 'wallId' in on ? on.wallId : on.structureId;
  if (!face) return [{ finding: 'NO_WALL', by: wall }];
  if (along > face.segment.length + EPS) return [{ finding: 'PAST_END', by: wall }];
  const found: { finding: ElectricalPointFinding; by: string }[] = [];
  if (height > face.top + EPS) found.push({ finding: 'OUT_OF_HEIGHT', by: wall });
  else if (height < face.bottom - EPS) found.push({ finding: 'NO_WALL_HERE', by: wall });
  for (const o of face.openings) if (along > o.from + EPS && along < o.to - EPS && height > o.bottom + EPS && height < o.top - EPS) found.push({ finding: 'IN_OPENING', by: o.id });
  // The plate as a thin box in front of the face, so outside its own wall; another wall or a column that stands there leaves no room for it.
  const { dir, inwardNormal: n } = face.segment;
  const corner = (side: number, depth: number): Vec2 => {
    const [x, z] = pointOnFace(face, along);
    return [x + dir[0] * side + n[0] * depth, z + dir[1] * side + n[1] * depth];
  };
  const plate = [corner(-PLATE_HALF, 0.001), corner(PLATE_HALF, 0.001), corner(PLATE_HALF, 0.01), corner(-PLATE_HALF, 0.01)];
  for (const s of solids) if (height + PLATE_HALF > s.bottom + EPS && polygonsOverlapArea(s.corners, plate) > EPS) found.push({ finding: 'IN_CORNER', by: s.id });
  return found;
}

/** What is wrong with the places of the points, by point id; a point without a finding is not in the map. */
export function electricalPointFindings(roomIn: RoomDocument, scene: ElectricalScene, points: readonly ElectricalPoint[]): Map<string, ElectricalPointFinding[]> {
  const around = surroundings(roomIn, scene), findings = new Map<string, ElectricalPointFinding[]>();
  const placed = points.map((point) => {
    const face = faceOf(around.faces, point.on);
    return { point, face, hasPlace: face !== null && point.along <= face.segment.length + EPS };
  });
  for (const { point, face, hasPlace } of placed) {
    const found = [...new Set(obstacles(around, point).map((o) => o.finding))];
    if (hasPlace && placed.some((other) => other.point !== point && other.face === face && Math.abs(other.point.along - point.along) < PLATE_SPACING - EPS && Math.abs(other.point.height - point.height) < PLATE_SPACING - EPS)) found.push('CLOSE');
    if (found.length) findings.set(point.id, found);
  }
  return findings;
}

/**
 * Why the step from `before` to `next` is refused, or null. Only what it newly brings counts, and that goes by the thing in the way: a point that
 * stands in a doorway may be moved in it and out of it, but not into a window. `before` is null for a new point.
 */
export function electricalStepFinding(room: RoomDocument, scene: ElectricalScene, next: ElectricalPoint, before: ElectricalPoint | null): ElectricalPointFinding | null {
  const around = surroundings(room, scene), had = before ? obstacles(around, before) : [];
  return obstacles(around, next).find((o) => !had.some((h) => h.finding === o.finding && h.by === o.by))?.finding ?? null;
}

/** The middle of the longest stretch of a wall that is free for a plate at `height`; null when there is none, or no such wall. */
export function middleOfFreeStretch(room: RoomDocument, scene: ElectricalScene, points: readonly ElectricalPoint[], on: ElectricalWallRef, height: number): number | null {
  const length = electricalFace(room, scene, on)?.segment.length;
  if (length === undefined) return null;
  // Every centimetre of the wall is asked by the rules of a step.
  const steps = Math.max(1, Math.min(500, Math.floor(length / 0.01)));
  const places = Array.from({ length: steps + 1 }, (_, i): ElectricalPoint => ({ id: String(i), kind: 'SOCKET', on, along: (length * i) / steps, height }));
  const around = surroundings(room, scene);
  const near = points.filter((p) => sameElectricalWall(p.on, on) && Math.abs(p.height - height) < PLATE_SPACING);
  const isFree = (p: ElectricalPoint) => obstacles(around, p).length === 0 && !near.some((n) => Math.abs(n.along - p.along) < PLATE_SPACING);
  let best: [number, number] | null = null, from: number | null = null;
  for (const p of places) {
    if (!isFree(p)) from = null;
    else {
      from ??= p.along;
      if (!best || p.along - from > best[1] - best[0]) best = [from, p.along];
    }
  }
  return best && best[1] - best[0] >= 2 * PLATE_HALF ? within((best[0] + best[1]) / 2, length) : null;
}
