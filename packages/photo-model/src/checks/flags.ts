/**
 * OC-10a part 6, D5 — the size verdict as a check result, and the three layers that have no check independent of the
 * model in this slice: `SIZE_UNCHECKED`, `FRAME_UNMEASURED`, `DETAIL_UNCHECKED`. Nothing is measured here: the scan
 * was measured by the worker (`compareSize`, `measureScan`), and these functions say what follows from it.
 */
import type { Blueprint, Instance } from '@keyif/scene-engine/blueprint';

/** The worker's `SizeComparison` (`scan-measure.ts`), as far as it is read here: millimetres and ratios, no free text. */
export interface SizeComparisonInput {
  verdict: 'MATCH' | 'RECORDED' | 'MISMATCH';
  scan: { long: number; short: number; height: number };
  declared: { long: number; short: number; height: number };
  worst: number;
  worstDimension: 'long' | 'short' | 'height';
  thresholds: { record: number; ask: number };
}

export interface SizeResult {
  /** `UNCHECKED`: there is no scan to compare with. */
  outcome: 'MATCH' | 'RECORDED' | 'MISMATCH' | 'UNCHECKED';
  comparison: SizeComparisonInput | null;
}

/** The size layer: the scan's verdict when there is one, `UNCHECKED` otherwise. */
export function checkSize(comparison: SizeComparisonInput | null | undefined): SizeResult {
  return comparison ? { outcome: comparison.verdict, comparison } : { outcome: 'UNCHECKED', comparison: null };
}

/** A frame is measured against a scan only when the scan shows at least this many feet (spec D4, "frame layer condition"). */
export const FRAME_MIN_FEET = 3;

export type LandmarkBlock = 'YAW_UNTRUSTED' | 'FACING_UNDECIDED' | 'SIZE_MISMATCH';

export interface FrameScanInput {
  landmarksUsable: boolean;
  landmarksBlockedBy: readonly LandmarkBlock[];
  /** How many feet the scan shows. */
  feet: number;
}

export interface FrameMeasuredResult {
  /** `NO_FRAME`: the draft has no frame parts. `MEASURED`: the frame was built against the scan's landmarks. `UNMEASURED`: it stays as drafted. */
  outcome: 'NO_FRAME' | 'MEASURED' | 'UNMEASURED';
  reason: 'NO_SCAN' | 'LANDMARKS_BLOCKED' | 'FEW_FEET' | null;
  blockedBy: LandmarkBlock[];
  feet: number | null;
}

/** The frame layer: whether the scan could be used to measure the frame (D4). */
export function checkFrameMeasured(input: { framePresent: boolean; scan: FrameScanInput | null | undefined }): FrameMeasuredResult {
  if (!input.framePresent) return { outcome: 'NO_FRAME', reason: null, blockedBy: [], feet: input.scan?.feet ?? null };
  if (!input.scan) return { outcome: 'UNMEASURED', reason: 'NO_SCAN', blockedBy: [], feet: null };
  const { landmarksUsable, landmarksBlockedBy, feet } = input.scan;
  if (!landmarksUsable) return { outcome: 'UNMEASURED', reason: 'LANDMARKS_BLOCKED', blockedBy: [...landmarksBlockedBy], feet };
  if (feet < FRAME_MIN_FEET) return { outcome: 'UNMEASURED', reason: 'FEW_FEET', blockedBy: [], feet };
  return { outcome: 'MEASURED', reason: null, blockedBy: [], feet };
}

export interface DetailResult {
  /** Always `UNCHECKED` in this slice: no check compares detail with a photo. The counts say what there is to look at. */
  outcome: 'UNCHECKED';
  handles: number;
  framedFronts: number;
  recesses: number;
}

/** The detail layer: what detail the built model has (handles, framed fronts, recessed grips and bands). None of it is checked. */
export function checkDetail(instances: readonly Instance[], blueprint: Pick<Blueprint, 'fronts'>): DetailResult {
  return {
    outcome: 'UNCHECKED',
    handles: new Set(instances.filter((instance) => instance.role === 'handle').map((instance) => instance.part)).size,
    framedFronts: blueprint.fronts.filter((fronts) => fronts.frame !== null).length,
    recesses: blueprint.fronts.reduce((sum, fronts) => sum + fronts.recesses.length, 0),
  };
}
