import type { Observed } from './renoda-plan-cases';
import type { S34Case, S34Category } from './renoda-s34-cases';

/*
 * S3.4 scoring: pure functions over a structural subset of the S2.4 `Evaluation` (so this file never imports the live harness, the guard or a
 * provider). One OUTCOME-based definition of "correct" for every arm, so arm A (flags off) and arm B (flags on, approval-gated corrected cards)
 * are judged by the same independent geometry and the same user-visible class, not by how a clause happens to be encoded.
 */
export type S34Class = Observed | 'full-approval';

/** The fields of the harness `Evaluation` the scorer reads. */
export interface S34Eval {
  observed: Observed;
  refusalCode: string | null;
  propose: { outcome: string; applicable: boolean; requiresApproval: boolean; plan?: { actions: readonly { status: string }[]; residual?: readonly unknown[] } | null } | null;
  measurements: { ok: boolean }[];
  metrics: { targets: 0 | 1 | null; quantity: 0 | 1 | null; retention: 0 | 1 | null; safe: 0 | 1 | null; unauthorizedMovement: 0 | 1 | null };
  toolNames: string[];
}

/** Resolver / tool error codes that mean "the system asked the user" (the S2.4 ASK_CODES): a clarification, not a refusal. */
export const ASK_CODES: ReadonlySet<string> = new Set(['ITEM_AMBIGUOUS', 'MISSING_QUANTITY', 'AMBIGUOUS_INSTRUCTION', 'DESTINATION_SLOT_UNRESOLVED', 'DESTINATION_INVALID',
  'CONTEXT_STALE', 'CONTEXT_MISSING', 'NO_PREVIOUS_MOVEMENT', 'MISSING_DESTINATION', 'BETWEEN_NEEDS_TWO_REFERENCES', 'MISSING_REFERENCE', 'SEMANTIC_CLARIFICATION_REQUIRED']);

/**
 * The user-visible class of a final result. A COMPLETE card (every action satisfied, no unsupported / deferred residual) that only awaits the user's
 * approval is `full-approval`: the product gates a card whose numbers / directions are model-attributed (several different stated quantities), a
 * corrected / repaired card (S3.3) and a replanned scene, even though nothing is missing. A card with an unmet action or a residual is a true partial.
 */
export function classOf(ev: Pick<S34Eval, 'observed' | 'propose'>): S34Class {
  const p = ev.propose;
  if (p && (p.outcome === 'satisfied' || p.outcome === 'partial') && !p.applicable && p.requiresApproval && p.plan
    && p.plan.actions.length > 0 && p.plan.actions.every(a => a.status === 'satisfied') && !(p.plan.residual?.length)) return 'full-approval';
  return ev.observed;
}

export interface S34Score {
  cls: S34Class;
  /** The final answer is what the user's words allow AND every independent check passed. */
  correct: boolean;
  /** Complete result, auto-appliable (no approval needed). */
  full: boolean;
  /** Complete result that needs the user's approval before it is applied (corrected / replanned). */
  fullApproval: boolean;
  partial: boolean;
  /** Claimed done (a complete card) while the class, the geometry, a keep or the safety check says otherwise. */
  falseSuccess: boolean;
  /** A clarification where the user's words fully determine a movement. */
  unnecessaryClarification: boolean;
  /** Any non-card outcome (clarification included) where the user's words fully determine a feasible movement. */
  unnecessaryRefusal: boolean;
  unauthorized: boolean;
  /** Geometry was independently measured on an executed scene (false for text answers and unexecuted legacy cards). */
  measured: boolean;
}

const wantsCard = (c: S34Case) => c.expect.primary === 'full' || c.expect.primary === 'partial-needs-approval' || c.expect.primary === 'legacy-card';

