/**
 * @keyif/scene-schema — Room & Scene JSON contract v1.
 *
 * This is the client-independent representation required by SRS NFR-MNT-01/02
 * and frozen per OI-02 before editor work begins. Every client (web now, iOS
 * and Android later) and the server validate against exactly these schemas.
 *
 * Units and axes (CON-07): metres, Y-up, right-handed. The floor lies on the
 * XZ plane; `y` is height. Rotation is about the vertical (Y) axis in radians.
 *
 * Versioning: `schemaVersion` is bumped only for breaking changes; additive
 * optional fields are allowed without a bump.
 */
import { z } from 'zod';
import {
  CONFIG_DIMENSION_MAX,
  CONFIG_OPTIONS_MAX,
  ConfigOptionIdSchema,
  ConfigOptionKeySchema,
  ConfigOptionValueSchema,
  noReservedOptionKeys,
} from './configPrimitives';
import { CompositionSchema, MODULAR_LIMITS } from './modular';
import { StorageInteriorSchema } from './storageInterior';
import { ElectricalSchema } from './electrical';
import { PlacedItemExternalSchema } from './externalItems';
import { PARAM_MAX_M } from './paramSpec';
import { DESIGN_ZONES_MAX, DESIGN_ZONE_ID, LIGHT_LINE_EDGES, LIGHT_LINE_LIMITS, LIGHT_LINE_TYPES, STAIR_LIGHT_MODES, WALL_LED_EDGES, WALL_PANEL_STYLES, WALL_TREATMENT_LIMITS, isKnownDesignKind } from './designZones';

export * from './configPrimitives';
export * from './modular';

export const SCHEMA_VERSION = 1 as const;

/** Shared API / capture review ceiling bounds, metres. */
export const ROOM_CEILING_MIN = 2;
export const ROOM_CEILING_MAX = 6;

// ───────────────────────────── primitives ─────────────────────────────

/** A point on the floor plane, metres: [x, z]. */
export const Vec2Schema = z.tuple([z.number().finite(), z.number().finite()]);
export type Vec2 = z.infer<typeof Vec2Schema>;

/** A point in world space, metres: { x, y, z }. */
export const Vec3Schema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});
export type Vec3 = z.infer<typeof Vec3Schema>;

export const AnchorTypeSchema = z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']);
export type AnchorType = z.infer<typeof AnchorTypeSchema>;

export const OpeningTypeSchema = z.enum(['DOOR', 'WINDOW', 'OPENING']);
export type OpeningType = z.infer<typeof OpeningTypeSchema>;

/**
 * Finer opening kind (P3-2f). `type` stays the geometry / rendering class; `kind` refines it and must be
 * allowed for that type. Absent means "not checked"; there is no UNKNOWN kind.
 */
export const OpeningKindSchema = z.enum([
  'DOOR', 'SLIDING_DOOR', 'WINDOW', 'FIXED_GLAZING', 'FOLDING_GLAZING', 'PASSAGE',
]);
export type OpeningKind = z.infer<typeof OpeningKindSchema>;

/** RoomPlan confidence levels stored on scanned openings. */
export const OpeningCaptureConfidenceSchema = z.enum(['high', 'medium', 'low']);
export type OpeningCaptureConfidence = z.infer<typeof OpeningCaptureConfidenceSchema>;

const OPENING_KIND_TYPES: Readonly<Record<OpeningKind, readonly OpeningType[]>> = Object.freeze({
  DOOR: ['DOOR'],
  SLIDING_DOOR: ['DOOR'],
  WINDOW: ['WINDOW'],
  FIXED_GLAZING: ['WINDOW'],
  FOLDING_GLAZING: ['DOOR', 'WINDOW'],
  PASSAGE: ['OPENING'],
});

/** Capture registry key per kind; null where the registry has none yet (catalogue task decides). */
export const OPENING_KIND_REGISTRY_KEY: Readonly<Record<OpeningKind, string | null>> = Object.freeze({
  DOOR: 'openings.door',
  SLIDING_DOOR: 'openings.sliding_door',
  WINDOW: 'openings.window',
  FIXED_GLAZING: null,
  FOLDING_GLAZING: null,
  PASSAGE: 'openings.opening',
});

/** True when `kind` may refine an opening of `type`. */
export function kindAllowed(kind: OpeningKind, type: OpeningType): boolean {
  return OPENING_KIND_TYPES[kind]?.includes(type) ?? false;
}

const DEFAULT_OPENING_KIND: Readonly<Record<OpeningType, OpeningKind>> = Object.freeze({
  DOOR: 'DOOR',
  WINDOW: 'WINDOW',
  OPENING: 'PASSAGE',
});

/** The stored kind when it fits the type, else the type's default kind (lenient read). */
export function effectiveOpeningKind(opening: { type: OpeningType; kind?: OpeningKind | null }): OpeningKind {
  return opening.kind && kindAllowed(opening.kind, opening.type) ? opening.kind : DEFAULT_OPENING_KIND[opening.type];
}

/**
 * "First DOOR = entrance" (P3-2f4): a DOOR may be the room's entrance unless its effective kind is folding glazing.
 * A sliding door still is one. (Fixed glazing is never allowed on a DOOR, so it needs no branch.)
 */
export function isEntranceOpening(opening: { type: OpeningType; kind?: OpeningKind | null }): boolean {
  return opening.type === 'DOOR' && effectiveOpeningKind(opening) !== 'FOLDING_GLAZING';
}

/** The index of the room's entrance: the first `isEntranceOpening`, else −1. */
export function entranceOpeningIndex(openings: readonly { type: OpeningType; kind?: OpeningKind | null }[]): number {
  return openings.findIndex(isEntranceOpening);
}

/**
 * Door swing, seen from inside the room looking at the wall.
 * Feeds the FR-DSN-26 door-swing block check. Windows/openings use NONE.
 */
export const SwingDirectionSchema = z.enum([
  'NONE',
  'INWARD_LEFT',
  'INWARD_RIGHT',
  'OUTWARD_LEFT',
  'OUTWARD_RIGHT',
]);
export type SwingDirection = z.infer<typeof SwingDirectionSchema>;

export const RoomSourceSchema = z.enum([
  'CONFIGURATOR_RECT',
  'CONFIGURATOR_POLYGON',
  'TEMPLATE',
  'CAPTURE',
  /** P3-2m: an ARKit corner-tap outline (garden, terrace); no RoomPlan scan data. */
  'ARKIT',
]);
export type RoomSource = z.infer<typeof RoomSourceSchema>;

export const CapabilityClassSchema = z.enum(['A', 'B', 'C']);
export type CapabilityClass = z.infer<typeof CapabilityClassSchema>;

// ───────────────────────────── room document ─────────────────────────────

export const RoomOpeningSchema = z.object({
  id: z.string().min(1),
  /** Index into the wall list; wall i runs from polygon[i] to polygon[(i+1) % n]. */
  wallIndex: z.number().int().nonnegative(),
  type: OpeningTypeSchema,
  /** Metres, measured along the wall. */
  width: z.number().positive(),
  height: z.number().positive(),
  /** Bottom edge above the floor; 0 for doors. */
  sillHeight: z.number().nonnegative().default(0),
  /** Distance from the wall's start vertex to the opening's left edge, metres. */
  offset: z.number().nonnegative(),
  swing: SwingDirectionSchema.default('NONE'),
  /** Finer kind; must fit `type` on write (API), ignored at read time when it does not (`effectiveOpeningKind`). */
  kind: OpeningKindSchema.optional(),
  /** RoomPlan's confidence for a scanned opening; absent for drawn, added or merged ones. */
  captureConfidence: OpeningCaptureConfidenceSchema.optional(),
});
export type RoomOpening = z.infer<typeof RoomOpeningSchema>;

/**
 * Captured existing furniture (Class A only). Category label + oriented bounding
 * volume, drawn with a proxy wrapper mesh — never a reconstructed mesh (CON-12).
 * Present in the contract from v1 so Second-Increment capture needs no bump.
 */
export const CapturedObjectSourceSchema = z.enum(['ROOMPLAN', 'DETECTOR', 'MANUAL']);
export type CapturedObjectSource = z.infer<typeof CapturedObjectSourceSchema>;

export const ColorHexSchema = z.string().length(7).regex(/^#[0-9a-f]{6}$/);
export type ColorHex = z.infer<typeof ColorHexSchema>;
export function isColorHex(value: unknown): value is ColorHex { return ColorHexSchema.safeParse(value).success; }
export const SurfaceColorsSchema = z.object({
  floor: ColorHexSchema.optional(),
  ceiling: ColorHexSchema.optional(),
  walls: z.array(z.object({ wallIndex: z.number().int().nonnegative(), colorHex: ColorHexSchema })).max(40).optional(),
});

/**
 * M9-1c: a generated GLB for a captured object. Server-owned: no input DTO accepts it. `key` is a bucket key, never a
 * URL; the API adds `url` (ASSET_PUBLIC_URL + key) on the way out, so `url` is response-only and never stored.
 */
export const GENERATED_MODEL_KEY = /^gen\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.glb$/;
export const GeneratedModelSchema = z.object({
  key: z.string().regex(GENERATED_MODEL_KEY),
  source: z.enum(['SAM3D', 'TRELLIS2', 'HUNYUAN3D']),
  fit: z.enum(['UNIFORM', 'BOX']),
  url: z.string().url().optional(),
});
export type GeneratedModel = z.infer<typeof GeneratedModelSchema>;

export const CapturedObjectSchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  rawCategory: z.string().min(1).max(40).optional(),
  anchor: AnchorTypeSchema.optional(),
  source: CapturedObjectSourceSchema.optional(),
  width: z.number().positive(),
  depth: z.number().positive(),
  height: z.number().positive(),
  position: Vec3Schema,
  rotationY: z.number().finite(),
  visible: z.boolean().default(true),
  userCorrected: z.boolean().default(false),
  colorHex: ColorHexSchema.optional(),
  textureUrl: z.string().url().optional(),
  generatedModel: GeneratedModelSchema.optional(),
});
export type CapturedObject = z.infer<typeof CapturedObjectSchema>;

