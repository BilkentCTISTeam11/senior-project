/**
 * LV-8 ADR-1 stage 1b: the design layer's pure engine. `resolveDesign` merges a design's `designZones` into a room's
 * facts (ADR §3.1-§3.3, used by `effectiveRoom`); `designLayerIssues` names what the layer cannot do (limits and dropped
 * zones, severity by baseline); `shiftDesignZones` is the frame shift of §6.1; `changedDesignZoneFamilies` is the
 * feature-flag change test (like `changedSkirting`).
 *
 * Rules that hold for every function here: nothing is mutated; a design only ever APPENDS to the room's lists (facts keep their
 * index and id); a zone that cannot apply is dropped from the effective room with a named code and stays in storage.
 */
import {
  CEILING_OPENING_LIMITS,
  DESIGN_ID_PREFIX,
  DESIGN_LIMITS,
  LIGHT_LINE_LIMITS,
  WALL_OPENING_LIMITS,
  kindAllowed,
  designZoneFamilies,
  designZoneFinish,
  designZoneVertexTotal,
  designZonesBytes,
  hasWallTreatment,
  isDesignZoneOfKind,
  type CeilingArea,
  type CeilingFrame,
  type CeilingOpening,
  type DesignZone,
  type MaterialRef,
  type RaisedArea,
  type RoomOpening,
  type WallOpening,
  type WallPanel,
  type WallRecess,
  WALL_TREATMENT_LIMITS,
  type RoomDocument,
  type RoomStructure,
  type RoomWall,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { resolveLightLines, type LightLineGeometry } from './lightLines';
import { apertureRectanglesOverlap } from './openings';
import { CEILING_MAX, RAISED_MAX, RAISED_MIN_AREA } from './areaLimits';
import { boundaryDistance, ceilingOpeningCorners, openingMeetsNonFlatCeiling, type CeilingOpeningEnv, type ResolvedCeilingOpening } from './ceilingOpenings';
import { cachedTriangles, normalizeHoleWinding, overlapPieces, regionArea, regionTriangles } from './areaRegion';
import { frameMaxDrop, frameOpenOf } from './frameProfile';
import { ceilingAreaRegion } from './ceilingRings';
import { roundPointInRoom } from './areaEdit';
import { convexPolygonsOverlap, distanceToBoundary, polygonsOverlapArea } from './geometry';
import { WALL_THICKNESS, type WallNiche } from './extrude';
import { NICHE_BACK, nicheDepthMax } from './wallThickness';
import { HEADROOM_EPSILON, MIN_HEADROOM } from './headroom';
import { ensureCounterClockwise, pointInPolygon, polygonArea, validatePolygon, wallsOf } from './polygon';
import { areaOutline, floorElevationAt, raisedRegion } from './raisedAreas';
import { isHangingWall, structureBottom, structureCorners } from './structures';

// ───────────────────────────── result types ─────────────────────────────

/** Why a zone (or the layer) cannot apply. WARN when stale, BLOCK when new or changed (see `designLayerIssues`). */
export type DesignIssueCode =
  | 'DESIGN_ZONE_ID_DUPLICATE'
  | 'DESIGN_ZONES_OVER_CAP'
  | 'DESIGN_VERTEX_LIMIT'
  | 'DESIGN_ZONES_TOO_LARGE'
  | 'DESIGN_ZONE_GEOMETRY'
  | 'DESIGN_ZONE_OUTSIDE_ROOM'
  | 'DESIGN_ZONE_OVERLAPS_FACT'
  | 'DESIGN_ZONE_OVERLAPS_ZONE'
  | 'DESIGN_ZONE_SPANS_LEVELS'
  | 'DESIGN_ZONE_SPANS_PLANES'
  | 'DESIGN_ZONE_ORPHAN'
  | 'DESIGN_FRAME_CONFLICT'
  | 'WALL_ZONE_BLOCKS_OPENING'
  | 'WALL_ZONE_NICHE_OVER_OPENING'
  | 'WALL_ZONE_NICHE_TOO_DEEP'
  | 'NEW_WALL_BLOCKS_OPENING'
  | 'NEW_WALL_OVERLAPS_SOLID'
  | 'JOINERY_OVERLAPS_JOINERY'
  | 'JOINERY_OVER_OPENING'
  | 'DESIGN_CEILING_CONCEPT_CONFLICT'
  | 'DESIGN_ZONE_PRODUCT_UNSUPPORTED'
  // LV-8g (spec §4): the skylight. HOST_UNSUPPORTED, OVERLAPS_AREA, OVERLAPS_CUT (two openings) and CLEARANCE drop the opening in `resolveDesign`;
  // STAIRWELL, NOT_TOP_STOREY and TOP_UNKNOWN come from the API's facts (`CeilingOpeningEnv`); ITEM and OVERLAPS_CUT (a spot) and PRODUCT_SIZE come from `validateScene`.
  | 'CEILING_OPENING_HOST_UNSUPPORTED'
  | 'CEILING_OPENING_OVERLAPS_AREA'
  | 'CEILING_OPENING_OVERLAPS_CUT'
  | 'CEILING_OPENING_CLEARANCE'
  | 'CEILING_OPENING_ITEM'
  | 'CEILING_OPENING_STAIRWELL'
  | 'CEILING_OPENING_NOT_TOP_STOREY'
  | 'CEILING_OPENING_TOP_UNKNOWN'
  | 'CEILING_OPENING_PRODUCT_SIZE'
  // LV-8f-4: the designed wall opening. Both drop the opening (scanned facts and designed solids win).
  | 'WALL_OPENING_OVERLAPS_OPENING'
  | 'WALL_OPENING_OVER_SOLID'
  // CV3-10 (spec §4.3): a recess of a wall treatment lining. Not a drop: the zone applies without that recess (details.recessId).
  | 'RECESS_OUTSIDE_ZONE'
  | 'RECESS_OVERLAP'
  | 'RECESS_TOO_DEEP'
  | 'RECESS_OVER_OPENING'
  | 'RECESS_NEEDS_LINING'
  // CV3-11 (spec §6): light lines (`lightLines.ts`), recess lighting extras (the recess applies; the extra is not drawn or priced) and
  // stair lights (`STAIR_LIGHT_DUPLICATE` here, the stair rules in `lightLines.ts`).
  | 'LIGHT_LINE_HOST_MISMATCH'
  | 'LIGHT_LINE_HOST_MISSING'
  | 'LIGHT_COVE_NEEDS_LIP'
  | 'LIGHT_COVE_DUPLICATE'
  | 'LIGHT_LINE_OVER_OPENING'
  | 'LIGHT_LINE_UNDER_FRAME'
  | 'LIGHT_LINE_AT_WALL'
  | 'LIGHT_LINE_LENGTH'
  | 'LIGHT_SLOT_CROSSES_PLANE'
  | 'RECESS_SHELF_LED_NO_SHELVES'
  | 'RECESS_BACKGLOW_WITH_FINISH'
  | 'STAIR_LIGHT_STAIR_MISSING'
  | 'STAIR_LIGHT_NO_WALL'
  | 'STAIR_LIGHT_DUPLICATE';

export interface DesignZoneIssue {
  code: DesignIssueCode;
  /** The zone it concerns; empty for a whole-layer limit. */
  zoneId: string;
  details?: Record<string, string | number>;
}

export interface ResolvedFloorFinish {
  zoneId: string;
  /** Counter-clockwise outline and clockwise holes (normalised). */
  polygon: Vec2[];
  holes: Vec2[][];
  /** Absolute height of the zone's top above the base floor (0 = a finish only). */
  elevation: number;
  finish: MaterialRef;
  /**
   * LV-8e A5: the level the finish lies on = the id of the raised area it lies wholly on (a scanned podium's id, or `dz:<zoneId>` of a
   * designed rise, including the zone's own rise); null = the base floor. `elevation` is that level's height.
   */
  level: string | null;
  /**
   * LV-8e: exact net area in m2 (outline minus holes, minus the footprint of every structure that reaches the floor, minus the finish-only
   * zones of `coveredBy`). 0 for nothing. This is what pricing and the paint suggestion use.
   */
  area: number;
  /**
   * LV-8e A5 layering exception: a designed rise's own finish applies only where no finish-only zone of the same level covers it. The ids of
   * those zones (the rise's finish gives up their area); empty for every other finish.
   */
  coveredBy: readonly string[];
}
/** LV-8e A2: a finish-only ceiling zone, wholly in one ceiling plane. */
export interface ResolvedCeilingZone {
  zoneId: string;
  /** Counter-clockwise outline and clockwise holes (normalised). */
  polygon: Vec2[];
  holes: Vec2[][];
  /** `flat` or `area:<index in the effective room's ceilingAreas>` (the plane model of `recessCeiling.ts`). */
  planeKey: string;
  /** The plane's height above the floor (m). */
  planeY: number;
  /** Exact net area in m2: outline minus holes, minus every structure footprint (a hanging wall included). */
  area: number;
  finish: MaterialRef;
}
export interface ResolvedCeilingFinish {
  zoneId: string;
  areaIds: string[];
  finish: MaterialRef;
}
export interface ResolvedWallZone {
  zoneId: string;
  wallId: string;
  wallIndex: number;
  from: number;
  to: number;
  /** Metres, clamped to the ceiling height; default full height. */
  top: number;
  /** LV-8f A3: the start height above the floor; absent = 0 (kept absent so a zone without it has the shape it always had). */
  bottom?: number;
  /** LV-8f §2.4: exact net area in m2 = span x (top - bottom) less the scanned openings (what pricing and the base reduction use). */
  area: number;
  finish?: MaterialRef;
  protrusion?: number;
  /** As stored. A niche deeper than `nicheMax` is kept and rendered at `nicheDepth` (§3.5). */
  niche?: number;
  /** The depth the niche is drawn and built at: `min(niche, nicheMax)`; present exactly when `niche` is. */
  nicheDepth?: number;
  /** CV3-10: the zone's relief panel, as stored (only on a lining; `wallTreatments.ts` builds its parts). */
  panel?: WallPanel;
  /** CV3-10: the recesses that apply, in stored order; one that fails a `RECESS_*` rule is left out (the zone still applies). Absent when none was stored. */
  recesses?: WallRecess[];
}
/**
 * LV-8f §3.4: a solid the design adds that is NOT a structure: every joinery box and a lining that does not span floor to ceiling. Placement
 * (`resolveFloorPlacement` `obstacles`) and validation (`JOINERY_ITEM_OVERLAP`, `JOINERY_RUN_OVERLAP`) read it through `designOf`.
 */
export interface DesignObstacle {
  zoneId: string;
  /** Counter-clockwise footprint in the room frame. */
  footprint: Vec2[];
  /**
   * Metres above the room's BASE floor the solid starts and ends. A joinery box stands on the level its footprint centre is on (spec §3.1:
   * `baseY` is relative to that level), so its figures include the podium or designed rise under it; a lining is measured from the base floor,
   * like every wall coordinate. (`ResolvedJoinery.baseY/topY` stay the stored, level-relative numbers.)
   */
  baseY: number;
  topY: number;
  kind: 'joinery' | 'lining';
}
export interface ResolvedJoinery {
  zoneId: string;
  wallId: string;
  wallIndex: number;
  type: string;
  /** Counter-clockwise footprint in the room frame. */
  footprint: Vec2[];
  baseY: number;
  topY: number;
  finish?: MaterialRef;
}
/** LV-8f-4: a designed wall opening that applied; the effective `RoomOpening` itself is `room.openings` entry `openingId` (`dz:<zoneId>`). */
export interface ResolvedWallOpening {
  zoneId: string;
  openingId: string;
  wallId: string;
  wallIndex: number;
  createdByItemId?: string;
}
export interface ResolvedStructureFinish {
  structureId: string;
  material: MaterialRef;
}

/** What the layer contributes beyond the merged room lists; read through `designOf` only. */
export interface ResolvedDesign {
  /** Floor finishes in zone order (zones of one level never overlap, A1; only a rise's own finish is covered by finish-only zones on it, A5). */
  floorFinishes: readonly ResolvedFloorFinish[];
  ceilingFinishes: readonly ResolvedCeilingFinish[];
  /** LV-8e: the finish-only ceiling zones that applied, in array order (they never overlap, A1). */
  ceilingZones: readonly ResolvedCeilingZone[];
  wallZones: readonly ResolvedWallZone[];
  joinery: readonly ResolvedJoinery[];
  /** LV-8f: joinery boxes and partial linings, for placement and validation (empty without them). */
  obstacles: readonly DesignObstacle[];
  /** LV-8g: the skylights that applied (checked against the merged room), each with its plan outline; feeds `ceilingOpeningHoles`. */
  ceilingOpenings: readonly ResolvedCeilingOpening[];
  /** LV-8f-4: the designed wall openings that applied, in array order (each is also appended to the merged room's `openings`). */
  wallOpenings: readonly ResolvedWallOpening[];
  /** CV3-11: the light lines that applied, with their strips, profile and wash in the merged room (`lightLines.ts`). */
  lightLines: readonly LightLineGeometry[];
  /** The effective finish of every synthetic structure a design added (`NEW_WALL`). */
  structureFinishes: readonly ResolvedStructureFinish[];
  /** Dropped zones and why. NOT drops: `WALL_ZONE_NICHE_TOO_DEEP` keeps the zone (rendered clamped) and only reports; the `RECESS_*` codes keep the zone without that recess (or, for the two lighting-extra codes, keep the recess). */
  conflicts: readonly DesignZoneIssue[];
}

export const EMPTY_DESIGN: ResolvedDesign = Object.freeze({
  floorFinishes: Object.freeze([]) as readonly ResolvedFloorFinish[],
  ceilingFinishes: Object.freeze([]) as readonly ResolvedCeilingFinish[],
  ceilingZones: Object.freeze([]) as readonly ResolvedCeilingZone[],
  wallZones: Object.freeze([]) as readonly ResolvedWallZone[],
  joinery: Object.freeze([]) as readonly ResolvedJoinery[],
  obstacles: Object.freeze([]) as readonly DesignObstacle[],
  ceilingOpenings: Object.freeze([]) as readonly ResolvedCeilingOpening[],
  wallOpenings: Object.freeze([]) as readonly ResolvedWallOpening[],
  structureFinishes: Object.freeze([]) as readonly ResolvedStructureFinish[],
  lightLines: Object.freeze([]) as readonly LightLineGeometry[],
  conflicts: Object.freeze([]) as readonly DesignZoneIssue[],
});

// ───────────────────────────── geometry helpers ─────────────────────────────

/** ADR §3.3: "wholly inside the outline within 1 mm". */
const OUTSIDE_TOLERANCE = 0.001;
/** A wall zone may run to the wall's end within a millimetre. */
const SPAN_TOLERANCE = 0.001;
/** LV-8f A1: two zones of one wall overlap from 1 cm2 (rectangles in the wall frame). */
const WALL_OVERLAP_MIN = 1e-4;
/** LV-8f: footprint overlaps below 1 cm2 (a new wall against a scanned structure, two joinery boxes) are rounding, not a clash. */
const STRUCTURE_OVERLAP_MIN = 1e-4;
/** LV-8f §3.4: a new wall this close (m) to a scanned door or window on a room wall is refused. */
const NEW_WALL_OPENING_MARGIN = 0.05;
/** LV-8f A6: the default wall body the shell draws (a wall without its own stored `thickness`, LV-8k) and the back wall a niche leaves. */
export const WALL_BODY = WALL_THICKNESS;
export const NICHE_BACK_WALL = NICHE_BACK;
/**
 * LV-8f A6 / §3.5, LV-8k: the deepest niche of a wall = ITS body (`wallThicknessOf`, 0.10 unless the room stores a thickness for it) less the
 * 2 cm back wall, capped by the schema's niche bound: 0.08 m on a default wall, 0.23 m on a 25 cm wall. ONE function: every reader of the
 * body depth of a niche goes through it.
 */
export function nicheMax(room: Pick<RoomDocument, 'floorPolygon'> & { walls?: readonly Pick<RoomWall, 'thickness'>[] | undefined }, wallIndex: number): number {
  return nicheDepthMax(room, wallIndex);
}
/** Overlap of a span / box with a scanned opening counts above this length or height (m). */
const OPENING_TOLERANCE = 0.001;

function properCross(a: Vec2, b: Vec2, p: Vec2, q: Vec2): boolean {
  const o = (u: Vec2, v: Vec2, w: Vec2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const d1 = o(p, q, a), d2 = o(p, q, b), d3 = o(a, b, p), d4 = o(a, b, q);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

const insideWithin = (p: Vec2, room: readonly Vec2[]): boolean => pointInPolygon(p, room) || distanceToBoundary(p, room) <= OUTSIDE_TOLERANCE;

/**
 * Whether a ring lies wholly inside the room outline, a millimetre of slack allowed (no boolean ops exist, so: every vertex
 * inside or within 1 mm, and no ring edge properly crossing a room edge). An edge that starts or ends on the outline is only
 * checked at its midpoint, so a zone flush against a wall is not refused for rounding.
 */
export function ringInsideRoom(ring: readonly Vec2[], room: readonly Vec2[]): boolean {
  for (const p of ring) if (!insideWithin(p, room)) return false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    if (distanceToBoundary(a, room) <= OUTSIDE_TOLERANCE || distanceToBoundary(b, room) <= OUTSIDE_TOLERANCE) {
      if (!insideWithin([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], room)) return false;
      continue;
    }
    for (let j = 0; j < room.length; j++) if (properCross(a, b, room[j]!, room[(j + 1) % room.length]!)) return false;
  }
  return true;
}

/** A usable ring: three or more distinct vertices, simple, at least 0.01 m². */
const validRing = (ring: readonly Vec2[]): boolean => ring.length >= 3 && validatePolygon(ring).length === 0;

const boxOf = (ring: readonly Vec2[]) => {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
};

const overlapArea = (a: readonly Vec2[][], b: readonly Vec2[][]): number => overlapPieces(a, b).reduce((sum, piece) => sum + polygonArea(piece), 0);

type Box = ReturnType<typeof boxOf>;
const boxesApart = (a: Box, b: Box): boolean => a.maxX <= b.minX || b.maxX <= a.minX || a.maxZ <= b.minZ || b.maxZ <= a.minZ;
/** Exact overlap area of two triangulated regions (bounding boxes reject the far pairs first). */
const overlapOf = (ta: readonly Vec2[][], ba: Box, tb: readonly Vec2[][], bb: Box): number => (boxesApart(ba, bb) ? 0 : overlapArea(ta, tb));

/** Overlaps below this are slivers (the same 0.05 m2 as every other zone rule). */
const OVERLAP_MIN = RAISED_MIN_AREA;
/**
 * How a candidate region (`tris`, area `size`) lies against a reference region: 'whole' (all of it, to within a sliver), 'none' (a sliver at
 * most) or 'part'. A candidate smaller than a sliver itself counts as whole when most of it is covered.
 */
function liesOn(overlap: number, size: number): 'whole' | 'none' | 'part' {
  const eps = Math.min(OVERLAP_MIN, size / 2);
  if (size - overlap < eps) return 'whole';
  if (overlap < eps) return 'none';
  return 'part';
}

/** `groupId` is display-only and `GROUP_ID_PATTERN` allows 40 characters; a zone id may have 64. */
const groupIdOf = (zoneId: string): string => zoneId.slice(0, 40);

const m = (n: number): number => Math.round(n * 1e6) / 1e6;

/** A point `s` metres along a wall and `d` metres into the room, millimetre-rounded (the footprint of a lining, a box, a margin). */
const onWall = (wall: { start: Vec2; dir: Vec2; inwardNormal: Vec2 }, s: number, d: number): Vec2 => [
  m(wall.start[0] + wall.dir[0] * s + wall.inwardNormal[0] * d),
  m(wall.start[1] + wall.dir[1] * s + wall.inwardNormal[1] * d),
];

// ───────────────────────────── resolve ─────────────────────────────

/**
 * Merges `zones` into `room` (ADR §3.1). Returns a NEW room object (the lists a design does not touch are reused by identity) and
 * the layer data readers need. Never mutates its inputs. With no zones, use `effectiveRoom` (it returns the room itself).
 */
export function resolveDesign(room: RoomDocument, zones: readonly DesignZone[]): { room: RoomDocument; design: ResolvedDesign } {
  const polygon = room.floorPolygon;
  const walls = wallsOf(polygon);
  // Wall ids are trusted only while they match the polygon edge for edge (the `reconcileWallIds` rule); a stale list keys nothing.
  const wallIndexOf = (wallId: string): number => (room.walls && room.walls.length === polygon.length ? room.walls.findIndex((w) => w.id === wallId) : -1);
  const conflicts: DesignZoneIssue[] = [];
  const drop = (code: DesignIssueCode, zoneId: string, details?: Record<string, string | number>): void => {
    conflicts.push({ code, zoneId, ...(details ? { details } : {}) });
  };

  const addedRaised: RaisedArea[] = [];
  const raisedRegions: { id: string; tris: Vec2[][] }[] = [];
  const addedCeiling: CeilingArea[] = [];
  const addedStructures: RoomStructure[] = [];
  let frame: CeilingFrame | undefined;
  let frameZoneId: string | undefined;
  const floorFinishes: ResolvedFloorFinish[] = [];
  const floorCandidates: { zoneId: string; outline: Vec2[]; holes: Vec2[][]; finish: MaterialRef; rise: number | null }[] = [];
  const ceilingCandidates: { zoneId: string; outline: Vec2[]; holes: Vec2[][]; finish: MaterialRef }[] = [];
  const ceilingZones: ResolvedCeilingZone[] = [];
  const ceilingFinishes: ResolvedCeilingFinish[] = [];
  const wallZones: ResolvedWallZone[] = [];
  const joinery: ResolvedJoinery[] = [];
  const obstacles: DesignObstacle[] = [];
  const acceptedWallRects: { zoneId: string; wallIndex: number; from: number; to: number; bottom: number; top: number }[] = [];
  /** Collected in the loop, checked after it against the merged room (a ceiling preset later in the array is already an area then). */
  const openingCandidates: CeilingOpening[] = [];
  /** LV-8f-4: designed wall openings, checked after the loop so designed solids win whatever the array order. */
  const wallOpeningCandidates: WallOpening[] = [];
  const solidWallRects: { zoneId: string; wallIndex: number; from: number; to: number; bottom: number; top: number }[] = [];
  const newWallBoxes: { zoneId: string; structure: RoomStructure; corners: Vec2[] }[] = [];
  const structureFinishes: ResolvedStructureFinish[] = [];
  const seen = new Set<string>();

  const openingsOn = (wallIndex: number) => room.openings.filter((o) => o.wallIndex === wallIndex);
  const alongOverlaps = (from: number, to: number, o: { offset: number; width: number }): boolean =>
    Math.min(to, o.offset + o.width) - Math.max(from, o.offset) > OPENING_TOLERANCE;

  for (const zone of zones) {
    if (seen.has(zone.id)) {
      drop('DESIGN_ZONE_ID_DUPLICATE', zone.id);
      continue;
    }
    seen.add(zone.id);

    if (isDesignZoneOfKind(zone, 'FLOOR_ZONE')) {
      const outline = ensureCounterClockwise(zone.polygon);
      const holes = normalizeHoleWinding(zone.holes);
      if (!validRing(outline) || holes.some((h) => !validRing(h) || h.some((p) => !pointInPolygon(p, outline)))) {
        drop('DESIGN_ZONE_GEOMETRY', zone.id);
        continue;
      }
      if (!ringInsideRoom(outline, polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      if (zone.elevation !== undefined) {
        // The room's own rise rules (`validateRaisedAreas`): 0.02-1.00 m, 1.80 m headroom left under the ceiling.
        if (zone.elevation < 0.02 || room.ceilingHeight - zone.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
          drop('DESIGN_ZONE_GEOMETRY', zone.id, { elevation: zone.elevation, ceilingHeight: room.ceilingHeight });
          continue;
        }
        const tris = regionTriangles({ outline, holes });
        // ADR §3.2 rule 3: facts win. A designed rise overlapping a scanned podium by 0.05 m² or more is refused.
        const fact = room.raisedAreas.find((a) => overlapArea(tris, cachedTriangles(a, () => raisedRegion(a))) >= RAISED_MIN_AREA);
        if (fact) {
          drop('DESIGN_ZONE_OVERLAPS_FACT', zone.id, { areaId: fact.id });
          continue;
        }
        // Not in the ADR: two designed rises at different heights over the same floor are not a level model; the earlier wins.
        const other = raisedRegions.find((r) => overlapArea(tris, r.tris) >= RAISED_MIN_AREA);
        if (other) {
          drop('DESIGN_ZONE_OVERLAPS_ZONE', zone.id, { otherZoneId: other.id });
          continue;
        }
        if (room.raisedAreas.length + addedRaised.length >= RAISED_MAX) {
          drop('DESIGN_ZONES_OVER_CAP', zone.id, { list: 'raisedAreas', limit: RAISED_MAX });
          continue;
        }
        const box = boxOf(outline);
        addedRaised.push({
          id: `${DESIGN_ID_PREFIX}${zone.id}`,
          x: m(box.minX),
          z: m(box.minZ),
          width: m(box.maxX - box.minX),
          depth: m(box.maxZ - box.minZ),
          elevation: zone.elevation,
          polygon: outline,
          ...(holes.length ? { holes } : {}),
          groupId: groupIdOf(zone.id),
        });
        raisedRegions.push({ id: zone.id, tris });
      }
      // LV-8e: the level, overlap and area rules need every rise (and the merged room), so finishes are settled in a second pass below.
      if (zone.finish) floorCandidates.push({ zoneId: zone.id, outline, holes, finish: zone.finish, rise: zone.elevation !== undefined ? zone.elevation : null });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'CEILING_ZONE')) {
      const outline = ensureCounterClockwise(zone.polygon);
      const holes = normalizeHoleWinding(zone.holes);
      if (!validRing(outline) || holes.some((h) => !validRing(h) || h.some((p) => !pointInPolygon(p, outline)))) {
        drop('DESIGN_ZONE_GEOMETRY', zone.id);
        continue;
      }
      if (!ringInsideRoom(outline, polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      ceilingCandidates.push({ zoneId: zone.id, outline, holes, finish: zone.finish });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'CEILING_PRESET')) {
      const rings = zone.areas.map((a) => areaOutline(a));
      if (rings.some((r) => !ringInsideRoom(r, polygon))) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      if (room.ceilingAreas.length + addedCeiling.length + zone.areas.length > CEILING_MAX) {
        drop('DESIGN_ZONES_OVER_CAP', zone.id, { list: 'ceilingAreas', limit: CEILING_MAX });
        continue;
      }
      // §3.1: the frame applies only if the room has none; the preset's areas still apply when it conflicts.
      if (zone.frame) {
        if (room.ceilingFrame || frame) drop('DESIGN_FRAME_CONFLICT', zone.id);
        else {
          frame = zone.frame;
          frameZoneId = zone.id;
        }
      }
      const ids: string[] = [];
      zone.areas.forEach((area, n) => {
        const id = `${DESIGN_ID_PREFIX}${zone.id}:${n}`;
        ids.push(id);
        addedCeiling.push({ ...area, id, groupId: groupIdOf(zone.id) });
      });
      if (zone.finish) ceilingFinishes.push({ zoneId: zone.id, areaIds: ids, finish: zone.finish });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'WALL_ZONE')) {
      const wallIndex = wallIndexOf(zone.wallId);
      const wall = walls[wallIndex];
      if (!wall) {
        drop('DESIGN_ZONE_ORPHAN', zone.id, { wallId: zone.wallId });
        continue;
      }
      if (zone.to > wall.length + SPAN_TOLERANCE) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id, { wallId: zone.wallId });
        continue;
      }
      const top = Math.min(zone.top ?? room.ceilingHeight, room.ceilingHeight);
      const bottom = zone.bottom ?? 0;
      // LV-8f A3: `bottom` below `top` (after the ceiling clamp), else nothing is left of the zone.
      if (!(bottom < top - OPENING_TOLERANCE)) {
        drop('DESIGN_ZONE_GEOMETRY', zone.id, { bottom, top });
        continue;
      }
      const openingHit = (o: { offset: number; width: number; sillHeight: number; height: number }): boolean =>
        alongOverlaps(zone.from, zone.to, o) && Math.min(top, o.sillHeight + o.height) - Math.max(bottom, o.sillHeight) > OPENING_TOLERANCE;
      // LV-8f A1: zones of one wall never overlap as rectangles in the wall frame (>= 1 cm2); the earlier zone in array order wins.
      const clash = acceptedWallRects.find((r) => {
        const along = Math.min(zone.to, r.to) - Math.max(zone.from, r.from);
        const up = Math.min(top, r.top) - Math.max(bottom, r.bottom);
        return r.wallIndex === wallIndex && along > 0 && up > 0 && along * up >= WALL_OVERLAP_MIN;
      });
      if (clash) {
        drop('DESIGN_ZONE_OVERLAPS_ZONE', zone.id, { otherZoneId: clash.zoneId, wallId: zone.wallId });
        continue;
      }
      let footprint: Vec2[] | undefined;
      if (zone.protrusion !== undefined) {
        // §3.3: a lining over a scanned door or window is dropped, never a hole in the facts.
        const blocked = openingsOn(wallIndex).find(openingHit);
        if (blocked) {
          drop('WALL_ZONE_BLOCKS_OPENING', zone.id, { openingId: blocked.id });
          continue;
        }
        footprint = [onWall(wall, zone.from, 0), onWall(wall, zone.to, 0), onWall(wall, zone.to, zone.protrusion), onWall(wall, zone.from, zone.protrusion)];
        if (!ringInsideRoom(footprint, polygon)) {
          drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id, { wallId: zone.wallId });
          continue;
        }
      }
      let nicheDepth: number | undefined;
      if (zone.niche !== undefined) {
        // §3.1: a niche over a scanned door or window is refused (same test as the lining).
        const blocked = openingsOn(wallIndex).find(openingHit);
        if (blocked) {
          drop('WALL_ZONE_NICHE_OVER_OPENING', zone.id, { openingId: blocked.id });
          continue;
        }
        // §3.5: deeper than the cap is a BLOCK for new/changed content and a WARNING for a stored zone (`designLayerIssues`); either way it
        // renders clamped, so the zone is KEPT here (the one `conflicts` entry that is not a drop).
        const cap = nicheMax(room, wallIndex);
        nicheDepth = Math.min(zone.niche, cap);
        if (zone.niche > cap + 1e-9) conflicts.push({ code: 'WALL_ZONE_NICHE_TOO_DEEP', zoneId: zone.id, details: { niche: zone.niche, max: cap } });
      }
      // CV3-10 §4.3: each recess is checked on its own; a failing one is reported (`RECESS_*`, details.recessId) and left out, the lining stays.
      let recesses: WallRecess[] | undefined;
      if (zone.recesses !== undefined && zone.protrusion !== undefined) {
        const L = WALL_TREATMENT_LIMITS;
        const protrusion = zone.protrusion;
        recesses = [];
        for (const recess of zone.recesses) {
          const refuse = (code: DesignIssueCode, details: Record<string, string | number> = {}): void => {
            conflicts.push({ code, zoneId: zone.id, details: { recessId: recess.id, ...details } });
          };
          if (protrusion < L.recessMinLining - 1e-9) refuse('RECESS_NEEDS_LINING', { protrusion, min: L.recessMinLining });
          else if (recess.depth > protrusion - L.recessBackBoard + 1e-9) refuse('RECESS_TOO_DEEP', { depth: recess.depth, max: m(protrusion - L.recessBackBoard) });
          else if (
            recess.from < zone.from + L.recessMargin - 1e-9 || recess.to > zone.to - L.recessMargin + 1e-9 ||
            recess.bottom < bottom + L.recessMargin - 1e-9 || recess.top > top - L.recessMargin + 1e-9
          )
            refuse('RECESS_OUTSIDE_ZONE');
          else {
            const hit = openingsOn(wallIndex).find(
              (o) => Math.min(recess.to, o.offset + o.width) - Math.max(recess.from, o.offset) > -L.recessMargin &&
                Math.min(recess.top, o.sillHeight + o.height) - Math.max(recess.bottom, o.sillHeight) > -L.recessMargin,
            );
            // Rectangles closer than the margin on both axes overlap (5 cm of lining stays between two recesses).
            const other = recesses.find(
              (r) => Math.min(recess.to, r.to) - Math.max(recess.from, r.from) > -L.recessMargin + 1e-9 &&
                Math.min(recess.top, r.top) - Math.max(recess.bottom, r.bottom) > -L.recessMargin + 1e-9,
            );
            if (hit) refuse('RECESS_OVER_OPENING', { openingId: hit.id });
            else if (other) refuse('RECESS_OVERLAP', { otherRecessId: other.id });
            else {
              recesses.push(recess);
              // CV3-11 §4.6: the recess stays; only the extra is refused (`ledRuns` and the price skip it).
              if (recess.ledShelves === true && !recess.shelves) refuse('RECESS_SHELF_LED_NO_SHELVES');
              if (recess.backGlow === true && recess.backFinish !== undefined) refuse('RECESS_BACKGLOW_WITH_FINISH');
            }
          }
        }
      }
      acceptedWallRects.push({ zoneId: zone.id, wallIndex, from: zone.from, to: zone.to, bottom, top });
      // LV-8f-4: only a lining or a niche is a solid for a designed opening (a finish-only zone is paint).
      if (zone.protrusion !== undefined || zone.niche !== undefined) solidWallRects.push({ zoneId: zone.id, wallIndex, from: zone.from, to: zone.to, bottom, top });
      if (footprint && zone.protrusion !== undefined) {
        if (bottom <= OPENING_TOLERANCE && top >= room.ceilingHeight - OPENING_TOLERANCE) {
          // Floor to ceiling: a real structure (collision, skirting, floor and ceiling area). The room POLYGON is never changed.
          const length = zone.to - zone.from;
          const along = (zone.from + zone.to) / 2;
          addedStructures.push({
            id: `${DESIGN_ID_PREFIX}${zone.id}`,
            kind: 'WALL',
            shape: 'RECT',
            x: m(wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (zone.protrusion / 2)),
            z: m(wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (zone.protrusion / 2)),
            width: length,
            depth: zone.protrusion,
            rotationY: Math.atan2(-wall.dir[1], wall.dir[0]),
          });
        } else {
          // §3.1: a lining that does not span floor to ceiling is not a structure; it blocks placement through `obstacles` with its y range.
          obstacles.push({ zoneId: zone.id, footprint, baseY: bottom, topY: top, kind: 'lining' });
        }
      }
      // Net wall area: span x height less the scanned openings' overlap (axis-aligned in the wall frame); openings of one wall do not overlap.
      const holes = openingsOn(wallIndex).reduce(
        (sum, o) => sum + Math.max(0, Math.min(zone.to, o.offset + o.width) - Math.max(zone.from, o.offset)) * Math.max(0, Math.min(top, o.sillHeight + o.height) - Math.max(bottom, o.sillHeight)),
        0,
      );
      wallZones.push({
        zoneId: zone.id,
        wallId: zone.wallId,
        wallIndex,
        from: zone.from,
        to: zone.to,
        top,
        ...(bottom > 0 ? { bottom } : {}),
        area: m(Math.max(0, (zone.to - zone.from) * (top - bottom) - holes)),
        ...(zone.finish ? { finish: zone.finish } : {}),
        ...(zone.protrusion !== undefined ? { protrusion: zone.protrusion } : {}),
        ...(zone.niche !== undefined ? { niche: zone.niche, nicheDepth: nicheDepth! } : {}),
        ...(zone.panel !== undefined && zone.protrusion !== undefined ? { panel: zone.panel } : {}),
        ...(recesses !== undefined ? { recesses } : {}),
      });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'NEW_WALL')) {
      const structure: RoomStructure = {
        id: `${DESIGN_ID_PREFIX}${zone.id}`,
        kind: 'WALL',
        shape: 'RECT',
        x: zone.x,
        z: zone.z,
        width: zone.width,
        depth: zone.depth,
        rotationY: zone.rotationY,
        ...(zone.drop !== undefined ? { drop: zone.drop } : {}),
      };
      const corners = structureCorners(structure);
      if (!ringInsideRoom(corners, polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      // §3.4: a new wall within 5 cm of a scanned door or window on a room wall (a hanging wall passes above a lower opening).
      const bottomOfNew = structureBottom(structure, room.ceilingHeight);
      const nearOpening = room.openings.find((o) => {
        const w = walls[o.wallIndex];
        if (!w || (isHangingWall(structure) && bottomOfNew >= o.sillHeight + o.height - OPENING_TOLERANCE)) return false;
        const a = o.offset - NEW_WALL_OPENING_MARGIN, b = o.offset + o.width + NEW_WALL_OPENING_MARGIN;
        return convexPolygonsOverlap(corners, [onWall(w, a, -NEW_WALL_OPENING_MARGIN), onWall(w, b, -NEW_WALL_OPENING_MARGIN), onWall(w, b, NEW_WALL_OPENING_MARGIN), onWall(w, a, NEW_WALL_OPENING_MARGIN)]);
      });
      if (nearOpening) {
        drop('NEW_WALL_BLOCKS_OPENING', zone.id, { openingId: nearOpening.id });
        continue;
      }
      // §3.4: a new wall crossing a scanned column or interior wall is a fact conflict naming the structure.
      const crossed = (room.structures ?? []).find((fact) => !fact.id.startsWith(DESIGN_ID_PREFIX) && polygonsOverlapArea(structureCorners(fact), corners) >= STRUCTURE_OVERLAP_MIN);
      if (crossed) {
        drop('DESIGN_ZONE_OVERLAPS_FACT', zone.id, { structureId: crossed.id });
        continue;
      }
      // A new wall never overlaps another new wall, a floor-to-ceiling lining accepted before it, or a joinery box (the earlier wins).
      const solid =
        addedStructures.find((st) => polygonsOverlapArea(structureCorners(st), corners) >= STRUCTURE_OVERLAP_MIN) ??
        joinery.find((j) => polygonsOverlapArea(j.footprint, corners) >= STRUCTURE_OVERLAP_MIN);
      if (solid) {
        drop('NEW_WALL_OVERLAPS_SOLID', zone.id, { otherZoneId: 'id' in solid ? solid.id.slice(DESIGN_ID_PREFIX.length) : solid.zoneId });
        continue;
      }
      addedStructures.push(structure);
      newWallBoxes.push({ zoneId: zone.id, structure, corners });
      if (zone.finish) structureFinishes.push({ structureId: structure.id, material: zone.finish });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'JOINERY')) {
      const wallIndex = wallIndexOf(zone.wallId);
      const wall = walls[wallIndex];
      if (!wall) {
        drop('DESIGN_ZONE_ORPHAN', zone.id, { wallId: zone.wallId });
        continue;
      }
      if (zone.to > wall.length + SPAN_TOLERANCE) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id, { wallId: zone.wallId });
        continue;
      }
      if (zone.baseY + zone.height > room.ceilingHeight + 1e-6) {
        drop('DESIGN_ZONE_GEOMETRY', zone.id, { ceilingHeight: room.ceilingHeight });
        continue;
      }
      const footprint = [onWall(wall, zone.from, 0), onWall(wall, zone.to, 0), onWall(wall, zone.to, zone.depth), onWall(wall, zone.from, zone.depth)];
      if (!ringInsideRoom(footprint, polygon)) {
        drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
        continue;
      }
      const over = openingsOn(wallIndex).find(
        (o) => alongOverlaps(zone.from, zone.to, o) && Math.min(zone.baseY + zone.height, o.sillHeight + o.height) - Math.max(zone.baseY, o.sillHeight) > OPENING_TOLERANCE,
      );
      if (over) {
        drop('JOINERY_OVER_OPENING', zone.id, { openingId: over.id });
        continue;
      }
      // §3.4: two boxes overlapping in footprint AND height range: the earlier wins.
      const topY = zone.baseY + zone.height;
      const twin = joinery.find((j) => Math.min(topY, j.topY) - Math.max(zone.baseY, j.baseY) > OPENING_TOLERANCE && polygonsOverlapArea(footprint, j.footprint) >= STRUCTURE_OVERLAP_MIN);
      if (twin) {
        drop('JOINERY_OVERLAPS_JOINERY', zone.id, { otherZoneId: twin.zoneId });
        continue;
      }
      // ... and the other way round: a box over a new wall or a lining accepted before it.
      const hitWall = addedStructures.find((st) => polygonsOverlapArea(structureCorners(st), footprint) >= STRUCTURE_OVERLAP_MIN);
      if (hitWall) {
        drop('NEW_WALL_OVERLAPS_SOLID', zone.id, { otherZoneId: hitWall.id.slice(DESIGN_ID_PREFIX.length) });
        continue;
      }
      joinery.push({
        zoneId: zone.id,
        wallId: zone.wallId,
        wallIndex,
        type: zone.type,
        footprint,
        baseY: zone.baseY,
        topY,
        ...(zone.finish ? { finish: zone.finish } : {}),
      });
      // `productId` (reserved for CV3/modular) is carried in storage only: ignored here and never priced (spec §3.1, owner answer 2).
      obstacles.push({ zoneId: zone.id, footprint, baseY: zone.baseY, topY, kind: 'joinery' });
      solidWallRects.push({ zoneId: zone.id, wallIndex, from: zone.from, to: zone.to, bottom: zone.baseY, top: topY });
      continue;
    }

    if (isDesignZoneOfKind(zone, 'WALL_OPENING')) {
      wallOpeningCandidates.push(zone);
      continue;
    }

    if (isDesignZoneOfKind(zone, 'CEILING_OPENING')) {
      // LV-8g: a design adds no list entry to the room; it is checked in the pass after the merge and read through `designOf(room).ceilingOpenings`.
      openingCandidates.push(zone);
    }
    // An unknown kind (ADR §5.5) is kept in storage and ignored here.
  }

  // ───── LV-8f-4: designed wall openings (frame-only), after every solid so a new opening never deletes an earlier choice ─────
  const addedOpenings: RoomOpening[] = [];
  const wallOpenings: ResolvedWallOpening[] = [];
  const WO = WALL_OPENING_LIMITS;
  const inRange = (n: number, lo: number, hi: number): boolean => Number.isFinite(n) && n >= lo - 1e-9 && n <= hi + 1e-9;
  for (const zone of wallOpeningCandidates) {
    const wallIndex = wallIndexOf(zone.wallId);
    const wall = walls[wallIndex];
    if (!wall) {
      drop('DESIGN_ZONE_ORPHAN', zone.id, { wallId: zone.wallId });
      continue;
    }
    // The schema holds the structure; these bounds guard plain data and stored garbage (never thrown).
    const sill = zone.sillHeight;
    if ((zone.type !== 'WINDOW' && zone.type !== 'DOOR') || !inRange(zone.width, WO.minWidth, WO.maxWidth) || !inRange(zone.height, WO.minHeight, WO.maxHeight) || !inRange(sill, 0, WO.maxSill) || !Number.isFinite(zone.along)) {
      drop('DESIGN_ZONE_GEOMETRY', zone.id, { reason: 'opening-size' });
      continue;
    }
    if (sill + zone.height > room.ceilingHeight + 1e-6) {
      drop('DESIGN_ZONE_GEOMETRY', zone.id, { reason: 'above-ceiling', ceilingHeight: room.ceilingHeight });
      continue;
    }
    const offset = zone.along - zone.width / 2;
    if (offset < -SPAN_TOLERANCE || offset + zone.width > wall.length + SPAN_TOLERANCE) {
      drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id, { wallId: zone.wallId });
      continue;
    }
    const opening: RoomOpening = {
      id: `${DESIGN_ID_PREFIX}${zone.id}`,
      wallIndex,
      type: zone.type,
      width: zone.width,
      height: zone.height,
      sillHeight: sill,
      offset: m(Math.max(0, offset)),
      swing: zone.swing ?? 'NONE',
      ...(zone.openingKind !== undefined && kindAllowed(zone.openingKind, zone.type) ? { kind: zone.openingKind } : {}),
    };
    // Scanned facts win, then the earlier designed opening (touching edge to edge is fine).
    const clash = [...room.openings, ...addedOpenings].find((o) => o.wallIndex === wallIndex && apertureRectanglesOverlap(o, opening));
    if (clash) {
      drop('WALL_OPENING_OVERLAPS_OPENING', zone.id, { otherId: clash.id });
      continue;
    }
    // Designed solids (lining, niche, joinery, new wall) within the 5 cm margin along the wall.
    const a = opening.offset - WO.solidMargin, b = opening.offset + opening.width + WO.solidMargin;
    const top = sill + opening.height;
    const solid =
      solidWallRects.find((r) => r.wallIndex === wallIndex && Math.min(b, r.to) - Math.max(a, r.from) > OPENING_TOLERANCE && Math.min(top, r.top) - Math.max(sill, r.bottom) > OPENING_TOLERANCE) ??
      newWallBoxes.find((nw) => {
        if (isHangingWall(nw.structure) && structureBottom(nw.structure, room.ceilingHeight) >= top - OPENING_TOLERANCE) return false;
        const M = NEW_WALL_OPENING_MARGIN;
        return convexPolygonsOverlap(nw.corners, [onWall(wall, a, -M), onWall(wall, b, -M), onWall(wall, b, M), onWall(wall, a, M)]);
      });
    if (solid) {
      drop('WALL_OPENING_OVER_SOLID', zone.id, { otherZoneId: solid.zoneId });
      continue;
    }
    addedOpenings.push(opening);
    wallOpenings.push({ zoneId: zone.id, openingId: opening.id, wallId: zone.wallId, wallIndex, ...(zone.createdByItemId !== undefined ? { createdByItemId: zone.createdByItemId } : {}) });
  }
  // A finish-only wall zone loses the area of a designed opening in it, like a scanned one (linings and niches cannot overlap an opening).
  if (addedOpenings.length)
    wallZones.forEach((z, i) => {
      if (z.protrusion !== undefined || z.niche !== undefined) return;
      const cut = addedOpenings
        .filter((o) => o.wallIndex === z.wallIndex)
        .reduce((sum, o) => sum + Math.max(0, Math.min(z.to, o.offset + o.width) - Math.max(z.from, o.offset)) * Math.max(0, Math.min(z.top, o.sillHeight + o.height) - Math.max(z.bottom ?? 0, o.sillHeight)), 0);
      if (cut > 0) wallZones[i] = { ...z, area: m(Math.max(0, z.area - cut)) };
    });

  const merged: RoomDocument = {
    ...room,
    ...(addedOpenings.length ? { openings: [...room.openings, ...addedOpenings] } : {}),
    ...(addedRaised.length ? { raisedAreas: [...room.raisedAreas, ...addedRaised] } : {}),
    ...(addedCeiling.length ? { ceilingAreas: [...room.ceilingAreas, ...addedCeiling] } : {}),
    ...(addedStructures.length ? { structures: [...(room.structures ?? []), ...addedStructures] } : {}),
    ...(frame ? { ceilingFrame: frame } : {}),
  };

  // ───── LV-8g: skylights, checked against the merged room (designed areas and a designed frame count; spec §4.1) ─────
  const ceilingOpenings: ResolvedCeilingOpening[] = [];
  const OL = CEILING_OPENING_LIMITS;
  const sideOk = (n: number): boolean => Number.isFinite(n) && n >= OL.minSide - 1e-9 && n <= OL.maxSide + 1e-9;
  for (const zone of openingCandidates) {
    if (zone.host !== 'ROOF') {
      drop('CEILING_OPENING_HOST_UNSUPPORTED', zone.id, { host: zone.host });
      continue;
    }
    // The schema holds the same bounds; this guards an object that did not go through it (the engine is also called with plain data).
    if (!sideOk(zone.width) || !sideOk(zone.depth) || !Number.isFinite(zone.rotationY) || !(zone.wellDepth >= 0 && zone.wellDepth <= 1) || (zone.splay !== undefined && !(zone.splay >= 0 && zone.splay <= 1))) {
      drop('DESIGN_ZONE_GEOMETRY', zone.id, { reason: 'opening-size' });
      continue;
    }
    const corners = ceilingOpeningCorners(zone);
    if (!ringInsideRoom(corners, polygon)) {
      drop('DESIGN_ZONE_OUTSIDE_ROOM', zone.id);
      continue;
    }
    if (openingMeetsNonFlatCeiling(merged, corners)) {
      drop('CEILING_OPENING_OVERLAPS_AREA', zone.id);
      continue;
    }
    if (boundaryDistance(corners, polygon) < OL.clearance - 1e-6) {
      drop('CEILING_OPENING_CLEARANCE', zone.id, { to: 'wall', minCm: Math.round(OL.clearance * 100) });
      continue;
    }
    // Two cuts: an overlap is the cut rule (names both); merely closer than the clearance is the clearance rule. The earlier zone keeps its place.
    const overlapping = ceilingOpenings.find((o) => overlapArea([corners], [o.polygon]) > 1e-6);
    if (overlapping) {
      drop('CEILING_OPENING_OVERLAPS_CUT', zone.id, { otherZoneId: overlapping.id });
      continue;
    }
    const tooClose = ceilingOpenings.find((o) => boundaryDistance(corners, o.polygon) < OL.clearance - 1e-6);
    if (tooClose) {
      drop('CEILING_OPENING_CLEARANCE', zone.id, { to: 'opening', otherZoneId: tooClose.id, minCm: Math.round(OL.clearance * 100) });
      continue;
    }
    ceilingOpenings.push({ ...zone, polygon: corners });
  }

  // ───── CV3-11: light lines, against the merged room (designed walls, openings, ceiling areas and a designed frame count) ─────
  const light = resolveLightLines(zones, merged, { ceilingOpenings, ...(frame && frameZoneId !== undefined ? { presetFrame: { zoneId: frameZoneId, frame } } : {}) });
  for (const refusal of light.refused) drop(refusal.code, refusal.zoneId, refusal.details);
  // One step light per stair; whether the stair is there and has its wall needs the home (`resolveStairLights`).
  const litStairs = new Map<string, string>();
  for (const zone of zones) {
    if (!isDesignZoneOfKind(zone, 'STAIR_LIGHT')) continue;
    const first = litStairs.get(zone.connectionId);
    if (first !== undefined && first !== zone.id) drop('STAIR_LIGHT_DUPLICATE', zone.id, { otherZoneId: first });
    else litStairs.set(zone.connectionId, zone.id);
  }

  // ───── LV-8e second pass: finish zones (A1 partition, A5 level, A2 plane, exact net areas) ─────
  const structures = merged.structures ?? [];
  const floorStructureShapes = structures.filter((st) => !isHangingWall(st)).map((st) => { const c = structureCorners(st); return { c, box: boxOf(c) }; });
  const allStructureShapes = structures.map((st) => { const c = structureCorners(st); return { c, box: boxOf(c) }; });
  /** Area of a region under the given structure footprints (the part `floorArea` / `ceilingArea` already left out of the base). */
  const underStructures = (tris: readonly Vec2[][], box: Box, shapes: readonly { c: Vec2[]; box: Box }[]): number => {
    let sum = 0;
    for (const sh of shapes) sum += overlapOf(tris, box, [sh.c], sh.box);
    return sum;
  };

  // Levels a finish may lie on: every raised area of the merged room (scanned podiums and the accepted designed rises).
  const levels = merged.raisedAreas.map((a) => {
    const tris = raisedRegions.find((r) => `${DESIGN_ID_PREFIX}${r.id}` === a.id)?.tris ?? cachedTriangles(a, () => raisedRegion(a));
    return { id: a.id, elevation: a.elevation, tris, box: boxOf(areaOutline(a)) };
  });
  const accepted: { zoneId: string; level: string | null; tris: Vec2[][]; box: Box; net: number; rise: boolean }[] = [];
  for (const cand of floorCandidates) {
    const tris = cand.rise !== null ? (raisedRegions.find((r) => r.id === cand.zoneId)?.tris ?? regionTriangles(cand)) : regionTriangles(cand);
    const box = boxOf(cand.outline);
    const gross = regionArea(cand);
    let level: string | null;
    let elevation: number;
    if (cand.rise !== null) {
      level = `${DESIGN_ID_PREFIX}${cand.zoneId}`;
      elevation = cand.rise;
    } else {
      // A5: a finish-only zone lies wholly on ONE level (a podium, a designed rise, or the base floor).
      let part: (typeof levels)[number] | undefined;
      let whole: (typeof levels)[number] | undefined;
      for (const lv of levels) {
        const fit = liesOn(overlapOf(tris, box, lv.tris, lv.box), gross);
        if (fit === 'part') part ??= lv;
        else if (fit === 'whole') whole ??= lv;
      }
      if (part) {
        drop('DESIGN_ZONE_SPANS_LEVELS', cand.zoneId, { areaId: part.id });
        continue;
      }
      level = whole?.id ?? null;
      elevation = whole?.elevation ?? 0;
      // A1: finish-only zones of one level never overlap; the earlier zone in array order wins (the layering exception below is for
      // a rise's OWN finish, which finish-only zones may cover).
      const clash = accepted.find((a) => !a.rise && a.level === level && overlapOf(tris, box, a.tris, a.box) >= OVERLAP_MIN);
      if (clash) {
        drop('DESIGN_ZONE_OVERLAPS_ZONE', cand.zoneId, { otherZoneId: clash.zoneId });
        continue;
      }
    }
    const net = Math.max(0, gross - underStructures(tris, box, floorStructureShapes));
    accepted.push({ zoneId: cand.zoneId, level, tris, box, net, rise: cand.rise !== null });
    floorFinishes.push({ zoneId: cand.zoneId, polygon: cand.outline, holes: cand.holes, elevation, finish: cand.finish, level, area: m(net), coveredBy: [] });
  }
  // A5 layering exception: a rise's own finish gives up the area of the finish-only zones lying on it.
  const settled = floorFinishes.map((f, i) => {
    const entry = accepted[i]!;
    if (!entry.rise) return f;
    const on = accepted.filter((a) => !a.rise && a.level === f.level);
    if (!on.length) return f;
    const covered = on.reduce((sum, a) => sum + a.net, 0);
    return { ...f, area: m(Math.max(0, entry.net - covered)), coveredBy: on.map((a) => a.zoneId) };
  });

  // A2: ceiling zones, each wholly in ONE ceiling plane, never overlapping (the earlier wins).
  const acceptedCeiling: { zoneId: string; tris: Vec2[][]; box: Box }[] = [];
  const planes = [
    ...merged.ceilingAreas.map((a, k) => ({ key: `area:${k}`, y: merged.ceilingHeight - a.elevation, sloped: a.transition !== undefined, tris: cachedTriangles(a, () => ceilingAreaRegion(a)), box: boxOf(areaOutline(a)) })),
    ...(merged.ceilingFrame
      ? (() => {
          // LV-8d: the frame stays ONE refused plane (`FRAME_SLOPE`); only its open polygon comes from `frameOpenOf` (the last ring of a profile).
          const open = frameOpenOf(merged.floorPolygon, merged.ceilingFrame);
          const band = { outline: ensureCounterClockwise(merged.floorPolygon), holes: open ? normalizeHoleWinding([open]) : [] };
          return [{ key: 'frame', y: merged.ceilingHeight - frameMaxDrop(merged.ceilingFrame), sloped: true, tris: regionTriangles(band), box: boxOf(band.outline) }];
        })()
      : []),
  ];
  for (const cand of ceilingCandidates) {
    const tris = regionTriangles(cand);
    const box = boxOf(cand.outline);
    const gross = regionArea(cand);
    // A ceiling area NESTED inside another one (or an area overlapping the frame band) is a second plane under the same zone: a zone that
    // touches both is SPANS_PLANES (conservative, "split at the step"); only a zone wholly inside ONE plane's region, with no other plane
    // reaching it by 0.05 m2, passes. (`touched` lists every plane region the zone reaches.)
    const touched = planes.flatMap((pl) => {
      const fit = liesOn(overlapOf(tris, box, pl.tris, pl.box), gross);
      return fit === 'none' ? [] : [{ pl, fit }];
    });
    let planeKey = 'flat';
    let planeY = merged.ceilingHeight;
    if (touched.length) {
      const only = touched.length === 1 && touched[0]!.fit === 'whole' ? touched[0]!.pl : undefined;
      if (!only) {
        drop('DESIGN_ZONE_SPANS_PLANES', cand.zoneId, { planes: ['flat', ...touched.map((t) => t.pl.key)].join(',') });
        continue;
      }
      // The frame band is a sloped plane (spec §2.3): a finish-only zone on it is refused in 8e.
      if (only.sloped) {
        drop('DESIGN_ZONE_SPANS_PLANES', cand.zoneId, { reason: only.key === 'frame' ? 'FRAME_SLOPE' : 'SLOPE', plane: only.key });
        continue;
      }
      planeKey = only.key;
      planeY = only.y;
    }
    const clash = acceptedCeiling.find((a) => overlapOf(tris, box, a.tris, a.box) >= OVERLAP_MIN);
    if (clash) {
      drop('DESIGN_ZONE_OVERLAPS_ZONE', cand.zoneId, { otherZoneId: clash.zoneId });
      continue;
    }
    acceptedCeiling.push({ zoneId: cand.zoneId, tris, box });
    ceilingZones.push({ zoneId: cand.zoneId, polygon: cand.outline, holes: cand.holes, planeKey, planeY, area: m(Math.max(0, gross - underStructures(tris, box, allStructureShapes))), finish: cand.finish });
  }
  // LV-8f §3.1: a joinery box stands on its level (settled with the merged raised areas); linings keep their wall heights.
  const stood = obstacles.map((o) => {
    if (o.kind !== 'joinery') return o;
    const lift = floorElevationAt(merged, o.footprint.reduce((n, p) => n + p[0], 0) / o.footprint.length, o.footprint.reduce((n, p) => n + p[1], 0) / o.footprint.length);
    return lift > 0 ? { ...o, baseY: m(o.baseY + lift), topY: m(o.topY + lift) } : o;
  });
  return {
    room: merged,
    design: { floorFinishes: settled, ceilingFinishes, ceilingZones, wallZones, joinery, obstacles: stood, ceilingOpenings, wallOpenings, structureFinishes, lightLines: light.lines, conflicts },
  };
}

