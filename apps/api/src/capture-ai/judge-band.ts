import type { CaptureReviewBand } from '@keyif/scene-schema';

/**
 * OC-08 08b-2, owner decision 2 (OC-00 rule 12): a vendor sees the advice and a three-step band derived in code from the
 * judge's score, never the number. The band's two limits are a setting (`CAPTURE_JUDGE_BAND_LIMITS`), empty by default: they
 * are set from the first real scans, and until then no band is derived and the vendor sees the advice only.
 *
 * A band never decides anything (rule 11): the asset stays in ADMIN_REVIEW whatever it says.
 */
export interface JudgeBandLimits {
  /** A score below this is RESHOOT. */
  reshootBelow: number;
  /** A score from this on is GOOD; between the two it is NEEDS_WORK. */
  goodFrom: number;
}

/** What the setting must look like when it is not empty: `<reshootBelow>,<goodFrom>`, e.g. `45,70`. */
export const JUDGE_BAND_LIMITS_FORMAT = 'two whole numbers "reshootBelow,goodFrom" with 0 < reshootBelow < goodFrom <= 100, or empty for no band';

/**
 * Reads the setting. Empty or blank: null (no band). Anything else must be two whole numbers with
 * `0 < reshootBelow < goodFrom <= 100`, so each of the three bands can occur; otherwise `'INVALID'`.
 */
export function judgeBandLimitsOf(raw: string | undefined | null): JudgeBandLimits | null | 'INVALID' {
  const text = (raw ?? '').trim();
  if (text === '') return null;
  const match = /^(\d{1,3})\s*,\s*(\d{1,3})$/.exec(text);
  if (!match) return 'INVALID';
  const reshootBelow = Number(match[1]);
  const goodFrom = Number(match[2]);
  return reshootBelow > 0 && reshootBelow < goodFrom && goodFrom <= 100 ? { reshootBelow, goodFrom } : 'INVALID';
}

/** The band of one score; null while no limits are set or the judgement has no score. */
export function judgeBand(score: number | null | undefined, limits: JudgeBandLimits | null | undefined): CaptureReviewBand | null {
  if (!limits || typeof score !== 'number' || !Number.isFinite(score)) return null;
  if (score < limits.reshootBelow) return 'RESHOOT';
  return score >= limits.goodFrom ? 'GOOD' : 'NEEDS_WORK';
}
