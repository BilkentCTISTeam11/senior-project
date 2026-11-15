import { createHash } from 'node:crypto';
import { z } from 'zod';

const finite = z.number().finite();
const nonnegative = finite.nonnegative();
const count = z.number().int().nonnegative();
const score = finite.min(0).max(1);
const point = z.tuple([finite, finite, finite]);
export const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type View = typeof VIEWS[number];
/**
 * Where each review render's camera sits, as a glTF direction from the model's centre (`render.py` places them in Blender
 * axes, `gltfToBlender` of these). The render called "front" looks at the face whose outward normal is glTF -Z. Here and not
 * in `render.ts`, so that `repair/closed-side.ts` names its sides from the same table without importing the Blender module.
 */
export const VIEW_DIRECTIONS: Record<View,readonly number[]> = {front:[0,0,-1],back:[0,0,1],left:[-1,0,0],right:[1,0,0],top:[0,1,0],bottom:[0,-1,0]};
export const operationSchema = z.enum(['cap_base', 'fill_holes', 'mirror_x', 'mirror_z']);
export type Operation = z.infer<typeof operationSchema>;
export const repairStrategySchema = z.object({ strategy: z.enum(['cap_base', 'fill_holes', 'mirror_x', 'mirror_z', 'combo', 'none']) }).strict();
export const boundsSchema = z.object({ min: point, max: point, width: nonnegative, depth: nonnegative, height: nonnegative }).strict();
const symmetryPlane = z.object({ score: score.nullable(), matchedFraction: score.nullable(), missingSide: z.enum(['negative', 'positive']).nullable(), missingAreaFraction: score.nullable() }).strict();
export const analysisReportSchema = z.object({
  schemaVersion: z.literal(1), inputHash: z.string().regex(/^[a-f0-9]{64}$/), units: z.literal('m'), bounds: boundsSchema,
  meshCount: count, componentCount: count, triangleCount: count, surfaceArea: nonnegative,
  boundaryEdgeCount: count, nonManifoldEdgeCount: count, branchedBoundaryCount: count,
  loops: z.array(z.object({ id: z.string().max(128), componentId: count, vertexCount: count, perimeter: nonnegative, area: nonnegative, diameter: nonnegative, centroid: point, planeResidual: nonnegative, baseCandidate: z.boolean(), simple: z.boolean() }).strict()).max(128),
  omittedLoopCount: count, baseCoverage: score.nullable(), openBase: z.boolean(),
  symmetry: z.object({ x: symmetryPlane, z: symmetryPlane, bestPlane: z.enum(['x','z']).nullable() }).strict(),
  safetyLimitsHit: z.boolean(), selector: z.literal('heuristic-v1'), strategy: repairStrategySchema,
  operations: z.array(operationSchema).max(3), skipReasons: z.array(z.object({ code: z.string().max(100), message: z.string().max(1000) }).strict()).max(128),
}).strict();
export type AnalysisReport = z.infer<typeof analysisReportSchema>;
export const repairMetricsSchema = z.object({ schemaVersion: z.literal(1), operations: z.array(operationSchema).max(3), newFaceCount: count, warnings: z.array(z.object({ code: z.string().max(100), faceCount: count }).strict()).max(128) }).strict();
export type RepairMetrics = z.infer<typeof repairMetricsSchema>;
export const renderManifestSchema = z.object({
  schemaVersion: z.literal(1), assetId: z.string(), inputHash: z.string().regex(/^[a-f0-9]{64}$/), phase: z.enum(['before','after']), cameraRevision: z.literal('gltf-six-v1'), bounds: boundsSchema,
  entries: z.array(z.object({ view: z.enum(VIEWS), objectKey: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), width: z.literal(256), height: z.literal(256), contentType: z.literal('image/png') }).strict()).length(6),
}).strict().superRefine((m, ctx) => { if (m.entries.some((e,i) => e.view !== VIEWS[i])) ctx.addIssue({code:'custom',message:'Views must use canonical order'}); });
export type RenderManifest = z.infer<typeof renderManifestSchema>;
export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export function parseReport<T>(bytes: Buffer, schema: z.ZodType<T>): T {
  if (bytes.length > 2 * 1024 * 1024) throw new Error('Repair JSON exceeds 2 MiB');
  return schema.parse(JSON.parse(bytes.toString('utf8')));
}

// ---- OC-07 (heuristic-v2). Version 1 above is frozen: stored analyses and queued jobs of it keep their meaning. ----
export const operationV2Schema = z.enum(['cap_back', 'fill_holes', 'cap_base']);
export type OperationV2 = z.infer<typeof operationV2Schema>;
export const declaredSizeSchema = z.object({ width: finite.positive(), depth: finite.positive(), height: finite.positive() }).strict();
export type DeclaredSize = z.infer<typeof declaredSizeSchema>;
export const alignmentSchema = z.object({
  /** Radians about +Y that put the scan's front at +Z and its width along X. */
  yaw: finite, fit: score, runnerUpGap: nonnegative.nullable(),
  /** Extents of the scan along the aligned width and depth. */
  width: nonnegative.nullable(), depth: nonnegative.nullable(),
  uncertain: z.boolean(),
  /** The front was taken from an opening: the opening is assumed to be the back. */
  opening: z.boolean(),
  /** A second opening of similar size looks another way; the alignment is then uncertain. */
  rivalOpening: z.boolean(),
}).strict();
export const openBackSchema = z.object({ area: nonnegative, projectedArea: nonnegative, perimeter: nonnegative, maxGap: nonnegative, vertexCount: count }).strict();
export const analysisReportV2Schema = analysisReportSchema.extend({
  schemaVersion: z.literal(2), selector: z.literal('heuristic-v2'),
  strategy: z.object({ strategy: z.enum(['cap_back', 'fill_holes', 'cap_base', 'combo', 'none']) }).strict(),
  operations: z.array(operationV2Schema).max(8),
  declared: declaredSizeSchema,
  /** Null when the analysis stopped at its safety limits. */
  alignment: alignmentSchema.nullable(),
  /** The missing back in the aligned frame, when there is one this version can close. */
  openBack: openBackSchema.nullable(),
  /** Large openings left alone, by where they face in the aligned frame. */
  unsupported: z.array(z.object({ facing: z.enum(VIEWS), area: nonnegative }).strict()).max(128),
}).strict();
export type AnalysisReportV2 = z.infer<typeof analysisReportV2Schema>;
export const repairMetricsV2Schema = z.object({ schemaVersion: z.literal(2), operations: z.array(operationV2Schema).max(8), newFaceCount: count, yaw: finite, warnings: z.array(z.object({ code: z.string().max(100), faceCount: count }).strict()).max(128) }).strict();
export type RepairMetricsV2 = z.infer<typeof repairMetricsV2Schema>;
/**
 * The code of a `ConversionError` with which `repairScanV2` refuses a stored v2 analysis that the guards no longer
 * give. Deterministic: the pipeline ends the child without a retry. One definition, so the two sides cannot drift.
 */
export const REPAIR_STRATEGY_MISMATCH = 'REPAIR_STRATEGY_MISMATCH';
