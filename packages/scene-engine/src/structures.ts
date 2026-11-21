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
  effectiveDoorClearance,
  type DoorClearanceSpec,
  footprintCorners,
  footprintInsidePolygon,
  openingCollisionVolumes,
  polygonsOverlapArea,
  type Footprint,
} from './geometry';
import { ensureCounterClockwise, wallsOf, type WallSegment } from './polygon';
import { HEADROOM_EPSILON, MIN_HEADROOM } from './headroom';
import { overlapsRaisedArea } from './raisedAreas';
import { ceilingAreaOutline, ceilingElevationAt } from './ceilingAreas';
import { ceilingAreaRegion, hasCeilingHoles } from './ceilingRings';
import { ceilingSurfaceFaces, clipFacesToFootprint, type CeilingMembersField } from './ceilingSurface';
import { usesCeilingFaces } from './frameProfile';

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

/** P3-2g-i: a hanging wall's `drop` (metres down from the flat ceiling), in metres. */
export const HANGING_DROP_LIMITS = { min: 0.1, max: 0.9 } as const;

/** True for an interior wall that hangs from the ceiling (a WALL with a `drop`). */
export function isHangingWall(s: Pick<RoomStructure, 'kind' | 'drop'>): boolean {
  return s.kind === 'WALL' && s.drop !== undefined;
}

/** Height of the structure's underside above the floor: 0 for a full-height one, `h − drop` for a hanging wall. */
export function structureBottom(s: Pick<RoomStructure, 'kind' | 'drop'>, ceilingHeight: number): number {
  return isHangingWall(s) ? Math.max(0, ceilingHeight - s.drop!) : 0;
}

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
 * negative so they never match a room wall's door/window. Round columns have no flat face to snap to,
 * and hanging walls (P3-2g-i) are left out: floor items can stand under them.
 */