// ───────────────────────────── issues ─────────────────────────────

export interface DesignLayerIssue {
  code: DesignIssueCode;
  /** BLOCK for new or changed content, WARNING for a layer already stored (ADR §3.3 "a rule narrowed since the save only warns"). */
  severity: 'BLOCK' | 'WARNING';
  zoneIds: string[];
  message: string;
  details?: Record<string, string | number>;
}

const MESSAGES: Record<DesignIssueCode, string> = {
  DESIGN_ZONE_ID_DUPLICATE: 'Two design zones share one id.',
  DESIGN_ZONES_OVER_CAP: 'The design holds more zones than allowed.',
  DESIGN_VERTEX_LIMIT: 'The design zones have too many corners in total.',
  DESIGN_ZONES_TOO_LARGE: 'The design zones are too large to save; delete or simplify some zones.',
  DESIGN_ZONE_GEOMETRY: 'A design zone has an invalid shape.',
  DESIGN_ZONE_OUTSIDE_ROOM: 'A design zone lies outside the room.',
  DESIGN_ZONE_OVERLAPS_FACT: 'A design cannot change a scanned raised floor.',
  DESIGN_ZONE_OVERLAPS_ZONE: 'Two design zones of one surface overlap.',
  DESIGN_ZONE_SPANS_LEVELS: 'A floor zone must lie on one floor level; split it at the step.',
  DESIGN_ZONE_SPANS_PLANES: 'A ceiling zone must lie in one ceiling plane; split it at the step.',
  DESIGN_ZONE_ORPHAN: 'A design zone belongs to a wall that no longer exists.',
  DESIGN_FRAME_CONFLICT: 'The room already has a ceiling frame; the design frame is ignored.',
  WALL_ZONE_BLOCKS_OPENING: 'A wall lining would cover a door or window.',
  JOINERY_OVER_OPENING: 'Built-in joinery would cover a door or window.',
  WALL_ZONE_NICHE_OVER_OPENING: 'A wall niche would cut into a door or window.',
  WALL_ZONE_NICHE_TOO_DEEP: 'A wall niche cannot be deeper than the wall allows.',
  NEW_WALL_BLOCKS_OPENING: 'A new wall would block a door or window.',
  NEW_WALL_OVERLAPS_SOLID: 'A new wall overlaps another new wall, a wall lining or built-in joinery.',
  JOINERY_OVERLAPS_JOINERY: 'Two built-in joinery boxes overlap.',
  DESIGN_CEILING_CONCEPT_CONFLICT: 'Ceiling presets are not available yet.',
  DESIGN_ZONE_PRODUCT_UNSUPPORTED: 'This kind of design zone cannot use a catalogue product yet; choose a colour or a material.',
  CEILING_OPENING_HOST_UNSUPPORTED: 'Only a roof skylight is available; a light well through a floor above is not.',
  CEILING_OPENING_OVERLAPS_AREA: 'A skylight must lie wholly in the flat main ceiling, clear of dropped ceiling areas and the ceiling frame.',
  CEILING_OPENING_OVERLAPS_CUT: 'A ceiling opening overlaps another cut in the ceiling.',
  CEILING_OPENING_CLEARANCE: 'A skylight needs 50 cm of flat ceiling to the walls and to other openings.',
  CEILING_OPENING_ITEM: 'A ceiling item is too close to a ceiling opening.',
  CEILING_OPENING_STAIRWELL: 'A skylight cannot be combined with a stairwell opening in the same ceiling.',
  CEILING_OPENING_NOT_TOP_STOREY: 'A skylight needs a room on the top storey; another room lies above this one.',
  CEILING_OPENING_TOP_UNKNOWN: 'Is this the top storey? A skylight needs a roof above the room.',
  CEILING_OPENING_PRODUCT_SIZE: 'The skylight product does not fit the opening size (2 cm tolerance).',
  WALL_OPENING_OVERLAPS_OPENING: 'A designed window or door overlaps a door or window on the same wall.',
  WALL_OPENING_OVER_SOLID: 'A designed window or door would sit over a wall lining, niche, joinery or new wall.',
  RECESS_OUTSIDE_ZONE: 'A niche must lie inside its wall panel with 5 cm of panel around it.',
  RECESS_OVERLAP: 'Two niches of one wall panel overlap or are closer than 5 cm.',
  RECESS_TOO_DEEP: 'A niche is deeper than the build-out allows (1.8 cm of board stays behind it).',
  RECESS_OVER_OPENING: 'A niche would cut into a door or window.',
  RECESS_NEEDS_LINING: 'A niche needs a build-out of at least 10 cm.',
  LIGHT_LINE_HOST_MISMATCH: 'A light line does not fit its place (wrong kind of host).',
  LIGHT_LINE_HOST_MISSING: 'A light line belongs to a wall, frame or ceiling preset that no longer exists.',
  LIGHT_COVE_NEEDS_LIP: 'A cove light needs a ceiling frame with a lip, or one between two ceiling steps a gap.',
  LIGHT_COVE_DUPLICATE: 'A ceiling frame can hold only one cove light at its lip and one between its steps.',
  LIGHT_LINE_OVER_OPENING: 'A light line would run over a door or window.',
  LIGHT_LINE_UNDER_FRAME: 'A shadow gap cannot run where a ceiling frame covers the wall; use a cove light.',
  LIGHT_LINE_AT_WALL: 'A slot or washer line must keep at least 10 cm from the walls.',
  LIGHT_LINE_LENGTH: 'A slot or washer line must be between 30 cm and 6 m long.',
  LIGHT_SLOT_CROSSES_PLANE: 'A slot light must lie in one ceiling plane; split it at the step.',
  RECESS_SHELF_LED_NO_SHELVES: 'Shelf LED needs a niche with at least one shelf.',
  RECESS_BACKGLOW_WITH_FINISH: 'A back-lit niche cannot also have a back finish.',
  STAIR_LIGHT_STAIR_MISSING: 'The stair of this step light no longer exists or is not in this room, so it is not drawn or priced.',
  STAIR_LIGHT_NO_WALL: 'A wall step light needs a wall on the chosen side of the stair.',
  STAIR_LIGHT_DUPLICATE: 'A stair can have only one step light.',
};

