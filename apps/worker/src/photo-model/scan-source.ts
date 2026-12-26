/**
 * OC-10a part 3a (D4, review B6) — a scan reached from the asset's raw file.
 *
 * A scan the pipeline rejects stores no GLB, and "too poor to keep" usually means rejected, so the measurement cannot
 * start from a stored model. It starts from the raw upload instead and goes the pipeline's own way: the same converter
 * per source format, `readGlb`, `normalizeGlb`. Nothing is stored and `process-asset` is not involved.
 *
 * The two outcomes that are not a measurement are D1's failure codes: `BLENDER_UNAVAILABLE` (a USDZ or FBX needs
 * Blender and it is switched off; the run goes on unmeasured) and `SCAN_UNREADABLE` (the converter refused the file,
 * or it does not parse or holds no triangle). Anything else is thrown so the job is tried again: a runner that is
 * down, a timeout, a full disk, a bug of ours. None of those says anything about the file.
 *
 * The converters are handed in: they live in `../convert.ts`, which reads the worker's configuration, and this folder
 * is tooling without environment (eslint keeps it so). The worker's own binding is `../photo-model-scan.ts`; a GLB needs
 * no converter, which is how the spike's CLI measures one.
 */
import { type Document } from '@gltf-transform/core';
import { type ProcessAssetJob } from '@keyif/jobs';
import { GlbRefusedError } from '../glb-limits.js';
import { normalizeGlb, readGlb } from '../glb.js';
import { finiteTriangles, worldTriangles } from './scan-measure.js';

export type ScanSourceFormat = ProcessAssetJob['sourceFormat'];
export const SCAN_SOURCE_FORMATS = ['GLB', 'GLTF', 'OBJ', 'FBX', 'USDZ'] as const satisfies readonly ScanSourceFormat[];

export type ScanSourceFailure = 'BLENDER_UNAVAILABLE' | 'SCAN_UNREADABLE';

export type ScanSource =
  | { ok: true; /** Normalised as the pipeline does: floor at 0, centred. */ doc: Document; /** World-space triangle soup, metres. */ triangles: Float32Array }
  | { ok: false; code: ScanSourceFailure; message: string };

/** The pipeline's converters to GLB, one per format that needs one. */
export type ScanConverters = Record<Exclude<ScanSourceFormat, 'GLB'>, (raw: Buffer, signal?: AbortSignal) => Promise<Buffer>>;

/** The source format a file name's extension states, or null. */
export function formatOfFileName(name: string): ScanSourceFormat | null {
  const extension = name.slice(name.lastIndexOf('.') + 1).toUpperCase();
  return (SCAN_SOURCE_FORMATS as readonly string[]).includes(extension) ? (extension as ScanSourceFormat) : null;
}

/** Conversion codes that mean Blender is switched off here (`convert.ts`, `BLENDER_MODE=off`): nothing a retry changes. */
const BLENDER_OFF_CODES = new Set(['BLENDER_UNAVAILABLE', 'USDZ_SOURCE_UNAVAILABLE', 'FBX_UNAVAILABLE']);

/**
 * What a failed conversion means for the run, or null when the error must be thrown on so that the job is tried again:
 *   - `BLENDER_UNAVAILABLE` only when Blender is switched off;
 *   - `SCAN_UNREADABLE` only when the converter, or the limits of `glb-limits.ts`, looked at the file and refused it;
 *   - null for everything else: a runner that is down (`BlenderInfrastructureError`), a run that timed out, could not
 *     start, was stopped or hit a full disk (`ConversionError.plumbing`), and any error that is not a conversion's.
 * Read from the error's name and fields, so nothing of `convert.ts` is imported for it.
 */
export function scanFailureOf(error: unknown): ScanSourceFailure | null {
  if (error instanceof GlbRefusedError) return 'SCAN_UNREADABLE';
  if (!(error instanceof Error) || error.name !== 'ConversionError') return null;
  const { code, plumbing } = error as { code?: unknown; plumbing?: unknown };
  if (typeof code !== 'string' || plumbing) return null;
  return BLENDER_OFF_CODES.has(code) ? 'BLENDER_UNAVAILABLE' : 'SCAN_UNREADABLE';
}

/** For a caller that only ever reads a GLB. */
export const NO_CONVERTERS: ScanConverters = (() => {
  const none = (): Promise<Buffer> => Promise.reject(new Error('no converter was given for this format'));
  return { GLTF: none, OBJ: none, FBX: none, USDZ: none };
})();

/** The first step of `readScanSource`: the raw file as a GLB, or why there is none. */
export async function scanToGlb(raw: Buffer, format: ScanSourceFormat, converters: ScanConverters, signal?: AbortSignal): Promise<{ ok: true; glb: Buffer } | Extract<ScanSource, { ok: false }>> {
  try {
    signal?.throwIfAborted();
    return { ok: true, glb: format === 'GLB' ? raw : await converters[format](raw, signal) };
  } catch (error) {
    if (signal?.aborted) throw error;
    const code = scanFailureOf(error);
    if (!code) throw error;
    return { ok: false, code, message: (error as Error).message };
  }
}

/**
 * The raw file of a scan as a normalised document and its triangles. `converters` are the pipeline's, or a test's.
 * `signal` is handed to the converter (a Blender conversion that waits in the line or runs is stopped with it); a stop
 * is thrown on, never read as a verdict on the file.
 */
export async function readScanSource(raw: Buffer, format: ScanSourceFormat, converters: ScanConverters, signal?: AbortSignal): Promise<ScanSource> {
  const file = await scanToGlb(raw, format, converters, signal);
  if (!file.ok) return file;
  let parsed: Document;
  try {
    parsed = await readGlb(file.glb);
  } catch (error) {
    return { ok: false, code: 'SCAN_UNREADABLE', message: `The scan is not a valid glTF binary: ${(error as Error).message.split('\n')[0]}` };
  }
  // Normalising is our code on a file that parsed: an error here is ours and is thrown.
  const doc = await normalizeGlb(parsed);
  const triangles = finiteTriangles(worldTriangles(doc));
  if (triangles.length < 9) return { ok: false, code: 'SCAN_UNREADABLE', message: 'The scan holds no triangle with finite corners.' };
  return { ok: true, doc, triangles };
}
