import { createHash } from 'node:crypto';
import { z } from 'zod';

const finite = z.number().finite();
const nonnegative = finite.nonnegative();
const count = z.number().int().nonnegative();
const score = finite.min(0).max(1);
const point = z.tuple([finite, finite, finite]);
export const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type View = typeof VIEWS[number];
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
