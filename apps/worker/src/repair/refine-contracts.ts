/**
 * OC-11 slice 2a: the worker's side of the refinement layer's contracts. The plan an APPLY step carries (written by the API's
 * `refinePlan`, read here from `capture_refine_steps.plan`), what `refine.py` measures, and the manifest of a candidate's
 * six views. The API keeps its own copy of the plan's shape (`apps/api/src/capture-ai/refine-plan.ts`); a plan that does not
 * parse here is refused as a whole (`PLAN_INVALID`), never half-applied.
 */
import { z } from 'zod';
import { boundsSchema, VIEWS } from './contracts.js';

const finite = z.number().finite();
const nonnegative = finite.nonnegative();
const count = z.number().int().nonnegative();
const fraction = finite.min(0).max(1);

/** The T1 operations (R4). `remove_debris` runs without AI (PREPARE); the others come from a located finding. */
export const REFINE_T1_OPS = ['remove_floor', 'remove_wall_slab', 'remove_piece', 'close_hole', 'cap_tube_end'] as const;
export type RefineT1Op = (typeof REFINE_T1_OPS)[number];
/** Slice 3: the T3 operation (part replacement, `tube.py`). */
export const REFINE_T3_OPS = ['replace_tube'] as const;
export const REFINE_PLAN_OPS = [...REFINE_T1_OPS, ...REFINE_T3_OPS] as const;
export type RefinePlanOp = (typeof REFINE_PLAN_OPS)[number];
/** The operations `refine.py` itself applies (the floor and the wall slab go through slice 1's `remove_floor`). */
export const REFINE_PY_OPS = ['remove_debris', 'remove_piece', 'close_hole', 'cap_tube_end', 'replace_tube'] as const;
export type RefinePyOp = (typeof REFINE_PY_OPS)[number];
/** A replaced tube's surface: `metal_chrome` from our list (rule 33 b: the cited frames show chrome) or the scan's own colour. */
export const REFINE_TUBE_MATERIALS = ['metal_chrome', 'scan'] as const;
export type RefineTubeMaterial = (typeof REFINE_TUBE_MATERIALS)[number];

export const refineRegionSchema = z.object({
  view: z.enum(VIEWS),
  box: z.tuple([fraction, fraction, fraction, fraction]),
}).strict().refine((r) => r.box[0] < r.box[2] && r.box[1] < r.box[3], 'box must have x0 < x1 and y0 < y1');
export type RefineRegion = z.infer<typeof refineRegionSchema>;

/** One planned operation: its id (o1..o8), the finding it answers, its regions (1..3) and, for a wall slab, the side. */
export const refinePlannedOpSchema = z.object({
  id: z.string().regex(/^o[1-8]$/),
  op: z.enum(REFINE_PLAN_OPS),
  findingId: z.string().regex(/^f[1-8]$/),
  code: z.string().max(40),
  part: z.string().max(40),
  action: z.string().max(40),
  frames: z.array(z.number().int().min(1).max(12)).max(3),
  regions: z.array(refineRegionSchema).max(3),
  side: z.enum(VIEWS).optional(),
  /** T3 only: the replaced tube's surface. */
  material: z.enum(REFINE_TUBE_MATERIALS).optional(),
}).strict();
export type RefinePlannedOp = z.infer<typeof refinePlannedOpSchema>;

/** Two views look along different axes (front/back share one, left/right one, top/bottom one). */
const VIEW_AXIS: Record<(typeof VIEWS)[number], number> = { front: 2, back: 2, left: 0, right: 0, top: 1, bottom: 1 };
export const regionsPinBox = (regions: readonly { view: (typeof VIEWS)[number] }[]): boolean =>
  new Set(regions.map((r) => VIEW_AXIS[r.view])).size >= 2;

/**
 * A plan as the API wrote it: `plan-v1` (slice 2a, T1 only) or `plan-v2` (slice 3: T1 or T3, one tier per step). A T3 step
 * holds only `replace_tube` operations, each with regions in two views along different axes and a material.
 */
export const refinePlanSchema = z.object({
  version: z.enum(['plan-v1', 'plan-v2']),
  tier: z.enum(['T1', 'T3']),
  ops: z.array(refinePlannedOpSchema).min(1).max(4),
}).strict().superRefine((plan, ctx) => {
  const exclusive = plan.ops.filter((o) => o.op === 'remove_floor' || o.op === 'remove_wall_slab');
  if (exclusive.length > 0 && plan.ops.length !== 1) ctx.addIssue({ code: 'custom', message: 'a floor or wall slab operation is alone in its step' });
  if (plan.ops.some((o) => o.op === 'remove_wall_slab' && (!o.side || o.side === 'top' || o.side === 'bottom'))) {
    ctx.addIssue({ code: 'custom', message: 'a wall slab names a vertical side' });
  }
  if (new Set(plan.ops.map((o) => o.id)).size !== plan.ops.length) ctx.addIssue({ code: 'custom', message: 'operation ids repeat' });
  const t3 = (REFINE_T3_OPS as readonly string[]);
  if (plan.version === 'plan-v1' && plan.tier !== 'T1') ctx.addIssue({ code: 'custom', message: 'plan-v1 is T1 only' });
  if (plan.ops.some((o) => t3.includes(o.op) !== (plan.tier === 'T3'))) ctx.addIssue({ code: 'custom', message: 'one tier per step' });
  if (plan.ops.some((o) => o.op === 'replace_tube' && (!o.material || !regionsPinBox(o.regions)))) {
    ctx.addIssue({ code: 'custom', message: 'a replaced tube needs a material and regions in two views along different axes' });
  }
});
export type RefinePlan = z.infer<typeof refinePlanSchema>;

