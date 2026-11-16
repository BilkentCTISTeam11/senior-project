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
/** The operations `refine.py` itself applies (the floor and the wall slab go through slice 1's `remove_floor`). */
export const REFINE_PY_OPS = ['remove_debris', 'remove_piece', 'close_hole', 'cap_tube_end'] as const;
export type RefinePyOp = (typeof REFINE_PY_OPS)[number];

export const refineRegionSchema = z.object({
  view: z.enum(VIEWS),
  box: z.tuple([fraction, fraction, fraction, fraction]),
}).strict().refine((r) => r.box[0] < r.box[2] && r.box[1] < r.box[3], 'box must have x0 < x1 and y0 < y1');
export type RefineRegion = z.infer<typeof refineRegionSchema>;

/** One planned operation: its id (o1..o8), the finding it answers, its regions (1..3) and, for a wall slab, the side. */
export const refinePlannedOpSchema = z.object({
  id: z.string().regex(/^o[1-8]$/),
  op: z.enum(REFINE_T1_OPS),
  findingId: z.string().regex(/^f[1-8]$/),
  code: z.string().max(40),
  part: z.string().max(40),
  action: z.string().max(40),
  frames: z.array(z.number().int().min(1).max(12)).max(3),
  regions: z.array(refineRegionSchema).max(3),
  side: z.enum(VIEWS).optional(),
}).strict();
export type RefinePlannedOp = z.infer<typeof refinePlannedOpSchema>;

export const refinePlanSchema = z.object({
  version: z.literal('plan-v1'),
  tier: z.literal('T1'),
  ops: z.array(refinePlannedOpSchema).min(1).max(4),
}).strict().superRefine((plan, ctx) => {
  const exclusive = plan.ops.filter((o) => o.op === 'remove_floor' || o.op === 'remove_wall_slab');
  if (exclusive.length > 0 && plan.ops.length !== 1) ctx.addIssue({ code: 'custom', message: 'a floor or wall slab operation is alone in its step' });
  if (plan.ops.some((o) => o.op === 'remove_wall_slab' && (!o.side || o.side === 'top' || o.side === 'bottom'))) {
    ctx.addIssue({ code: 'custom', message: 'a wall slab names a vertical side' });
  }
  if (new Set(plan.ops.map((o) => o.id)).size !== plan.ops.length) ctx.addIssue({ code: 'custom', message: 'operation ids repeat' });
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
export const refineOpResultSchema = z.object({
  id: z.string().max(8), op: z.enum(REFINE_PY_OPS), status: z.enum(['APPLIED', 'REFUSED']), code: z.string().max(40).nullable(),
  targets: z.array(refineTargetSchema).max(REFINE_MAX_TARGETS), addedFaces: count, removedFaces: count, addedArea: nonnegative, removedArea: nonnegative,
  colour: z.string().max(40).optional(),
  /** A removal: how many components it removed (more than the listed targets when over 64) and their union extent. */
  targetCount: count.optional(),
  extent: z.object({ min: point, max: point }).strict().optional(),
}).strict();
export type RefineOpResult = z.infer<typeof refineOpResultSchema>;
/** What `refine.py` wrote: each operation's outcome, the welded topology before and after, and the source faces. */
export const refineMetricsSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal('refine-t1'),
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