/**
 * A zone's content as text, for "is it the stored one?". Independent of key order: the editor writes a zone in its own order and keeps it on
 * screen after a save, while the baseline comes back in the schema's. The order of a list counts.
 */
const zoneContent = (zone: DesignZone): string =>
  JSON.stringify(zone, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );

/**
 * Everything wrong with a scene's layer (`resolved` is its `resolveDesign` result under the room): whole-layer limits (`DESIGN_LIMITS`: per-kind counts, total vertices, byte
 * budget, merged caps), the zones `resolveDesign` had to drop, and (Q4 open, ADR §3.2 rule 5) every `CEILING_PRESET`.
 *
 * Severity follows the stored layer (`previous`): a zone that is new or changed since is a BLOCK; a zone identical to the stored one
 * (the room changed under it) or a limit the stored layer already exceeded is a WARNING, so a later room edit never makes a
 * layered design unsaveable. Without `previous` everything is new.
 */
export function designLayerIssues(
  zones: readonly DesignZone[] | undefined,
  resolved: ResolvedDesign,
  previous?: readonly DesignZone[],
  env?: CeilingOpeningEnv,
): DesignLayerIssue[] {
  if (!zones?.length) return [];
  const before = new Map((previous ?? []).map((z) => [z.id, zoneContent(z)] as const));
  const now = new Map(zones.map((z) => [z.id, zoneContent(z)] as const));
  const changed = (zoneId: string): boolean => before.get(zoneId) !== now.get(zoneId);
  const out: DesignLayerIssue[] = [];
  const push = (code: DesignIssueCode, severity: 'BLOCK' | 'WARNING', zoneIds: string[], details?: Record<string, string | number>): void => {
    out.push({ code, severity, zoneIds, message: MESSAGES[code], ...(details ? { details } : {}) });
  };
  // Limits: BLOCK only when this layer is over a limit by more than the stored one was.
  const count = (list: readonly DesignZone[] | undefined, kind: string) => (list ?? []).filter((z) => z.kind === kind).length;
  const limit = (code: DesignIssueCode, measure: number, cap: number, prevMeasure: number, details: Record<string, string | number>): void => {
    if (measure > cap) push(code, measure > Math.max(cap, prevMeasure) ? 'BLOCK' : 'WARNING', [], { ...details, count: measure, limit: cap });
  };
  limit('DESIGN_ZONES_OVER_CAP', zones.length, DESIGN_LIMITS.zones, previous?.length ?? 0, { list: 'zones' });
  for (const [kind, key, cap] of [
    ['FLOOR_ZONE', 'floorZones', DESIGN_LIMITS.floorZones],
    ['CEILING_PRESET', 'ceilingPresets', DESIGN_LIMITS.ceilingPresets],
    ['CEILING_ZONE', 'ceilingZones', DESIGN_LIMITS.ceilingZones],
    ['WALL_ZONE', 'wallZones', DESIGN_LIMITS.wallZones],
    ['NEW_WALL', 'newWalls', DESIGN_LIMITS.newWalls],
    ['JOINERY', 'joinery', DESIGN_LIMITS.joinery],
    ['CEILING_OPENING', 'ceilingOpenings', DESIGN_LIMITS.ceilingOpenings],
    ['WALL_OPENING', 'wallOpenings', DESIGN_LIMITS.wallOpenings],
    ['LIGHT_LINE', 'lightLines', DESIGN_LIMITS.lightLines],
    ['STAIR_LIGHT', 'stairLights', DESIGN_LIMITS.stairLights],
  ] as const)
    limit('DESIGN_ZONES_OVER_CAP', count(zones, kind), cap, count(previous, kind), { list: key });
  const slots = (list: readonly DesignZone[] | undefined) => (list ?? []).filter((z) => isDesignZoneOfKind(z, 'LIGHT_LINE') && z.type === 'SLOT').length;
  limit('DESIGN_ZONES_OVER_CAP', slots(zones), LIGHT_LINE_LIMITS.slotsPerDesign, slots(previous), { list: 'slots' });
  limit('DESIGN_VERTEX_LIMIT', designZoneVertexTotal(zones), DESIGN_LIMITS.vertices, designZoneVertexTotal(previous), {});
  limit('DESIGN_ZONES_TOO_LARGE', designZonesBytes(zones), DESIGN_LIMITS.bytes, designZonesBytes(previous), { bytes: designZonesBytes(zones) });

  for (const conflict of resolved.conflicts) {
    // A frame conflict, an over-cap drop or an orphan caused by a later room edit is stale when the zone itself is unchanged.
    // N2: a NEW or changed solid (lining, niche, joinery, new wall) that would cover a stored designed opening is a BLOCK too (the user sees why, instead of the window vanishing).
    // CV3-11: the same for a stored light line that another zone's change puts out (`otherZoneId`, or the preset of its frame in `frameZoneId`).
    const cause =
      conflict.code === 'WALL_OPENING_OVER_SOLID' ? conflict.details?.otherZoneId
      : conflict.code.startsWith('LIGHT_') ? (conflict.details?.otherZoneId ?? conflict.details?.frameZoneId)
      : undefined;
    const other = typeof cause === 'string' ? cause : undefined;
    const severity = previous === undefined || changed(conflict.zoneId) || (other !== undefined && changed(other)) ? 'BLOCK' : 'WARNING';
    push(conflict.code, severity, other !== undefined ? [conflict.zoneId, other] : [conflict.zoneId], conflict.details);
  }
  // LV-8e/8f: floor, ceiling and wall zone finishes and a new wall's finish may be a catalogue product (priced through `surfaceReferences`).
  // Joinery is never priced (owner answer 2) and a ceiling preset is blocked by Q4, so a product on them would render but never be priced: refused
  // with the kind in the details.
  for (const zone of zones)
    if (designZoneFinish(zone)?.productId !== undefined && (isDesignZoneOfKind(zone, 'JOINERY') || isDesignZoneOfKind(zone, 'CEILING_PRESET')))
      push('DESIGN_ZONE_PRODUCT_UNSUPPORTED', previous === undefined || changed(zone.id) ? 'BLOCK' : 'WARNING', [zone.id], { kind: zone.kind });
  // LV-8f-4: the reserved `productId` slot of a designed wall opening is refused (like joinery); the opening itself still applies.
  for (const zone of zones)
    if (isDesignZoneOfKind(zone, 'WALL_OPENING') && zone.productId !== undefined)
      push('DESIGN_ZONE_PRODUCT_UNSUPPORTED', previous === undefined || changed(zone.id) ? 'BLOCK' : 'WARNING', [zone.id], { kind: zone.kind });
  // LV-8g: the facts only the API knows (`env`, absent = not evaluated). A stored skylight that a later level or stair now contradicts only warns.
  if (env)
    for (const o of resolved.ceilingOpenings) {
      const severity = previous === undefined || changed(o.id) ? 'BLOCK' : 'WARNING';
      if (env.exposure === 'COVERED') push('CEILING_OPENING_NOT_TOP_STOREY', severity, [o.id]);
      // No INFO severity exists: a non-blocking WARNING that the editor shows as the "Çatı katı mı?" question (details.level).
      else if (env.exposure === 'UNKNOWN') push('CEILING_OPENING_TOP_UNKNOWN', 'WARNING', [o.id], { level: 'INFO' });
      if (env.stairRings?.length) push('CEILING_OPENING_STAIRWELL', severity, [o.id], { rings: env.stairRings.length });
    }
  // Q4 (ceilingSystem plus a preset) is undecided, so a preset ships nowhere yet: any new or changed preset is a BLOCK.
  for (const zone of zones)
    if (isDesignZoneOfKind(zone, 'CEILING_PRESET'))
      push('DESIGN_CEILING_CONCEPT_CONFLICT', previous === undefined || changed(zone.id) ? 'BLOCK' : 'WARNING', [zone.id], { reason: 'Q4_OPEN' });
  return out;
}

