import { CAPTURE_CLOSED_SIDE_ADVICE_CODES } from '@keyif/scene-schema';

/**
 * OC-07 07e: the closed-side flag as the asset routes show it (vendor and admin alike), from the worker's record in
 * `repair_metadata.closedSide` (`apps/worker/src/repair/closed-side.ts`). Never a repair: it says that a side the camera
 * may never have seen was closed by the reconstruction, and why it is suspected. The measured numbers stay in the database.
 *
 * `advice` holds the vendor's advice entry. Its code (`SIDE_NOT_SHOT`, scene-schema `CAPTURE_CLOSED_SIDE_ADVICE_CODES`) is
 * in the shared list with its sentences (owner-approved 2026-11-15), so the web model page and the phone's status screen
 * show it. It is code's alone: no model's answer schema holds it.
 */
export const CLOSED_SIDE_CODE = 'CLOSED_SIDE_SUSPECTED';
export const CLOSED_SIDE_BASES = ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'] as const;
export const CLOSED_SIDE_SIDES = ['front', 'back', 'left', 'right'] as const;
export const CLOSED_SIDE_PHONE = ['NO_SCAN_PASS', 'SCAN_PASS', 'UNKNOWN'] as const;
const [SIDE_NOT_SHOT] = CAPTURE_CLOSED_SIDE_ADVICE_CODES;

export interface ClosedSideReview {
  suspected: boolean;
  code: typeof CLOSED_SIDE_CODE | null;
  basis: (typeof CLOSED_SIDE_BASES)[number][];
  /** The side, named after the file's directions like the review renders, when the file showed one. */
  side: (typeof CLOSED_SIDE_SIDES)[number] | null;
  /** What the phone reported: no completed scan pass, a completed one, or nothing (an app before 07e). */
  phone: (typeof CLOSED_SIDE_PHONE)[number];
  advice: { code: typeof SIDE_NOT_SHOT; params: Record<string, never> }[];
}

const member = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;

/**
 * The projection of a stored record, or null when there is none (not a vendor scan, or one processed before 07e).
 *
 * `repairChild`: the asset is a repair child. When its repair added a back panel (`analysis.operations` holds `cap_back`)
 * and only the phone's fact flagged it, the panel is the side the camera never saw; the approved rule says such a panel needs
 * no advice (the vendor cannot shoot that side), so the advice is withheld there and the admin's flag stays (owner question 6
 * of 07e).
 */
export function closedSideReview(metadata: Record<string, unknown> | undefined, repairChild = false): ClosedSideReview | null {
  const record = metadata?.closedSide;
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return null;
  const stored = record as Record<string, unknown>;
  if (stored.schemaVersion !== 1) return null;
  const basis = Array.isArray(stored.basis)
    ? CLOSED_SIDE_BASES.filter((entry) => (stored.basis as unknown[]).includes(entry))
    : [];
  // The code and the basis must agree; anything else is not a record this build wrote, and is shown as not suspected.
  const suspected = stored.code === CLOSED_SIDE_CODE && basis.length > 0;
  const operations = (metadata?.analysis as { operations?: unknown } | null | undefined)?.operations;
  const panelIsTheUnseenSide = repairChild && Array.isArray(operations) && operations.includes('cap_back') && !basis.includes('FILE_SIGNALS');
  return {
    suspected,
    code: suspected ? CLOSED_SIDE_CODE : null,
    basis: suspected ? basis : [],
    side: suspected ? member(CLOSED_SIDE_SIDES, stored.side) : null,
    phone: member(CLOSED_SIDE_PHONE, stored.phone) ?? 'UNKNOWN',
    advice: suspected && !panelIsTheUnseenSide ? [{ code: SIDE_NOT_SHOT, params: {} }] : [],
  };
}
