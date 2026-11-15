import {
  JUDGE_ADVICE_CODES, JUDGE_ADVICE_PARTS, JUDGE_FLAW_CODES, JUDGE_SEVERITIES, JUDGE_VIEWS,
  type JudgeAdviceCode, type JudgeAdvicePart, type JudgeFlawCode, type JudgeSeverity, type JudgeView,
} from './codes';
import type { CaptureReviewBand } from '@keyif/scene-schema';
import { judgeBand, type JudgeBandLimits } from './judge-band';
import type { JudgeTrigger, JudgementRow } from './judge-store';
import type { VendorHold } from './review-gate';
import { JUDGE_VENDOR_BUDGET_CODE, type JudgeGate, type JudgeSkipReason } from './judge-rules';

/**
 * OC-08 08b-1 exposure: the one mapper from judgement rows to what a response carries, with two projections.
 *
 * Vendor (owner decision 2: advice and a three-step band, never a number): `aiReview` is null when no judgement is expected,
 * `{ status: 'PENDING' }` while one waits or is expected (so clients keep polling past ADMIN_REVIEW), and `{ status: 'DONE',
 * advice }` from the newest DONE row, with `band` beside it only while the band's limits are set (08b-2, `judge-band.ts`). Nothing once an admin decided the asset or its lineage. Every value is rebuilt from the code lists, so nothing else a row holds (a
 * score, a flaw, the note, a skip or failure reason) can reach a vendor.
 *
 * Admin: the newest row's state (status, trigger, skip and failure reasons, attempts, "waiting: budget") and the newest DONE
 * row's answer (scores, flaws, advice, note, model), with the band the vendor is shown now (`vendorBandOf`: null while no
 * limits are set, and whenever the vendor's own `aiReview` carries none: a newer row waits, or an admin decided the lineage).
 */

export type JudgementAdvice = { code: JudgeAdviceCode; params: { part?: JudgeAdvicePart } };
export type JudgementFlaw = { code: JudgeFlawCode; view: JudgeView; severity: JudgeSeverity };

/**
 * `band` is present only while the band's limits are set; it is one of three steps and never the score. `hold` (OC-11 A) is
 * present only while the score gate is on and holds the lineage (an ENFORCED hold no admin ended): the scan was not sent to
 * the team and the vendor is asked to shoot again with the advice. It carries a reason code and nothing else.
 */
export type VendorAiReview = null | { status: 'PENDING' } | { status: 'DONE'; advice: JudgementAdvice[]; band?: CaptureReviewBand; hold?: VendorHold };

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const member = <T extends string>(list: readonly T[], value: unknown): T | null => (list as readonly unknown[]).includes(value) ? value as T : null;
const items = (value: unknown): Record<string, unknown>[] =>
  (Array.isArray(value) ? value : []).map(record).filter((item): item is Record<string, unknown> => item !== null);

/** Stored advice, rebuilt field by field from the code lists; anything unknown is left out. */
export function adviceOf(value: unknown): JudgementAdvice[] {
  const advice: JudgementAdvice[] = [];
  for (const item of items(value)) {
    const code = member(JUDGE_ADVICE_CODES, item.code);
    if (!code) continue;
    const part = member(JUDGE_ADVICE_PARTS, record(item.params)?.part);
    advice.push({ code, params: part ? { part } : {} });
  }
  return advice;
}

export function flawsOf(value: unknown): JudgementFlaw[] {
  const flaws: JudgementFlaw[] = [];
  for (const item of items(value)) {
    const code = member(JUDGE_FLAW_CODES, item.code);
    const view = member(JUDGE_VIEWS, item.view);
    const severity = member(JUDGE_SEVERITIES, item.severity);
    if (code && view && severity) flaws.push({ code, view, severity });
  }
  return flaws;
}

