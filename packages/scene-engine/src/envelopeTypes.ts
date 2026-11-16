import type { ExteriorDoorAnswer, HomeExterior, Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import type { HomeStair } from './homeStairs';
import type { MultiPoly2, Poly2 } from './offsetRing';

/**
 * P3-9 S1 (docs/tasks/mobile/P3-9-exterior-envelope.md): the types of the exterior envelope, frozen for the later slices
 * (the spec calls this file `homeEnvelopeTypes.ts`; it is `envelopeTypes.ts` so every file of the slice shares one prefix).
 *
 * Everything is DERIVED from the scan plus the small `HomeExterior` settings object and is never stored: an id below is derived
 * from level / ring / edge indices and is stable for one input only. The home frame is meaningful (metres, +Y up, plan points
 * `[x, z]`, the `spaceToHome` convention). Display only: nothing here edits a wall, and the whole envelope is an approximate
 * massing (not a survey, an elevation or a permit drawing).
 */

// ───────────────────────────── constants ─────────────────────────────

/** Outer wall thickness used when `homes.outer_wall_thickness` is not set (m): an ESTIMATE (insulated hollow-brick or stone-faced wall, 0.25-0.40 m). */
export const ENVELOPE_DEFAULT_WALL = 0.3;
/** The range `homes.outer_wall_thickness` accepts; a value outside it is not used. */
export const ENVELOPE_WALL_MIN = 0.05;
export const ENVELOPE_WALL_MAX = 1;
/** A level step (overhang / setback) narrower than this (mean width, m) is scan misalignment, not a design step. */
export const ENVELOPE_STEP_MIN = 0.08;
/** Roof patches under this area (m2) are noise of the cap subtraction and are not roofed. */
export const ENVELOPE_PATCH_MIN_AREA = 0.05;
/** Douglas-Peucker tolerance of the facade ring (m); the segments lie within this of the true outer face. */
export const ENVELOPE_SEGMENT_TOLERANCE = 0.02;
/** A facade opening piece shorter than this along the wall is dropped (m). */
export const ENVELOPE_OPENING_MIN = 0.05;
/** Plinth band along the ground-touching skin (m, an estimate). */
export const ENVELOPE_PLINTH_HEIGHT = 0.4;
/** Slab-edge band at the top of a facade segment (m). */
export const ENVELOPE_BAND_HEIGHT = 0.2;
/** PAİY 38: a window or door sill under this on a storey above ground needs a guard (m); a NOTE, never an error. */
export const ENVELOPE_SILL_GUARD = 0.9;
/** PAİY 38: guard height (m). */
export const ENVELOPE_GUARD_HEIGHT = 1.1;
/** A balcony slab (m, an estimate). */
export const ENVELOPE_BALCONY_SLAB = 0.15;
/** PAİY 41: a çıkma deeper than this (m) gets a note. */
export const ENVELOPE_CANTILEVER_MAX = 1.5;
/** The roof slab thickness (m, measured vertically). */
export const ENVELOPE_ROOF_THICKNESS = 0.15;
/** Parapet thickness (m). */
export const ENVELOPE_PARAPET_THICKNESS = 0.1;
/** S1b: a winged roof is built from at most this many rectangular wings; more are refused (`TOO_MANY_WINGS`). */
export const ENVELOPE_WINGS_MAX = 6;
/** S1b: a wing narrower than this (m, across its ridge, on the outer face) is refused (`WING_TOO_NARROW`). */
export const ENVELOPE_WING_MIN_WIDTH = 1.5;
/** S1b: the edges of a patch may be this far (radians, 4 degrees) off a common pair of perpendicular axes to count as rectilinear. */
export const ENVELOPE_WING_ANGLE_TOL = (4 * Math.PI) / 180;
/** P3-8e: in a building, gaps narrower than this (m) between grown units are closed (hand-placed units are noisier than room-to-room gaps). */
export const ENVELOPE_BUILDING_SLOT_CLOSE = 0.5;
/** P3-8e: with roof scope `WINGS`, a lower patch at least this wide (mean width, m) is roofed; narrower ones (setback strips) stay flat terraces. An estimate. */
export const ENVELOPE_ROOF_WING_MIN_WIDTH = 4;
/** Spec budgets (4-level home): triangles at HIGH / LOW detail and draw calls per level. */
export const ENVELOPE_BUDGET = { trianglesHigh: 25_000, trianglesLow: 8_000, drawCallsPerLevel: 6 } as const;

// ───────────────────────────── notes ─────────────────────────────

/** Codes of the notes the envelope attaches to its parts (all notes or hints, never errors: scans are as-built). */
export type EnvelopeNoteCode =
  /** The outer wall thickness is the default estimate, not a value the user set. */
  | 'WALL_THICKNESS_DEFAULT'
  /** A clipping step threw: the outline of the level fell back to a plainer one. */
  | 'LEVEL_APPROXIMATE'
  /** An opening that straddled the boundary was clipped to the part that lies on it. */
  | 'FACADE_OPENING_CLIPPED'
  /** Two apertures of a segment overlap: the first wins, this one is not drawn. */
  | 'FACADE_OPENING_OVERLAP'
  /** An opening on the boundary found no facade segment (should not happen; the opening is not drawn). */
  | 'FACADE_OPENING_UNMAPPED'
  /** PAİY 38: a window or door sill under 0.90 m on a storey above ground. */
  | 'NEEDS_GUARD'
  /** The segment belongs to a room taller than its storey (a stair hall): its top is raised. */
  | 'TALL_ROOM'
  /** A door on an upper storey opens onto no scanned outdoor space: a French-balcony guard and the hint "Balkonu tara". */
  | 'BALCONY_NOT_SCANNED'
  /** A cantilevered balcony deeper than 1.50 m (PAİY 41); never an error, any edit needs a structural engineer. */
  | 'CANTILEVER_DEPTH'
  /** Editing a cantilever, overhang or wall opening needs a structural engineer. */
  | 'STRUCTURAL_ENGINEER'
  /**
   * GABLE refused: the patch is neither close to a rectangle nor a rectilinear plan the wings can split (S1b: a diagonal wall, a hole, more than
   * six wings or a wing under 1.5 m wide; `RoofResult.wingRefusal` says which). Flat fallback.
   */
  | 'ROOF_SHAPE_UNSUPPORTED'
  /** HIP refused: the patch is not convex and the wings cannot split it either (`RoofResult.wingRefusal`). Flat fallback. */
  | 'ROOF_NOT_CONVEX'
  /** The roof surface is under the ceiling of a room beneath it at a room vertex (attic with knee walls, flat or too shallow roof). */
  | 'ROOF_BELOW_CEILING'
  /** The ridge is more than 4 m above the eave: verify. */
  | 'RIDGE_HIGH'
  /** The roof is not surveyed; always present. */
  | 'ROOF_SCHEMATIC'
  /** A roof setting was outside its range and was clamped. */
  | 'ROOF_SETTING_CLAMPED'
  /** S1b: a door opens to the outside of the closed outline with nothing scanned behind it and the user has not said what it is: drawn as plain wall. `value` = its width. */
  | 'DOOR_UNDECIDED'
  /** S1b: an answer in `HomeExterior.doors` for an opening that does not exist or needs no answer any more: ignored (`openingId` is the key). */
  | 'DOOR_ANSWER_STALE';

export interface EnvelopeNote {
  code: EnvelopeNoteCode;
  levelId?: string;
  spaceId?: string;
  segmentId?: string;
  /** The scanned `RoomOpening.id`. */
  openingId?: string;
  patchId?: string;
  /** A number the note is about (a depth, a height, a count), in metres where it is a length. */
  value?: number;
}

// ───────────────────────────── levels ─────────────────────────────

export interface EnvelopeThickness {
  /** Metres. */
  value: number;
  /** `HOME` = `homes.outer_wall_thickness`; `DEFAULT` = the estimate `ENVELOPE_DEFAULT_WALL`. */
  source: 'HOME' | 'DEFAULT';
}

export interface EnvelopeOptions {
  /** `homes.outer_wall_thickness` (null / undefined / out of range = the default estimate). */
  wallThickness?: number | null;
  /** The stairs of the home (`homeStairs(...)`); computed when omitted, with a failure leaving the stairwells closed. */
  stairs?: readonly HomeStair[];
  /** `HomeExterior.ground.floorAboveGround` (m): how high the lowest floor stands above the ground. Default 0. */
  floorAboveGround?: number;
  /** `homes.north_angle` (radians, counter-clockwise in plan view from -z to north; the convention is unverified for homes): compass LABELS only. */
  northAngle?: number | null;
  /**
   * S1b: `HomeExterior.doors`, the user's answer per scanned door (`RoomOpening.id`) that opens to the outside of the closed outline with nothing
   * scanned behind it. No answer = undecided (plain wall, reported in `Envelope.undecidedDoors`); an answer that no longer applies is `staleDoorAnswers`.
   */
  doorAnswers?: Readonly<Record<string, ExteriorDoorAnswer>> | null;
  /**
   * P3-8e: `'AUTO'` (default, today's behaviour) derives the entrance from the first facade door of the lowest level; `'NONE'` derives none (no
   * `Envelope.entrance`, no `ENTRANCE` opening, no default-entrance exemption of the door questions, no surroundings entrance): a building has no
   * scanned main door and the user marks the entrance on the plan instead.
   */
  entrance?: 'AUTO' | 'NONE';
  /**
   * P3-8e: building level id -> the level's finished floor height (building frame). Overrides `EnvelopeLevel.floorY` (the lower median of the unit
   * floors) and `baseY` (`min(floor, lowest room floor) - SLAB_UNDER_FLOOR`), so a unit 0.15 m off its storey still gets the skin `[E(L), E(L+1)]`
   * and the terrace rule reads the next level's real floor. `capTopY` follows its own rules (next floor - 0.10 under a terrace, else the highest ceiling).
   * Undefined (every home) = today.
   */
  levelFloors?: Readonly<Record<string, number>>;
  /** P3-8e: building mode: see `BuildingOutlineOptions`. Undefined (every home) = today. */
  building?: BuildingOutlineOptions;
}

/** P3-8e: the outline rules of a building level: every enclosed hole filled, slots under `slotClose` closed, a failed union falls back to the units side by side. */
export interface BuildingOutlineOptions {
  /** Space id -> the unit (home) it belongs to; spaces not listed form one unit of their own. */
  unitOf: Readonly<Record<string, string>>;
  /** Default `ENVELOPE_BUILDING_SLOT_CLOSE`. */
  slotClose?: number;
  /**
   * Per-unit, per-level memo of the grown unit outline (`key` = level, unit and growth). The caller that builds the same composed input twice (the
   * `doorsDefault` second pass) shares one map; omitted = nothing is remembered. Only valid for ONE composed input.
   */
  unitOutlines?: Map<string, MultiPoly2>;
}

export type DoorAnswer = ExteriorDoorAnswer;

/** An indoor room of an envelope level: the scan's inner face in the home frame (counter-clockwise; edge i is wall i of the scan). */
export interface EnvelopeRoom {
  spaceId: string;
  kind: string;
  roomType: string | null;
  poly: Vec2[];
  /** Floor height of the room (home frame). */
  y0: number;
  /** Ceiling height of the room (home frame). */
  top: number;
}

/** One home level of the envelope: the closed outline at the real OUTER face of the walls. */
export interface EnvelopeLevel {
  levelId: string;
  sortOrder: number;
  /** 0 = lowest level that has an indoor outline. */
  rank: number;
  /** Lower median floor height of the level's indoor rooms (stair halls excluded when other rooms exist). */
  floorY: number;
  /**
   * Underside of the lowest floor slab; in building mode the skin of the LOWEST level starts `plinthDrop` lower (see below), so `baseY` is where
   * the wall starts.
   */
  baseY: number;
  /**
   * P3-8e building mode, lowest level only, only when the ground lies under the slab (`floorAboveGround` > 0, e.g. a skipped semi-basement below):
   * the skin was extended down by this much (a plinth, no windows) so it reaches the ground plane; `baseY` already includes it. Absent for every home.
   */
  plinthDrop?: number;
  /** Top of the level's cap: the next level's floor - 0.10 when a terrace, else the highest ceiling. */
  capTopY: number;
  capBottomY: number;
  /** Highest room ceiling of the level. */
  topY: number;
  /** True when the cap is a terrace under a smaller level standing on it. */
  terrace: boolean;
  /** Outer wall thickness used (metres). */
  thickness: number;
  /** Union of the rooms' floor polygons grown by `thickness` (not closed). */
  outline: MultiPoly2;
  /** `outline` closed over gaps (the shell's closing): the real outer face of the building at this level. */
  outer: MultiPoly2;
  /** The region the cap covers: `outer` minus the next level's outline (shrunk 0.05), tall rooms and stairwells. */
  capRegion: MultiPoly2;
  /** Part of this level that overhangs the level below (`outer - below.outer`, steps under 0.08 m dropped). Empty on the lowest level. */
  overhang: MultiPoly2;
  /** Part of this level left free by the level above (`outer - above.outer`, steps under 0.08 m dropped): a terrace. Empty on the top level (that is the roof). */
  setback: MultiPoly2;
  /** The indoor rooms of the level that make up the outline, in input order. */
  rooms: EnvelopeRoom[];
  /** Floor height of the level that stands on this one (its `floorY`); null at the top. A room taller than this reaches into that level. */
  nextFloorY: number | null;
  /** The level standing on this one / this one stands on (ids); null at the ends. */
  aboveLevelId: string | null;
  belowLevelId: string | null;
  /** A clipping step threw and the outline fell back (see `LevelOutline.fallback` of the shell). */
  approximate: boolean;
  notes: EnvelopeNote[];
}

// ───────────────────────────── facade ─────────────────────────────

/** `ENTRANCE` and `BALCONY_DOOR` refine `DOOR`: the first facade door of the lowest level, and a door that opens onto a scanned outdoor space. */
export type FacadeOpeningKind = 'WINDOW' | 'FIXED' | 'DOOR' | 'ENTRANCE' | 'BALCONY_DOOR' | 'SLIDING' | 'FOLDING' | 'PASSAGE';

export interface FacadeOpening {
  /** `${spaceId}:${openingId}:${part}`: derived, unique within the envelope. */
  id: string;
  /** The scanned `RoomOpening.id`. */
  openingId: string;
  spaceId: string;
  wallIndex: number;
  /** 0 unless the opening straddled the boundary and was split; each piece is its own entry. */
  part: number;
  kind: FacadeOpeningKind;
  /** The scan's type (the geometry class). */
  type: 'WINDOW' | 'DOOR' | 'OPENING';
  /** Metres along the segment from `a` (the outer face, so the 0.30 m wall is projected out). */
  u0: number;
  u1: number;
  /** The scanned sill above the floor of the room (m), carried through unchanged. */
  sill: number;
  /** `sill + height` above that floor (m), clamped to the room's ceiling. */
  head: number;
  /** The same two heights in the home frame. */
  y0: number;
  y1: number;
  confidence: 'high' | 'medium' | 'low' | null;
  notes: EnvelopeNoteCode[];
  /** A door that opens onto a scanned outdoor space (`OUTDOOR`) or onto the roof terrace of the level below (`TERRACE`); null otherwise. */
  opensOnto: 'OUTDOOR' | 'TERRACE' | null;
  /**
   * S1b: the user's answer for a door that was asked about (`BALCONY` keeps the aperture and gets a French guard, `EXTERIOR_DOOR` keeps the
   * aperture and may be the entrance). Absent / null on every other opening. `UNSCANNED_ROOM` doors are not drawn at all.
   */
  answer?: DoorAnswer | null;
}

export interface FacadeProfilePart {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}

export interface FacadeSource {
  spaceId: string;
  wallIndex: number;
  /** Metres along the room wall (from its start vertex) of the part that lies on this segment. */
  u0: number;
  u1: number;
  /** The same part as metres along the segment from `a`. */
  seg0: number;
  seg1: number;
}

export interface FacadeSegment {
  /** `${levelId}/${polygon}.${ring}.${edge}`: derived, stable for one input only. */
  id: string;
  levelId: string;
  polygon: number;
  ring: number;
  edge: number;
  /** The ends of the segment on the outer face; the outward normal is the right normal of `b - a` (rings run counter-clockwise, holes clockwise). */
  a: Vec2;
  b: Vec2;
  length: number;
  normal: Vec2;
  /** Home-frame heights: the lowest bottom and the highest top of `profile` (a stair hall raises the top, a terrace above keeps the cap top). */
  y0: number;
  y1: number;
  /**
   * The vertical extent of the skin along the segment, piecewise: from the level's base (raised where the level below stands flush under it
   * and reaches higher) up to the top (the storey above where it stands over the edge, else the cap top; a tall room raises it). Sorted,
   * disjoint, covering `[0, length]` without gaps.
   */
  profile: FacadeProfilePart[];
  sources: FacadeSource[];
  /** Compass label of the outward normal (`N`, `NE`, ...) from the north angle; null without one. A label only. */
  compass: string | null;
  openings: FacadeOpening[];
  notes: EnvelopeNote[];
}

export interface EnvelopeEntrance {
  segmentId: string;
  /** `FacadeOpening.id`. */
  openingId: string;
  /** The scanned `RoomOpening.id` and its room. */
  scannedOpeningId: string;
  spaceId: string;
  levelId: string;
}

/** S1b: a door the user still has to answer about; it is drawn as plain wall until then. One entry per scanned opening (a split door counts once, with its total width). */
export interface UndecidedDoor {
  /** The scanned `RoomOpening.id` (the key of `HomeExterior.doors`). */
  openingId: string;
  spaceId: string;
  levelId: string;
  /** The facade segment (of its first part) the door would stand on. */
  segmentId: string;
  /** Total width (m) of the door's pieces on the facade. */
  width: number;
}

/** The levels of a home with their facade segments: what the roof, balcony and mesh functions take. */
export interface Envelope {
  thickness: EnvelopeThickness;
  floorAboveGround: number;
  levels: EnvelopeLevel[];
  /** Every level's segments, bottom level first. */
  segments: FacadeSegment[];
  entrance: EnvelopeEntrance | null;
  /** S1b: doors that open to an unscanned side and have no answer yet (sorted by space order, then opening order); drawn as plain wall. */
  undecidedDoors: UndecidedDoor[];
  /** S1b: keys of `doorAnswers` that were ignored (no such opening, or it needs no answer): the UI can prune them. Sorted. */
  staleDoorAnswers: string[];
  notes: EnvelopeNote[];
}

// ───────────────────────────── balconies ─────────────────────────────

/** `OPEN`, `GLAZED` (cam balkon), `LOGGIA` (a recess), `TERRACE` (it IS a lower level's roof), `FRENCH_GUARD` (a door with no scanned balcony: a guard only, no slab). */
export type BalconyKind = 'OPEN' | 'GLAZED' | 'LOGGIA' | 'TERRACE' | 'FRENCH_GUARD';
/** `IN_BUILDING`: a loggia, a recess carried by the building's own floor slab (never a cantilever). */
export type BalconySupport = 'ON_GROUND' | 'ON_TERRACE' | 'CANTILEVER' | 'IN_BUILDING';

export interface BalconyEdge {
  a: Vec2;
  b: Vec2;
  /** Outward normal (away from the slab). */
  normal: Vec2;
  /** The edge lies against the building (within 0.15 m of the closed outline): a door opens onto it, no guard. */
  attached: boolean;
  /** Scan windows cover at least 60 % of the edge: glazed from the slab to the ceiling height. */
  glazed: boolean;
  /** Parts `[s0, s1]` (metres from `a`) of the edge that stand free (no building within 0.15 m). */
  free: [number, number][];
}

export interface BalconyGuard {
  /** `SOLID` (today's parapet, the default) or `RAILING` (rails and balusters, PAİY 38). */
  style: 'SOLID' | 'RAILING';
  height: number;
  /** Plan runs of the guard, in order, with the floor on their RIGHT (the `guardEdgeRails` convention). */
  runs: Vec2[][];
}

export interface BalconyModel {
  /** The OUTDOOR space id; for `FRENCH_GUARD` the door's `FacadeOpening.id`. */
  id: string;
  spaceId: string | null;
  levelId: string;
  kind: BalconyKind;
  support: BalconySupport | null;
  /** The slab polygon in the home frame (counter-clockwise); null for a `FRENCH_GUARD` and for a `TERRACE` (the lower roof is the slab). */
  slab: Vec2[] | null;
  /** Top of the slab (home frame). */
  slabY: number;
  slabThickness: number;
  /** Extent away from the building (m); 0 for a `FRENCH_GUARD`. */
  depth: number;
  edges: BalconyEdge[];
  /** `FacadeSegment.id`s the balcony is attached to. */
  segmentIds: string[];
  guard: BalconyGuard | null;
  /** Glazed: the glazing runs to this height above the slab and a roof slab closes it. */
  glazedHeight: number | null;
  /** `BALCONY_NOT_SCANNED` -> the hint the UI shows ("Balkonu tara"). */
  hint: 'BALCONY_NOT_SCANNED' | null;
  /** True for the French guard across the door: its extent (u0/u1 along the segment). */
  french: { segmentId: string; openingId: string; a: Vec2; b: Vec2; normal: Vec2 } | null;
  notes: EnvelopeNote[];
}

export interface BalconyOptions {
  guardStyle?: 'SOLID' | 'RAILING';
  /** Same meaning as in `EnvelopeOptions`. */
  floorAboveGround?: number;
}

// ───────────────────────────── roofs ─────────────────────────────

export type RoofType = 'FLAT' | 'GABLE' | 'HIP' | 'SHED';

/** The roof settings with every default filled in (`resolveRoofSettings`). */
export interface RoofSettings {
  type: RoofType;
  pitchDeg: number;
  overhang: number;
  ridge: 'LONG' | 'SHORT';
  /** Plan azimuth in degrees (0 = -z, 90 = +x, clockwise) the water runs off for a SHED; null = across the shorter side. */
  fall: number | null;
  parapet: number;
  accessible: boolean;
  scope: 'TOP' | 'ALL';
  /** Fields that were outside their range and clamped (note `ROOF_SETTING_CLAMPED`). */
  clamped: string[];
}

/** P3-8e: the scope of a BUILDING's roof: `WINGS` also roofs every lower wing wider than `ENVELOPE_ROOF_WING_MIN_WIDTH` (a setback strip stays a terrace). */
export type BuildingRoofScope = 'TOP' | 'ALL' | 'WINGS';

/** P3-8e: resolved roof settings of a building (`resolveBuildingRoofSettings`); the home's `RoofSettings` and its enum are unchanged. */
export interface BuildingRoofSettings extends Omit<RoofSettings, 'scope'> {
  scope: BuildingRoofScope;
}

export interface RoofPatchRun {
  a: Vec2;
  b: Vec2;
  /** Outward normal. */
  normal: Vec2;
}

/** A connected piece of a level's cap region that no storey stands on. */
export interface RoofPatch {
  /** `${levelId}#${index}`. */
  id: string;
  levelId: string;
  /** `ROOF` carries the chosen roof (the highest level, or every level with scope ALL); `TERRACE` is a flat terrace. */
  kind: 'ROOF' | 'TERRACE';
  /** The patch polygon (outer ring counter-clockwise, holes clockwise): the outer-face region, no overhang. */
  polygon: Poly2;
  area: number;
  /** Height of the cap top (the eave line at the wall). */
  eaveY: number;
  capBottomY: number;
  /** The rooms of the level that lie under the patch (centre inside), in input order. */
  spaceIds: string[];
  /** Boundary edges that lie on the level's outer face (free edges: a parapet / eave goes there, not along an upper storey). */
  runs: RoofPatchRun[];
}

/** One planar face of a roof: a simple ring (with holes) and the plane `h = a * x + b * z + c` over it. */
export interface RoofCell {
  /**
   * The ring is counter-clockwise. A winged roof's rings may carry collinear vertices: every vertex another face has on this face's edge is
   * on the ring too, so neighbouring faces share their vertices and the welded mesh has no T-junction.
   */
  ring: Vec2[];
  /** Holes (clockwise): only FLAT and SHED cells have any (a stairwell or a courtyard in the cap). */
  holes: Vec2[][];
  plane: [number, number, number];
}

/** Why a winged roof was refused (the flat fallback and the existing note stay; this says which limit it was). */
export type WingRefusal = 'NOT_RECTILINEAR' | 'HOLES' | 'TOO_MANY_WINGS' | 'WING_TOO_NARROW' | 'DEGENERATE';

/** One rectangular wing of a winged roof (S1b). The rectangle is the wing's full extent on the outer face (no overhang), counter-clockwise. */
export interface RoofWing {
  rect: Vec2[];
  /** Unit vector of the ridge direction (home frame). */
  axis: Vec2;
  /** Extent along the ridge and across it (m). */
  length: number;
  width: number;
  /** Half the span the planes rise over: across / 2 for a gable (hip: half the shorter side). */
  halfSpan: number;
  /** Top of this wing's ridge in the home frame (eave + halfSpan x tan pitch). */
  ridgeY: number;
  ridge: [Vec2, Vec2];
  /** The largest wing (ties: the first in coordinate order). */
  main: boolean;
}

/** A crease of a winged roof where two faces meet at equal heights: `RIDGE` (convex: ridges and hips) or `VALLEY` (concave). Collinear creases are merged. */
export interface RoofCrease {
  kind: 'RIDGE' | 'VALLEY';
  a: Vec2;
  b: Vec2;
}

export interface RoofResult {
  patchId: string;
  levelId: string;
  requested: RoofType;
  /** What was built: the requested type, or `FLAT` after a refusal. */
  type: RoofType;
  fallback: boolean;
  pitchDeg: number;
  overhang: number;
  eaveY: number;
  /** Top of the ridge (GABLE / HIP / SHED high side) in the home frame; null for FLAT. */
  ridgeY: number | null;
  /** Thickness of the slab (vertical, m): `ENVELOPE_ROOF_THICKNESS`, or the level's cap thickness for FLAT. */
  thickness: number;
  /**
   * The roof footprint: the patch grown by the overhang (the union of the faces). A winged roof is built over the RECTIFIED plan: accepted or refused on
   * the mean-snapped plan, then pushed out so the scanned ring is inside it (never under the eave over the patch) as long as no line moves more than
   * `SNAP_DEVIATION` (0.15 m) beyond its mean line. So the footprint is the rectified plan grown by the overhang: no line more than 0.15 m beyond the
   * mean-snapped plan's, but, on a wall a few degrees off the grid, up to the wall's whole skew (about a quarter metre on a 10 m wall at 2 degrees)
   * wider than the patch grown at its low end. Over the cap the mean plan is used and the roof may dip up to about 0.15 m x tan(pitch) under the eave
   * there.
   * Nothing but the engine's own tests reads it today (the meshes use `cells`).
   */
  grown: MultiPoly2;
  /** The faces of the roof top, convex for GABLE / HIP and any simple ring for SHED / FLAT; they tile `grown`. */
  cells: RoofCell[];
  /** Parapet height on the patch's free runs (FLAT only), else null. */
  parapet: number | null;
  /** Where a pitched roof meets the ridge: the two ends (GABLE, and HIP: the longest ridge segment; a winged roof: the ridge of its highest wing, the one `ridgeY` is the height of); null otherwise. */
  ridgeLine: [Vec2, Vec2] | null;
  runs: RoofPatchRun[];
  notes: EnvelopeNote[];
  /**
   * S1b: the wings of a winged GABLE / HIP (a notched rectilinear plan split into rectangles, the roof the upper envelope of the wings); the
   * main wing first. Absent / null for every other roof. Its faces may step (a gable end standing over a lower slope): the mesh closes those.
   */
  wings?: RoofWing[] | null;
  /** S1b: ridges, hips and valleys of a winged roof (empty otherwise). */
  creases?: RoofCrease[];
  /** S1b: set when a winged roof was tried and refused: the flat fallback carries the old note and this says which limit it was. */
  wingRefusal?: WingRefusal | null;
}

// ───────────────────────────── meshes ─────────────────────────────

/** The material slots the engine knows; the web layer maps them to materials. */
export type EnvelopeSlot = 'skin' | 'plinth' | 'band' | 'frame' | 'glass' | 'reveal' | 'parapet' | 'guard' | 'roof' | 'soffit';

/** One draw call per material group and level (`ENVELOPE_SLOT_MATERIAL`). */
export type EnvelopeMaterialGroup = 'skin' | 'plinth' | 'band' | 'frame' | 'glass' | 'roof';

export const ENVELOPE_SLOT_MATERIAL: Readonly<Record<EnvelopeSlot, EnvelopeMaterialGroup>> = {
  skin: 'skin',
  reveal: 'skin',
  parapet: 'skin',
  plinth: 'plinth',
  band: 'band',
  soffit: 'band',
  frame: 'frame',
  guard: 'frame',
  glass: 'glass',
  roof: 'roof',
};

export type EnvelopeDetail = 'HIGH' | 'LOW';

export interface EnvelopeLevelMeshes {
  levelId: string;
  slots: Partial<Record<EnvelopeSlot, MeshData>>;
}

export interface EnvelopeMeshes {
  detail: EnvelopeDetail;
  levels: EnvelopeLevelMeshes[];
}

export interface EnvelopeStatsResult {
  triangles: number;
  /** Sum over the levels of the non-empty material groups. */
  drawCalls: number;
  /** The largest per-level draw call count (the spec budget is 6). */
  maxDrawCallsPerLevel: number;
}

/** What `HomeExterior` the envelope reads; a null one means derived defaults. */
export type EnvelopeExterior = HomeExterior | null | undefined;