export function structureFaces(structures: readonly RoomStructure[]): WallSegment[] {
  const faces: WallSegment[] = [];
  structures.forEach((s, k) => {
    // A hanging wall is no floor obstacle (P3-2g-i R9): items are not snapped against it.
    if (s.shape === 'ROUND' || isHangingWall(s)) return;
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
  | 'STRUCTURE_DOOR_SWING'
  | 'STRUCTURE_DROP_KIND'
  | 'STRUCTURE_DROP_RANGE'
  | 'STRUCTURE_DROP_HEADROOM';

export interface StructureIssue {
  code: StructureIssueCode;
  message: string;
  structureId?: string;
}

/** Non-blocking notes from `structureWarnings` (P3-2g-i R2). */
export type StructureWarningCode = 'STRUCTURE_HIDDEN_BY_CEILING';
export interface StructureWarning {
  code: StructureWarningCode;
  message: string;
  structureId: string;
}

/**
 * The room fields `validateStructures` reads (P3-2g-i R8: the heights and the floor/ceiling areas). Only the
 * footprint and openings are required: a caller that has no heights (an AI draft, a configurator preview)
 * passes `{ floorPolygon, openings, structures }`. Absent `raisedAreas` means none; absent `ceilingHeight`
 * skips the checks that compare against the ceiling (a hanging wall's headroom, and where its underside
 * meets an opening or a door swing) instead of assuming a height.
 */
export type StructureValidationRoom = Pick<RoomDocument, 'floorPolygon' | 'openings'> &
  Partial<Pick<RoomDocument, 'structures' | 'ceilingFrame' | 'ceilingHeight' | 'raisedAreas' | 'ceilingAreas'>>;

/** The highest raised floor under the structure's footprint (0 when none): areas overlapping it, not a sampled point. */
function maxFloorElevationUnder(
  corners: readonly Vec2[],
  raisedAreas: readonly RoomDocument['raisedAreas'][number][],
): number {
  let max = 0;
  for (const area of raisedAreas)
    if (area.elevation > max && overlapsRaisedArea(corners, area)) max = area.elevation;
  return max;
}

export interface StructureValidationOptions {
  /**
   * CV2-16g1b-1a-ii: the outer-wall doors (by opening id) whose fitted product slides, with its opening spec (`slidingDoorSpecs`). Such a
   * door sweeps no quarter arc: `STRUCTURE_DOOR_SWING` then tests its sliding clearance (`effectiveDoorClearance`) instead. Absent = every door
   * keeps its arc, which is what a caller without the design's products (the room PATCH on the server) gets.
   */
  slidingDoors?: ReadonlyMap<string, DoorClearanceSpec>;
}

/**
 * The rules a room's structures must satisfy; the editor shows them inline and the API rejects a
 * room that breaks any of them. Structures may overlap each other — two interior walls meeting in an
 * L or a T, or a column built into a wall, are ordinary.
 *
 * P3-2g-i: a hanging wall (`drop`) must have a drop of 0.10–0.90 m and `h − drop − highest raised floor
 * under it ≥ 1.80 m`. It blocks an outer opening only when the opening's top is above its underside,
 * and its door-swing check applies only when the underside is lower than the door.
 */
export function validateStructures(
  room: StructureValidationRoom,
  options: StructureValidationOptions = {},
): StructureIssue[] {
  const structures = room.structures ?? [];
  const issues: StructureIssue[] = [];
  if (structures.length > MAX_STRUCTURES) {
    issues.push({
      code: 'TOO_MANY_STRUCTURES',
      message: `A room can have at most ${MAX_STRUCTURES} columns and interior walls.`,
    });
  }
  const h = room.ceilingHeight;
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  const openingVolumes = room.openings.flatMap((o) => {
    const wall = walls[o.wallIndex];
    return wall
      ? openingCollisionVolumes(wall, o).map((v) => ({ corners: v.corners, top: o.sillHeight + o.height }))
      : [];
  });
  const doorArcs = room.openings
    .filter((o) => o.type === 'DOOR')
    .flatMap((o) => {
      const top = o.sillHeight + o.height;
      const sliding = options.slidingDoors?.get(o.id);
      if (sliding) return effectiveDoorClearance(polygon, o, sliding).map((corners) => ({ corners, top }));
      const arc = doorSwingPolygon(polygon, o);
      return arc ? [{ corners: arc, top }] : [];
    });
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
    const hanging = isHangingWall(s);
    if (s.drop !== undefined) {
      if (s.kind !== 'WALL') {
        issues.push({
          code: 'STRUCTURE_DROP_KIND',
          message: 'Only an interior wall can hang from the ceiling.',
          structureId: s.id,
        });
      } else {
        if (s.drop < HANGING_DROP_LIMITS.min - 1e-9 || s.drop > HANGING_DROP_LIMITS.max + 1e-9) {
          issues.push({
            code: 'STRUCTURE_DROP_RANGE',
            message: 'A wall hanging from the ceiling must hang 0.10–0.90 m.',
            structureId: s.id,
          });
        }
        const floor = maxFloorElevationUnder(corners, room.raisedAreas ?? []);
        if (h !== undefined && h - s.drop - floor < MIN_HEADROOM - HEADROOM_EPSILON) {
          issues.push({
            code: 'STRUCTURE_DROP_HEADROOM',
            message: 'At least 1.80 m of headroom is required under a wall hanging from the ceiling.',
            structureId: s.id,
          });
        }
      }
    }
    // A hanging wall's underside is `h − drop`: it only meets an opening reaching above that.
    // Without a ceiling height a hanging wall's underside is unknown, so its opening and door-swing checks are skipped.
    const underside = hanging ? (h === undefined ? undefined : structureBottom(s, h)) : 0;
    const bottom = underside ?? 0;
    if (
      underside !== undefined &&
      openingVolumes.some(
        (volume) => (!hanging || volume.top > bottom + 1e-6) && convexPolygonsOverlap(corners, volume.corners),
      )
    ) {
      issues.push({
        code: 'STRUCTURE_BLOCKS_OPENING',
        message: 'The column or wall covers a door or window.',
        structureId: s.id,
      });
    }
    if (
      underside !== undefined &&
      doorArcs.some(
        (arc) => (!hanging || bottom < arc.top - 1e-6) && convexPolygonsOverlap(corners, arc.corners),
      )
    ) {
      issues.push({
        code: 'STRUCTURE_DOOR_SWING',
        message: 'The column or wall is in the way of a door opening.',
        structureId: s.id,
      });
    }
  }
  return issues;
}

/**
 * Non-blocking notes on structures (P3-2g-i R2): `STRUCTURE_HIDDEN_BY_CEILING` for a hanging wall whose whole
 * footprint lies under a dropped ceiling at least as deep as its `drop`, so the wall sits inside the soffit and
 * is not visible. Kept apart from `validateStructures`, whose issues all block.
 */
export function structureWarnings(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas'> &
    Partial<Pick<RoomDocument, 'structures' | 'ceilingFrame'>> &
    CeilingMembersField,
): StructureWarning[] {
  const warnings: StructureWarning[] = [];
  for (const s of room.structures ?? []) {
    if (!isHangingWall(s) || s.drop === undefined) continue;
    const corners = structureCorners(s);
    const covered =
      room.ceilingAreas.some(
        // LV-5e: only a flat area drops by `elevation` everywhere under its outline; a sloped one is sampled below.
        (area) =>
          !area.transition &&
          area.elevation >= s.drop! - 1e-9 &&
          footprintInsidePolygon(corners, ceilingAreaOutline(area)) &&
          // LV-8b: a ring does not cover what lies over its holes.
          !(hasCeilingHoles(area) && ceilingAreaRegion(area).holes.some((hole) => polygonsOverlapArea(corners, hole) > 1e-9)),
      ) || coveredBySamples(room, s, corners);
    if (covered)
      warnings.push({
        code: 'STRUCTURE_HIDDEN_BY_CEILING',
        message: 'This wall hangs less than the dropped ceiling above it, so it is not visible.',
        structureId: s.id,
      });
  }
  return warnings;
}

/** Every sample over the footprint (corners, edge midpoints, an inner grid) has a ceiling dropped by at least `drop`. */
function coveredBySamples(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas'> &
    Partial<Pick<RoomDocument, 'ceilingFrame'>> &
    CeilingMembersField,
  s: RoomStructure,
  corners: readonly Vec2[],
): boolean {
  const n = corners.length;
  const points: Vec2[] = [...corners];
  for (let i = 0; i < n; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % n]!;
    points.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  if (n === 4) {
    const [c0, c1, , c3] = corners as [Vec2, Vec2, Vec2, Vec2];
    const steps = 6;
    for (let i = 1; i < steps; i++)
      for (let j = 1; j < 3; j++) {
        const u = i / steps;
        const v = j / 3;
        points.push([
          c0[0] + (c1[0] - c0[0]) * u + (c3[0] - c0[0]) * v,
          c0[1] + (c1[1] - c0[1]) * u + (c3[1] - c0[1]) * v,
        ]);
      }
  }
  // LV-5e-m1b: with a slope the highest ceiling over the footprint can sit at a face kink the grid
  // misses (this is a maximum, so the footprint minimum does not apply). Add every face-footprint clip
  // vertex, pulled a hair into its piece so a boundary never picks the wrong side.
  // CV2-23 C0b: members add outline vertices the same way.
  // LV-8d: usesCeilingFaces adds the frame profile.
  if (usesCeilingFaces(room)) {
    for (const { polygon } of clipFacesToFootprint(ceilingSurfaceFaces(room), corners)) {
      const cx = polygon.reduce((s, p) => s + p[0], 0) / polygon.length;
      const cz = polygon.reduce((s, p) => s + p[1], 0) / polygon.length;
      for (const [x, z] of polygon) points.push([x + (cx - x) * 1e-3, z + (cz - z) * 1e-3]);
    }
  }
  return points.every(([x, z]) => room.ceilingHeight - ceilingElevationAt(room, x, z) >= s.drop! - 1e-9);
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
  /** P3-2g-i R3: the stored structure being rebuilt; its other fields (e.g. `drop`) are kept. */
  base?: RoomStructure,
): RoomStructure | null {
  const wall = wallsOf(ensureCounterClockwise(polygon))[attachment.wallIndex];
  if (!wall) return null;
  const [nx, nz] = wall.inwardNormal;
  const origin: Vec2 = [
    wall.start[0] + wall.dir[0] * attachment.offset,
    wall.start[1] + wall.dir[1] * attachment.offset,
  ];
  const rotationY = Math.atan2(-nz, nx);
  return {
    ...base,
    id,
    kind: 'WALL',
    shape: 'RECT',
    x: origin[0] + nx * (size.length / 2),
    z: origin[1] + nz * (size.length / 2),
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
        s,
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
