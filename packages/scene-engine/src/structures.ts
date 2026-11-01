/**
 * Task 40: columns and interior walls (`RoomDocument.structures`). Both are a footprint extruded
 * from the floor to the ceiling, so one set of helpers serves rendering, collision, snapping and
 * the walkthrough. Interior walls are usually attached to a room wall ("Duvar 2'den odaya doğru"),
 * which the helpers at the bottom translate to and from the stored centre/rotation.
 */
import { type RoomDocument, type RoomStructure, type Vec2 } from '@keyif/scene-schema';
import {
  convexPolygonsOverlap,
  doorSwingPolygon,
  footprintCorners,
  footprintInsidePolygon,
  openingCollisionVolumes,
  type Footprint,
} from './geometry';
import { ensureCounterClockwise, wallsOf, type WallSegment } from './polygon';

/** Facets used for a round column's outline (collision) and its drawn cylinder. */
export const ROUND_STRUCTURE_SEGMENTS = 24;
export const MAX_STRUCTURES = 20;
/** Metres. Columns: either side 10 cm–3 m. Interior walls: 20 cm–30 m long, 5–50 cm thick. */
export const STRUCTURE_LIMITS = {
  COLUMN: { minWidth: 0.1, maxWidth: 3, minDepth: 0.1, maxDepth: 3 },
  WALL: { minWidth: 0.2, maxWidth: 30, minDepth: 0.05, maxDepth: 0.5 },
} as const;
/** Defaults for a newly added column / interior wall. */
export const DEFAULT_COLUMN_SIZE = 0.4;
export const DEFAULT_INTERIOR_WALL_THICKNESS = 0.1;
export const DEFAULT_INTERIOR_WALL_LENGTH = 1.2;

/**
 * The footprint is shrunk by this much before the "inside the room" test, so a wall attached flush
 * to a room wall (or a column in a corner) is not rejected over sub-millimetre rounding.
 */
const INSIDE_TOLERANCE = 0.001;

export function structureFootprint(s: RoomStructure): Footprint {
  const depth = s.shape === 'ROUND' ? s.width : s.depth;
  return { cx: s.x, cz: s.z, width: s.width, depth, rotationY: s.rotationY };
}

/** The structure's outline on the floor, counter-clockwise in (x, z); always convex. */
export function structureCorners(s: RoomStructure, inset = 0): Vec2[] {
  if (s.shape === 'ROUND') {
    const r = Math.max(1e-4, s.width / 2 - inset);
    return Array.from({ length: ROUND_STRUCTURE_SEGMENTS }, (_, i) => {
      const a = (i / ROUND_STRUCTURE_SEGMENTS) * Math.PI * 2;
      return [s.x + r * Math.cos(a), s.z + r * Math.sin(a)] as Vec2;
    });
  }
  const f = structureFootprint(s);
  return footprintCorners({
    ...f,
    width: Math.max(1e-4, f.width - 2 * inset),
    depth: Math.max(1e-4, f.depth - 2 * inset),
  });
}

/**
 * A rectangular structure's four side faces as wall segments whose `inwardNormal` points away from
 * the structure, into the open room — the shape `snapFootprintToWalls` expects. Their indices are
 * negative so they never match a room wall's door/window. Round columns have no flat face to snap to.
 */
export function structureFaces(structures: readonly RoomStructure[]): WallSegment[] {
  const faces: WallSegment[] = [];
  structures.forEach((s, k) => {
    if (s.shape === 'ROUND') return;
    const corners = structureCorners(s);
    corners.forEach((start, e) => {
      const end = corners[(e + 1) % corners.length]!;
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      if (length < 1e-9) return;
      const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
      // Corners run counter-clockwise, so the outside of the structure lies to the right of each edge.
      faces.push({
        index: -(k * 4 + e) - 1,
        start,
        end,
        length,
        dir,
        inwardNormal: [dir[1], -dir[0]],
      });
    });
  });
  return faces;
}

