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
  /** Torus segments: hoops, rims, round frames. */
  rings: 24,
  /** Flat round or elliptic fills: a seat of cords, a cane panel, a round top or a mirror disc. */
  panels: 16,
  /** Cords of one family of a panel fill (a woven fill has two families). */
  cords: 64,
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

/**
 * A ring is a tube bent round a circle: a hoop, a round frame, a rim. Its circle lies in the plane through `centre` that
 * is square to `normal`. Angles of the arc are measured in that plane in degrees: 0 is the ring's right (+X) and 90
 * its top, the point nearest the ceiling; a ring that lies flat (normal straight up or down) has 0 on the right and 90
 * towards the back when it faces up. The default arc, 0 to 360, is the whole ring; a part ring ends in flat caps.
 */
export const blueprintRingSchema = z
  .object({
    id,
    role: z.enum(BLUEPRINT_ROLES),
    centre: vec3,
    /** Any length but zero; it is normalised. */
    normal: vec3,
    /** Radius of the tube's centre line (along the ring's right). */
    radius: finite.positive().max(2),
    /**
     * An oval ring: the ratio of its half extent along its top to `radius` (minor over major), 1 for a circle. A panel
     * inside the ring takes the same oval.
     */
    ellipse: finite.min(0.2).max(1).default(1),
    /** Radius of the tube itself. */
    tube: finite.positive().max(0.2),
    arcStart: finite.min(-360).max(360).default(0),
    arcEnd: finite.min(-360).max(720).default(360),
    material: id,
    mirror: z.enum(MIRRORS),
    repeat: blueprintRepeatSchema,
  })
  .strict();
export type BlueprintRing = z.infer<typeof blueprintRingSchema>;

export const FILL_KINDS = ['solid', 'cords', 'woven'] as const;
export const FILL_PATTERNS = ['parallel', 'radial'] as const;

/**
 * What fills a panel. `solid` is a flat slab of `thickness`; `cords` are thin round cords of `cordRadius` across the
 * shape, `count` of them: `parallel` ones run in the direction `angle` (degrees in the panel's plane from its right
 * towards its top), `radial` ones run from the centre (or from `hub` below it) out to the edge, the first at `angle`; `woven` is two families of
 * `count` parallel cords crossing at right angles, the first at `angle`. Cords and woven fills can be seen through.
 */
export const blueprintFillSchema = z
  .object({
    kind: z.enum(FILL_KINDS),
    pattern: z.enum(FILL_PATTERNS),
    count: z.number().int().min(1).max(BLUEPRINT_LIMITS.cords),
    cordRadius: finite.positive().max(0.02),
    angle: finite.min(-360).max(360),
    /**
     * Radial cords only: how far below the centre the spokes meet, along the panel's top (negative is above). A string
     * chair's fan meets low in the seat. It is kept inside the shape.
     */
    hub: finite.min(-2).max(2).default(0),
    /**
     * Cords and woven fills: how deep the cords hang below the panel's plane at its centre, along -normal. Radial cords
     * run to a hub this far below the plane (a cone); parallel and woven cords hang in a bowl that is this deep at the
     * centre and level with the plane at the edge. 0 is a flat panel; solid fills ignore it. Kept inside the box.
     */
    sag: finite.min(0).max(1).default(0),
    /**
     * Radial cords only: the spokes end on a small round hub of this radius at the hub point (at the bottom of the cone
     * when they sag) instead of meeting in one point, and the hub itself is built in the cords' material: a closed ring
     * round a thin disc, as the fan of a string chair meets in a small round knot. 0 is no hub. Kept well inside the shape.
     */
    hubRadius: finite.min(0).max(0.2).default(0),
    /**
     * Radial cords with a hub only: the hub is an open ring the spokes end on, with nothing inside it, so the floor shows
     * through its centre (as the knot of a string chair seen from above). Absent or false keeps the closed hub: a ring
     * round a thin disc.
     */
    hubOpen: z.boolean().optional(),
    /**
     * Solid fills only: how far each face of the slab bulges out at its centre, beyond the flat slab (a lens: 0 at the rim,
     * `dome` at the centre on both faces), for a plump cushion. 0 is a flat slab.
     */
    dome: finite.min(0).max(0.2).default(0),
  })
  .strict();
export type BlueprintFill = z.infer<typeof blueprintFillSchema>;

/**
 * A flat round or elliptic panel: a disc or an ellipse with half extents `radii` (along the panel's right, and along
 * its top: the in-plane axes of a ring with the same normal), or, when `ring` names a ring, the area inside that ring
 * out to the centre line of its tube; it then follows that ring's position, direction, size, mirror and repeat, and its
 * own are not used.
 */
export const blueprintPanelSchema = z
  .object({
    id,
    role: z.enum(BLUEPRINT_ROLES),
    ring: id.nullable(),
    centre: vec3,
    normal: vec3,
    radii: z.tuple([finite.min(0).max(2), finite.min(0).max(2)]),
    /** Thickness of a solid fill. */
    thickness: finite.positive().max(0.2),
    fill: blueprintFillSchema,
    /**
     * A solid panel only: the id of a panel of cords whose bowl it lies on. The program moves it (and the ring it fills,
     * if any) along that panel's normal until its lowest surface rests on the cords as they hang, touching but never
     * cutting into one. Its place in the plane and its direction stay as given. Absent or null: it stays where it is.
     */
    restsOn: id.nullable().optional(),
    material: id,
    mirror: z.enum(MIRRORS),
    repeat: blueprintRepeatSchema,
  })
  .strict();
export type BlueprintPanel = z.infer<typeof blueprintPanelSchema>;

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
    // Added after the first blueprints were stored (OC-11): absent means none.
    rings: z.array(blueprintRingSchema).max(BLUEPRINT_LIMITS.rings).default([]),
    panels: z.array(blueprintPanelSchema).max(BLUEPRINT_LIMITS.panels).default([]),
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