// ───────────────────────────── change test (feature flags) ─────────────────────────────

/**
 * The feature-flag change test of the three layer families (like `changedSkirting`): true for a family when `after` holds a zone of
 * it that is new or whose content differs from the zone of the same id in `before`. Removal-only edits never count. A pure reorder
 * is NOT a change (per-id comparison, order ignored): it can only repaint stored content, never add any.
 */
export function changedDesignZoneFamilies(
  before: Partial<Pick<SceneDocument, 'designZones'>>,
  after: Partial<Pick<SceneDocument, 'designZones'>>,
): { zones: boolean; walls: boolean; openings: boolean; wallOpenings: boolean } {
  const was = new Map((before.designZones ?? []).map((z) => [z.id, zoneContent(z)] as const));
  const changed = (after.designZones ?? []).filter((z) => was.get(z.id) !== zoneContent(z));
  // The order of designed rises is NOT cosmetic: of two overlapping rises the earlier wins, so reordering flips which one applies.
  const rises = (list: Partial<Pick<SceneDocument, 'designZones'>>) =>
    (list.designZones ?? []).filter((z) => isDesignZoneOfKind(z, 'FLOOR_ZONE') && z.elevation !== undefined).map((z) => z.id);
  const was2 = rises(before), now2 = rises(after);
  const common = now2.filter((id) => was2.includes(id));
  const reordered = common.length > 1 && common.join() !== was2.filter((id) => common.includes(id)).join();
  return designZoneFamilies({ designZones: reordered ? [...changed, ...(after.designZones ?? []).filter((z) => common.includes(z.id))] : changed });
}