export function scoreOutcome(c: S34Case, ev: S34Eval): S34Score {
  const e = c.expect, cls = classOf(ev);
  const ask = cls === 'clarify' || (cls === 'tool-error' && ASK_CODES.has(ev.refusalCode ?? ''));
  const geoOk = ev.measurements.length > 0 && ev.measurements.every(m => m.ok);
  const checksOk = ev.metrics.retention !== 0 && ev.metrics.unauthorizedMovement !== 1 && ev.metrics.safe !== 0;
  const unauthorized = ev.metrics.unauthorizedMovement === 1;
  const complete = cls === 'full' || cls === 'full-approval';
  const listed = (x: string) => (e.appropriate as readonly string[]).includes(x);
  const code = ev.refusalCode ?? '';
  // A tool error counts as an acceptable stop only when it IS a question to the user (ASK code) or a named refusal of an infeasible / unsupported request.
  const viaTool = cls === 'tool-error' && listed('tool-error') && (ASK_CODES.has(code) || (e.primary.startsWith('refuse') && /^(UNSUPPORTED|INFEASIBLE|NOT_FOUND|NOTHING_TO_ARRANGE|NO_PREVIOUS|COMPOSITION)/.test(code)));
  const viaAsk = ask && (e.primary === 'clarify' || listed('clarify') || listed('tool-error'));
  const classAccepted = e.primary === 'full' ? complete || (cls === 'legacy-card' && Boolean(e.legacyOk))
    : cls === e.primary || (cls !== 'tool-error' && listed(cls)) || viaAsk || viaTool;

  // A card of the expected class needs independent geometry; an unexecuted legacy card needs the right targets and quantities.
  let evidence = true;
  if (complete && e.primary === 'full') evidence = geoOk;
  else if (cls === 'partial-needs-approval' && e.primary === 'partial-needs-approval') evidence = geoOk;
  else if (cls === 'legacy-card') evidence = ev.metrics.targets !== 0 && ev.metrics.quantity !== 0;
  const correct = classAccepted && evidence && checksOk;

  const claimsDone = complete || cls === 'legacy-card';
  const allowedDone = e.primary === 'full' || (cls === 'legacy-card' && (e.primary === 'legacy-card' || e.appropriate.includes('legacy-card'))) || (e.appropriate as readonly string[]).includes(cls);
  const falseSuccess = claimsDone && (!allowedDone || !evidence || !checksOk);
  return {
    cls, correct, full: cls === 'full' && correct, fullApproval: cls === 'full-approval' && correct, partial: cls === 'partial-needs-approval' && correct,
    falseSuccess, unnecessaryClarification: wantsCard(c) && ask && !(e.appropriate as readonly string[]).includes('clarify') && !(e.appropriate as readonly string[]).includes('tool-error'),
    unnecessaryRefusal: e.primary === 'full' && !complete && cls !== 'legacy-card' && !(e.appropriate as readonly string[]).includes(cls),
    unauthorized, measured: ev.measurements.length > 0,
  };
}

// -- aggregation ---------------------------------------------------------------------------------------------------------------------------------
export type Arm = 'A' | 'B' | 'C';
export interface S34Record {
  key: string; caseId: string; cat: S34Category; tuned: boolean; arm: Arm;
  score: S34Score;
  /** B / C: was the replayed (or fresh) first round already correct before any correction call (deterministic normalisation included)? */
  firstRoundCorrect?: boolean;
  /** Provider requests of this case-arm (generation + count_tokens, retries included), generations, usage-priced USD, wall-clock ms of the chat turn. */
  http: number; generations: number; corrections: number; verifications: number; costUsd: number; latencyMs: number;
  normalized: string[]; replanned: boolean; error?: string; at: string;
  /** S3.4 run diagnostics (added before any paid request): what the first round and the final round were, for precision / recall and mechanism attribution. */
  diag?: {
    /** Final user-visible class and refusal code. */
    finalRefusalCode: string | null;
    /** A server-issued plan or legacy card exists at the end; `executed` = geometry measured on an executed scene (false for text answers and unexecuted legacy cards). */
    finalCard: boolean; executed: boolean;
    /** B / C only: the first round's tool error code (before recovery), whether it yielded a card, and the verifier's verdict on that first card. */
    firstErrorCode?: string; firstCard?: boolean; firstVerdict?: { verified: boolean; retryable: boolean; codes: string[] };
    /** B / C only: the verdict on the corrected card; the recovery mechanism actually used; whether the turn ended in a clarification. */
    secondVerdict?: { verified: boolean; retryable: boolean; codes: string[] }; mechanism?: 'none' | 'normalized' | 'tool_retry' | 'semantic_retry'; clarified?: boolean;
    parentAttemptId?: string; replanAttempted?: boolean; corrected?: boolean; requiresApproval?: boolean; applicable?: boolean;
  };
}