/**
 * LV-8a: display-only generator record (never geometry). Deliberately permissive: an unknown newer `kind` must
 * parse (a schema failure would drop the whole list through `homes.service` `.catch([])`); the `kind` regex, the
 * parameter count, parameter types (number, string or point) and the size are validator checks (`AREA_GROUP_INVALID`).
 */
export const AreaPresetSchema = z.object({
  kind: z.string(),
  params: z.record(z.string(), z.unknown()),
});
export type AreaPreset = z.infer<typeof AreaPresetSchema>;

/**
 * LV-3s: where an area or a frame came from. Descriptive, server-owned after capture: the server strips a client value on
 * create and PATCH, keeps it by id, and turns `source` to USER when a person changes the geometry. `scanElevation` is what
 * the scan measured (m) and never changes; `analysis` names the extractor family and revision ("lv2-1", "m8-11").
 * Absent means drawn by hand, or older than this field.
 */
export const AreaOriginSchema = z.object({
  source: z.enum(['SCAN', 'USER']),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']).optional(),
  scanElevation: z.number().finite().min(-5).max(5).optional(),
  analysis: z.string().regex(/^[a-z0-9-]{1,24}$/).optional(),
});
export type AreaOrigin = z.infer<typeof AreaOriginSchema>;

/**
 * Shared base of a raised-floor / dropped-ceiling area. x/z/width/depth are the minimum corner and
 * size of the (bounding) rectangle in room coordinates. When `polygon` is set it is the true
 * outline (room coordinates, CCW, simple), and the rectangle fields are its bounding rectangle.
 * LV-5c: only dropped-ceiling areas may carry a polygon until LV-4 lands for raised areas.
 */
const AreaBaseSchema = z.object({
  id: z.string().min(1),
  x: z.number().finite(),
  z: z.number().finite(),
  width: z.number().finite().positive(),
  depth: z.number().finite().positive(),
  elevation: z.number().finite().positive(),
  polygon: z.array(Vec2Schema).min(3).max(64).optional(),
  /**
   * LV-8a, permissive on purpose: no length limits here (hole count, hole vertices, `groupId` pattern are validator
   * checks) so a document above a cap still parses everywhere. Either winding is accepted.
   */
  holes: z.array(z.array(Vec2Schema)).optional(),
  groupId: z.string().optional(),
  preset: AreaPresetSchema.optional(),
  origin: AreaOriginSchema.optional(),
});

/**
 * LV-5c: a straight ceiling step. `a`/`b` are two points on the step line (room coordinates);
 * `side` is the sign of cross(b - a, p - a) for points p in the lower region. The server derives
 * the region polygon from the room outline and the line; client polygon values are not trusted.
 */
export const AreaSplitSchema = z.object({
  a: Vec2Schema,
  b: Vec2Schema,
  side: z.union([z.literal(1), z.literal(-1)]),
});
export type AreaSplit = z.infer<typeof AreaSplitSchema>;
/** The ceiling name for the shared split schema. */
export const CeilingSplitSchema = AreaSplitSchema;
export type CeilingSplit = z.infer<typeof CeilingSplitSchema>;

/**
 * LV-8a: a two-line area ("basamak"): the connected piece adjacent to the chord of `first` on `first.side`, further
 * cut by `second` the same way. The server derives `polygon` and the bounding rectangle (see `deriveBandRegion`).
 */
export const AreaBandSchema = z.object({ first: AreaSplitSchema, second: AreaSplitSchema });
export type AreaBand = z.infer<typeof AreaBandSchema>;

/**
 * One raised floor area: the minimum corner and size of a rectangle, or (LV-4m) a `split` region: the
 * room cut along a straight line, the piece on `side` standing `elevation` above the base floor. With a
 * `split` the server derives `polygon` and the bounding rectangle. A free `polygon` is not supported yet.
 */
export const RaisedAreaSchema = AreaBaseSchema.extend({
  split: AreaSplitSchema.optional(),
  bandSplit: AreaBandSchema.optional(),
});
export type RaisedArea = z.infer<typeof RaisedAreaSchema>;

/**
 * LV-5e: how a dropped ceiling meets the main ceiling. Absent means a vertical riser. The outline
 * is where the ceiling starts to drop; the slope lies inside it, and `elevation` stays the largest drop.
 * `CHAMFER`: an inclined face of horizontal width `run` (m) along every free edge, flat remainder at full drop.
 * `FULL`: one plane from the free edge down to the farthest point (split areas and the frame only).
 */
export const CeilingTransitionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('CHAMFER'), run: z.number().finite().positive() }),
  z.object({ kind: z.literal('FULL') }),
]);
export type CeilingTransition = z.infer<typeof CeilingTransitionSchema>;

/** A positioned dropped-ceiling area (task 15): a rectangle, a free `polygon`, or a `split` region. */
export const CeilingAreaSchema = AreaBaseSchema.extend({
  split: CeilingSplitSchema.optional(),
  bandSplit: AreaBandSchema.optional(),
  transition: CeilingTransitionSchema.optional(),
  /**
   * LV-8d-3: a thin slab instead of a solid drop. Metres, 0.01 to 0.30 and at least 0.02 less than `elevation` (validator checks,
   * `CEILING_SLAB_INVALID`; the schema only keeps it finite and positive). Absent: solid, unchanged in every byte. Heights and
   * collisions are those of the solid twin; only the mesh (fascia, top face, no riser to the ceiling) and the recess rule change.
   */
  thickness: z.number().finite().positive().optional(),
});
export type CeilingArea = z.infer<typeof CeilingAreaSchema>;

/**
 * LV-8d: one entry of a ceiling frame's cross-section (a polyline in the wall-normal plane, from the wall line inward,
 * starting at the wall at drop 0). The entry moves `run` metres inward (0 is a vertical face) and ends `drop` metres below the
 * main ceiling (absolute, not a delta). After the last entry the surface returns vertically to drop 0 (the open centre).
 * A loose object (LV-8a precedent): unknown keys are kept, so a newer client's extra field survives a round trip.
 */
export const FrameStepSchema = z.looseObject({
  run: z.number().finite().nonnegative(),
  drop: z.number().finite().nonnegative(),
  /**
   * LV-8d-3: marks the LAST entry as a thin slab (a cove lip, `thickness` m thick at its `drop`) after a solid flat ledge of the same
   * drop. Rules (`CEILING_SLAB_INVALID`) are validator checks; absent: a solid band, unchanged.
   */
  thickness: z.number().finite().positive().optional(),
});
export type FrameStep = z.infer<typeof FrameStepSchema>;

/**
 * Whole-room "asma tavan"/tray-ceiling border (task 15 follow-up): a band of `width` metres drops
 * by `elevation` around the room's own walls, following the room's actual `floorPolygon` shape
 * (including non-rectangular rooms) rather than a positioned rectangle. The open centre — the
 * `floorPolygon` inset inward by `width` — stays at the full ceiling height, e.g. for a chandelier.
 * Absent means no frame, unchanged from the original flat-ceiling behaviour.
 */
export const CeilingFrameSchema = z.object({
  width: z.number().finite().positive(),
  elevation: z.number().finite().positive(),
  transition: CeilingTransitionSchema.optional(),
  /**
   * LV-8d: the frame's cross-section from the wall inward (see `FrameStep`). With a `profile` the server derives `width`
   * (sum of the runs) and `elevation` (largest drop) and `transition` must be absent. Absent: the plain frame, unchanged.
   * Permissive on purpose (LV-8a precedent): no length cap here, so a stored document above the cap still parses everywhere;
   * the entry count (1 to 8) and every shape rule are validator checks (`CEILING_FRAME_PROFILE_INVALID`).
   */
  profile: z.array(FrameStepSchema).optional(),
  origin: AreaOriginSchema.optional(),
});
export type CeilingFrame = z.infer<typeof CeilingFrameSchema>;

/**
 * Task 40: a fixed, floor-to-ceiling part of the building inside the room — a structural column
 * ("kolon") or an interior wall that juts into the room (e.g. a partition beside a niche). Both are a
 * footprint extruded to the full ceiling height, so they share geometry, rendering and collision;
 * only the editor presents them differently.
 *
 * `x`/`z` are the footprint's centre in room coordinates and `rotationY` turns it like a placed
 * item's footprint. A WALL is always `RECT`: `width` is its length and `depth` its thickness. A
 * `ROUND` column is a cylinder of diameter `width` (`depth` is kept equal to it).
 */
export const StructureKindSchema = z.enum(['COLUMN', 'WALL']);
export type StructureKind = z.infer<typeof StructureKindSchema>;
export const StructureShapeSchema = z.enum(['RECT', 'ROUND']);
export type StructureShape = z.infer<typeof StructureShapeSchema>;
export const RoomStructureSchema = z.object({
  id: z.string().min(1),
  kind: StructureKindSchema,
  shape: StructureShapeSchema.default('RECT'),
  x: z.number().finite(),
  z: z.number().finite(),
  width: z.number().finite().positive(),
  depth: z.number().finite().positive(),
  rotationY: z.number().finite().default(0),
  /**
   * P3-2g-i: a WALL only. Present = the wall hangs from the ceiling: it spans `ceilingHeight − drop` to
   * `ceilingHeight` (metres down from the flat ceiling, like `CeilingArea.elevation`) instead of
   * floor to ceiling. The range (0.10–0.90 m) and headroom rules are checked by `validateStructures`.
   */
  drop: z.number().finite().positive().optional(),
});
export type RoomStructure = z.infer<typeof RoomStructureSchema>;