/** Ids of the `CEILING_PRESET` zones that are new or changed since `before` (the save refuses them while Q4 is open). */
export function changedCeilingPresets(before: Partial<Pick<SceneDocument, 'designZones'>>, after: Partial<Pick<SceneDocument, 'designZones'>>): string[] {
  const was = new Map((before.designZones ?? []).map((z) => [z.id, zoneContent(z)] as const));
  return (after.designZones ?? []).filter((z) => isDesignZoneOfKind(z, 'CEILING_PRESET') && was.get(z.id) !== zoneContent(z)).map((z) => z.id);
}

/**
 * CV3-10 (spec §5): the feature-flag change test of `wall-treatments-v1` (like `changedDesignZoneFamilies`): true when `after` holds a wall zone
 * with a panel or recesses that is new or whose content differs from the zone of the same id in `before`, or sets `lighting.builtInLedOn` to a
 * value other than the stored one. Removing a panel, recesses or the switch never counts; a reorder is not a change.
 */
export function changedWallTreatments(
  before: Partial<Pick<SceneDocument, 'designZones' | 'lighting'>>,
  after: Partial<Pick<SceneDocument, 'designZones' | 'lighting'>>,
): boolean {
  const was = new Map((before.designZones ?? []).map((z) => [z.id, zoneContent(z)] as const));
  const zones = (after.designZones ?? []).some((z) => hasWallTreatment(z) && was.get(z.id) !== zoneContent(z));
  const led = after.lighting?.builtInLedOn;
  return zones || (led !== undefined && led !== before.lighting?.builtInLedOn);
}

