import { flawsOf } from './judge-projection';
import type { JudgeFlawCode } from './codes';

/**
 * OC-11 part A, the score gate (docs/tasks/capture/OC-11-ai-directed-repair.md "Part A"; OC-00 plan rule 30 a): whether a
 * judged scan is held back from the admin's queue. Pure functions of stored judgements and the settings; the runner hook
 * (`review-gate.service.ts`) only reads, calls these and writes.
 *
 * Owner's rule: "low" is a score under the line (50) AND a serious fault of shape, with one confirming judgement when the
 * score is near the line. A hold is neither an approval nor a rejection. Everything that is not a stored HOLD lets the scan
 * through as before (fail-open): no judgement, a failed or skipped one, a cap, the gate off.
 */

export const REVIEW_GATE_RULE_VERSION = 'gate-v1';

/** The gate's switch (`CAPTURE_REVIEW_GATE`): off (nothing happens), watch (holds recorded, nothing hidden), on. */
export const REVIEW_GATE_MODES = ['off', 'watch', 'on'] as const;
export type ReviewGateMode = (typeof REVIEW_GATE_MODES)[number];

/** How a hold row is stored: watch mode records, on mode enforces. */
export type ReviewHoldMode = 'WATCH' | 'ENFORCED';
export const holdModeOf = (mode: ReviewGateMode): ReviewHoldMode | null => mode === 'on' ? 'ENFORCED' : mode === 'watch' ? 'WATCH' : null;

/**
 * Faults of shape: a new shoot can fix them (a side not shot, a part not seen, the surroundings in the scan). A low score
 * from texture or light alone (blur, a baked highlight or shadow, a colour cast, a dark side) is not held: a new shoot in the
 * same shop rarely changes it. A leftover piece is a small loose fragment, not a fault of the product's shape.
 */
export const REVIEW_GATE_STRUCTURAL_FLAWS = [
  'HOLE', 'MISSING_PART', 'MELTED_SURFACE', 'SURROUNDINGS_FUSED', 'OPEN_BACK_VISIBLE', 'WRONG_PROPORTION',
] as const satisfies readonly JudgeFlawCode[];

/**
 * Around the line, one call is not trusted (OC-08 results: one call can be 7 points off its median). The band is
 * `[line - 7, line + 6]`, 43 to 56 for the line 50 (spec, part A). Below it a major structural flaw holds at once.
 */
export const REVIEW_GATE_BAND_BELOW = 7;
export const REVIEW_GATE_BAND_ABOVE = 6;

/** What the rule reads of one DONE judgement. `flaws` as stored; anything outside the closed lists is ignored. */
export interface GateJudgement {
  score: number;
  flaws: unknown;
}

export type ReviewGateDecision =
  | { kind: 'HOLD'; flaws: JudgeFlawCode[] }
  | { kind: 'CONFIRM' }
  | { kind: 'OPEN'; reason: 'SCORE' | 'NO_STRUCTURAL_FLAW' | 'CONFIRM_DISAGREES' };

/** The major structural flaw codes of a judgement, each once, in the closed list's order. */
export function majorStructuralFlaws(flaws: unknown): JudgeFlawCode[] {
  const found = new Set(flawsOf(flaws).filter((flaw) => flaw.severity === 'major').map((flaw) => flaw.code));
  return REVIEW_GATE_STRUCTURAL_FLAWS.filter((code) => found.has(code));
}

/**
 * `gate-v1`. `first` is the lineage's AUTO judgement; `confirm` the confirming one, when it has been given.
 *  - no major structural flaw in `first`: OPEN;
 *  - `first.score` under the band: HOLD;
 *  - in the band: CONFIRM while there is no confirming judgement; with it, HOLD when the mean of the two scores is under the
 *    line and the confirming judgement also names a major structural flaw, OPEN otherwise;
 *  - above the band: OPEN.
 * A score that is not a whole number from 0 to 100 is OPEN (a stored row always has one; never trust it to hold).
 */