/**
 * Task 50-E: a door/window cut through an interior wall (a `RoomStructure` of kind WALL). Kept apart
 * from `RoomDocument.openings`, whose `wallIndex` only names the room's outer walls: an older client
 * reading this document skips the array instead of drawing the door on outer wall `wallIndex`.
 * `offset` runs along the interior wall's length from its start end, the local −X end of its
 * footprint (for a wall attached to a room wall, the end that meets that wall), so it does not
 * change when the wall is rotated. Style, colour and a fitted product live in
 * `SceneDocument.openings` by `id`, exactly as for outer-wall openings.
 */
export const StructureOpeningSchema = z.object({
  id: z.string().min(1),
  structureId: z.string().min(1),
  type: OpeningTypeSchema,
  width: z.number().positive(),
  height: z.number().positive(),
  sillHeight: z.number().nonnegative().default(0),
  offset: z.number().nonnegative(),
  swing: SwingDirectionSchema.default('NONE'),
  /** As on `RoomOpeningSchema` (P3-2g §3): must fit `type` on write, ignored at read time when it does not. */
  kind: OpeningKindSchema.optional(),
  /** As on `RoomOpeningSchema`: RoomPlan's confidence for a scanned interior-wall opening. */
  captureConfidence: OpeningCaptureConfidenceSchema.optional(),
});
export type StructureOpening = z.infer<typeof StructureOpeningSchema>;

/**
 * CV3-01a: a stable identity for one room wall. `RoomDocument.walls[i]` describes edge
 * `floorPolygon[i] → floorPolygon[i+1]`. Ids are minted by the server, unique per room and kept by
 * room copies; `wallIndex` stays the key of all older wall-keyed data. Template seeds never carry them.
 * The pattern admits `__proto__`: code that keys anything by wall id uses a `Map` (or
 * `Object.create(null)`), never a plain object.
 */
export const WALL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * LV-8k: a wall body is `WALL_THICKNESS_DEFAULT` thick unless the wall stores its own `thickness`. The valid range of a typed value is
 * `WALL_THICKNESS_MIN`..`WALL_THICKNESS_MAX` (metres); `WALL_NICHE_MAX` is the schema bound of a wall zone's niche depth.
 */
export const WALL_THICKNESS_DEFAULT = 0.1;
export const WALL_THICKNESS_MIN = 0.1;
export const WALL_THICKNESS_MAX = 0.6;
export const WALL_NICHE_MAX = 0.25;
export const RoomWallSchema = z.object({
  id: z.string().regex(WALL_ID_PATTERN),
  /** LV-8k: metres, the wall body grown outward from the inner face. Lenient here (any finite positive number); readers ignore a value outside the range, the API validates strictly on PATCH. */
  thickness: z.number().positive().finite().optional(),
});
export type RoomWall = z.infer<typeof RoomWallSchema>;

/**
 * P3-4: the room function labels. The literals mirror the Prisma `RoomType` enum (`apps/api/prisma/schema.prisma`);
 * `zones.test.ts` pins the list against a copy of it.
 */
export const RoomTypeSchema = z.enum([
  'LIVING', 'DINING', 'KITCHEN', 'BEDROOM', 'KIDS', 'BATHROOM', 'WC', 'HALLWAY', 'STUDY', 'LAUNDRY',
  'OUTDOOR', 'OFFICE', 'RETAIL', 'HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE',
  /** P3-2m: entrance (counts indoors); TERRACE and GARDEN are outdoor spaces (OUTDOOR kind) and never zone types. */
  'ENTRANCE', 'TERRACE', 'GARDEN',
]);
export type RoomType = z.infer<typeof RoomTypeSchema>;
/** P3-2m: a zone is a sub-area of one indoor room; outdoor space types are not zone labels. */
export const ZoneRoomTypeSchema = RoomTypeSchema.exclude(['TERRACE', 'GARDEN']);
export type ZoneRoomType = z.infer<typeof ZoneRoomTypeSchema>;

/**
 * P3-4: a named sub-area of one room (open kitchen into living). `polygon` is in the room frame, counter-clockwise and
 * simple; with a `split` the server derives it from the floor and the zones before it (`resolveZones`), as for
 * `raisedAreas`. Zones need not tile the floor: the remainder is the space itself. Only confirmed zones are stored.
 */
export const RoomZoneSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  roomType: ZoneRoomTypeSchema.nullable(),
  polygon: z.array(Vec2Schema).min(3).max(32),
  split: AreaSplitSchema.optional(),
  source: z.enum(['SECTION', 'GEOMETRY', 'USER']),
});
export type RoomZone = z.infer<typeof RoomZoneSchema>;

export const RoomDocumentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  source: RoomSourceSchema,
  originClass: CapabilityClassSchema,
  /** Closed simple polygon, ≥3 vertices, counter-clockwise when viewed from above (+Y). Not repeated at the end. */
  floorPolygon: z.array(Vec2Schema).min(3),
  /** Metres. */
  ceilingHeight: z.number().positive().max(10),
  openings: z.array(RoomOpeningSchema).default([]),
  capturedObjects: z.array(CapturedObjectSchema).default([]),
  raisedAreas: z.array(RaisedAreaSchema).default([]),
  /**
   * Optional: absent/empty means a flat ceiling (task 15), so older documents render unchanged.
   * Same rectangle shape as `raisedAreas`; `elevation` here is how far the ceiling drops, so the
   * local ceiling height under one of these is `ceilingHeight - elevation`.
   */
  ceilingAreas: z.array(CeilingAreaSchema).default([]),
  /** Optional: absent means no tray-ceiling border around the room (task 15 follow-up). */
  ceilingFrame: CeilingFrameSchema.optional(),
  /** Columns and interior walls (task 40). Absent/empty means none, so older documents are unchanged. */
  structures: z.array(RoomStructureSchema).optional(),
  /** P3-4 S1: labelled sub-areas of this one room (open plan). Absent/empty means none, as for `structures`. */
  zones: z.array(RoomZoneSchema).max(8).optional(),
  /** Doors/windows in interior walls (task 50-E). Absent/empty means none, as for `structures`. */
  structureOpenings: z.array(StructureOpeningSchema).optional(),
  surfaceColors: SurfaceColorsSchema.optional(),
  /** CV3-01a: one entry per polygon edge, in edge order. Absent on rooms saved before wall ids. */
  walls: z.array(RoomWallSchema).optional(),
}).superRefine((room, ctx) => {
  if (room.walls) {
    if (room.walls.length !== room.floorPolygon.length) ctx.addIssue({
      code: 'custom', path: ['walls'],
      message: 'There must be exactly one wall per polygon edge.',
    });
    const ids = new Set<string>();
    room.walls.forEach(({ id }, index) => {
      if (ids.has(id)) ctx.addIssue({ code: 'custom', path: ['walls', index, 'id'], message: 'Wall ids must be unique.' });
      ids.add(id);
    });
  }
  const seen = new Set<number>();
  room.surfaceColors?.walls?.forEach(({ wallIndex }, index) => {
    if (seen.has(wallIndex) || wallIndex >= room.floorPolygon.length) ctx.addIssue({
      code: 'custom', path: ['surfaceColors', 'walls', index, 'wallIndex'],
      message: 'Wall colour indices must be unique and refer to a polygon edge.',
    });
    seen.add(wallIndex);
  });
});
export type RoomDocument = z.infer<typeof RoomDocumentSchema>;

// ───────────────────────────── scene document ─────────────────────────────

// M9-4 P1c: `MATCH` is an item the scan-to-editor matcher placed (capability `match-origin-v1`, flag ROOM_MATCH_ENABLED).
export const PlacementOriginSchema = z.enum(['MANUAL', 'AI', 'MATCH']);
export type PlacementOrigin = z.infer<typeof PlacementOriginSchema>;

// CV3-01a (custom furniture): per-field shapes only. Cross-item rules (run and slot references, corners, limits) are
// `validateScene` BLOCK issues, so a stored or filtered scene always parses. The shared option id/key/value shapes live
// in ./configPrimitives (CV3-01b: the template revision schema reuses them without an import cycle).
const ConfigOptionsSchema = z
  .custom<unknown>(noReservedOptionKeys)
  .pipe(
    z
      .record(ConfigOptionKeySchema, ConfigOptionValueSchema)
      .refine((o) => Object.keys(o).length <= CONFIG_OPTIONS_MAX),
  );

/**
 * The highest template revision a config may pin (CV3-01b-2 review S1): it fits the `integer` column with room to spare and
 * equals the revisions read's 9-digit bound, so a crafted value is a 400, never a database error.
 */
export const CONFIG_TEMPLATE_REV_MAX = 999_999_999;

/**
 * CV3-03 ADR-03-1: a run's length bound, metres. Runs, insets and member offsets are frame-independent: they never change
 * when the room or a structure is edited, and every member pose is derived from them (`applyRunPoses`).
 */
export const RUN_MAX_M = 30;

/** A configured module (CV3): its own size in metres within a template revision's ranges (checked by `resolveConfig`). */
export const PlacedItemConfigSchema = z
  .object({
    templateRev: z.number().int().positive().max(CONFIG_TEMPLATE_REV_MAX),
    width: z.number().positive().max(CONFIG_DIMENSION_MAX.width),
    height: z.number().positive().max(CONFIG_DIMENSION_MAX.height),
    depth: z.number().positive().max(CONFIG_DIMENSION_MAX.depth),
    options: ConfigOptionsSchema.default({}),
    frontFinish: ConfigOptionIdSchema.optional(),
    handle: ConfigOptionIdSchema.optional(),
    carcass: ConfigOptionIdSchema.optional(),
    worktop: ConfigOptionIdSchema.optional(),
    /** CV3-09 §3.2: the storage interior grid (bays and zones); needs the `custom-furniture-v3` capability. */
    interior: StorageInteriorSchema.optional(),
  })
  .strict();