/**
 * CV3-11 (spec §5): the feature-flag change test of `light-lines-v1`, same shape as `changedWallTreatments`: true when `after` holds a LIGHT_LINE or
 * STAIR_LIGHT, or a wall zone with a recess lighting extra (`ledSides` / `ledShelves` / `backGlow`), that is new or whose content differs from the
 * zone of the same id in `before`. Removing one never counts; a reorder is not a change.
 */
export function changedLightLines(before: Partial<Pick<SceneDocument, 'designZones'>>, after: Partial<Pick<SceneDocument, 'designZones'>>): boolean {
  const was = new Map((before.designZones ?? []).map((z) => [z.id, zoneContent(z)] as const));
  // A wall zone counts only through an extra that is switched on now and was not before (per recess id): removing one extra, or editing the
  // rest of the zone, never needs the flag.
  const extras = (z: DesignZone): Set<string> =>
    new Set(isDesignZoneOfKind(z, 'WALL_ZONE') ? (z.recesses ?? []).flatMap((r) => (['ledSides', 'ledShelves', 'backGlow'] as const).filter((k) => r[k] === true).map((k) => `${r.id}:${k}`)) : []);
  const wasExtras = new Map((before.designZones ?? []).map((z) => [z.id, extras(z)] as const));
  return (after.designZones ?? []).some((z) =>
    isDesignZoneOfKind(z, 'LIGHT_LINE') || isDesignZoneOfKind(z, 'STAIR_LIGHT')
      ? was.get(z.id) !== zoneContent(z)
      : [...extras(z)].some((k) => !wasExtras.get(z.id)?.has(k)),
  );
}

