/**
 * OC-07 07e: the closed-side flag (`repairReview.closedSide`) and the phone's capture facts (`captureFacts`) as the asset
 * routes send them, rebuilt from the fields this build knows. Anything else is null, so nothing else a response might carry
 * has a field to be read from.
 */

export const CLOSED_SIDE_BASES = ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'] as const;
export type ClosedSideBasis = (typeof CLOSED_SIDE_BASES)[number];
export const CLOSED_SIDE_SIDES = ['front', 'back', 'left', 'right'] as const;
export type ClosedSideSide = (typeof CLOSED_SIDE_SIDES)[number];

export interface ClosedSide {
  suspected: boolean;
  code: 'CLOSED_SIDE_SUSPECTED' | null;
  basis: ClosedSideBasis[];
  /** Named after the file's directions, like the review renders; null when the file showed none. */
  side: ClosedSideSide | null;
  /** The vendor's advice entries, as sent; shown only through the shared advice texts. */
  advice: unknown;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export function closedSideOf(repairReview: unknown): ClosedSide | null {
  const stored = record(record(repairReview)?.closedSide);
  if (!stored) return null;
  const suspected = stored.suspected === true && stored.code === 'CLOSED_SIDE_SUSPECTED';
  const basis = Array.isArray(stored.basis) ? CLOSED_SIDE_BASES.filter((entry) => (stored.basis as unknown[]).includes(entry)) : [];
  const side = CLOSED_SIDE_SIDES.find((entry) => entry === stored.side) ?? null;
  return { suspected: suspected && basis.length > 0, code: suspected ? 'CLOSED_SIDE_SUSPECTED' : null, basis, side, advice: stored.advice };
}

export interface CaptureFacts {
  userCompletedScanPass: boolean;
  shotsTaken: number;
  scanPasses: number;
  completedScanPasses: number;
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** The phone's facts (schema version 1), or null: absent (an older app, a file uploaded on the web) or of a shape this build does not know. */
export function captureFactsOf(value: unknown): CaptureFacts | null {
  const facts = record(value);
  if (!facts || facts.schemaVersion !== 1 || typeof facts.userCompletedScanPass !== 'boolean') return null;
  if (!count(facts.shotsTaken) || !count(facts.scanPasses) || !count(facts.completedScanPasses)) return null;
  return { userCompletedScanPass: facts.userCompletedScanPass, shotsTaken: facts.shotsTaken, scanPasses: facts.scanPasses, completedScanPasses: facts.completedScanPasses };
}