export type PlacedItemConfig = z.infer<typeof PlacedItemConfigSchema>;

/** An appliance or sink in a configured host's slot (CV3). */
export const PlacedItemSlotSchema = z
  .object({ hostItemId: z.string().min(1).max(64), key: ConfigOptionIdSchema })
  .strict();
export type PlacedItemSlot = z.infer<typeof PlacedItemSlotSchema>;

/**
 * CV2-16e0a: the chosen size of a stretchable product (the value, not intent: a clamp or snap is persisted here).
 * Absent = the product's default size, exactly as before. Exclusive with `config`.
 */
export const PlacedItemParamsSchema = z
  .object({
    width: z.number().positive().max(PARAM_MAX_M.width).optional(),
    depth: z.number().positive().max(PARAM_MAX_M.depth).optional(),
    height: z.number().positive().max(PARAM_MAX_M.height).optional(),
    open: z.number().min(0).max(1).optional(),
  })
  .strict();
export type PlacedItemParams = z.infer<typeof PlacedItemParamsSchema>;

/**
 * CV2-16e0a: what a placed item is bound to (intent; `position`/`rotationY`/`wallIndex` stay as the cache). An `ITEM` host is not in the
 * union; it is added later (CV3 worktops) together with its own capability key. Exclusive with `runId`, `slot`, `compositionId`, `parentItemId`.
 */
export const PlacedItemHostSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('RAIL'), railId: z.string().min(1).max(64) }).strict(),
  z
    .object({
      kind: z.literal('OPENING'),
      openingId: z.string().min(1).max(64),
      place: z.enum(['BELOW', 'ABOVE', 'FILL']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('WALL'),
      wallIndex: z.number().int().nonnegative(),
      from: z.number().finite().min(0),
      to: z.number().finite().min(0),
    })
    .strict()
    .refine((host) => host.to > host.from, { message: 'to must be greater than from', path: ['to'] }),
]);
export type PlacedItemHost = z.infer<typeof PlacedItemHostSchema>;

/**
 * CV3-09s §4: the shelf cell of a storage module that hosts a SURFACE guest (with `parentItemId`). `zone` is the SHELVES zone key
 * (`b{bay}z{zone}`, 1-based, as `ResolvedZone.key`), `cell` the cell index from the bottom (0 = on the zone floor, k = on shelf k), the
 * same index the decorative fill uses. Absent = the host's top, as before. Cross-item rules (the host is a storage member, SURFACE,
 * exclusivity with `host`/`slot`/`runId`) are `validateScene` BLOCKs, so a stored scene always parses. Capability `storage-shelf-v1`.
 */
export const PlacedItemShelfSchema = z
  .object({ zone: z.string().regex(/^b[1-6]z[1-8]$/), cell: z.number().int().min(0).max(8) })
  .strict();
export type PlacedItemShelf = z.infer<typeof PlacedItemShelfSchema>;

/**
 * A catalog product placed in the design. Scale is always 1 (FR-VND-07) and
 * therefore not stored. Dimensions come from the product record, never from here,
 * except for a configured module (CV3 `config`).
 */
export const PlacedItemSchema = z.object({
  id: z.string().min(1),
  productId: z.string().min(1),
  variantId: z.string().min(1).nullable().default(null),
  /** Asset version the item was placed with (FR-AST-07). */
  assetVersion: z.number().int().positive(),
  position: Vec3Schema,
  rotationY: z.number().finite(),
  anchor: AnchorTypeSchema,
  /** For WALL anchors: which wall the item is attached to. */
  wallIndex: z.number().int().nonnegative().optional(),
  /** For SURFACE anchors: the placed item whose top surface hosts this one. */
  parentItemId: z.string().min(1).optional(),
  origin: PlacementOriginSchema.default('MANUAL'),
  /** CV3: a configured module; its size comes from here instead of the product (`itemDims`). */
  config: PlacedItemConfigSchema.optional(),
  /** CV3: the kitchen run that owns this item; its `wallIndex` is then derived from the run, not authoritative. */
  runId: z.string().min(1).max(64).optional(),
  /** CV3: the configured host slot this item sits in. */
  slot: PlacedItemSlotSchema.optional(),
  /**
   * CV3-03 (ADR-03-1): metres from the run's fixed end to this member's near edge. Frame-independent; the member's
   * `position`, `rotationY` and `wallIndex` are a cache derived from it (`applyRunPoses`).
   */
  runOffset: z.number().min(0).max(RUN_MAX_M).optional(),
  /** MOD-1a: the composition (`SceneDocument.compositions`) this item is a member of; cross-item rules are `validateScene`. */
  compositionId: z.string().min(1).max(64).optional(),
  /** CV2-16e0a: the chosen size of a stretchable product; absent = the product's default size. Exclusive with `config`. */
  params: PlacedItemParamsSchema.optional(),
  /** CV2-16e0a: the host (rail, opening, wall span) this item is bound to; exclusive with run, slot, composition and surface parent. */
  host: PlacedItemHostSchema.optional(),
  /** CV3-09s: the shelf cell of the SURFACE host (`parentItemId`) this guest stands in; absent = on the host's top. */
  shelf: PlacedItemShelfSchema.optional(),
  /** 66-E E1 (capability `bedding-fold-v1`): a duvet or bedspread shown folded (the second model) instead of draped. Absent means draped. */
  fold: z.boolean().optional(),
  /** PRO-V1-8 (capability `external-products-v1`): kind and size of an off-platform product (`productId` is `external:<uuid>`). */
  external: PlacedItemExternalSchema.optional(),
});
export type PlacedItem = z.infer<typeof PlacedItemSchema>;

export const MaterialRefSchema = z
  .object({
    productId: z.string().uuid().optional(),
    variantId: z.string().uuid().optional(),
    /** Key into the platform material library (e.g. "floor/oak-light"). Stays the fallback an older client reads next to `colorHex`. */
    key: z.string().min(1),
    /**
     * LV-8 ADR-1 §4 (capability `material-color-v1`): a free sRGB colour instead of a catalogue product. Exclusive with
     * `productId`/`variantId`; never priced. Strict `#rrggbb` lowercase: clients normalise (`normalizeColorHex`) before save.
     */
    colorHex: ColorHexSchema.optional(),
  })
  .superRefine((material, ctx) => {
    if (material.colorHex !== undefined && (material.productId !== undefined || material.variantId !== undefined))
      ctx.addIssue({ code: 'custom', path: ['colorHex'], message: 'MATERIAL_COLOR_WITH_PRODUCT' });
  });
export type MaterialRef = z.infer<typeof MaterialRefSchema>;

export const WallFinishSchema = z.object({
  wallIndex: z.number().int().nonnegative(),
  material: MaterialRefSchema,
});
export type WallFinish = z.infer<typeof WallFinishSchema>;

/**
 * 51-B: the paint or surface product on a column or interior wall (`RoomDocument.structures`, by
 * id): every face of a column, both faces of an interior wall. It lives in the scene like `walls`,
 * so each design of a room can have its own. Absent means the room's default wall material, as
 * before.
 */
export const StructureFinishSchema = z.object({
  structureId: z.string().min(1),
  material: MaterialRefSchema,
});
export type StructureFinish = z.infer<typeof StructureFinishSchema>;

/**
 * 54-C: a curtain rail along a room wall, from `offset` metres after the wall's start for
 * `length` metres, its rod `height` metres above the floor. A design-level fitting like a wall
 * finish, so each design of a room has its own. Curtains hang only from a rail.
 *
 * 57-D: `mount` says what holds it. `CEILING` is a korniş fixed under the local ceiling: its
 * height follows the ceiling (the editor keeps writing that effective height to `height`, so a
 * reader that drops `mount` still gets a wall rail at the right place). `WALL` (or absent, as in
 * every design saved before 57-D) is a wall-mounted rail whose height the user sets.
 */
export const CurtainRailMountSchema = z.enum(['CEILING', 'WALL']);
export type CurtainRailMount = z.infer<typeof CurtainRailMountSchema>;
/**
 * CV2-21: one layer of a rail; index 0 is the back layer (next to the window), the last the front (towards the room). A layer
 * names at most one curtain item. `open` (0 = closed .. 1 = fully open, absent = closed) is the per-layer open state (step 21d).
 */
export const CurtainRailLayerSchema = z
  .object({
    /** The curtain item hanging on this layer; absent = empty layer. A dangling id is tolerated (the slot counts as empty). */
    itemId: z.string().min(1).max(64).optional(),
    open: z.number().min(0).max(1).optional(),
  })
  .strict();
export type CurtainRailLayer = z.infer<typeof CurtainRailLayerSchema>;
/** CV2-21: a korniş or rail holds 1..3 layers. */
export const CURTAIN_RAIL_MAX_LAYERS = 3;

export const CurtainRailSchema = z
  .object({
    id: z.string().min(1),
    wallIndex: z.number().int().nonnegative(),
    offset: z.number().finite(),
    length: z.number().positive().max(20),
    height: z.number().positive().max(10),
    mount: CurtainRailMountSchema.optional(),
    /**
     * CV2-21: 1-3 layers, back to front (needs the `curtain-layers-v1` capability: an older client would strip this key on save).
     * Absent = the legacy single layer: every curtain on the rail hangs at layer 0, exactly as before.
     */
    layers: z.array(CurtainRailLayerSchema).min(1).max(CURTAIN_RAIL_MAX_LAYERS).optional(),
  })
  .refine(
    (rail) => {
      const ids = (rail.layers ?? []).flatMap((layer) => (layer.itemId === undefined ? [] : [layer.itemId]));
      return new Set(ids).size === ids.length;
    },
    { message: 'A curtain can hang on only one layer of a rail.', path: ['layers'] },
  );
