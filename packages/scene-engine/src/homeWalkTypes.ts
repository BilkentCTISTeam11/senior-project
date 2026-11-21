import type { SpaceVoid } from './homeVoids';
import type { CeilingArea, CeilingFrame, RaisedArea, RoomOpening, Vec2 } from '@keyif/scene-schema';
import type { Box } from './homeWalkMath';

/**
 * P3-7 S11b/S11c: the data model of the multi-room home walk (pure, home frame, metres). See docs/tasks/mobile/P3-7-S11-villa-walk.md
 * (Rev 2). Everything is derived from the same `DollhouseInput` the overview uses; no three.js.
 */

/** The walker's radius: the clearance kept from every wall, column and wall-like obstacle (the walker is a point, the clearance is r). */
export const HOME_WALK_RADIUS = 0.2;
/** A surface is reachable when its height is within this of the walker's current height (spec Rev 2: 0.45). */
export const HOME_WALK_STEP_UP = 0.45;
/** Eye height above the surface (the editor's `WALKTHROUGH_EYE_HEIGHT`). */
export const HOME_WALK_EYE_HEIGHT = 1.6;
/** The eye stays this far under the ceiling (the editor's cap). */
export const HOME_WALK_CEILING_GAP = 0.3;
/** A portal needs a sill of at most this (m) ... */
export const HOME_WALK_PORTAL_MAX_SILL = 0.15;
/** ... and a clear height of at least this (m). */
export const HOME_WALK_PORTAL_MIN_HEIGHT = 1.8;
/** A door reaches a neighbouring room at most this far across the wall (m); the same as `SHARED_D_HINT_MAX`. */
export const HOME_WALK_NEIGHBOUR_MAX = 0.5;
/** A walker keeps this far from the edge of a stairwell or a gallery void on the floor above. */
export const HOME_WALK_HOLE_CLEAR = 0.1;
/** Within this of a stair's top edge the floor above is walkable even inside the stairwell ring (the way off the stair). */
export const HOME_WALK_TOP_EXEMPT = 0.5;
/** Two rooms of one level overlap (diagnostic and shared floor) above this area (m2). */
export const HOME_WALK_OVERLAP_MIN_AREA = 0.05;
/** A wall piece inside another room counts as inside it (not solid) only this deep or deeper, so a thin overlap at a shared wall opens nothing (m). */
export const HOME_WALK_OVERLAP_DEPTH = 0.1;
/** Moves longer than this are split so a thin wall cannot be tunnelled. */
export const HOME_WALK_SUBSTEP = 0.1;

export type WalkSurfaceKind = 'ROOM' | 'PORTAL' | 'STAIR';

export type WalkDiagnosticCode =
  /** A DOOR/OPENING connection whose `openingAId` is null or names no opening of room A (`openings[]` or `structureOpenings[]`). No portal. */
  | 'CONNECTION_OPENING_MISSING'
  /** A stale DOOR/OPENING connection. No portal. */
  | 'CONNECTION_STALE'
  /** A connection names a room that is missing, unplaced or not drawable. No portal. */
  | 'CONNECTION_SPACE_MISSING'
  /** The opening is a window, has a sill above 0.15 m or a clear height under 1.8 m. No portal. `value` = sill (m) or clear height (m). */
  | 'PORTAL_NOT_PASSABLE'
  /** The other room is farther than 0.5 m across the wall (or not found). No portal, never guessed. `value` = distance (m) when known. */
  | 'PORTAL_NO_NEIGHBOUR'
  /** The floors of the two rooms differ by more than `HOME_WALK_STEP_UP`. No portal. `value` = the difference (m). */
  | 'PORTAL_STEP_TOO_HIGH'
  /** A STAIR/RAMP connection has no layout (missing room, invalid rise or params). Its upper level is reachable only another way. */
  | 'STAIR_NO_LAYOUT'
  /** Part of the stair footprint lies outside every room of its lower level: that part is not entered. `value` = deepest corner (m). */
  | 'STAIR_OUTSIDE_LOWER_ROOM'
  /** A RAMP connection with no stair geometry: it is not walkable (interpretation: a RAMP carries stair params or nothing). */
  | 'RAMP_NO_GEOMETRY'
  /** A LIFT connection with a missing room or both rooms on one level. */
  | 'LIFT_NO_SPACES'
  /**
   * Two rooms of one level overlap by more than `HOME_WALK_OVERLAP_MIN_AREA` (a scan placed a room inside or across another). Where their floors lie
   * within `HOME_WALK_STEP_UP` of each other the overlap is shared floor: the walls of each room inside the other are not solid. `value` = overlap (m2).
   */
  | 'ROOMS_OVERLAP';

export interface WalkDiagnostic {
  code: WalkDiagnosticCode;
  connectionId?: string;
  spaceId?: string;
  otherSpaceId?: string;
  openingId?: string;
  value?: number;
}

export interface WalkObstacle {
  outline: Vec2[];
  /** An interior wall (its doors cut a gap); a column is never cut. */
  wall: boolean;
}

/** A hole in a room's floor: a stairwell opening or a gallery void cut. */
export interface WalkHole {
  kind: 'STAIRWELL' | 'VOID';
  /** The stair connection id or the void id. */
  sourceId: string;
  ring: Vec2[];
  box: Box;
  /** A stairwell: the stair's top edge, around which the floor stays walkable (on the exit side of the edge only). */
  exempt: [Vec2, Vec2] | null;
  /** Which side of `exempt` (sign of `cross(b - a, p - a)`) is the exit side, away from the flight's body: +1 or -1 (0 without `exempt`). */
  exitSign: 1 | -1 | 0;
}

