import {
  JUDGE_ADVICE_CODES, JUDGE_ADVICE_PARTS, JUDGE_FLAW_CODES, JUDGE_SEVERITIES, JUDGE_VIEWS,
  type JudgeAdviceCode, type JudgeAdvicePart, type JudgeFlawCode, type JudgeSeverity, type JudgeView,
} from './codes';
import type { JudgementRow } from './judge-store';
import type { JudgeGate, JudgeSkipReason } from './judge-rules';

/**
 * OC-08 08b-1 exposure: the one mapper from judgement rows to what a response carries, with two projections.
 *
 * Vendor (owner decision 2: advice only, never a number): `aiReview` is null when no judgement is expected, `{ status:
 * 'PENDING' }` while one waits (so clients keep polling past ADMIN_REVIEW), and `{ status: 'DONE', advice }` from the newest
 * DONE row. Nothing once the asset is approved. Every value is rebuilt from the code lists, so nothing else a row holds (a
 * score, a flaw, the note, a skip or failure reason) can reach a vendor.
 *
 * Admin: the newest row's state (status, trigger, skip and failure reasons, attempts, "waiting: budget") and the newest DONE
 * row's answer (scores, flaws, advice, note, model).
 */

export type JudgementAdvice = { code: JudgeAdviceCode; params: { part?: JudgeAdvicePart } };
export type JudgementFlaw = { code: JudgeFlawCode; view: JudgeView; severity: JudgeSeverity };

export type VendorAiReview = null | { status: 'PENDING' } | { status: 'DONE'; advice: JudgementAdvice[] };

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

/** The vendor's `aiReview` of one asset, from that asset's rows (any order). */
export function vendorAiReview(rows: readonly JudgementRow[], asset: { status: string }): VendorAiReview {
  if (asset.status === 'VALIDATED') return null;
  const sorted = newestFirst(rows);
  if (sorted.some((row) => row.status === 'PENDING')) return { status: 'PENDING' };
  const done = sorted.find((row) => row.status === 'DONE');
  return done ? { status: 'DONE', advice: adviceOf(done.advice) } : null;
}

export interface AdminJudgementResult {
  judgementId: string;
  trigger: 'AUTO' | 'ADMIN';
  score: number | null;
  layout: number | null;
  detail: number | null;
  materials: number | null;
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
  trigger: 'AUTO' | 'ADMIN';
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

/** The admin's `aiReview` of one asset, from that asset's rows (any order), given the runner's gate. */
export function adminAiReview(rows: readonly JudgementRow[], gate: JudgeGate): AdminAiReview | null {
  const sorted = newestFirst(rows);
  const latest = sorted[0];
  if (!latest) return null;
  const done = sorted.find((row) => row.status === 'DONE');
  const waiting = latest.status !== 'PENDING' ? null
    : gate === 'BUDGET_ZERO' || latest.failureCode === 'AI_BUDGET_EXCEEDED' ? 'BUDGET'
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
      flaws: flawsOf(done.flaws), advice: adviceOf(done.advice), noteTr: done.noteTr ?? '', model: done.model, promptVersion: done.promptVersion,
      finishedAt: done.finishedAt?.toISOString() ?? null,
    } : null,
  };
}