export type CurtainRail = z.infer<typeof CurtainRailSchema>;

/**
 * A thin strip along the base of every wall (task 13), cut at floor-level openings (doors) and
 * left solid under windows. Absent means off — existing designs render unchanged. Height is
 * user-adjustable within a realistic skirting-board range; colour reuses the plain-paint wall
 * materials rather than a library of its own.
 */
export const DEFAULT_BASEBOARD_THICKNESS = 0.015;
export const BASEBOARD_THICKNESS_MIN = 0.008;
export const BASEBOARD_THICKNESS_MAX = 0.03;

/**
 * CV2-25a1 (skirting-v1): the profile id is a bounded string, not an enum (architect review 2 F1). The capability header
 * is a feature key, not a content version, so a client that declares `skirting-v1` must still parse a design holding a
 * profile id it does not know; the engine registry (`skirting/profiles.ts`) renders an unknown id as flat and
 * `validateScene` warns `BASEBOARD_PROFILE_UNKNOWN`. The value is preserved on save.
 */
export const BASEBOARD_PROFILE_PATTERN = /^[a-z0-9-]{1,24}$/;
/** Cap on `Baseboard.wallOverrides` (CV2-25 §3). */
export const BASEBOARD_WALL_OVERRIDES_MAX = 256;

const BaseboardProfileIdSchema = z.string().regex(BASEBOARD_PROFILE_PATTERN);
const BaseboardThicknessSchema = z.number().finite().min(BASEBOARD_THICKNESS_MIN).max(BASEBOARD_THICKNESS_MAX);

/** The skirting-v1 look fields shared by the room default and a per-wall snapshot; every one of them is optional new content. */
const baseboardLookFields = {
  /** Surface product as the material (same shape as `MaterialRef`); `variantId` needs `productId`. */
  productId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  /** Use `scene.floor`'s look; wins over `key`/`productId` when set. */
  matchFloor: z.literal(true).optional(),
  profile: BaseboardProfileIdSchema.optional(),
};

/** A complete per-wall style snapshot (CV2-25 §3): the default's fields, not a partial merge. */
export const BaseboardStyleSchema = z
  .object({
    key: z.string().min(1),
    ...baseboardLookFields,
    height: z.number().finite().min(0.04).max(0.2),
    thickness: BaseboardThicknessSchema.optional(),
  })
  .superRefine((style, ctx) => {
    if (style.variantId !== undefined && style.productId === undefined)
      ctx.addIssue({ code: 'custom', path: ['variantId'], message: 'variantId needs productId' });
  });
export type BaseboardStyle = z.infer<typeof BaseboardStyleSchema>;

/**
 * One per-wall skirting override. A wall is identified by `wallIndex` (a hint) plus `at`, the wall's start vertex in
 * room-local metres on the counter-clockwise polygon (CV2-25 §3.1). `enabled: false` = no skirting on that wall;
 * `enabled: true` without `style` inherits the room default; `style` is allowed only with `enabled: true`.
 */
export const BaseboardWallOverrideSchema = z
  .object({
    wallIndex: z.number().int().nonnegative(),
    at: Vec2Schema,
    enabled: z.boolean(),
    style: BaseboardStyleSchema.optional(),
  })
  .superRefine((override, ctx) => {
    if (override.style !== undefined && !override.enabled)
      ctx.addIssue({ code: 'custom', path: ['style'], message: 'style is allowed only with enabled: true' });
  });
export type BaseboardWallOverride = z.infer<typeof BaseboardWallOverrideSchema>;

export const BaseboardSchema = z
  .object({
    key: z.string().min(1),
    height: z.number().finite().min(0.04).max(0.2),
    thickness: BaseboardThicknessSchema.optional(),
    // CV2-25a1 (capability `skirting-v1`): additive and optional; an absent field stays absent (no Zod default).
    ...baseboardLookFields,
    wallOverrides: z.array(BaseboardWallOverrideSchema).max(BASEBOARD_WALL_OVERRIDES_MAX).optional(),
  })
  .superRefine((board, ctx) => {
    if (board.variantId !== undefined && board.productId === undefined)
      ctx.addIssue({ code: 'custom', path: ['variantId'], message: 'variantId needs productId' });
    const indices = new Set<number>();
    const starts = new Set<string>();
    (board.wallOverrides ?? []).forEach((override, k) => {
      if (indices.has(override.wallIndex))
        ctx.addIssue({ code: 'custom', path: ['wallOverrides', k, 'wallIndex'], message: 'duplicate wallIndex' });
      indices.add(override.wallIndex);
      const at = `${override.at[0]},${override.at[1]}`;
      if (starts.has(at)) ctx.addIssue({ code: 'custom', path: ['wallOverrides', k, 'at'], message: 'duplicate at' });
      starts.add(at);
    });
  });
export type Baseboard = z.infer<typeof BaseboardSchema>;

/**
 * CV2-25: true when the baseboard carries none of the skirting-v1 fields (`profile`, `productId`, `variantId`,
 * `matchFloor`, a non-empty `wallOverrides`; an empty list counts as absent): the pre-CV2-25 `{key, height[, thickness]}` shape, rendered by the legacy builder.
 */
export function isLegacyBaseboard(board: Baseboard | undefined): boolean {
  return (
    board === undefined ||
    (board.profile === undefined &&
      board.productId === undefined &&
      board.variantId === undefined &&
      board.matchFloor === undefined &&
      (board.wallOverrides === undefined || board.wallOverrides.length === 0))
  );
}

/**
 * CV2-25 §9 AI guard: true when the baseboard holds any skirting-v1 field or a `skirting/*` colour key. The AI composer
 * leaves such a baseboard untouched (never auto-change existing items).
 */
export function isSkirtingBaseboard(board: Baseboard | undefined): boolean {
  return board !== undefined && (!isLegacyBaseboard(board) || board.key.startsWith('skirting/'));
}

export const LightingPresetSchema = z.enum(['DAYLIGHT', 'WARM_EVENING', 'COOL_WHITE', 'DIM']);
export type LightingPreset = z.infer<typeof LightingPresetSchema>;

/**
 * CV2-20: the optic of a SPOT fixture. `CLEAR` is the bare reflector and is never stored (an absent `optic` means CLEAR); the others
 * are visual accessories (opal / soft diffuser, honeycomb louvre, spread lens, oval lens, wall-washer). A later snoot needs a new value.
 */
export const LightOpticSchema = z.enum(['CLEAR', 'OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH']);
export type LightOptic = z.infer<typeof LightOpticSchema>;

/** Optional per-fixture overrides. Omission preserves the exact legacy scene payload. */
export const FixtureLightSchema = z.object({
  itemId: z.string().min(1),
  on: z.boolean().default(true),
  intensity: z.number().finite().min(0).max(3).default(1),
  colorTemp: z.number().int().min(2000).max(6500).optional(),
  /** SPOT fixtures only: cone half-angle in degrees. Ignored by every other fixture type. */
  angle: z.number().min(10).max(90).optional(),
  /**
   * CV2-20, SPOT fixtures only: the beam's FULL angle in degrees (10..150). When present it wins over the legacy half-angle `angle`
   * (the editor removes `angle` when it writes `beam`). Absent on every legacy entry: such a spot renders exactly as before.
   * Tolerant on parse: an out-of-range or non-numeric value is dropped (`catch`), it never rejects the whole scene (forward-compat).
   */
  beam: z.number().min(10).max(150).optional().catch(undefined),
  /** CV2-20, SPOT fixtures only: the accessory optic. Absent means CLEAR. Tolerant on parse: an unknown value (a future optic) or a stored `CLEAR` is dropped, never rejecting the scene; writers never store `CLEAR`. */
  optic: LightOpticSchema.exclude(['CLEAR']).optional().catch(undefined),
  /**
   * SPOT fixtures only (54-B): how far, in metres, the spot sinks into the ceiling slab, so only
   * its light-emitting face shows. Absent means flush below the ceiling, as before.
   */
  recess: z.number().min(0).max(0.3).optional(),
  /**
   * S7-02 (Işık-2): chosen light profile id (one of the seeded LightProfile ids; absent = product default).
   * Tolerant on parse: an invalid or empty value is dropped, never rejecting the whole scene.
   */
  profileId: z.string().min(1).max(64).optional().catch(undefined),
});
export type FixtureLight = z.infer<typeof FixtureLightSchema>;

/**
 * User-controlled exterior sun. Plan coordinates are x right / z down.
 * Azimuth is where the light comes FROM, as a compass angle viewed from above:
 * 0° = toward −z (top of the plan), 90° = +x (right), 180° = +z, 270° = −x.
 * Elevation is the angle above the horizon; 90° is straight overhead. Intensity
 * 1 is the legacy DAYLIGHT sun (1.6 in renderer units). An absent colour
 * temperature means the daylight white #fff6e6.
 */
export const ExteriorLightSchema = z.object({
  azimuth: z.number().finite().min(0).max(360),
  elevation: z.number().finite().min(5).max(90),
  intensity: z.number().finite().min(0).max(3).default(1),
  colorTemp: z.number().int().min(2000).max(6500).optional(),
  /** Day/night preset the sun handle's look follows; absence means 'SUN' (pre-task-12 documents). */
  mode: z.enum(['SUN', 'MOON']).optional(),
});
export type ExteriorLight = z.infer<typeof ExteriorLightSchema>;

/** Door leaf shapes and window frame layouts the editor can render (curated, like materials). */
export const OpeningStyleSchema = z.enum([
  'FLAT',
  'PANEL',
  'GLAZED',
  'DOUBLE',
  'SINGLE',
  'GRID',
  'TRANSOM',
]);
export type OpeningStyle = z.infer<typeof OpeningStyleSchema>;

