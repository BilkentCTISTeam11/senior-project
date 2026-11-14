/**
 * OC-10a part 3a (D4, review B6) — a scan reached from the asset's raw file.
 *
 * A scan the pipeline rejects stores no GLB, and "too poor to keep" usually means rejected, so the measurement cannot
 * start from a stored model. It starts from the raw upload instead and goes the pipeline's own way: the same converter
 * per source format, `readGlb`, `normalizeGlb`. Nothing is stored and `process-asset` is not involved.
 *
 * The two outcomes that are not a measurement are D1's failure codes: `BLENDER_UNAVAILABLE` (a USDZ or FBX needs
 * Blender; the run goes on unmeasured) and `SCAN_UNREADABLE` (the file does not convert, parse or hold a triangle).
 * Anything else is thrown: it is ours, not the file's.
 *
 * The converters are handed in: they live in `../convert.ts`, which reads the worker's configuration, and this folder
 * is tooling without environment (eslint keeps it so). The worker's own binding is `../photo-model-scan.ts`; a GLB needs
 * no converter, which is how the spike's CLI measures one.
 */
import { type Document } from '@gltf-transform/core';
import { type ProcessAssetJob } from '@keyif/jobs';
import { normalizeGlb, readGlb } from '../glb.js';
import { worldTriangles } from './scan-measure.js';

export type ScanSourceFormat = ProcessAssetJob['sourceFormat'];
export const SCAN_SOURCE_FORMATS = ['GLB', 'GLTF', 'OBJ', 'FBX', 'USDZ'] as const satisfies readonly ScanSourceFormat[];

export type ScanSourceFailure = 'BLENDER_UNAVAILABLE' | 'SCAN_UNREADABLE';

export type ScanSource =
  | { ok: true; /** Normalised as the pipeline does: floor at 0, centred. */ doc: Document; /** World-space triangle soup, metres. */ triangles: Float32Array }
  | { ok: false; code: ScanSourceFailure; message: string };

/** The pipeline's converters to GLB, one per format that needs one. */
export type ScanConverters = Record<Exclude<ScanSourceFormat, 'GLB'>, (raw: Buffer) => Promise<Buffer>>;

/** The source format a file name's extension states, or null. */
export function formatOfFileName(name: string): ScanSourceFormat | null {
  const extension = name.slice(name.lastIndexOf('.') + 1).toUpperCase();
  return (SCAN_SOURCE_FORMATS as readonly string[]).includes(extension) ? (extension as ScanSourceFormat) : null;
}

/** Conversion codes that mean "no Blender here", not "a bad file" (`convert.ts`: Blender off, or the runner is down). */
const BLENDER_CODES = new Set(['BLENDER_UNAVAILABLE', 'USDZ_SOURCE_UNAVAILABLE', 'FBX_UNAVAILABLE']);

/**
 * What a failed conversion means for the run, or null when the error is not about the file or Blender's availability
 * and must be thrown on. Read from the error's name and code, so nothing of `convert.ts` is imported for it.
 */
export function scanFailureOf(error: unknown): ScanSourceFailure | null {
  if (!(error instanceof Error)) return null;
  if (error.name === 'BlenderInfrastructureError') return 'BLENDER_UNAVAILABLE';
  const code = (error as { code?: unknown }).code;
  if (error.name !== 'ConversionError' || typeof code !== 'string') return null;
  return BLENDER_CODES.has(code) ? 'BLENDER_UNAVAILABLE' : 'SCAN_UNREADABLE';
}

/** For a caller that only ever reads a GLB. */
export const NO_CONVERTERS: ScanConverters = (() => {
  const none = (): Promise<Buffer> => Promise.reject(new Error('no converter was given for this format'));
  return { GLTF: none, OBJ: none, FBX: none, USDZ: none };
})();

/** The raw file of a scan as a normalised document and its triangles. `converters` are the pipeline's, or a test's. */
export async function readScanSource(raw: Buffer, format: ScanSourceFormat, converters: ScanConverters): Promise<ScanSource> {
  let glb: Buffer;
  try {
    glb = format === 'GLB' ? raw : await converters[format](raw);
  } catch (error) {
    const code = scanFailureOf(error);
    if (!code) throw error;
    return { ok: false, code, message: (error as Error).message };
  }
  let doc: Document;
  try {
    doc = await normalizeGlb(await readGlb(glb));
  } catch (error) {
    return { ok: false, code: 'SCAN_UNREADABLE', message: `The scan is not a valid glTF binary: ${(error as Error).message.split('\n')[0]}` };
  }
  const triangles = worldTriangles(doc);
  if (triangles.length < 9) return { ok: false, code: 'SCAN_UNREADABLE', message: 'The scan holds no triangle.' };
  return { ok: true, doc, triangles };
}
