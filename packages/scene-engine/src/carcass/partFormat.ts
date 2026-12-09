/**
 * CV3-02a §3–§4 — the Part format of a configured module: pure, deterministic, integer 0.1 mm geometry that is the single
 * source for the mesh (02b), the feasibility check (§5) and later cut lists (CV3-10). No three.js.
 *
 * Frame: module-local, origin at the bottom centre of the envelope (the floor for floor modules, the wall-unit bottom
 * for wall modules), +Y up, +Z to the front. The envelope (`width × height × depth`) is the placement box:
 * - Floor BASE family (and FILLER / END_PANEL up to `FLOOR_TALL_MIN_HEIGHT`): plinth zone `[0, plinthH]`, carcass,
 *   worktop zone `[height − worktopT, height]`. TALL family (and taller FILLER / END_PANEL): plinth zone, carcass to the
 *   top. The zones are always reserved; `inRun` only decides who draws plinth and worktop (the module when standalone,
 *   the run in 04).
 * - WALL family: envelope = carcass box.
 * - Depth: carcass depth + `FRONT_T` + `FRONT_GAP`. Handles stand proud of the front (hardware, outside the envelope).
 * - Corner modules: `width` is leg A (along X, its back at −Z), `depth` is leg B (along Z, its back at −X); each leg's
 *   envelope depth is `BASE_LEG_DEPTH` / `WALL_LEG_DEPTH`.
 *
 * Fronts (review 2): no door or drawer front is taller than `FRONT_MAX_H`; tall doors stack in two rows split at the
 * line's `wallUnitBottom`. Every Part stays inside the envelope (handles excepted, up to `HANDLE_OVERHANG_MAX` in front).
 *
 * Units and exactness: envelope sizes and line constants are rounded to even 0.1 mm units, every Part size is even and
 * every centre an integer. Fronts that divide a span give the remainder to the last one; an odd 0.1 mm left over goes
 * to the gap on the high side, so fronts and gaps always sum to the span exactly.
 *
 * Part axes: `sizeMm` is `[length, width, thickness]` along fixed module axes per `thicknessAxis` (`PART_LENGTH_AXIS`,
 * `PART_WIDTH_AXIS`): thickness X → length Y, width Z; thickness Y → length X, width Z; thickness Z → length Y, width X.
 * `grainAlongLength` says whether the grain runs along that length. Edges name the panel's own edges: `lengthA`/`lengthB`
 * run along the length at the high/low end of the width axis, `widthA`/`widthB` run along the width at the high/low end
 * of the length axis.

 *
 * (CV3-09b1: the Part format types and unit helpers live here so `builder.ts` and `parts.ts` share them without a cycle.)
 */
import { type ConfigModuleType, type SlotKind } from '@keyif/scene-schema';
import type { ResolvedInterior } from '../storage/interior';
import { type HandleStyle, type LineCarcass, type MaterialSlot } from './constants';

export type PartRole =
  | 'SIDE'
  | 'BOTTOM'
  | 'TOP'
  | 'RAIL'
  | 'BACK'
  | 'SHELF'
  | 'DIVIDER'
  | 'PLINTH'
  | 'WORKTOP_STUB'
  | 'DOOR'
  | 'DRAWER_FRONT'
  | 'GLASS_PANE'
  | 'FILLER'
  | 'END_PANEL'
  | 'HANDLE'
  | 'HANGING_RAIL'
  | 'DRAWER_BOX'
  | 'SLIDING_PANEL'
  | 'TRACK'
  | 'MIRROR'
  /** CV3-09r-6: the LED strip of a zone (hardware, metal slot; the web draws it emissive). */
  | 'LED_STRIP';

export type PartAxis = 'x' | 'y' | 'z';

export interface PartEdges {
  lengthA?: boolean;
  lengthB?: boolean;
  widthA?: boolean;
  widthB?: boolean;
}

