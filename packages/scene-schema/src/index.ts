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
});
export type CapturedObject = z.infer<typeof CapturedObjectSchema>;

/** One axis-aligned raised floor rectangle. x/z are its minimum corner in room coordinates. */
export const RaisedAreaSchema = z.object({
  id: z.string().min(1),
  x: z.number().finite(),
  z: z.number().finite(),
  width: z.number().finite().positive(),
  depth: z.number().finite().positive(),
  elevation: z.number().finite().positive(),
});
export type RaisedArea = z.infer<typeof RaisedAreaSchema>;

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
  surfaceColors: SurfaceColorsSchema.optional(),
}).superRefine((room, ctx) => {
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

export const PlacementOriginSchema = z.enum(['MANUAL', 'AI']);
export type PlacementOrigin = z.infer<typeof PlacementOriginSchema>;

/**
 * A catalog product placed in the design. Scale is always 1 (FR-VND-07) and
 * therefore not stored. Dimensions come from the product record, never from here.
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
});
export type PlacedItem = z.infer<typeof PlacedItemSchema>;

export const MaterialRefSchema = z.object({
  /** Key into the platform material library (e.g. "floor/oak-light"). */
  key: z.string().min(1),
});
export type MaterialRef = z.infer<typeof MaterialRefSchema>;

export const WallFinishSchema = z.object({
  wallIndex: z.number().int().nonnegative(),
  material: MaterialRefSchema,
});
export type WallFinish = z.infer<typeof WallFinishSchema>;

export const LightingPresetSchema = z.enum(['DAYLIGHT', 'WARM_EVENING', 'COOL_WHITE', 'DIM']);
export type LightingPreset = z.infer<typeof LightingPresetSchema>;

/** Optional per-fixture overrides. Omission preserves the exact legacy scene payload. */
export const FixtureLightSchema = z.object({
  itemId: z.string().min(1),
  on: z.boolean().default(true),
  intensity: z.number().finite().min(0).max(3).default(1),
  colorTemp: z.number().int().min(2000).max(6500).optional(),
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
  openingId: z.string().min(1),
  style: OpeningStyleSchema.optional(),
  /** Key into the editor's opening colour palette (e.g. 'white', 'oak'). */
  color: z.string().min(1).optional(),
});
export type OpeningFinish = z.infer<typeof OpeningFinishSchema>;

export const SceneDocumentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  roomId: z.string().min(1),
  items: z.array(PlacedItemSchema).default([]),
  floor: MaterialRefSchema.default({ key: 'floor/oak-light' }),
  /** Applies to every wall without an explicit entry in `walls`. */
  defaultWall: MaterialRefSchema.default({ key: 'wall/paint-white' }),
  walls: z.array(WallFinishSchema).default([]),
  /** Door / window shape + colour overrides; missing entries use the editor defaults. */
  openings: z.array(OpeningFinishSchema).default([]),
  lighting: z
    .object({
      preset: LightingPresetSchema.default('DAYLIGHT'),
      /** Placed item id of the fixture product driving the scene light, if any (FR-DSN-08). */
      fixtureItemId: z.string().min(1).nullable().default(null),
      /** Optional overrides; absent legacy documents keep every fixture on without a write-back. */
      fixtures: z.array(FixtureLightSchema).optional(),
      /** Optional user-controlled sun; absence preserves legacy preset payloads without a write-back. */
      exterior: ExteriorLightSchema.optional(),
    })
    .default({ preset: 'DAYLIGHT', fixtureItemId: null }),
});
export type SceneDocument = z.infer<typeof SceneDocumentSchema>;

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
