import { effectiveOpeningKind, type ElectricalPoint, type RoomDocument, type RoomOpening, type SceneDocument, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { minCeilingOverFootprint } from '../ceilingSurface';
import { effectiveRoom } from '../effectiveRoom';
import { segmentCrossesPolygon, segmentHitsConvex } from '../geometry';
import { floorElevationAt } from '../raisedAreas';
import { structureBottom, structureCorners } from '../structures';
import { electricalKind } from './kinds';
import { electricalFaces, PLATE_HALF, pointOnFace, sameElectricalWall, type ElectricalFace } from './points';

/**
 * PRO-V2-12 §7: what is worth a look at a point that has a place. Nothing here refuses a step.
 * `BEHIND_DOOR`: a switch where the open leaf of a door can be; `DOOR_UNKNOWN`: the same for a door whose opening side is not known.
 * `UNDER_FLOOR`, `ABOVE_CEILING`: a raised floor or a lowered ceiling in front of the wall covers the plate.
 */
export type ElectricalPointWarning = 'BEHIND_DOOR' | 'DOOR_UNKNOWN' | 'UNDER_FLOOR' | 'ABOVE_CEILING';
/** The leaves of a door that turn on hinges. */
export type DoorLeaves = 'ONE' | 'TWO' | 'NONE';

type ElectricalScene = Pick<SceneDocument, 'designZones'>;
/** `shut`: from the hinge to the other end of the shut leaf. `open`: into the room. */
interface Leaf { hinge: Vec2; shut: Vec2; open: Vec2; width: number; top: number; known: boolean }

const EPS = 1e-6;
/** A line of sight starts this far in front of a wall, so that it does not run in the wall itself. */
const OFF_WALL = 0.005;
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const plus = (p: Vec2, d: Vec2, by: number): Vec2 => [p[0] + d[0] * by, p[1] + d[1] * by];

/** The leaves that can stand in front of `face`; `inside` is the swing that opens to it. */
function leavesOn(face: ElectricalFace, doors: readonly (RoomOpening | StructureOpening)[], inside: 'INWARD' | 'OUTWARD', leavesOf: ReadonlyMap<string, DoorLeaves>): Leaf[] {
  const { dir, inwardNormal: open } = face.segment, back: Vec2 = [-dir[0], -dir[1]];
  return doors.flatMap((door): Leaf[] => {
    const leaves = leavesOf.get(door.id) ?? (effectiveOpeningKind(door) === 'DOOR' ? 'ONE' : 'NONE');
    const known = door.swing !== 'NONE';
    if (door.type !== 'DOOR' || leaves === 'NONE' || (known && !door.swing.startsWith(inside))) return [];
    const width = leaves === 'TWO' ? door.width / 2 : door.width, top = door.sillHeight + door.height;
    const start: Leaf = { hinge: pointOnFace(face, door.offset), shut: dir, open, width, top, known };
    const end: Leaf = { ...start, hinge: pointOnFace(face, door.offset + door.width), shut: back };
    if (leaves === 'TWO' || !known) return [start, end];
    return [door.swing.endsWith('RIGHT') ? end : start];
  });
}

/** The height of the floor in front of a point, above the main floor of the room; 0 for a point without a wall. */
export function electricalFloorInFront(roomIn: RoomDocument, scene: ElectricalScene, point: ElectricalPoint): number {
  const room = effectiveRoom(roomIn, scene), face = findFace(electricalFaces(room, scene), point);
  return face ? floorElevationAt(room, ...plus(pointOnFace(face, point.along), face.segment.inwardNormal, OFF_WALL)) : 0;
}

const findFace = (faces: readonly ElectricalFace[], { on, along }: ElectricalPoint): ElectricalFace | undefined =>
  faces.find((face) => sameElectricalWall(face.on, on) && along <= face.segment.length + EPS);

/** The warnings by point id; a point without one, or without a place, is not in the map. `leavesOf` tells what the products in the doors are. */
export function electricalPointWarnings(roomIn: RoomDocument, scene: ElectricalScene, points: readonly ElectricalPoint[], leavesOf: ReadonlyMap<string, DoorLeaves> = new Map()): Map<string, ElectricalPointWarning[]> {
  const room = effectiveRoom(roomIn, scene), faces = electricalFaces(room, scene);
  const leaves = faces.flatMap((face, i) => {
    const { on } = face;
    if ('structureId' in on) return leavesOn(face, (room.structureOpenings ?? []).filter((o) => o.structureId === on.structureId), on.side === 'A' ? 'INWARD' : 'OUTWARD', leavesOf);
    return leavesOn(face, room.openings.filter((o) => o.wallIndex === i), 'INWARD', leavesOf);
  });
  const walls = (room.structures ?? []).map((s) => ({ corners: structureCorners(s), bottom: s.kind === 'WALL' ? structureBottom(s, room.ceilingHeight) : 0 }));
  const warnings = new Map<string, ElectricalPointWarning[]>();
  for (const point of points) {
    const face = findFace(faces, point);
    if (!face) continue;
    const at = pointOnFace(face, point.along), { dir, inwardNormal } = face.segment, front = plus(at, inwardNormal, OFF_WALL);
    const found: ElectricalPointWarning[] = [];
    if (electricalKind(point.kind)?.group === 'SWITCH') {
      const behind = leaves.filter((leaf) => {
        const from: Vec2 = [at[0] - leaf.hinge[0], at[1] - leaf.hinge[1]];
        if (point.height > leaf.top + EPS || Math.hypot(...from) > leaf.width + EPS) return false;
        // Past square: on the side the leaf opens to, away from the opening, on a face that looks at the hinge.
        if (dot(from, leaf.open) < -EPS || dot(from, leaf.shut) > EPS || dot(from, inwardNormal) > EPS) return false;
        const hinge = plus(leaf.hinge, leaf.open, OFF_WALL);
        return !segmentCrossesPolygon(hinge, front, room.floorPolygon) && !walls.some((wall) => wall.bottom < point.height && segmentHitsConvex(hinge, front, wall.corners));
      });
      if (behind.some((leaf) => leaf.known)) found.push('BEHIND_DOOR');
      else if (behind.length) found.push('DOOR_UNKNOWN');
    }
    if (point.height - PLATE_HALF < floorElevationAt(room, ...front) - EPS && floorElevationAt(room, ...front) > 0) found.push('UNDER_FLOOR');
    const plate = [plus(front, dir, -PLATE_HALF), plus(front, dir, PLATE_HALF), plus(plus(front, dir, PLATE_HALF), inwardNormal, OFF_WALL), plus(plus(front, dir, -PLATE_HALF), inwardNormal, OFF_WALL)];
    const ceiling = minCeilingOverFootprint(room, plate);
    if (ceiling < room.ceilingHeight - EPS && point.height + PLATE_HALF > ceiling + EPS) found.push('ABOVE_CEILING');
    if (found.length) warnings.set(point.id, found);
  }
  return warnings;
}
