/**
 * Every step on a model that came from outside (GENEL-27): read, inspect, normalise, closed side, write, validate, height
 * map, phone copy; and the measurement of a scan. The pipeline has them run in a process of their own (model-child.ts) and
 * works with what they return; it never opens the file itself. Reads no configuration: the job brings what it needs.
 */
import type { AssetBudget } from '@keyif/jobs';
import { GlbRefusedError, tooComplex } from './glb-limits.js';
import { buildMobileDerivative, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb, type GlbReport, type HeightMap, type MobileDerivativeBudget, type ValidationIssue } from './glb.js';
import { ConversionError, gltfJsonToGlb, objToGlb } from './model-convert.js';
import { measureScan, type ScanMeasure } from './photo-model/scan-measure.js';
import { NO_CONVERTERS, readScanSource, type ScanSourceFailure } from './photo-model/scan-source.js';
import { measureClosedSide } from './repair/closed-side.js';

type Size = { width: number; depth: number; height: number };
/** Blender has converted an FBX or a USDZ already: these are the formats this code reads itself. */
export type ModelFormat = 'GLB' | 'GLTF' | 'OBJ';
export interface UploadJob {
  kind: 'upload'; raw: Buffer; format: ModelFormat; declared?: Size; /** Measure the closed side (a root vendor scan). */ closedSide: boolean;
  budget: AssetBudget; mobileBudget: MobileDerivativeBudget;
}
export interface ScanJob { kind: 'scan'; raw: Buffer; format: ModelFormat; declared: Size; sliceHeights?: readonly number[] }
export type ModelJob = UploadJob | ScanJob;

/** An optional part that failed: the reason, for the log. */
export interface Failed { error: string }
export interface UploadedModel {
  /** Of the file as it came. */
  source: Pick<GlbReport, 'hasDefaultScene' | 'primitivesWithoutNormals'>;
  /** Of the normalised model, as is everything below. */
  report: GlbReport; issues: ValidationIssue[]; size: number;
  /** Null when the model is over the size a file may have; nothing uses it then. */
  bytes: Buffer | null;
  closedSide: { signals: Awaited<ReturnType<typeof measureClosedSide>> } | Failed | null;
  /** Only for a model without issues. */
  heightMap: HeightMap | Failed | null; mobile: Awaited<ReturnType<typeof buildMobileDerivative>> | Failed | null;
}
export type RawScanMeasure = { ok: true; measure: ScanMeasure } | { ok: false; code: ScanSourceFailure; message: string };
export type ModelResult<J extends ModelJob> = J extends UploadJob ? UploadedModel : RawScanMeasure;

const optional = async <T>(work: () => T | Promise<T>): Promise<T | Failed> => {
  try { return await work(); } catch (err) { return { error: String((err as Error).message).slice(0, 500) }; }
};

async function uploadSteps(job: UploadJob): Promise<UploadedModel> {
  const glb = job.format === 'OBJ' ? await objToGlb(job.raw) : job.format === 'GLTF' ? await gltfJsonToGlb(job.raw) : job.raw;
  let doc;
  try {
    doc = await readGlb(glb);
  } catch (err) {
    if (err instanceof GlbRefusedError) throw err;
    throw new ConversionError('The file is not a valid glTF binary.', 'GLB_INVALID', true, (err as Error).message);
  }
  const { hasDefaultScene, primitivesWithoutNormals } = await inspectGlb(doc);
  doc = await normalizeGlb(doc);
  // OC-07 07e: measured on the normalised model, before anything decides its fate.
  const closedSide = job.closedSide ? await optional(async () => ({ signals: await measureClosedSide(doc) })) : null;
  const bytes = await writeGlb(doc);
  const report = await inspectGlb(doc);
  const issues = validateGlb(report, bytes.length, job.budget, job.declared);
  const passed = issues.length === 0;
  return {
    source: { hasDefaultScene, primitivesWithoutNormals }, report, issues, size: bytes.length,
    bytes: bytes.length <= job.budget.maxFileBytes ? bytes : null, closedSide,
    heightMap: passed ? await optional(() => computeHeightMap(doc)) : null,
    mobile: passed ? await optional(async () => buildMobileDerivative(await readGlb(bytes), job.mobileBudget, bytes.length)) : null,
  };
}

async function scanSteps(job: ScanJob): Promise<RawScanMeasure> {
  const scan = await readScanSource(job.raw, job.format, { ...NO_CONVERTERS, GLTF: gltfJsonToGlb, OBJ: objToGlb });
  return scan.ok ? { ok: true, measure: measureScan(scan.triangles, job.declared, job.sliceHeights ? { sliceHeights: job.sliceHeights } : {}).measure } : scan;
}

export async function runModelSteps<J extends ModelJob>(job: J): Promise<ModelResult<J>> {
  try {
    return (await (job.kind === 'upload' ? uploadSteps(job) : scanSteps(job))) as ModelResult<J>;
  } catch (err) {
    // Too deep or too long for the engine: the same on every try, so it is the file's verdict.
    if (err instanceof RangeError) throw tooComplex(err.message);
    throw err;
  }
}