/** Per-opening finish chosen in the design (the opening itself lives in the room document). */
export const OpeningFinishSchema = z.object({
  productId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  openingId: z.string().min(1),
  style: OpeningStyleSchema.optional(),
  /** Key into the editor's opening colour palette (e.g. 'white', 'oak'). */
  color: z.string().min(1).optional(),
});
export type OpeningFinish = z.infer<typeof OpeningFinishSchema>;

/** Per-design deltas from the scanned world pose. Room truth remains unchanged. */
export const CapturedEditSchema = z.object({
  capturedId: z.string().min(1),
  hidden: z.boolean().optional(),
  colorHex: ColorHexSchema.optional(),
  move: z
    .object({
      dx: z.number().finite(),
      dz: z.number().finite(),
      dRotationY: z.number().finite(),
    })
    .optional(),
  replacedByItemId: z.string().min(1).optional(),
});
export type CapturedEdit = z.infer<typeof CapturedEditSchema>;
const CapturedEditsSchema = z
  .array(CapturedEditSchema)
  .max(150)
  .superRefine((edits, ctx) => {
    const captured = new Set<string>();
    const replaced = new Set<string>();
    edits.forEach((edit, index) => {
      if (captured.has(edit.capturedId))
        ctx.addIssue({
          code: 'custom',
          path: [index, 'capturedId'],
          message: 'Captured ids must be unique.',
        });
      captured.add(edit.capturedId);
      if (edit.replacedByItemId) {
        if (replaced.has(edit.replacedByItemId))
          ctx.addIssue({
            code: 'custom',
            path: [index, 'replacedByItemId'],
            message: 'Replacing item ids must be unique.',
          });
        replaced.add(edit.replacedByItemId);
      }
    });
  });

/** A run's wall: a room wall by its stable id (CV3-01a Part A) or one face of an interior wall. */
export const KitchenRunWallRefSchema = z.union([
  z.object({ wallId: z.string().min(1).max(64) }).strict(),
  z.object({ structureId: z.string().min(1).max(64), side: z.enum(['A', 'B']) }).strict(),
]);
export type KitchenRunWallRef = z.infer<typeof KitchenRunWallRefSchema>;

/**
 * CV3 (ADR-03-1): a row of base or wall modules along one wall or interior-wall face. Only room-independent quantities are
 * stored: the wall end the run is measured from (`fixedEnd`), its distance from that end (`inset`) and, per wall vertex,
 * the run that meets this one there (`corners`). The span follows the members (`PlacedItem.runOffset`); there is no
 * stored length. Replaces the 01a `start`/`end`/`corner` fields outright (never on `main`, no legacy reader).
 */
export const KitchenRunSchema = z
  .object({
    id: z.string().min(1).max(64),
    kind: z.enum(['BASE', 'WALL']),
    wall: KitchenRunWallRefSchema,
    /** The wall end the run is measured from. */
    fixedEnd: z.enum(['START', 'END']).default('START'),
    /** Metres from that wall end to the run's fixed end. */
    inset: z.number().min(0).max(RUN_MAX_M).default(0),
    /** The run that meets this one at the wall's start / end vertex (reciprocity is a `validateScene` rule). */
    corners: z
      .object({ start: z.string().min(1).max(64).optional(), end: z.string().min(1).max(64).optional() })
      .strict()
      .optional(),
    plinth: z
      .object({ height: z.number().min(0.05).max(0.2), recess: z.number().min(0).max(0.1), finish: ConfigOptionIdSchema })
      .strict()
      .optional(),
    cornice: z.object({ height: z.number().min(0.02).max(0.2), finish: ConfigOptionIdSchema }).strict().optional(),
    /**
     * CV3-04 (ADR-04-1): the run's worktop finish, a `worktop` option id of the run's line (BASE runs only). The worktop
     * is derived per run, never stored; absent means the line's first visible worktop option. Needs
     * `custom-furniture-v2`.
     */
    worktop: z.object({ finish: ConfigOptionIdSchema }).strict().optional(),
  })
  .strict();
export type KitchenRun = z.infer<typeof KitchenRunSchema>;

// ───────────────────────────── design layer (LV-8 ADR-1 stage 1b) ─────────────────────────────

const zoneM = z.number().finite();
const zoneId = z.string().regex(DESIGN_ZONE_ID);
/** Display-only data every kind may carry (as LV-8a §7); never geometry. */
const ZoneBase = {
  id: zoneId,
  name: z.string().max(40).optional(),
  groupId: zoneId.optional(),
};
/** Metres along a wall from its start vertex (counter-clockwise polygon, `wallsOf`), `0 <= from < to`. */
const zoneAlong = { from: zoneM.nonnegative(), to: zoneM.positive() };
const alongOrdered = (zone: { from: number; to: number }, ctx: z.RefinementCtx): void => {
  if (!(zone.from < zone.to)) ctx.addIssue({ code: 'custom', path: ['to'], message: 'DESIGN_ZONE_SPAN' });
};

/** 8f.2 (deferred in stage 1b: the schema carries it so the capability key exists; nothing merges or renders it yet). */
export const DesignOpeningSchema = z
  .object({
    id: zoneId,
    along: zoneM.nonnegative(),
    width: zoneM.positive().max(5),
    height: zoneM.positive().max(5),
    sillHeight: zoneM.min(0).max(5),
    productId: z.string().uuid().optional(),
  })
  .loose();
export type DesignOpening = z.infer<typeof DesignOpeningSchema>;

export const FloorZoneSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('FLOOR_ZONE'),
    preset: AreaPresetSchema.optional(),
    /** 3-32 vertices, room frame. Winding and simplicity are validator checks (either winding is accepted, as for holes). */
    polygon: z.array(Vec2Schema).min(3).max(32),
    holes: z.array(z.array(Vec2Schema).min(3).max(32)).max(8).optional(),
    finish: MaterialRefSchema.optional(),
    /** Absolute metres above the base floor; absent = a finish only, no level change. */
    elevation: zoneM.positive().max(0.6).optional(),
  })
  .loose();

export const CeilingPresetSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('CEILING_PRESET'),
    preset: AreaPresetSchema,
    areas: z.array(CeilingAreaSchema).min(1).max(64),
    frame: CeilingFrameSchema.optional(),
    finish: MaterialRefSchema.optional(),
  })
  .loose();

/**
 * LV-8e A2: a finish-only zone on the ceiling (one ceiling plane; the plane rule is a validator check, the schema does not know the room).
 * The finish is required: a ceiling zone without one would be a no-op. Same polygon bounds as `FloorZoneSchema`.
 */
export const CeilingZoneSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('CEILING_ZONE'),
    polygon: z.array(Vec2Schema).min(3).max(32),
    holes: z.array(z.array(Vec2Schema).min(3).max(32)).max(8).optional(),
    finish: MaterialRefSchema,
  })
  .loose();

/** CV3-10 (spec §4.1): a relief panel on a lining. Style fields outside the chosen style are ignored (kept, so switching style back restores them). */
const range = (r: readonly [number, number, number]) => zoneM.min(r[0]).max(r[1]);
export const WallPanelSchema = z
  .object({
    style: z.enum(WALL_PANEL_STYLES),
    /** SLAT: çıta width, depth (relief) and the gap between çıtas; `backBoard` false puts the çıtas straight on the lining. */
    slatWidth: range(WALL_TREATMENT_LIMITS.slat.width).optional(),
    slatDepth: range(WALL_TREATMENT_LIMITS.slat.depth).optional(),
    slatGap: range(WALL_TREATMENT_LIMITS.slat.gap).optional(),
    backBoard: z.boolean().optional(),
    /** BOARD: tongue-and-groove board width; `vGroove` false draws the boards butted. */
    boardWidth: range(WALL_TREATMENT_LIMITS.board.width).optional(),
    vGroove: z.boolean().optional(),
    /** FRAMED: chair rail height above the zone bottom, frame inset and moulding width. */
    railHeight: range(WALL_TREATMENT_LIMITS.framed.rail).optional(),
    frameInset: range(WALL_TREATMENT_LIMITS.framed.inset).optional(),
    moulding: range(WALL_TREATMENT_LIMITS.framed.moulding).optional(),
    finish: MaterialRefSchema.optional(),
    /** Hidden LED strip in a shadow gap at the lining's edge (spec §4.2). */
    led: z.enum(WALL_LED_EDGES).optional(),
  })
  .loose();
export type WallPanel = z.infer<typeof WallPanelSchema>;

/**
 * CV3-10 (spec §4.3): a recess cut into a lining (niş; with `shelves` > 0 a gömme raf). `from/to` are metres along the wall (the zone's frame),
 * `bottom/top` metres above the floor; the fit inside the zone, overlap, depth and openings are validator checks (`RECESS_*`).
 */
export const WallRecessSchema = z
  .object({
    id: zoneId,
    ...zoneAlong,
    bottom: zoneM.min(0).max(10),
    top: zoneM.positive().max(10),
    depth: zoneM.min(WALL_TREATMENT_LIMITS.recessDepth[0]).max(WALL_TREATMENT_LIMITS.recessDepth[1]),
    shelves: z.number().int().min(0).max(WALL_TREATMENT_LIMITS.recessShelves).optional(),
    led: z.boolean().optional(),
    /** CV3-11 (`light-lines-v1`): two vertical strips at the recess sides. */
    ledSides: z.boolean().optional(),
    /** CV3-11: a strip under the front edge of every shelf (needs `shelves` > 0: `RECESS_SHELF_LED_NO_SHELVES`, an engine check). */
    ledShelves: z.boolean().optional(),
    /** CV3-11: the back face becomes a diffuser panel (exclusive with `backFinish`: `RECESS_BACKGLOW_WITH_FINISH`, an engine check). */
    backGlow: z.boolean().optional(),
    backFinish: MaterialRefSchema.optional(),
  })
  .loose()
  .superRefine((recess, ctx) => {
    alongOrdered(recess, ctx);
    if (!(recess.bottom < recess.top)) ctx.addIssue({ code: 'custom', path: ['top'], message: 'RECESS_BOTTOM_ABOVE_TOP' });
  });