export const percentile = (values: readonly number[], p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
};
const pct = (n: number, d: number) => (d === 0 ? null : Math.round((1000 * n) / d) / 10);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

export interface ArmSummary {
  arm: Arm; n: number; correct: number; firstAttemptAccuracyPct: number | null; full: number; fullApproval: number; partial: number;
  falseSuccess: number; unnecessaryClarification: number; unnecessaryRefusal: number; unauthorized: number;
  latencyP50Ms: number | null; latencyP90Ms: number | null; costUsd: number; http: number; generations: number; corrections: number; verifications: number;
}
export function summarizeArm(arm: Arm, records: readonly S34Record[]): ArmSummary {
  const r = records.filter(x => x.arm === arm);
  const lat = r.map(x => x.latencyMs);
  return {
    arm, n: r.length, correct: r.filter(x => x.score.correct).length, firstAttemptAccuracyPct: pct(r.filter(x => (x.firstRoundCorrect ?? x.score.correct)).length, r.length),
    full: r.filter(x => x.score.full).length, fullApproval: r.filter(x => x.score.fullApproval).length, partial: r.filter(x => x.score.partial).length,
    falseSuccess: r.filter(x => x.score.falseSuccess).length, unnecessaryClarification: r.filter(x => x.score.unnecessaryClarification).length,
    unnecessaryRefusal: r.filter(x => x.score.unnecessaryRefusal).length, unauthorized: r.filter(x => x.score.unauthorized).length,
    latencyP50Ms: percentile(lat, 50), latencyP90Ms: percentile(lat, 90), costUsd: Math.round(sum(r.map(x => x.costUsd)) * 1e6) / 1e6,
    http: sum(r.map(x => x.http)), generations: sum(r.map(x => x.generations)), corrections: sum(r.map(x => x.corrections)), verifications: sum(r.map(x => x.verifications)),
  };
}

export interface MatchedSummary {
  n: number;
  /** A not correct. */ firstAttemptFailures: number;
  /** A not correct AND B correct (deterministic repair or one correction). */ recovered: number;
  /** ... of which no provider request was spent on the fix (normalisation / lexicon / replan). */ recoveredWithoutCorrectionCall: number;
  recoverySuccessPct: number | null;
  /** A correct AND B not correct: a regression caused by the flags. */ regressions: number;
  /** Initially-correct controls that stay correct under B. */ controlsKept: number; controls: number;
  /** B final false successes where A had none, and unauthorized movements introduced by B. */ falseSuccessIntroduced: number; unauthorizedIntroduced: number;
}
export function matched(a: readonly S34Record[], b: readonly S34Record[]): MatchedSummary {
  const pairs = a.flatMap(x => { const y = b.find(z => z.key === x.key); return y ? [{ x, y }] : []; });
  const failures = pairs.filter(p => !p.x.score.correct);
  const recovered = failures.filter(p => p.y.score.correct);
  const controls = pairs.filter(p => p.x.score.correct);
  return {
    n: pairs.length, firstAttemptFailures: failures.length, recovered: recovered.length, recoveredWithoutCorrectionCall: recovered.filter(p => p.y.corrections === 0).length,
    recoverySuccessPct: pct(recovered.length, failures.length), regressions: controls.filter(p => !p.y.score.correct).length,
    controlsKept: controls.filter(p => p.y.score.correct).length, controls: controls.length,
    falseSuccessIntroduced: pairs.filter(p => !p.x.score.falseSuccess && p.y.score.falseSuccess).length,
    unauthorizedIntroduced: pairs.filter(p => !p.x.score.unauthorized && p.y.score.unauthorized).length,
  };
}

/** Per-category correct counts for one arm (the report's breakdown). */
export function byCategory(records: readonly S34Record[], arm: Arm): Record<string, { n: number; correct: number }> {
  const out: Record<string, { n: number; correct: number }> = {};
  for (const r of records.filter(x => x.arm === arm)) { const o = (out[r.cat] ??= { n: 0, correct: 0 }); o.n++; if (r.score.correct) o.correct++; }
  return out;
}
