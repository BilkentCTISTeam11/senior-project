/**
 * OC-10a part 3a (D4, review B6) — the worker's side of the scan measurement: the asset's raw file, converted with the
 * pipeline's own converters, normalised and measured. Nothing is read from or written to storage or the database here;
 * the job that does (part 3c) hands in the bytes, the format and the product's declared size, and stores what comes back.
 *
 * It lives outside `photo-model/` because that folder is tooling without environment and `convert.ts` reads the
 * worker's configuration.
 */
import { fbxToGlb, gltfJsonToGlb, objToGlb, usdzToGlb } from './convert.js';
import { measureScan, type ScanMeasure } from './photo-model/scan-measure.js';
import { readScanSource, type ScanConverters, type ScanSourceFailure, type ScanSourceFormat } from './photo-model/scan-source.js';

/** The converters `process-asset` uses, per source format (`pipeline.ts`). */
export const PIPELINE_SCAN_CONVERTERS: ScanConverters = { GLTF: gltfJsonToGlb, OBJ: objToGlb, FBX: fbxToGlb, USDZ: usdzToGlb };

export type RawScanMeasure =
  | { ok: true; measure: ScanMeasure }
  | { ok: false; code: ScanSourceFailure; message: string };

/**
 * A scan's raw upload as a measurement. `declared` is the product's size in metres; `sliceHeights` (metres) come from
 * the draft and default to every 40 mm up to 0.44 m. `BLENDER_UNAVAILABLE` lets the run go on unmeasured,
 * `SCAN_UNREADABLE` is the file's fault; any other error is thrown. `signal` reaches the converter, so a Blender
 * conversion does not stay in the line (or keep running) after the job that asked for it has stopped.
 */
export async function measureRawScan(
  raw: Buffer,
  format: ScanSourceFormat,
  declared: { width: number; depth: number; height: number },
  options: { sliceHeights?: readonly number[]; signal?: AbortSignal } = {},
): Promise<RawScanMeasure> {
  const scan = await readScanSource(raw, format, PIPELINE_SCAN_CONVERTERS, options.signal);
  if (!scan.ok) return scan;
  options.signal?.throwIfAborted();
  return { ok: true, measure: measureScan(scan.triangles, declared, options.sliceHeights ? { sliceHeights: options.sliceHeights } : {}).measure };
}