// ───────────────────────────── re-anchoring (§6.1) ─────────────────────────────

type Shiftable = { x: number; z: number; polygon?: readonly Vec2[] | undefined; holes?: readonly (readonly Vec2[])[] | undefined; split?: { a: Vec2; b: Vec2 } | undefined; bandSplit?: { first: { a: Vec2; b: Vec2 }; second: { a: Vec2; b: Vec2 } } | undefined; preset?: { params: Record<string, unknown> } | undefined };

const isVec2 = (v: unknown): v is Vec2 => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';

/** The same move as the API's `shiftArea` (unrounded): rectangle, polygon, holes, split lines, band lines and the preset anchor. */
function shiftShape<T extends Shiftable>(area: T, dx: number, dz: number): T {
  const move = ([x, z]: Vec2): Vec2 => [x + dx, z + dz];
  const moveLine = <L extends { a: Vec2; b: Vec2 }>(line: L): L => ({ ...line, a: move(line.a), b: move(line.b) });
  const anchor = area.preset?.params.anchor;
  return {
    ...area,
    x: area.x + dx,
    z: area.z + dz,
    ...(area.polygon ? { polygon: area.polygon.map(move) } : {}),
    ...(area.holes ? { holes: area.holes.map((hole) => hole.map(move)) } : {}),
    ...(area.split ? { split: moveLine(area.split) } : {}),
    ...(area.bandSplit ? { bandSplit: { first: moveLine(area.bandSplit.first), second: moveLine(area.bandSplit.second) } } : {}),
    ...(area.preset && isVec2(anchor) ? { preset: { ...area.preset, params: { ...area.preset.params, anchor: move(anchor) } } } : {}),
  };
}

/**
 * ADR §6.1: the layer moved with a room frame shift of (dx, dz) (the room PATCH re-anchors the polygon's minimum corner). Floor and ceiling zones,
 * ceiling-preset areas (and the preset anchors), new walls and ceiling openings are in the room frame and move; wall zones and joinery
 * hold a wall id plus metres along the wall and need no shift; an unknown kind is returned untouched. Pure; the same array when the
 * shift is zero.
 *
 * NOT WIRED in stage 1b: the room PATCH shifts the room's own lists (raised and ceiling areas) but does not shift scene items, so
 * wiring zones alone would leave them diverging from items (and rooms without a layer must stay byte-identical). Stage 2 wires it
 * (`reconcileDesigns`) together with the items decision of RoomPlan.
 */
export function shiftDesignZones(zones: readonly DesignZone[], dx: number, dz: number): readonly DesignZone[] {
  if (dx === 0 && dz === 0) return zones;
  const move = ([x, z]: Vec2): Vec2 => [x + dx, z + dz];
  return zones.map((zone): DesignZone => {
    if (isDesignZoneOfKind(zone, 'FLOOR_ZONE') || isDesignZoneOfKind(zone, 'CEILING_ZONE'))
      return { ...zone, polygon: zone.polygon.map(move), ...(zone.holes ? { holes: zone.holes.map((h) => h.map(move)) } : {}) };
    if (isDesignZoneOfKind(zone, 'CEILING_PRESET')) {
      const anchor = zone.preset.params.anchor;
      return {
        ...zone,
        areas: zone.areas.map((a) => shiftShape(a, dx, dz)),
        ...(isVec2(anchor) ? { preset: { ...zone.preset, params: { ...zone.preset.params, anchor: move(anchor) } } } : {}),
      };
    }
    if (isDesignZoneOfKind(zone, 'NEW_WALL')) return { ...zone, x: zone.x + dx, z: zone.z + dz };
    if (isDesignZoneOfKind(zone, 'CEILING_OPENING')) return { ...zone, x: zone.x + dx, z: zone.z + dz };
    return zone;
  });
}

