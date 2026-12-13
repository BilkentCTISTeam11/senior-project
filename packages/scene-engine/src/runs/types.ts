/** CV3-03 §5 — run engine types (shared by the frame, layout, corner, opening and issue modules). */
import type { ConfigModuleType, KitchenRun, PlacedItem, Vec3 } from '@keyif/scene-schema';
import type { WallSegment } from '../polygon';
import type { ConfigLineKind } from '../templateCatalog';

export type RunKind = KitchenRun['kind'];
export type RunSide = 'start' | 'end';

/** §5.1: why a run has no frame. Its members then keep their cached poses (`RUN_DETACHED`). */
export type RunDetach = 'wall-missing' | 'no-wall-ids' | 'face-swapped' | 'corner-moved' | 'degenerate';

/**
 * §5.1: a run's frame on its resolved wall or face (length `wallLength`). The fixed end is at `fixedAlong` metres from
 * the wall start; the span coordinate `t` runs from it with `sigma` (+1 from the wall start, −1 from the wall end).
 */
export interface RunFrame {
  runId: string;
  kind: RunKind;
  wall: WallSegment;
  /** The room wall index, or null on an interior-wall face. */
  roomWallIndex: number | null;
  /** The interior wall of a face frame. */
  structureId?: string;
  sigma: 1 | -1;
  fixedAlong: number;
  wallLength: number;
}

/** A member's derived pose (I5): the only source of its `position`, `rotationY` and `wallIndex`. */
export interface MemberPose {
  position: Vec3;
  rotationY: number;
  /** The room wall index of a WALL-run member on a room wall; absent otherwise. */
  wallIndex?: number;
}

/** §5.2: one placed member of a run. `t0..t1` is its interval (leg A for a corner module). */
export interface RunMember {
  item: PlacedItem;
  moduleType: ConfigModuleType | null;
  lineId: string | null;
  width: number;
  depth: number;
  height: number;
  t0: number;
  t1: number;
  /** Its pose is derived (frame resolved, template known); otherwise the cached pose stays. */
  derived: boolean;
  /** The derived pose when `derived`. */
  pose?: MemberPose;
}

export type GapSuggestion = 'filler' | 'module' | 'shift';

export interface RunGap {
  t0: number;
  width: number;
  suggestion: GapSuggestion;
}

/** §5.4: a door, window or opening on the run's wall, in the run's `t` (doors widened by `OPENING_END_MARGIN`). */
export interface OpeningSpan {
  openingId: string;
  type: 'DOOR' | 'WINDOW' | 'OPENING';
  t0: number;
  t1: number;
  /** Bottom and top above the floor. */
  sill: number;
  top: number;
}

export interface RunLayout {
  run: KitchenRun;
  /**
   * CV3-09 R10: the kind of the line the run's members come from (read from the template catalogue, the line kind first),
   * or null when no member's template is known. `STORAGE` makes it a storage run: no worktop, no cornice.
   */
  lineKind: ConfigLineKind | null;
  frame: RunFrame | null;
  detach?: RunDetach;
  /** Placed members, by `t0`. */
  members: RunMember[];
  /** From the fixed end (0) to the far edge of the farthest member, or to the vertex at a free end with a corner. */
  extent: [number, number];
  gaps: RunGap[];
  /** The openings on the run's wall or face (empty without a frame). */
  openings: OpeningSpan[];
  /** Corner limits for the editing operations: the lowest `t0` at a fixed corner end, the highest `t1` at a free one. */
  cornerLimits: { fixed?: number; free?: number };
}

export type CornerType = 'L' | 'BLIND' | 'NONE';
export type CornerStatus = 'ok' | 'angle' | 'reflex' | 'not-adjacent';

/**
 * §5.3: one resolved corner at room vertex `vertex`, between run `runs[0]` (P, on the wall ending there) and `runs[1]`
 * (Q, on the wall starting there). Offsets are distances from the vertex along each wall.
 */
export interface CornerResolution {
  vertex: number;
  runs: [string, string];
  linked: boolean;
  status: CornerStatus;
  angleDeg: number;
  owner: string;
  joiner: string;
  type: CornerType;
  ownerOffsetMin: number;
  joinerReserve: number;
  /** The members nearest the vertex (absent when a run has none). */
  ownerItemId?: string;
  joinerItemId?: string;
  /** Their actual distances from the vertex. */
  ownerOffset?: number;
  joinerOffset?: number;
  /** The joiner-wall part of `ownerOffsetMin` (a BLIND corner below the pull rule only is `BLIND_CORNER_CLEARANCE`). */
  ownerWallMin?: number;
  /** Where the joiner's front plane crosses the owner's front line (a NONE owner module nearer than this is dead). */
  ownerCoveredTo?: number;
  /** The corner or blind modules at the vertex, when a non-ok corner holds one (`CORNER_MISMATCH`). */
  cornerModuleIds?: string[];
  /** Offsets were computed (an ok or angle corner with members on both sides and no module conflict). */
  checked: boolean;
}

/**
 * 03d review m1/m4: what the stored (server-normalised) scene says about its run members, by item id. Only these
 * rotations vote on `face-swapped` (new members cannot outvote stored ones, and need not send a rotation), and members
 * of a detached run keep these poses (a client cannot move them).
 */
export interface RunMemoryPose {
  position: Vec3;
  rotationY: number;
  wallIndex?: number;
}
export type RunMemory = ReadonlyMap<string, RunMemoryPose>;

export interface RunsLayout {
  runs: Map<string, RunLayout>;
  corners: CornerResolution[];
  /** Placed member id → run id. */
  memberOf: Map<string, string>;
  /** D10: item id → the room wall index whose fade it follows (members of resolved room-wall runs and their guests). */
  fadeWall: Map<string, number>;
}