export function reviewGate(first: GateJudgement, confirm: GateJudgement | null, line: number): ReviewGateDecision {
  const valid = (score: number) => Number.isInteger(score) && score >= 0 && score <= 100;
  if (!valid(first.score) || !Number.isFinite(line)) return { kind: 'OPEN', reason: 'SCORE' };
  const structural = majorStructuralFlaws(first.flaws);
  if (structural.length === 0) return { kind: 'OPEN', reason: 'NO_STRUCTURAL_FLAW' };
  if (first.score < line - REVIEW_GATE_BAND_BELOW) return { kind: 'HOLD', flaws: structural };
  if (first.score > line + REVIEW_GATE_BAND_ABOVE) return { kind: 'OPEN', reason: 'SCORE' };
  if (!confirm) return { kind: 'CONFIRM' };
  if (!valid(confirm.score)) return { kind: 'OPEN', reason: 'CONFIRM_DISAGREES' };
  const confirmed = majorStructuralFlaws(confirm.flaws);
  if ((first.score + confirm.score) / 2 < line && confirmed.length > 0) {
    return { kind: 'HOLD', flaws: REVIEW_GATE_STRUCTURAL_FLAWS.filter((code) => structural.includes(code) || confirmed.includes(code)) };
  }
  return { kind: 'OPEN', reason: 'CONFIRM_DISAGREES' };
}

/** The gate's settings, parsed from the environment (`app-config.service.ts`). */
export interface ReviewGateSettings {
  mode: ReviewGateMode;
  /** The line: a score under it is low. */
  scoreLine: number;
  /** How long after a scan reached review it may wait for its judgement before it is shown anyway. */
  waitMinutes: number;
}

/** A hold as the API reads it. */
export interface ReviewHold {
  id: string;
  rootAssetId: string;
  judgementId: string | null;
  confirmJudgementId: string | null;
  ruleVersion: string;
  mode: ReviewHoldMode;
  score: number;
  confirmScore: number | null;
  flaws: JudgeFlawCode[];
  createdAt: Date;
  releasedAt: Date | null;
  releaseReason: 'ADMIN_PULLED_IN' | 'ADMIN_DECIDED' | null;
}

/** Whether a hold hides its lineage now: enforced, not ended, and the gate on. Switching the gate off shows every held scan again. */
export const holdHides = (hold: Pick<ReviewHold, 'mode' | 'releasedAt'> | null | undefined, mode: ReviewGateMode): boolean =>
  !!hold && hold.mode === 'ENFORCED' && hold.releasedAt === null && mode === 'on';

/** The admin list's three queues (`GET admin/assets?queue=`). */
export const REVIEW_QUEUES = ['open', 'held', 'waiting'] as const;
export type ReviewQueue = (typeof REVIEW_QUEUES)[number];

/** What the vendor's `aiReview` carries of a hold: only that the scan is held, and why, as a code. Never a score or a flaw. */
export type VendorHold = { reason: 'LOW_SCORE' };
export const vendorHoldOf = (hold: Pick<ReviewHold, 'mode' | 'releasedAt'> | null | undefined, mode: ReviewGateMode): VendorHold | null =>
  holdHides(hold, mode) ? { reason: 'LOW_SCORE' } : null;

/** The admin detail's hold box: the rule's inputs, the state, the mode. */
export interface AdminReviewHold {
  holdId: string;
  /** HELD: hides the lineage now. WATCH: watch mode, it would have been held. RELEASED: ended by an admin. INACTIVE: enforced but the gate is not on now. */
  state: 'HELD' | 'WATCH' | 'RELEASED' | 'INACTIVE';
  mode: ReviewHoldMode;
  ruleVersion: string;
  score: number;
  confirmScore: number | null;
  flaws: JudgeFlawCode[];
  judgementId: string | null;
  confirmJudgementId: string | null;
  createdAt: string;
  releasedAt: string | null;
  releaseReason: 'ADMIN_PULLED_IN' | 'ADMIN_DECIDED' | null;
}

export function adminReviewHold(hold: ReviewHold | null, mode: ReviewGateMode): AdminReviewHold | null {
  if (!hold) return null;
  const state = hold.releasedAt !== null ? 'RELEASED' : hold.mode === 'WATCH' ? 'WATCH' : mode === 'on' ? 'HELD' : 'INACTIVE';
  return {
    holdId: hold.id, state, mode: hold.mode, ruleVersion: hold.ruleVersion, score: hold.score, confirmScore: hold.confirmScore, flaws: hold.flaws,
    judgementId: hold.judgementId, confirmJudgementId: hold.confirmJudgementId, createdAt: hold.createdAt.toISOString(),
    releasedAt: hold.releasedAt?.toISOString() ?? null, releaseReason: hold.releaseReason,
  };
}