export interface WalkRoom {
  spaceId: string;
  roomId: string;
  name: string;
  levelId: string;
  outdoor: boolean;
  /** Home frame, counter-clockwise. */
  polygon: Vec2[];
  box: Box;
  /** Home-frame floor height (level elevation + space elevation). */
  baseY: number;
  ceilingHeight: number;
  /** The space transform (room frame -> home frame). */
  pose: { x: number; z: number; rotationY: number; elevation: number };
  /** The room's raised areas (room frame); the floor height steps with them. */
  raisedAreas: readonly RaisedArea[];
  /**
   * The room's dropped ceiling areas and ceiling frame (room frame, as authored): present only when it has either, so the eye cap
   * reads the local ceiling (`ceilingElevationAt`) only there. Absent: the flat `ceilingHeight`.
   */
  ceiling?: { floorPolygon: Vec2[]; ceilingHeight: number; ceilingAreas: CeilingArea[]; ceilingFrame?: CeilingFrame };
  /** Room-frame counter-clockwise polygon and the openings, for the spawn. */
  localPolygon: Vec2[];
  openings: readonly RoomOpening[];
  obstacles: WalkObstacle[];
  holes: WalkHole[];
}

export interface WalkPortal {
  id: string;
  source: 'SHARED_WALL' | 'CONNECTION' | 'NEIGHBOUR' | 'STRUCTURE';
  spaceAId: string;
  /** Equal to `spaceAId` for a gap in an interior wall of one room. */
  spaceBId: string;
  levelIds: string[];
  /**
   * What the aperture is: a DOOR (closed until opened: it shows the far room only when in view or near) or an OPENING (a cased opening, always
   * open: it shows the far room and chains). Absent on a hand-built portal: the culling then falls back to the width.
   */
  kind?: 'DOOR' | 'OPENING';
  /** The corridor: a convex counter-clockwise quad over the full aperture, reaching into both rooms. */
  quad: Vec2[];
  box: Box;
  /** The aperture's middle on room A's inner face. */
  centre: Vec2;
  /** Aperture width (m). */
  width: number;
  /** Unit direction from room A to room B. */
  dir: Vec2;
  /** The corridor's start (inside A) along `dir` and its length: the floor height blends from `yA` to `yB` over it. */
  start: Vec2;
  length: number;
  yA: number;
  yB: number;
  connectionId?: string;
  openingId?: string;
}

export interface WalkStairPiece {
  id: string;
  poly: Vec2[];
  box: Box;
  /** A flat piece (landing, winder, radial wedge): its height. */
  y?: number;
  /** A flight ramp: the height by distance `u` along the flight (piecewise linear). */
  flight?: { start: Vec2; dir: Vec2; knots: [number, number][] };
}

export interface WalkStair {
  connectionId: string;
  /** 'RAMP' connections are walked exactly like stairs. */
  kind: 'STAIR' | 'RAMP';
  lowerSpaceId: string;
  upperSpaceId: string;
  lowerLevelId: string;
  upperLevelId: string;
  lowerY: number;
  upperY: number;
  /** The upper room's ceiling height (for the eye cap on the stair). */
  upperCeiling: number;
  pieces: WalkStairPiece[];
  /** `layout.footprint`: on the lower floor it is a wall except where the stair is within `HOME_WALK_STEP_UP` of the floor. */
  footprint: Vec2[];
  footprintBox: Box;
  box: Box;
  /** `layout.topEdge`: the only edge across which the walker leaves the flight for the floor above (its sides are walls), or null. */
  topEdge: [Vec2, Vec2] | null;
}

export interface WalkLift {
  connectionId: string;
  lowerSpaceId: string;
  upperSpaceId: string;
  lowerLevelId: string;
  upperLevelId: string;
}

export interface WalkSegment {
  a: Vec2;
  b: Vec2;
  box: Box;
}

export interface HomeWalk {
  levels: { id: string; elevation: number; sortOrder: number }[];
  rooms: WalkRoom[];
  portals: WalkPortal[];
  stairs: WalkStair[];
  lifts: WalkLift[];
  /** Connections to the outside (`spaceBId` null) of drawable rooms: the doors a walk may start at. */
  entrances: { connectionId: string; spaceId: string; openingId: string | null }[];
  /** The solid segments per level id (wall edges minus portal apertures, obstacle outlines). */
  blockers: Record<string, WalkSegment[]>;
  diagnostics: WalkDiagnostic[];
}

/** The walker. `surfaceId` is the surface it stands on (kept when two surfaces lie within 1 cm of each other). */
export interface WalkPose {
  x: number;
  z: number;
  /** Surface height (m). */
  y: number;
  /** Camera height: `min(y + 1.6, ceiling - 0.3)`; on a stair the ceiling is the upper room's. */
  eye: number;
  spaceId: string | null;
  levelId: string | null;
  /** The stair connection when on a stair. */
  stairId: string | null;
  surface: WalkSurfaceKind;
  surfaceId: string;
}

export interface WalkSpawn extends WalkPose {
  /** Unit direction to look in (home frame). */
  look: Vec2;
}

export interface BuildHomeWalkOptions {
  /** The gallery voids (`spaceVoids(input).voids`); derived when omitted (costly: memoise on `home.updatedAt`). */
  voids?: readonly SpaceVoid[];
}