const topologySchema = z.object({ faces: count, boundaryEdges: count, nonManifoldEdges: count, components: count, surfaceArea: nonnegative }).strict();
const point = z.tuple([finite, finite, finite]);
export const refineTargetSchema = z.object({
  kind: z.enum(['component', 'loop']), centroid: point, area: nonnegative,
  faces: count.optional(), min: point.optional(), max: point.optional(),
  diameter: nonnegative.optional(), residual: nonnegative.optional(), vertices: count.optional(),
}).strict();
/** Targets listed per operation (refine.py's `MAX_TARGETS`, the largest first); the others are only counted. */
export const REFINE_MAX_TARGETS = 64;
const extentSchema = z.object({ min: point, max: point }).strict();
/**
 * Slice 3: what `tube.py` measured for one `replace_tube` (metres, shares). Present as far as it got: a refused operation
 * carries the numbers up to its refusal (or null when not even a region was found).
 */
export const tubeFitSchema = z.object({
  slices: count, kept: count,
  length: nonnegative.optional(), coverage: nonnegative.optional(), rmsKept: nonnegative.optional(),
  radius: nonnegative.optional(), taper: finite.optional(), radiusSpread: nonnegative.optional(),
  bridged: nonnegative.optional(), gap: nonnegative.optional(), bridges: count.optional(), trimmed: count.optional(),
  splits: count.optional(), reference: nonnegative.optional(),
  fragments: count.optional(), removedArea: nonnegative.optional(), removedFaces: count.optional(), removedOutsideRegion: count.optional(),
  removedExtent: extentSchema.optional(), cutLoops: z.number().int().min(-1).optional(),
  joins: z.array(z.object({ step: nonnegative, max: nonnegative, vertices: count, penetration: nonnegative, band: finite, radius: nonnegative }).strict()).max(2).optional(),
  /** SOUND_ENDS: refitted between sound ends in the region (slice 3); SOUND_PART: rule 38, the radius from the same tube's sound part. */
  mode: z.enum(['SOUND_ENDS', 'SOUND_PART']).optional(),
  soundPart: z.object({ radius: nonnegative, rms: nonnegative, spread: nonnegative, sections: count, distance: nonnegative, at: point }).strict().optional(),
  traced: count.optional(), swollen: count.optional(), endRatios: z.array(nonnegative).max(2).optional(), details: count.optional(),
  soundEndsRefusal: z.string().max(40).optional(), soundPartRefusal: z.string().max(40).optional(), damageBeyond: z.boolean().optional(),
  crossings: count.optional(), insideFaces: count.optional(), envelopeShare: fraction.optional(),
  colour: point.optional(), addedFaces: count.optional(), addedArea: nonnegative.optional(),
  region: extentSchema.optional(), centreline: z.array(point).max(32).optional(), twinRadius: nonnegative.optional(),
}).strict();
export type TubeFit = z.infer<typeof tubeFitSchema>;

export const refineOpResultSchema = z.object({
  id: z.string().max(8), op: z.enum(REFINE_PY_OPS), status: z.enum(['APPLIED', 'REFUSED']), code: z.string().max(40).nullable(),
  targets: z.array(refineTargetSchema).max(REFINE_MAX_TARGETS), addedFaces: count, removedFaces: count, addedArea: nonnegative, removedArea: nonnegative,
  colour: z.string().max(40).optional(),
  /** A removal: how many components it removed (more than the listed targets when over 64) and their union extent. */
  targetCount: count.optional(),
  extent: extentSchema.optional(),
  /** `replace_tube` only. */
  fit: tubeFitSchema.nullable().optional(),
}).strict();
export type RefineOpResult = z.infer<typeof refineOpResultSchema>;
/** What `refine.py` wrote: each operation's outcome, the welded topology before and after, and the source faces. */
export const refineMetricsSchema = z.object({
  schemaVersion: z.literal(1), kind: z.enum(['refine-t1', 'refine-t3']),
  operations: z.array(refineOpResultSchema).max(8),
  before: topologySchema, after: topologySchema,
  sourceFaces: z.object({ before: count, removed: count, after: count }).strict(),
}).strict();
export type RefineMetrics = z.infer<typeof refineMetricsSchema>;

/** The six views of one candidate (512 px, a light 10 x 10 grid), in the review bucket; the frame they were rendered in. */
export const REFINE_RENDER_SIZE = 512;
export const refineRendersSchema = z.object({
  schemaVersion: z.literal(1),
  glb: z.object({ objectKey: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: count }).strict(),
  frame: boundsSchema,
  size: z.literal(REFINE_RENDER_SIZE),
  entries: z.array(z.object({
    view: z.enum(VIEWS), objectKey: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    width: z.literal(REFINE_RENDER_SIZE), height: z.literal(REFINE_RENDER_SIZE), contentType: z.literal('image/png'),
  }).strict()).length(6),
}).strict();
export type RefineRenders = z.infer<typeof refineRendersSchema>;

export const refineModelKey = (childId: string, sha: string): string => `review/refine/${childId}/${sha}.glb`;
export const refineRenderKey = (childId: string, sha: string, view: string): string => `review/refine/${childId}/${sha}-${view}.png`;