/** The kinds whose coordinates live in the room frame and therefore move with a frame shift (`shiftDesignZones`). */
export const FRAME_SHIFT_KINDS: ReadonlySet<string> = new Set(['FLOOR_ZONE', 'CEILING_PRESET', 'CEILING_ZONE', 'NEW_WALL', 'CEILING_OPENING']);

/** Kinds of the frame-shifting zones in a RAW stored `designZones` value (no parse: a room PATCH must not depend on the scene schema). */
export function frameShiftZoneKinds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((z) => (z && typeof z === 'object' && typeof (z as { kind?: unknown }).kind === 'string' && FRAME_SHIFT_KINDS.has((z as { kind: string }).kind) ? [(z as { kind: string }).kind] : []));
}

// ───────────────────────────── 1 cm snap (server write paths) ─────────────────────────────

const cm2 = (v: number): number => (Math.round(v * 100) / 100 === 0 ? 0 : Math.round(v * 100) / 100);

/** `top` and `bottom` of a wall zone at 1 cm; a snap that would leave `bottom >= top` (the schema rule) keeps the unsnapped pair. */
function snappedWallHeights(zone: { top?: number | undefined; bottom?: number | undefined }): { top?: number; bottom?: number } {
  const top = zone.top !== undefined ? cm2(zone.top) : undefined;
  const bottom = zone.bottom !== undefined ? cm2(zone.bottom) : undefined;
  if (top !== undefined && bottom !== undefined && !(bottom < top)) return {};
  return { ...(top !== undefined ? { top } : {}), ...(bottom !== undefined ? { bottom } : {}) };
}

const mm3 = (v: number): number => Math.round(v * 1000) / 1000;
const within = (v: number, [min, max]: readonly [number, number, number?]): number => Math.min(max, Math.max(min, v));

/**
 * CV3-10-3: a panel's chair rail is a coordinate (1 cm, like the zone); its profile sizes (slat, board, inset, moulding: 8-150 mm) round to
 * 1 mm so a free value carries no float noise but a 15 mm çıta stays 15 mm. Each stays inside its schema range.
 */
function snappedPanel(panel: WallPanel): WallPanel {
  const L = WALL_TREATMENT_LIMITS;
  const at = (v: number | undefined, r: readonly [number, number, number], round: (n: number) => number) => (v === undefined ? undefined : within(round(v), r));
  const fields = {
    slatWidth: at(panel.slatWidth, L.slat.width, mm3),
    slatDepth: at(panel.slatDepth, L.slat.depth, mm3),
    slatGap: at(panel.slatGap, L.slat.gap, mm3),
    boardWidth: at(panel.boardWidth, L.board.width, mm3),
    railHeight: at(panel.railHeight, L.framed.rail, cm2),
    frameInset: at(panel.frameInset, L.framed.inset, mm3),
    moulding: at(panel.moulding, L.framed.moulding, mm3),
  };
  const next = { ...panel };
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  return next;
}

/** CV3-10-3: a recess's span, heights and depth at 1 cm (depth inside its schema range); a snap that would collapse a pair keeps that pair. */
function snappedRecess(recess: WallRecess): WallRecess {
  const from = cm2(recess.from);
  const to = cm2(recess.to);
  const bottom = Math.max(0, cm2(recess.bottom));
  const top = cm2(recess.top);
  return {
    ...recess,
    ...(from < to ? { from, to } : {}),
    ...(bottom < top ? { bottom, top } : {}),
    depth: within(cm2(recess.depth), WALL_TREATMENT_LIMITS.recessDepth as unknown as readonly [number, number]),
  };
}

/**
 * LV-8e byte-budget decision: every server write path (save, check, AI proposals, copy) snaps the layer's coordinates to 1 cm BEFORE
 * `designLayerIssues` and before the stored-versus-incoming `changed(zone)` comparison (callers snap BOTH sides, so an unrounded stored
 * zone is not "changed"). Polygon points of floor and ceiling zones use the 8b in-room rounding (`roundPointInRoom`: a point inside the room
 * never rounds outside it); rectangle fields, wall spans, linings, niches and joinery depth/height/baseY round to 1 cm (kept inside their schema bounds; a wall span is clamped to its
 * wall when `wallIds` is given); `rotationY` of new walls and ceiling openings rounds to 0.1 degree. Everything else is untouched. Returns the SAME array when nothing changes (so memoised `effectiveRoom` and byte-identical layer-free designs hold).
 * A snap moves a coordinate by at most 5 mm (the in-room rule may use 1 mm), so a polygon area changes by less than perimeter x 5 mm: far
 * under the 0.05 m2 slivers (`liesOn`, `OVERLAP_MIN`) for any zone under 10 m of perimeter.
 *
 * `shiftDesignZones` stays unrounded and is NOT wired (stage 2): its wiring must call this after the shift.
 */
export function snapDesignZones(
  zones: readonly DesignZone[] | undefined,
  floorPolygon: readonly Vec2[],
  /** The room's `walls` ids (polygon order): lets a wall span be clamped to its wall (a whole-wall zone must not snap past the end). */
  wallIds?: readonly { id: string }[],
): readonly DesignZone[] | undefined {
  if (!zones?.length) return zones;
  const ring = (r: readonly Vec2[]): Vec2[] => r.map((p) => roundPointInRoom(floorPolygon, p));
  const walls = wallsOf(floorPolygon as Vec2[]);
  const lengthOf = (wallId: string): number | undefined => {
    if (!wallIds || wallIds.length !== floorPolygon.length) return undefined;
    const i = wallIds.findIndex((w) => w.id === wallId);
    return i < 0 ? undefined : walls[i]?.length;
  };
  /** Never below `min` (the schema bound of the field), never above `max` when given. */
  const atLeast = (v: number, min: number): number => Math.max(min, cm2(v));
  const deg = (r: number): number => Math.round(((r * 180) / Math.PI) * 10) / 10;
  const span = (zone: { wallId: string; from: number; to: number }): { from: number; to: number } | undefined => {
    const len = lengthOf(zone.wallId);
    let from = cm2(zone.from);
    let to = cm2(zone.to);
    // LV-8f: the 1 cm snap must not push a whole-wall span past the wall's end (the 1 mm tolerance would refuse it): clamp to [0, wall length].
    if (len !== undefined) {
      to = Math.min(to, len);
      from = Math.max(0, Math.min(from, len));
    }
    return from >= to ? undefined : { from, to };
  };
  let changed = false;
  const out = zones.map((zone): DesignZone => {
    let next: DesignZone = zone;
    if (isDesignZoneOfKind(zone, 'FLOOR_ZONE') || isDesignZoneOfKind(zone, 'CEILING_ZONE'))
      next = { ...zone, polygon: ring(zone.polygon), ...(zone.holes ? { holes: zone.holes.map(ring) } : {}) };
    else if (isDesignZoneOfKind(zone, 'WALL_ZONE')) {
      const sp = span(zone);
      if (sp)
        next = {
          ...zone, ...sp, ...snappedWallHeights(zone),
          ...(zone.protrusion !== undefined ? { protrusion: Math.min(0.3, atLeast(zone.protrusion, 0.01)) } : {}),
          ...(zone.niche !== undefined ? { niche: Math.min(0.25, atLeast(zone.niche, 0.02)) } : {}),
          ...(zone.panel ? { panel: snappedPanel(zone.panel) } : {}),
          ...(zone.recesses ? { recesses: zone.recesses.map(snappedRecess) } : {}),
        };
    } else if (isDesignZoneOfKind(zone, 'JOINERY')) {
      const sp = span(zone);
      if (sp)
        next = {
          ...zone, ...sp,
          depth: Math.min(0.8, atLeast(zone.depth, 0.15)), height: Math.min(10, atLeast(zone.height, 0.2)), baseY: Math.min(2.4, Math.max(0, cm2(zone.baseY))),
        };
    } else if (isDesignZoneOfKind(zone, 'WALL_OPENING')) {
      // LV-8f-4: centre, size and sill to 1 cm; the centre is kept on its wall (width/2 from either end) when the wall length is known.
      const width = Math.max(0.01, cm2(zone.width));
      const len = lengthOf(zone.wallId);
      let along = Math.max(0, cm2(zone.along));
      if (len !== undefined && len - width / 2 >= width / 2) along = Math.min(Math.max(along, cm2(width / 2)), cm2(len - width / 2));
      next = { ...zone, along, width, height: Math.max(0.01, cm2(zone.height)), sillHeight: Math.max(0, cm2(zone.sillHeight)) };
    } else if (isDesignZoneOfKind(zone, 'NEW_WALL') || isDesignZoneOfKind(zone, 'CEILING_OPENING')) {
      next = { ...zone, x: cm2(zone.x), z: cm2(zone.z), width: cm2(zone.width), depth: cm2(zone.depth), rotationY: (deg(zone.rotationY) * Math.PI) / 180 };
      if (isDesignZoneOfKind(zone, 'NEW_WALL') && zone.drop !== undefined) next = { ...next, drop: atLeast(zone.drop, 0.01) } as DesignZone;
    } else if (isDesignZoneOfKind(zone, 'LIGHT_LINE')) {
      // CV3-11: span, washer offset and slot ends to 1 cm; the slot width to 1 mm.
      const host = zone.host;
      let snapped = host;
      if (host.kind === 'WALL') {
        const sp = span(host);
        if (sp) snapped = { ...host, ...sp, ...(host.offset !== undefined ? { offset: within(cm2(host.offset), LIGHT_LINE_LIMITS.washerOffset) } : {}) };
      } else if (host.kind === 'CEILING') snapped = { ...host, a: roundPointInRoom(floorPolygon, host.a), b: roundPointInRoom(floorPolygon, host.b) };
      next = { ...zone, host: snapped, ...(zone.width !== undefined ? { width: within(mm3(zone.width), LIGHT_LINE_LIMITS.slotWidth) } : {}) };
    }
    if (JSON.stringify(next) === JSON.stringify(zone)) return zone;
    changed = true;
    return next;
  });
  return changed ? out : zones;
}

/** A scene with its layer snapped to 1 cm (the same object when nothing changes). */
export function withSnappedLayer<S extends Pick<SceneDocument, 'designZones'>>(scene: S, floorPolygon: readonly Vec2[], wallIds?: readonly { id: string }[]): S {
  const snapped = snapDesignZones(scene.designZones, floorPolygon, wallIds);
  return snapped === scene.designZones ? scene : { ...scene, designZones: snapped as DesignZone[] };
}

/**
 * LV-8f-2: the blind niches of a resolved design as `extrudeRoom` input (`ExtrudeOptions.niches`): one rectangle in the wall frame per niche
 * zone, at the depth the shell draws (`nicheDepth`, already capped by `nicheMax`). Empty without niches (the legacy extrusion).
 */
export function designWallNiches(design: ResolvedDesign): WallNiche[] {
  return design.wallZones
    .filter((z) => z.nicheDepth !== undefined)
    .map((z) => ({ zoneId: z.zoneId, wallIndex: z.wallIndex, u0: z.from, u1: z.to, y0: z.bottom ?? 0, y1: z.top, depth: z.nicheDepth! }));
}