export type StructureIssueCode =
  | 'TOO_MANY_STRUCTURES'
  | 'STRUCTURE_SHAPE'
  | 'STRUCTURE_SIZE_RANGE'
  | 'STRUCTURE_OUTSIDE'
  | 'STRUCTURE_BLOCKS_OPENING'
  | 'STRUCTURE_DOOR_SWING';

export interface StructureIssue {
  code: StructureIssueCode;
  message: string;
  structureId?: string;
}

/**
 * The rules a room's structures must satisfy; the editor shows them inline and the API rejects a
 * room that breaks any of them. Structures may overlap each other — two interior walls meeting in an
 * L or a T, or a column built into a wall, are ordinary.
 */
export function validateStructures(
  room: Pick<RoomDocument, 'floorPolygon' | 'openings'> & Partial<Pick<RoomDocument, 'structures'>>,
): StructureIssue[] {
  const structures = room.structures ?? [];
  const issues: StructureIssue[] = [];
  if (structures.length > MAX_STRUCTURES) {
    issues.push({
      code: 'TOO_MANY_STRUCTURES',
      message: `A room can have at most ${MAX_STRUCTURES} columns and interior walls.`,
    });
  }
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  const openingVolumes = room.openings.flatMap((o) => {
    const wall = walls[o.wallIndex];
    return wall ? openingCollisionVolumes(wall, o).map((v) => v.corners) : [];
  });
  const doorArcs = room.openings
    .filter((o) => o.type === 'DOOR')
    .map((o) => doorSwingPolygon(polygon, o))
    .filter((arc): arc is Vec2[] => arc !== null);
  for (const s of structures) {
    if (s.kind === 'WALL' && s.shape !== 'RECT') {
      issues.push({
        code: 'STRUCTURE_SHAPE',
        message: 'An interior wall must be rectangular.',
        structureId: s.id,
      });
    }
    const limits = STRUCTURE_LIMITS[s.kind];
    const depth = s.shape === 'ROUND' ? s.width : s.depth;
    if (
      s.width < limits.minWidth - 1e-9 ||
      s.width > limits.maxWidth + 1e-9 ||
      depth < limits.minDepth - 1e-9 ||
      depth > limits.maxDepth + 1e-9
    ) {
      issues.push({
        code: 'STRUCTURE_SIZE_RANGE',
        message:
          s.kind === 'WALL'
            ? 'An interior wall must be 0.20–30 m long and 0.05–0.50 m thick.'
            : 'A column must be between 0.10 m and 3.00 m on each side.',
        structureId: s.id,
      });
    }
    if (!footprintInsidePolygon(structureCorners(s, INSIDE_TOLERANCE), polygon)) {
      issues.push({
        code: 'STRUCTURE_OUTSIDE',
        message: 'The column or wall must lie completely inside the room.',
        structureId: s.id,
      });
    }
    const corners = structureCorners(s);
    if (openingVolumes.some((volume) => convexPolygonsOverlap(corners, volume))) {
      issues.push({
        code: 'STRUCTURE_BLOCKS_OPENING',
        message: 'The column or wall covers a door or window.',
        structureId: s.id,
      });
    }
    if (doorArcs.some((arc) => convexPolygonsOverlap(corners, arc))) {
      issues.push({
        code: 'STRUCTURE_DOOR_SWING',
        message: 'The column or wall is in the way of a door opening.',
        structureId: s.id,
      });
    }
  }
  return issues;
}

/** Where an interior wall starts: a room wall, and the distance along it to the wall's centre line. */
export interface WallAttachment {
  wallIndex: number;
  /** Metres from the room wall's start to the interior wall's centre line. */
  offset: number;
  /**
   * P3-2g §5.0: true when the interior wall meets `wallIndex` with its local +X end (its X axis points out of the
   * room there). `interiorWallFromAttachment` then turns the rebuilt wall by π, so its local −X end, which the
   * `structureOpenings` offsets are measured from, stays where it was. Absent for the usual −X attachment.
   */
  flipped?: true;
  /**
   * P3-2g §5.0: the other room wall, when the interior wall's far end sits on one too (attached at both ends).
   * `reanchorStructures` re-measures its length so it still spans both.
   */
  farWallIndex?: number;
}

