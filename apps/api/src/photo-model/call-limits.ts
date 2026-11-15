/**
 * OC-10a part 5: what one paid call of the photo model job may take, from the measurement in the spec's part 0 (the spike's
 * ledger, successful calls only). Pure constants and one id; nothing here calls a model. The runner (part 7) sends every call
 * as `capture-build` under the `build` lease scope with these numbers; part 4 re-measures through the real client and
 * replaces them by the same rule.
 *
 * The rule, on the maximum seen (the two expensive tasks have 5 and 1 samples, too few for a percentile):
 * - deadline = 1.5 x the longest call: draft, repair and fix 88 s -> 135 s; frame and revise 242 s -> 365 s;
 * - output cap = 1.25 x the most output tokens (thinking included), rounded up: draft, repair and fix 8 385 -> 12 000; frame
 *   and revise 23 249 -> 32 000, which is `AI_TOKEN_CAPS['capture-build']`.
 * The frame fix has one sample (21 s, 2 169 tokens) but answers with the whole frame again, and a frame answer reached 19 455
 * tokens, so it gets the frame's limits (owner decision, 2026-11-14).
 *
 * Part 4 re-measured the draft through the real client with the generalised prompt (the draft now also carries its
 * questions): draft, repair and fix are 173 s and 14 000 tokens since part 7, by the same rule on part 4's maxima. Frame,
 * frame fix and revise stay at 365 s and 32 000. The `build` lease (400 s) still ends 35 s after the longest deadline.
 */
import { AI_LEASE_SCOPES, type AiCaptureFeature, type AiLeaseScope } from '../ai/ai.types';

/** The feature and the lease scope of every call of the job. */
export const PHOTO_MODEL_FEATURE = 'capture-build' satisfies AiCaptureFeature;
export const PHOTO_MODEL_LEASE_SCOPE = 'build' satisfies AiLeaseScope;

const SHORT = { maxTokens: 14_000, timeoutMs: 173_000 } as const;
const LONG = { maxTokens: 32_000, timeoutMs: 365_000 } as const;

/**
 * The paid tasks of one round (spec D1). `fix` is the one combined call that gets every failing check or the build's error;
 * `frameFix` the one call that gets the frame's loose ends and returns the whole frame.
 */
export const PHOTO_MODEL_CALL_LIMITS = {
  draft: SHORT,
  repair: SHORT,
  fix: SHORT,
  frameFix: LONG,
  frame: LONG,
  revise: LONG,
} as const satisfies Record<string, { maxTokens: number; timeoutMs: number }>;
export type PhotoModelTask = keyof typeof PHOTO_MODEL_CALL_LIMITS;

/**
 * OC-10a part 9: the limits of a task in a round of a given kind. A revise round's repair re-sends the revise task with
 * what was wrong (it answers with the whole revise object again), so it gets the revise task's limits, not the draft's:
 * at the draft's 14 000 tokens it would be cut off (the measured revise answer reached 23 249). Every other task keeps
 * its own. The same `maxTokens` goes to the budget look-ahead.
 */
export function photoModelCallLimits(kind: 'FIRST' | 'FRAME' | 'REVISE', task: PhotoModelTask): { maxTokens: number; timeoutMs: number } {
  // Review of part 9 (minor 4): the `fix` of a revise round re-sends the revise task too.
  return kind === 'REVISE' && (task === 'repair' || task === 'fix') ? PHOTO_MODEL_CALL_LIMITS.revise : PHOTO_MODEL_CALL_LIMITS[task];
}

/** The `build` scope's lease TTL in ms: 400 s, the longest deadline plus 35 s. */
export const PHOTO_MODEL_LEASE_TTL_MS = AI_LEASE_SCOPES[PHOTO_MODEL_LEASE_SCOPE].ttlSeconds * 1000;

const RUN_ID = /^[a-zA-Z0-9_-]{1,125}$/;

/**
 * The one ledger operation of a run: every call of the run carries it, so `AiUsageService.operationUsage` sums what the run
 * spent, calls that failed, timed out or were aborted (booked at their worst case) included. A product's spend is the sum over
 * its runs (spec D11). Throws for an id the client's `operationId` pattern (`^[a-zA-Z0-9_-]{1,128}$`) would refuse.
 */
export function photoModelOperationId(runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error('photoModelOperationId: the run id must be 1 to 125 characters of [a-zA-Z0-9_-]');
  return `pm-${runId}`;
}