export type WallRecess = z.infer<typeof WallRecessSchema>;

export const WallZoneSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('WALL_ZONE'),
    wallId: z.string().regex(WALL_ID_PATTERN),
    ...zoneAlong,
    top: zoneM.positive().max(10).optional(),
    /** LV-8f A3: the zone starts this high above the floor (an accent panel, an upper band); absent = 0. `bottom < top` when both are given. */
    bottom: zoneM.min(0).max(10).optional(),
    finish: MaterialRefSchema.optional(),
    protrusion: zoneM.min(0.01).max(0.3).optional(),
    niche: zoneM.min(0.02).max(WALL_NICHE_MAX).optional(),
    opening: DesignOpeningSchema.optional(),
    /** CV3-10 (`wall-treatments-v1`): a relief panel on this lining; needs `protrusion`. */
    panel: WallPanelSchema.optional(),
    /** CV3-10 (`wall-treatments-v1`): recesses cut into this lining; need `protrusion` (never with the body `niche`). */
    recesses: z.array(WallRecessSchema).max(WALL_TREATMENT_LIMITS.recessesPerZone).optional(),
  })
  .loose()
  .superRefine((zone, ctx) => {
    alongOrdered(zone, ctx);
    if (zone.bottom !== undefined && zone.top !== undefined && !(zone.bottom < zone.top))
      ctx.addIssue({ code: 'custom', path: ['bottom'], message: 'WALL_ZONE_BOTTOM_ABOVE_TOP' });
    if (zone.protrusion !== undefined && zone.niche !== undefined)
      ctx.addIssue({ code: 'custom', path: ['niche'], message: 'WALL_ZONE_PROTRUSION_AND_NICHE' });
    if (zone.panel !== undefined && zone.protrusion === undefined)
      ctx.addIssue({ code: 'custom', path: ['panel'], message: 'WALL_PANEL_NEEDS_LINING' });
    if (zone.recesses !== undefined && zone.protrusion === undefined)
      ctx.addIssue({ code: 'custom', path: ['recesses'], message: 'RECESS_NEEDS_LINING' });
    const ids = new Set<string>();
    for (const [i, recess] of (zone.recesses ?? []).entries()) {
      if (ids.has(recess.id)) ctx.addIssue({ code: 'custom', path: ['recesses', i, 'id'], message: 'RECESS_ID_DUPLICATE' });
      ids.add(recess.id);
    }
  });

export const NewWallSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('NEW_WALL'),
    x: zoneM,
    z: zoneM,
    width: zoneM.positive(),
    depth: zoneM.positive(),
    rotationY: zoneM.default(0),
    drop: zoneM.positive().optional(),
    finish: MaterialRefSchema.optional(),
    openings: z.array(DesignOpeningSchema).max(4).optional(),
  })
  .loose();

export const JoinerySchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('JOINERY'),
    wallId: z.string().regex(WALL_ID_PATTERN),
    ...zoneAlong,
    depth: zoneM.min(0.15).max(0.8),
    /** Upper bound against `ceilingHeight` is a validator check (the schema does not know the room). */
    height: zoneM.min(0.2).max(10),
    baseY: zoneM.min(0).max(2.4),
    /** An unknown type renders as a plain box, like skirting profiles. */
    type: z.string().regex(/^[a-z0-9-]{1,24}$/),
    finish: MaterialRefSchema.optional(),
    /** Reserved for CV3/modular; ignored in 8f. */
    productId: z.string().uuid().optional(),
  })
  .loose()
  .superRefine(alongOrdered);

export const CeilingOpeningSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('CEILING_OPENING'),
    /** The CENTRE of the rectangle (like `NEW_WALL` and every footprint), room frame, metres; `rotationY` turns it about its centre. */
    x: zoneM,
    z: zoneM,
    /** Bounds (0.30-3.0 m a side, `splay` <= 1) are validator checks in `resolveDesign` (DESIGN_LIMITS rule: a stored scene must keep parsing). */
    width: zoneM.positive(),
    depth: zoneM.positive(),
    rotationY: zoneM.default(0),
    /** A catalogue skylight/glazing product; carried and ignored until 8g-3 (size fit `CEILING_OPENING_PRODUCT_SIZE`, `ceilingOpeningProductFit`). */
    productId: z.string().uuid().optional(),
    /** Extra height of the glass above the slab top, metres (0 = flush with the slab top). */
    wellDepth: zoneM.min(0).max(1),
    /** How much wider each side of the well is at the top than at the ceiling, metres (0 = vertical shaft); E. */
    splay: zoneM.min(0).optional(),
    /** `SLAB_CUT` parses so a design never fails to load; it is refused with `CEILING_OPENING_HOST_UNSUPPORTED` (spec §4.1). */
    host: z.enum(['SLAB_CUT', 'ROOF']),
    /** Reserved for LV-8i/8j (sloped roofs): the roof plane the opening sits on; x/z stay its plan projection. Ignored in 8g-1. */
    planeId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
    roofPlaneId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  })
  .loose();

/**
 * LV-8f-4: a frame-only window or balcony door that exists in ONE design (never in the room document). Effective id `dz:<zoneId>`.
 * Numeric bounds (`WALL_OPENING_LIMITS`) are validator checks in `resolveDesign`, never zod limits (a stored scene must keep parsing).
 */
export const WallOpeningSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('WALL_OPENING'),
    /** The design layer keys walls by id (survives wall-index shifts). */
    wallId: z.string().regex(WALL_ID_PATTERN),
    /** Geometry class = `RoomOpening.type`; a DOOR includes a balcony door to the floor (sillHeight 0). */
    type: z.enum(['WINDOW', 'DOOR']),
    /** = `RoomOpening.kind`; ignored when it does not fit `type` (`kindAllowed`). */
    openingKind: OpeningKindSchema.optional(),
    /** The CENTRE, metres from the wall start; the effective offset is `along - width / 2`. */
    along: zoneM.nonnegative(),
    width: zoneM.positive(),
    height: zoneM.positive(),
    sillHeight: zoneM.nonnegative(),
    /** Absent = NONE (no arc, no swing rule). */
    swing: SwingDirectionSchema.optional(),
    /** RESERVED for the Katalog door/window product; any value is refused (`DESIGN_ZONE_PRODUCT_UNSUPPORTED`). */
    productId: z.string().uuid().optional(),
    /** Provenance: the M9 item whose placement asked for this opening (removed with its owner). */
    createdByItemId: z.string().min(1).max(64).optional(),
  })
  .loose();

/**
 * CV3-11 (spec §5, `light-lines-v1`): a built-in hidden light line. `type` decides the host: COVE sits on a ceiling frame, SHADOW_GAP and WASHER
 * on a wall edge, SLOT on a ceiling segment. Geometry, lip, openings and plane rules are engine checks (`LIGHT_*` codes), not schema ones.
 */
const LightLineHostSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('FRAME'), zoneId: zoneId.optional() }).loose(),
  z.object({ kind: z.literal('WALL'), wallId: z.string().regex(WALL_ID_PATTERN), ...zoneAlong, edge: z.enum(LIGHT_LINE_EDGES), offset: range(LIGHT_LINE_LIMITS.washerOffset).optional() }).loose(),
  z.object({ kind: z.literal('CEILING'), a: Vec2Schema, b: Vec2Schema, plane: z.string().min(1).max(64).optional() }).loose(),
]);
export const LightLineSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('LIGHT_LINE'),
    type: z.enum(LIGHT_LINE_TYPES),
    host: LightLineHostSchema,
    /** SLOT only: the visible slot width, metres. */
    width: range(LIGHT_LINE_LIMITS.slotWidth).optional(),
    /** COVE only (GENEL-28): 1 = in the first gap between two steps of the frame, counted from the wall; absent = on its lip. The place and not an entry's index: a new entry must not move the light. */
    gap: z.literal(1).optional(),
  })
  .loose()
  .superRefine((line, ctx) => {
    const wanted = { COVE: ['FRAME'], SHADOW_GAP: ['WALL'], SLOT: ['CEILING'], WASHER: ['WALL'] }[line.type];
    if (!wanted.includes(line.host.kind)) ctx.addIssue({ code: 'custom', path: ['host', 'kind'], message: 'LIGHT_LINE_HOST_MISMATCH' });
    if (line.host.kind === 'WALL') {
      if (!(line.host.from < line.host.to)) ctx.addIssue({ code: 'custom', path: ['host', 'to'], message: 'DESIGN_ZONE_SPAN' });
      if (line.host.offset !== undefined && line.type !== 'WASHER') ctx.addIssue({ code: 'custom', path: ['host', 'offset'], message: 'LIGHT_LINE_HOST_MISMATCH' });
      if (line.type === 'WASHER' && line.host.edge !== 'CEILING') ctx.addIssue({ code: 'custom', path: ['host', 'edge'], message: 'LIGHT_LINE_HOST_MISMATCH' });
    }
    if (line.width !== undefined && line.type !== 'SLOT') ctx.addIssue({ code: 'custom', path: ['width'], message: 'LIGHT_LINE_HOST_MISMATCH' });
    if (line.gap !== undefined && line.type !== 'COVE') ctx.addIssue({ code: 'custom', path: ['gap'], message: 'LIGHT_LINE_HOST_MISMATCH' });
  });
export type LightLine = z.infer<typeof LightLineSchema>;

