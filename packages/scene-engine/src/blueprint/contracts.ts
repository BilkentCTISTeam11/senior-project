/**
 * OC-01 — the blueprint: a construction plan of one product, authored by a vision model and executed by code.
 *
 * Coordinates are metres. The origin is the floor centre of the declared box; +X is the viewer's right when looking at
 * the front, +Y is up, +Z is the front (the asset convention). The declared box is x ∈ [-W/2, W/2], y ∈ [0, H],
 * z ∈ [-D/2, D/2]. A blueprint is data only: nothing in it is a path, a name of a file or code.
 */
import { z } from 'zod';

export const BLUEPRINT_SCHEMA_VERSION = 1;

export const BLUEPRINT_LIMITS = {
  materials: 16,
  boxes: 120,
  cylinders: 60,
  fronts: 12,
  /** Columns or rows of one `fronts` grid. */
  gridLines: 12,
  cells: 64,
  /** Recessed areas of one `fronts` grid. */
  recesses: 8,
  /** A recess leaves at least this much of the front's thickness. */
  minFrontThickness: 0.002,
  /** An edge of a frame or a recess this close to the edge of its front is on it. */
  frontEdgeSnap: 0.003,
  repeatCount: 32,
  /**
   * Primitive instances after `fronts`, `repeat` and `mirror` are expanded. A framed front is five boxes and every
   * recess adds a few, so the bound that matters is the triangle budget; this one only stops a runaway repeat.
   */
  instances: 1200,
  /** The asset budget (`ASSET_MAX_TRIANGLES`). */
  triangles: 50_000,
  /** Thinner or shorter than this, a primitive is dropped. */
  minSize: 0.001,
  maxBevel: 0.08,
  /** Only handles may leave the declared box, and only in +Z. */
  handleProtrusion: 0.04,
  uncertain: 5,
  text: 300,
  id: 48,
} as const;

export const MATERIAL_PRESETS = [
  'wood_matte',
  'wood_satin',
  'lacquer_matte',
  'lacquer_gloss',
  'melamine',
  'fabric',
  'leather',
  'plastic',
  'stone',
  'metal_chrome',
  'metal_brushed',
  'metal_brass',
  'metal_painted',
  'mirror',
  'glass_clear',
  'glass_smoked',
] as const;
export type MaterialPreset = (typeof MATERIAL_PRESETS)[number];

export const BLUEPRINT_ROLES = [
  'body',
  'top',
  'shelf',
  'door',
  'drawer',
  'leg',
  'plinth',
  'handle',
  'headboard',
  'base',
  'cushion',
  'frame',
  'panel',
  'other',
] as const;
export type BlueprintRole = (typeof BLUEPRINT_ROLES)[number];

export const SHAPE_CLASSES = ['case_goods', 'table', 'bed', 'seating', 'other'] as const;
export type ShapeClass = (typeof SHAPE_CLASSES)[number];

export const MIRRORS = ['none', 'x', 'z', 'xz'] as const;
export type Mirror = (typeof MIRRORS)[number];

const finite = z.number().finite();
const unit = finite.min(0).max(1);
const id = z.string().min(1).max(BLUEPRINT_LIMITS.id);
const vec2 = z.tuple([finite, finite]);
const vec3 = z.tuple([finite, finite, finite]);