/**
 * An interior wall that starts at room wall `wallIndex` and runs straight into the room, square to
 * it, for `length` metres. Its local X (the `width`/length axis) points along the wall's inward
 * normal, which `footprintCorners` maps to world (cos r, −sin r) — or, for a `flipped` attachment,
 * the opposite way (the same footprint, turned by π).
 */
export function interiorWallFromAttachment(
  polygon: readonly Vec2[],
  attachment: WallAttachment,
  size: { length: number; thickness: number },
  id: string,
): RoomStructure | null {
  const wall = wallsOf(ensureCounterClockwise(polygon))[attachment.wallIndex];
  if (!wall) return null;
  const [nx, nz] = wall.inwardNormal;
  const base: Vec2 = [
    wall.start[0] + wall.dir[0] * attachment.offset,
    wall.start[1] + wall.dir[1] * attachment.offset,
  ];
  const rotationY = Math.atan2(-nz, nx);
  return {
    id,
    kind: 'WALL',
    shape: 'RECT',
    x: base[0] + nx * (size.length / 2),
    z: base[1] + nz * (size.length / 2),
    width: size.length,
    depth: size.thickness,
    rotationY: attachment.flipped ? (rotationY > 0 ? rotationY - Math.PI : rotationY + Math.PI) : rotationY,
  };
}

/**
 * How far from `base`, along `normal`, the line of room wall `far` is; null when the ray does not meet that wall
 * segment ahead of `base`.
 */
function spanTo(base: Vec2, normal: Vec2, far: WallSegment): number | null {
  const denom = normal[0] * far.inwardNormal[0] + normal[1] * far.inwardNormal[1];
  if (Math.abs(denom) < 1e-9) return null;
  const t =
    ((far.start[0] - base[0]) * far.inwardNormal[0] + (far.start[1] - base[1]) * far.inwardNormal[1]) / denom;
  if (!(t > 0)) return null;
  const hit: Vec2 = [base[0] + normal[0] * t, base[1] + normal[1] * t];
  const along = (hit[0] - far.start[0]) * far.dir[0] + (hit[1] - far.start[1]) * far.dir[1];
  return along < -1e-6 || along > far.length + 1e-6 ? null : t;
}

/**
 * Carries the structures over to a reshaped room (new width/depth or wall lengths). An interior wall
 * attached to a room wall stays attached to that same wall: the point where it meets the wall keeps
 * its place along the wall (projected onto the moved wall, clamped so it still fits on a shorter
 * one) — it follows the wall instead of being left floating or buried, and does not slide along it
 * when the wall's start corner moves. It keeps its orientation, so the offsets of its doors and
 * windows (from its local −X end) stay valid. A wall attached at both ends to two different room
 * walls stretches or shrinks so it still spans both (P3-2g §5.0); whether its doors still fit is
 * checked afterwards like any other edit. Everything else keeps its place relative to the room's min
 * corner, like the raised areas. When the wall count changes there is no telling which wall is
 * which, so nothing is re-attached.
 */