/** CV3-11 (spec §4.7, Q1 default): a stair's step light, keyed by the home connection id of the stair. One per `connectionId` is an engine check. */
export const StairLightSchema = z
  .object({
    ...ZoneBase,
    kind: z.literal('STAIR_LIGHT'),
    connectionId: z.string().min(1).max(64),
    mode: z.enum(STAIR_LIGHT_MODES),
    every: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    side: z.enum(['LEFT', 'RIGHT']).optional(),
  })
  .loose();
export type StairLight = z.infer<typeof StairLightSchema>;

/**
 * Known kinds are `.loose()`: a field a newer client adds to a known kind is kept verbatim and never makes the stored scene unparseable.
 * A kind this build does not know (ADR §5.5): kept verbatim so a newer client's zone round-trips. A KNOWN kind with a
 * malformed payload is rejected here, never accepted as unknown.
 */
export const UnknownDesignZoneSchema = z
  .object({
    // Any id: a newer client's id format must not make a stored scene unparseable (GET would 500).
    id: z.string(),
    kind: z.string().refine((kind) => !isKnownDesignKind(kind), { message: 'DESIGN_ZONE_KNOWN_KIND_MALFORMED' }),
  })
  .loose();

export const DesignZoneSchema = z.union([
  z.discriminatedUnion('kind', [FloorZoneSchema, CeilingPresetSchema, CeilingZoneSchema, WallZoneSchema, NewWallSchema, JoinerySchema, CeilingOpeningSchema, WallOpeningSchema, LightLineSchema, StairLightSchema]),
  UnknownDesignZoneSchema,
]);
export type DesignZone = z.infer<typeof DesignZoneSchema>;
export type FloorZone = z.infer<typeof FloorZoneSchema>;
export type CeilingPreset = z.infer<typeof CeilingPresetSchema>;
export type CeilingZone = z.infer<typeof CeilingZoneSchema>;
export type WallZone = z.infer<typeof WallZoneSchema>;
export type NewWall = z.infer<typeof NewWallSchema>;
export type Joinery = z.infer<typeof JoinerySchema>;
export type CeilingOpening = z.infer<typeof CeilingOpeningSchema>;
export type WallOpening = z.infer<typeof WallOpeningSchema>;

/**
 * S1-01 (capability `saved-cameras-v1`, flag SAVED_CAMERAS_ENABLED): a named camera pose of THIS design, restored exactly.
 * Only the perspective orbit views; the plan, the orthographic top view and the walkthrough are not saved (spec D3).
 */
export const SAVED_CAMERAS_MAX = 20;
export const SAVED_CAMERA_NAME_MAX = 60;
export const SAVED_CAMERA_MODES = ['ORBIT', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION'] as const;
export type SavedCameraMode = (typeof SAVED_CAMERA_MODES)[number];
/** A world-space point as the rig's `CameraPose` tuple, metres: [x, y, z] (the object-form `Vec3Schema` is for items). */
export const CameraVec3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const SavedCameraSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(SAVED_CAMERA_NAME_MAX),
  mode: z.enum(SAVED_CAMERA_MODES),
  /** Camera position, world space. */
  position: CameraVec3Schema,
  /** The orbit target the camera looks at. */
  target: CameraVec3Schema,
  /** Vertical field of view, degrees (three.js `PerspectiveCamera.fov`). */
  fov: z.number().min(10).max(120),
  /** ELEVATION only: the wall index the view faces. */
  elevationWall: z.number().int().min(0).optional(),
  /** Canvas width / height when saved; informational (render export, a size hint). */
  aspect: z.number().positive().max(10).optional(),
  /**
   * v1-7a (capability `saved-cameras-v2`): vertical (2-point perspective) correction. The camera looks level (`target.y = position.y`) and
   * the frame moves by this fraction of its height; positive = down (three.js `setViewOffset` y). Ignored on a camera that is not level.
   */
  verticalShift: z.number().min(-1).max(1).optional(),
});
export type SavedCamera = z.infer<typeof SavedCameraSchema>;

export const SceneDocumentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  roomId: z.string().min(1),
  items: z.array(PlacedItemSchema).default([]),
  capturedEdits: CapturedEditsSchema.optional(),
  floor: MaterialRefSchema.default({ key: 'floor/oak-light' }),
  /** Applies to every wall without an explicit entry in `walls`. */
  defaultWall: MaterialRefSchema.default({ key: 'wall/paint-white' }),
  walls: z.array(WallFinishSchema).default([]),
  /** Optional: absent means the editor's default ceiling, so older documents parse unchanged. */
  ceiling: MaterialRefSchema.optional(),
  /** Optional: absent means no baseboard (task 13), so older documents render unchanged. */
  baseboard: BaseboardSchema.optional(),
  /** Door / window shape + colour overrides; missing entries use the editor defaults. */
  openings: z.array(OpeningFinishSchema).default([]),
  /** Optional (51-B): column / interior wall materials; absent means `defaultWall` for all. */
  structureFinishes: z.array(StructureFinishSchema).optional(),
  /** Optional (54-C): curtain rails on room walls; curtains hang only from these. */
  curtainRails: z.array(CurtainRailSchema).optional(),
  /** Optional (CV3): kitchen runs; absent on every scene without custom furniture. */
  kitchenRuns: z.array(KitchenRunSchema).max(8).optional(),
  /** Optional (MOD-1a): placed modular groups; absent on every scene without one. */
  compositions: z.array(CompositionSchema).max(MODULAR_LIMITS.compositions).optional(),
  /**
   * LV-8 ADR-1 (capabilities `design-zones-v1` / `design-walls-v1` / `design-openings-v1`): what the owner chose to build or
   * finish in THIS design (floor zones, wall zones, new walls, joinery, ceiling presets and openings). Absent = no layer.
   * The room keeps the facts; `effectiveRoom` merges the layer in. Counts, the vertex total and the byte budget are
   * `DESIGN_LIMITS` validator / API checks, not zod limits (a stored scene must keep parsing).
   */
  designZones: z.array(DesignZoneSchema).max(DESIGN_ZONES_MAX).optional(),
  /** S1-01 (`saved-cameras-v1`): the design's saved camera poses, in save order. Absent = none; older documents parse unchanged. */
  cameras: z.array(SavedCameraSchema).max(SAVED_CAMERAS_MAX).optional(),
  /** PRO-V2-12 (`electrical-points-v1`): sockets, switches and their lights. Absent = none; older documents parse unchanged. */
  electrical: ElectricalSchema.optional(),
  lighting: z
    .object({
      preset: LightingPresetSchema.default('DAYLIGHT'),
      /** Placed item id of the fixture product driving the scene light, if any (FR-DSN-08). */
      fixtureItemId: z.string().min(1).nullable().default(null),
      /** Optional overrides; absent legacy documents keep every fixture on without a write-back. */
      fixtures: z.array(FixtureLightSchema).optional(),
      /** Optional user-controlled sun; absence preserves legacy preset payloads without a write-back. */
      exterior: ExteriorLightSchema.optional(),
      /**
       * CV2-16c2: ids of the default ceiling spots placed when a room was created from a template or the configurator. Only an
       * item listed here AND still showing the default spot product is a default spot (switch, quota exemption). Dangling ids
       * are tolerated. Absent = none; an older client strips the key (the spots then count as ordinary items).
       */
      defaultSpotIds: z.array(z.string().min(1).max(64)).max(64).optional(),
      /** CV2-16c2: the "Varsayılan spotlar" switch; `false` keeps the default spots placed (and priced) but dark. Absent = on. */
      defaultSpotsOn: z.boolean().optional(),
      /** M9-1c2-c: the design-wide switch of lights emitted by captured `lighting.*` objects; `false` = all dark. Absent = on (old designs unchanged). */
      capturedLightsOn: z.boolean().optional(),
      /**
       * CV3-10 (spec §4.2, `wall-treatments-v1`): the "Gizli LED" switch of every built-in strip (wall panels, recesses, storage `interior.led`);
       * `false` keeps them placed and priced but dark. Absent = on.
       */
      builtInLedOn: z.boolean().optional(),
    })
    .default({ preset: 'DAYLIGHT', fixtureItemId: null }),
});
export type SceneDocument = z.infer<typeof SceneDocumentSchema>;

/**
 * CV3-01a Part F: the API accepts a design save or check body up to this many bytes (JSON, exactly `PUT /designs/:id`
 * and `POST /designs/:id/check`); every other route keeps 100 kB.
 */
export const DESIGN_BODY_LIMIT = 256 * 1024;

// ───────────────────────────── helpers ─────────────────────────────

export function parseRoomDocument(input: unknown): RoomDocument {
  return RoomDocumentSchema.parse(input);
}

export function parseSceneDocument(input: unknown): SceneDocument {
  return SceneDocumentSchema.parse(input);
}

export function emptyScene(roomId: string): SceneDocument {
  return SceneDocumentSchema.parse({ schemaVersion: SCHEMA_VERSION, roomId });
}

/** Axis-aligned rectangular room helper used by the quick configurator (FR-ROOM-01). */
export function rectangularRoomPolygon(width: number, depth: number): Vec2[] {
  // Counter-clockwise from above (+Y): origin at the room's min corner.
  return [
    [0, 0],
    [width, 0],
    [width, depth],
    [0, depth],
  ];
}

export * from './taxonomy';
export * from './taxonomy/catalog';

export * from './retypeCapturedObject';

export * from './home';
export * from './stairEvidence';
export * from './capabilities';
export * from './designZones';
export * from './paramSpec';
export * from './configTemplates';
export * from './storageInterior';
export * from './electrical';
export * from './externalItems';
export * from './rateCard';
export * from './homeExterior';
export * from './buildingExterior';
export * from './detectionSummary';

// OC-08 08b-2: the capture AI's advice codes, shared with the web and mobile clients.
export * from './captureAdvice';
export * from './captureAdviceTexts';