export const blueprintMaterialSchema = z
  .object({
    id,
    preset: z.enum(MATERIAL_PRESETS),
    /** sRGB `#rrggbb`. */
    color: z.string().regex(/^#[0-9a-f]{6}$/),
    /** A well-lit point of this material in a prepared photo (normalised); code samples the colour there. */
    sample: z.object({ photo: z.number().int().min(0), x: unit, y: unit }).strict().nullable(),
    /**
     * A flat patch of this material in a prepared photo, to be made into a tiling texture: `rect` is left, top, right,
     * bottom (normalised), `width` is what the patch measures across on the real product, in metres. The photo is taken
     * upright; `quarterTurn` lays the pattern on its side.
     */
    swatch: z
      .object({ photo: z.number().int().min(0), rect: z.tuple([unit, unit, unit, unit]), width: finite.min(0.01).max(5), quarterTurn: z.boolean() })
      .strict()
      .nullable(),
  })
  .strict();
export type BlueprintMaterial = z.infer<typeof blueprintMaterialSchema>;

export const blueprintRepeatSchema = z
  .object({ count: z.number().int().min(1).max(BLUEPRINT_LIMITS.repeatCount), step: vec3 })
  .strict();

export const blueprintBoxSchema = z
  .object({
    id,
    role: z.enum(BLUEPRINT_ROLES),
    min: vec3,
    max: vec3,
    material: id,
    /** Edge radius; 0 is a sharp box. */
    bevel: finite.min(0).max(BLUEPRINT_LIMITS.maxBevel),
    mirror: z.enum(MIRRORS),
    repeat: blueprintRepeatSchema,
    /** The +Z face shows the rectified front photo (ignored on reflective materials). */
    photo: z.boolean(),
  })
  .strict();
export type BlueprintBox = z.infer<typeof blueprintBoxSchema>;

export const SECTIONS = ['round', 'square'] as const;

export const blueprintCylinderSchema = z
  .object({
    id,
    role: z.enum(BLUEPRINT_ROLES),
    /** `square` is a four-sided bar whose flats face the axes; its radius is half the side. */
    section: z.enum(SECTIONS),
    from: vec3,
    to: vec3,
    radiusFrom: finite.min(0).max(2),
    radiusTo: finite.min(0).max(2),
    material: id,
    mirror: z.enum(MIRRORS),
    repeat: blueprintRepeatSchema,
  })
  .strict();
export type BlueprintCylinder = z.infer<typeof blueprintCylinderSchema>;

export const FRONT_KINDS = ['door', 'drawer'] as const;
export const CELL_KINDS = ['door', 'drawer', 'open'] as const;
export const HANDLE_KINDS = ['none', 'bar', 'knob', 'edge'] as const;
export const HANDLE_SIDES = ['auto', 'left', 'right', 'center'] as const;
export const CELL_HANDLE_SIDES = ['left', 'right', 'center'] as const;

export const blueprintHandleSchema = z
  .object({
    kind: z.enum(HANDLE_KINDS),
    side: z.enum(HANDLE_SIDES),
    /** Bar or edge-profile length; 0 picks a default. */
    length: finite.min(0).max(3),
    /** Height of a door handle's centre above the floor; 0 picks a default. */
    height: finite.min(0).max(4).default(0),
    material: id,
  })
  .strict();

/** A framed front: a border of `width` in `material` around a panel of the front's own material, set slightly back. */
export const blueprintFrameSchema = z.object({ width: finite.positive().max(0.3), material: id }).strict();

/**
 * A shallow sunk area of the fronts it overlaps, in the blueprint's own coordinates: a routed groove or band, a recessed
 * grip, a sunk panel. `material` null keeps what is there.
 */
export const blueprintRecessSchema = z
  .object({ x: vec2, y: vec2, depth: finite.positive().max(0.05), material: id.nullable() })
  .strict();
export type BlueprintRecess = z.infer<typeof blueprintRecessSchema>;

export const blueprintCellSchema = z
  .object({
    column: z.number().int().min(0),
    row: z.number().int().min(0),
    kind: z.enum(CELL_KINDS),
    material: id.nullable(),
    handleSide: z.enum(CELL_HANDLE_SIDES).nullable(),
  })
  .strict();

const weights = z.array(finite.positive()).min(1).max(BLUEPRINT_LIMITS.gridLines);

export const blueprintFrontsSchema = z
  .object({
    id,
    x: vec2,
    y: vec2,
    /** The front plane of the fronts (their +Z face). */
    zFront: finite,
    thickness: finite.positive().max(0.2),
    /** Relative column widths, left → right. */
    columns: weights,
    /** Relative row heights, bottom → top. */
    rows: weights,
    gap: finite.min(0).max(0.05),
    kind: z.enum(FRONT_KINDS),
    material: id,
    photo: z.boolean(),
    handle: blueprintHandleSchema,
    cells: z.array(blueprintCellSchema).max(BLUEPRINT_LIMITS.cells),
    // Added after the first blueprints were stored: absent means a plain slab front.
    frame: blueprintFrameSchema.nullable().default(null),
    recesses: z.array(blueprintRecessSchema).max(BLUEPRINT_LIMITS.recesses).default([]),
  })
  .strict();
export type BlueprintFronts = z.infer<typeof blueprintFrontsSchema>;

export const blueprintFrontPhotoSchema = z
  .object({
    photo: z.number().int().min(0),
    /** The front face's corners in the prepared photo, normalised: top-left, top-right, bottom-right, bottom-left. */
    corners: z.tuple([vec2, vec2, vec2, vec2]),
  })
  .strict();
export type BlueprintFrontPhoto = z.infer<typeof blueprintFrontPhotoSchema>;

export const blueprintSchema = z
  .object({
    schemaVersion: z.literal(BLUEPRINT_SCHEMA_VERSION),
    summary: z.string().max(BLUEPRINT_LIMITS.text),
    shapeClass: z.enum(SHAPE_CLASSES),
    materials: z.array(blueprintMaterialSchema).min(1).max(BLUEPRINT_LIMITS.materials),
    boxes: z.array(blueprintBoxSchema).max(BLUEPRINT_LIMITS.boxes),
    cylinders: z.array(blueprintCylinderSchema).max(BLUEPRINT_LIMITS.cylinders),
    fronts: z.array(blueprintFrontsSchema).max(BLUEPRINT_LIMITS.fronts),
    frontPhoto: blueprintFrontPhotoSchema.nullable(),
    uncertain: z.array(z.string().max(BLUEPRINT_LIMITS.text)).max(BLUEPRINT_LIMITS.uncertain),
  })
  .strict();
export type Blueprint = z.infer<typeof blueprintSchema>;

/** The declared product size in metres. */
export interface BlueprintSize {
  width: number;
  depth: number;
  height: number;
}

export type BlueprintIssueCode =
  | 'PART_CLAMPED'
  | 'PART_DROPPED'
  | 'DUPLICATE_PART'
  | 'COPLANAR_OVERLAP'
  | 'NOT_ON_FLOOR'
  | 'OFF_CENTRE'
  | 'UNKNOWN_MATERIAL'
  | 'PHOTO_ON_REFLECTIVE'
  | 'SWATCH_ON_REFLECTIVE'
  | 'INSTANCE_LIMIT'
  | 'TRIANGLE_BUDGET'
  | 'BOUNDS_UNDERFILLED'
  | 'EMPTY';

export interface BlueprintIssue {
  code: BlueprintIssueCode;
  /** The part id, when the issue belongs to one part. */
  part?: string;
  detail: string;
}