export interface Part {
  /** Stable; order: carcass parts, then fronts left→right and bottom→top, then hardware. Never depends on width. */
  key: string;
  role: PartRole;
  /** Handles and gola rails are hardware (not in the cut list, not in the envelope). */
  kind: 'PANEL' | 'HARDWARE';
  /** False for parts only drawn while their motion group is open (DRAWER_BOX, CV3-09 §4.4); kitchen parts are all visible. */
  visible: boolean;
  /** [length, width, thickness], integers in 0.1 mm units (all even). */
  sizeMm: [number, number, number];
  thicknessAxis: PartAxis;
  /** Centre, integers in 0.1 mm units. */
  positionMm: [number, number, number];
  slot: MaterialSlot;
  /** null = no grain. */
  grainAlongLength: boolean | null;
  /** Edge banding; only banded edges are listed. */
  edges?: PartEdges;
  /** CV3-09 §4.4: the resolved zone key (`b1z2`), or `top` for the top box; absent = shell. Kitchen parts never carry it. */
  zone?: string;
  /** CV3-09 §4.4: the motion group key; absent = static. Kitchen parts never carry it. */
  group?: string;
  /**
   * CV3-09 §4.4: how the part's motion group opens (same value on every part of the group). `hinge`: about a vertical axis
   * through the `side` edge of the group's DOOR parts at their back face; `slide`: along +z by `travel` (0.1 mm units, the
   * drawer box depth); `track`: along x within `[min, max]` (sliding panels). Absent = static. Kitchen parts never carry it.
   */
  motion?: PartMotion;
  /**
   * CV3-09 §4.5: true on the recessed panel of a `cane` front (the web draws it with the cane look, §7.3 `front-inset`).
   * Absent everywhere else; kitchen parts never carry it.
   */
  inset?: true;
}

/**
 * `track` (CV3-09c, sliding panels): the panel slides along X on its own track (`track` 0 = the front track, 1 = the rear one).
 * `min` and `max` are the extreme offsets from the closed position, 0.1 mm units, `min <= 0 <= max`: the panel stays inside the
 * clear box between the sides over the whole range, so 09g may place it anywhere in `[min, max]` (a pose target is a neighbour's
 * position, one panel stride away; see `storageMotion`).
 */
export type PartMotion = { kind: 'hinge'; side: 'L' | 'R' } | { kind: 'slide'; travel: number } | { kind: 'track'; track: 0 | 1; min: number; max: number };

/** The module axis of a Part's length and width for each thickness axis. */
export const PART_LENGTH_AXIS: Readonly<Record<PartAxis, PartAxis>> = { x: 'y', y: 'x', z: 'y' };
export const PART_WIDTH_AXIS: Readonly<Record<PartAxis, PartAxis>> = { x: 'z', y: 'z', z: 'x' };

/** 0.1 mm units per metre. */
export const PART_UNITS_PER_METRE = 10_000;

export type CarcassIssueReason =
  | 'unsupported'
  | 'carcass-defaults'
  | 'envelope'
  | 'door-width'
  | 'front-height'
  | 'drawer-height'
  | 'shelf-pitch'
  | 'niche'
  | 'panel-only'
  // CV3-09 §4.2: the interior step (storage modules).
  | 'interior-shape'
  | 'zone-kind'
  | 'zone-front'
  | 'zone-height'
  | 'zone-count'
  // CV3-09 §4.5: a top box that leaves less than 1.20 m below it.
  | 'top-box'
  // CV3-09 §4.5: a sliding panel narrower than 0.55 m or wider than 1.25 m.
  | 'panel-width';

/** Why a configuration cannot be built; `part` names the Part (or would-be Part) when there is one. */
export interface CarcassIssue {
  reason: CarcassIssueReason;
  part?: string;
}

export interface CarcassInput {
  moduleType: ConfigModuleType;
  /** The template revision's first slot kind (chooses the generator with the module type). */
  firstSlotKind?: SlotKind;
  /** Envelope in metres. */
  width: number;
  height: number;
  depth: number;
  /** The resolved config options (declared defaults filled in). */
  options: Readonly<Record<string, string | number | boolean>>;
  line: LineCarcass;
  handle: HandleStyle;
  /** In a kitchen run, the run draws plinth and worktop (04). */
  inRun: boolean;
  /** D13/R12: an END_PANEL drawn in the front finish (its revision offers `frontFinish`); else the carcass. */
  frontPanel?: boolean;
  /** CV3-09 §4.3: the resolved interior of a storage module (the storage generators read it; kitchen generators never do). */
  interior?: ResolvedInterior;
}
