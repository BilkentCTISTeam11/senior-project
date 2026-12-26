/**
 * OC-10a part 3a (D4, review B6) — the worker's side of the scan measurement: the asset's raw file, converted with the
 * pipeline's own converters, normalised and measured. Nothing is read from or written to storage or the database here;
 * the job that does (part 3c) hands in the bytes, the format and the product's declared size, and stores what comes back.
 *
 * It lives outside `photo-model/` because that folder is tooling without environment and `convert.ts` reads the
 * worker's configuration.
 */
import { fbxToGlb, usdzToGlb } from './convert.js';
import { inModelChild } from './model-child.js';
import type { RawScanMeasure } from './model-steps.js';
import { NO_CONVERTERS, scanFailureOf, scanToGlb, type ScanSourceFormat } from './photo-model/scan-source.js';

export type { RawScanMeasure };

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
  const { signal, sliceHeights } = options;
  // Blender converts FBX and USDZ in a process of its own; everything else on the file is done in the model process (GENEL-27).
  const blender = format === 'FBX' || format === 'USDZ';
  const file = blender ? await scanToGlb(raw, format, { ...NO_CONVERTERS, FBX: fbxToGlb, USDZ: usdzToGlb }, signal) : { ok: true as const, glb: raw };
  if (!file.ok) return file;
  try {
    return await inModelChild({ kind: 'scan', raw: file.glb, format: blender ? 'GLB' : format, declared, ...(sliceHeights ? { sliceHeights } : {}) }, { ...(signal ? { signal } : {}) });
  } catch (error) {
    const code = signal?.aborted ? null : scanFailureOf(error);
    if (!code) throw error;
    return { ok: false, code, message: (error as Error).message };
  }
}