export function reanchorStructures(
  structures: readonly RoomStructure[],
  oldPolygon: readonly Vec2[],
  newPolygon: readonly Vec2[],
): RoomStructure[] {
  const minOf = (p: readonly Vec2[]): Vec2 => [
    Math.min(...p.map(([x]) => x)),
    Math.min(...p.map(([, z]) => z)),
  ];
  const [ox, oz] = minOf(oldPolygon);
  const [nx, nz] = minOf(newPolygon);
  const oldWalls = wallsOf(ensureCounterClockwise(oldPolygon));
  const newWalls = wallsOf(ensureCounterClockwise(newPolygon));
  const sameWalls = newWalls.length === oldWalls.length;
  return structures.map((s) => {
    const attachment = sameWalls && s.kind === 'WALL' ? wallAttachmentOf(s, oldPolygon) : null;
    const before = attachment ? oldWalls[attachment.wallIndex] : undefined;
    const wall = attachment ? newWalls[attachment.wallIndex] : undefined;
    if (attachment && before && wall) {
      // Where it met the wall, carried into the new polygon's frame, then onto the moved wall.
      const base: Vec2 = [
        before.start[0] + before.dir[0] * attachment.offset - ox + nx,
        before.start[1] + before.dir[1] * attachment.offset - oz + nz,
      ];
      const along =
        (base[0] - wall.start[0]) * wall.dir[0] + (base[1] - wall.start[1]) * wall.dir[1];
      const half = s.depth / 2;
      const offset = Math.min(Math.max(along, half), Math.max(half, wall.length - half));
      const far = attachment.farWallIndex !== undefined ? newWalls[attachment.farWallIndex] : undefined;
      const start: Vec2 = [wall.start[0] + wall.dir[0] * offset, wall.start[1] + wall.dir[1] * offset];
      const length = (far && spanTo(start, wall.inwardNormal, far)) ?? s.width;
      const moved = interiorWallFromAttachment(
        newPolygon,
        { ...attachment, offset },
        { length, thickness: s.depth },
        s.id,
      );
      if (moved) return moved;
    }
    return { ...s, x: s.x - ox + nx, z: s.z - oz + nz };
  });
}

/**
 * The inverse of `interiorWallFromAttachment`: the room wall a rectangular structure starts from,
 * when one of its short ends sits on that wall and it runs square to it; null for a free-standing
 * one. Tolerant to a few millimetres so stored (rounded) values still read as attached.
 *
 * P3-2g §5.0: a wall attached at both ends matches two room walls. The match on its local −X end
 * (its local X pointing into the room, `d > 0`) wins, the lowest wall index first, and names the
 * other wall as `farWallIndex`; so `reanchorStructures` rebuilds it from that same end with the same
 * orientation and its `structureOpenings` offsets stay where they were. A match on the +X end
 * (`d < 0`) is used only when there is no −X match, and is marked `flipped` so a rebuild keeps the
 * orientation too.
 */
export function wallAttachmentOf(
  s: RoomStructure,
  polygon: readonly Vec2[],
): WallAttachment | null {
  if (s.shape !== 'RECT') return null;
  const e: Vec2 = [Math.cos(s.rotationY), -Math.sin(s.rotationY)];
  const matches: { wallIndex: number; offset: number; flipped: boolean }[] = [];
  for (const wall of wallsOf(ensureCounterClockwise(polygon))) {
    const d = e[0] * wall.inwardNormal[0] + e[1] * wall.inwardNormal[1];
    if (Math.abs(Math.abs(d) - 1) > 1e-4) continue;
    const sign = d > 0 ? 1 : -1;
    const end: Vec2 = [s.x - sign * e[0] * (s.width / 2), s.z - sign * e[1] * (s.width / 2)];
    const rel: Vec2 = [end[0] - wall.start[0], end[1] - wall.start[1]];
    const off = rel[0] * wall.inwardNormal[0] + rel[1] * wall.inwardNormal[1];
    if (Math.abs(off) > 0.003) continue;
    const along = rel[0] * wall.dir[0] + rel[1] * wall.dir[1];
    if (along < -1e-6 || along > wall.length + 1e-6) continue;
    matches.push({ wallIndex: wall.index, offset: along, flipped: d < 0 });
  }
  const primary = matches.find((m) => !m.flipped) ?? matches[0];
  if (!primary) return null;
  const far = matches.find((m) => m.flipped !== primary.flipped && m.wallIndex !== primary.wallIndex);
  return {
    wallIndex: primary.wallIndex,
    offset: primary.offset,
    ...(primary.flipped ? { flipped: true as const } : {}),
    ...(far ? { farWallIndex: far.wallIndex } : {}),
  };
}