const newestFirst = (rows: readonly JudgementRow[]) =>
  [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

/** What the vendor projection knows of one asset besides its rows. */
export interface VendorReviewFacts {
  /** The asset's lineage: its status, who decided it (an admin's approval or rejection sets it), its repair children's statuses. */
  status: string;
  reviewedById: string | null;
  childStatuses: readonly string[];
  /**
   * The asset has no row yet but meets the enrolment rules that do not depend on the day's caps (the judge is on, the lineage
   * has settled, a live evidence set at the required consent version): a judgement will come, so clients keep polling.
   */
  expected: boolean;
  /** OC-11 A: the lineage's hold as the vendor may see it (`vendorHoldOf`): null unless the gate is on and holds it. */
  hold?: VendorHold | null;
}

/** Decided by an admin: approved, rejected by an admin, or an approved repair child (which decides its root). */
export const lineageDecided = (facts: Pick<VendorReviewFacts, 'status' | 'reviewedById' | 'childStatuses'>): boolean =>
  facts.status === 'VALIDATED' || (facts.status === 'REJECTED' && facts.reviewedById !== null) || facts.childStatuses.includes('VALIDATED');

/**
 * The vendor's `aiReview` of one asset, from that asset's rows (any order), its lineage and the band's limits. Nothing once an admin decided the
 * asset or its lineage, even while a PENDING row lingers; PENDING while a row waits, or while none exists yet but one is expected.
 */
export function vendorAiReview(rows: readonly JudgementRow[], facts: VendorReviewFacts, bandLimits: JudgeBandLimits | null = null): VendorAiReview {
  if (lineageDecided(facts)) return null;
  const sorted = newestFirst(rows);
  const done = sorted.find((row) => row.status === 'DONE');
  // OC-11 A: a held lineage is decided by the gate; a row that waits behind it (a new photo set) does not hide the hold.
  const hold: VendorHold | null = facts.status === 'ADMIN_REVIEW' && facts.hold?.reason === 'LOW_SCORE' ? { reason: 'LOW_SCORE' } : null;
  if (sorted.some((row) => row.status === 'PENDING') && !(done && hold)) return { status: 'PENDING' };
  if (done) {
    const band = judgeBand(done.score, bandLimits);
    return { status: 'DONE', advice: adviceOf(done.advice), ...(band ? { band } : {}), ...(hold ? { hold } : {}) };
  }
  return sorted.length === 0 && facts.expected ? { status: 'PENDING' } : null;
}

/**
 * The band the vendor's `aiReview` carries right now, or null when it carries none: no limits set, a newer row PENDING, no
 * DONE row, a DONE row without a score, or the asset or its lineage decided by an admin. It is the vendor projection itself, so
 * the admin can never be told a band the vendor does not see.
 */
export function vendorBandOf(rows: readonly JudgementRow[], facts: Pick<VendorReviewFacts, 'status' | 'reviewedById' | 'childStatuses'>, bandLimits: JudgeBandLimits | null): CaptureReviewBand | null {
  const review = vendorAiReview(rows, { ...facts, expected: false }, bandLimits);
  return review?.status === 'DONE' ? review.band ?? null : null;
}

export interface AdminJudgementResult {
  judgementId: string;
  trigger: JudgeTrigger;
  score: number | null;
  layout: number | null;
  detail: number | null;
  materials: number | null;
  /** The band the vendor is shown now (08b-2, `vendorBandOf`); null whenever the vendor's `aiReview` carries none. */
  band: CaptureReviewBand | null;
  flaws: JudgementFlaw[];
  advice: JudgementAdvice[];
  noteTr: string;
  model: string | null;
  promptVersion: string;
  finishedAt: string | null;
}

export interface AdminAiReview {
  judgementId: string;
  status: JudgementRow['status'];
  trigger: JudgeTrigger;
  skipReason: JudgeSkipReason | null;
  failureCode: string | null;
  attempts: number;
  /** Why a PENDING row is not being judged now: BUDGET (a ceiling is 0 or was reached), OFF (switched off or not set up). */
  waiting: 'BUDGET' | 'OFF' | null;
  nextAttemptAt: string | null;
  requestedAt: string;
  finishedAt: string | null;
  /** The newest DONE judgement (it may be older than the row above, e.g. while a re-judge waits). */
  result: AdminJudgementResult | null;
}

/** The admin's `aiReview` of one asset, from that asset's rows (any order), given the runner's gate and the band the vendor sees now. */
export function adminAiReview(rows: readonly JudgementRow[], gate: JudgeGate, vendorBand: CaptureReviewBand | null = null): AdminAiReview | null {
  const sorted = newestFirst(rows);
  const latest = sorted[0];
  if (!latest) return null;
  const done = sorted.find((row) => row.status === 'DONE');
  const waiting = latest.status !== 'PENDING' ? null
    : gate === 'BUDGET_ZERO' || latest.failureCode === 'AI_BUDGET_EXCEEDED' || latest.failureCode === JUDGE_VENDOR_BUDGET_CODE ? 'BUDGET'
      : gate !== 'ON' ? 'OFF' : null;
  return {
    judgementId: latest.id,
    status: latest.status,
    trigger: latest.trigger,
    skipReason: latest.skipReason,
    failureCode: latest.failureCode,
    attempts: latest.attempts,
    waiting,
    nextAttemptAt: latest.nextAttemptAt?.toISOString() ?? null,
    requestedAt: latest.createdAt.toISOString(),
    finishedAt: latest.finishedAt?.toISOString() ?? null,
    result: done ? {
      judgementId: done.id, trigger: done.trigger, score: done.score, layout: done.layout, detail: done.detail, materials: done.materials,
      band: vendorBand,
      flaws: flawsOf(done.flaws), advice: adviceOf(done.advice), noteTr: done.noteTr ?? '', model: done.model, promptVersion: done.promptVersion,
      finishedAt: done.finishedAt?.toISOString() ?? null,
    } : null,
  };
}
