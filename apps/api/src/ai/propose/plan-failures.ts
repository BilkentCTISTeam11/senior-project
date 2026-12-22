import { z } from 'zod';

/*
 * S3.1: the failure taxonomy of a plan. A PURE, table-driven mapping from codes the system already produces (validation issue codes,
 * recovery reasons, build / HTTP refusal codes, post-check codes, the executor's `unmetReason`, requirement statuses) to a small closed
 * category list the report carries as `failures[]`. It detects NOTHING new: a code that is not in a table is simply not reported here
 * (the report still carries the raw `refusal`).
 */

export const FAILURE_CATEGORIES = [
  'missing_requirement', 'wrong_target', 'wrong_reference', 'quantity_mismatch', 'direction_mismatch', 'unsupported', 'contradiction',
  'physical_infeasibility', 'search_exhaustion', 'integration_conflict', 'revision_conflict',
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export const PlanFailureSchema = z.object({
  category: z.enum(FAILURE_CATEGORIES), code: z.string().max(60), actionId: z.string().max(128).optional(),
  requirementId: z.string().max(128).optional(), detail: z.string().max(80).optional(),
}).strict();
export type PlanFailure = z.infer<typeof PlanFailureSchema>;

/**
 * Every code the plan path can name -> its category. Sources: action-plan IssueCode, RecoveryReason, PlanBuildCode, the plan executor's
 * refusal codes, the service's post-check codes, the S3.1 codes and the HTTP-level refusals of the integrity layer.
 */
export const FAILURE_CATEGORY_OF_CODE: Readonly<Record<string, FailureCategory>> = {
  // action-plan.ts validation issues
  INVALID_PLAN: 'integration_conflict', STALE_REVISION: 'revision_conflict', DUPLICATE_ID: 'integration_conflict',
  MISSING_REFERENCE: 'wrong_reference', AMBIGUOUS_REFERENCE: 'wrong_target', UNKNOWN_DEPENDENCY: 'integration_conflict', DEPENDENCY_CYCLE: 'contradiction',
  CONTRADICTORY_ACTIONS: 'contradiction', PROTECTED_OBJECT: 'contradiction', OUT_OF_SCOPE: 'wrong_target', UNORDERED_REFERENCE: 'wrong_reference',
  UNSUPPORTED_OPERATION: 'unsupported', UNRESOLVED_ACTION: 'wrong_target', INVALID_REQUIREMENT_BINDING: 'missing_requirement', DROPPED_REQUIREMENT: 'missing_requirement',
  // semantic-contract.ts recovery reasons
  MISSING_DESTINATION: 'missing_requirement', MISSING_QUANTITY: 'quantity_mismatch', CONTRADICTORY: 'contradiction',
  AMBIGUOUS_INSTRUCTION: 'wrong_target', PROHIBITED_BY_USER: 'contradiction', UNVERIFIED_REQUIREMENTS: 'missing_requirement', MOVE_UNAVAILABLE: 'unsupported',
  // plan-proposal.ts build refusals
  PLAN_INVALID: 'integration_conflict', PLAN_DESIGN_MISMATCH: 'integration_conflict', PLAN_STALE: 'revision_conflict', PLAN_ITEM_UNKNOWN: 'wrong_target', PLAN_VETO: 'contradiction',
  COMPOSITION_MEMBER_UNSUPPORTED: 'unsupported', EXCHANGE_NOOP: 'unsupported', EXCHANGE_INVALID: 'wrong_reference',
  // plan-executor.ts refusals and outcomes
  INVALID_BUDGET: 'integration_conflict', PLAN_SHADOW: 'integration_conflict', UNSAFE_BASELINE: 'physical_infeasibility', BINDING: 'integration_conflict', POLICY: 'integration_conflict',
  STALE: 'revision_conflict', INFEASIBLE: 'physical_infeasibility', NOT_FOUND: 'search_exhaustion', BUDGET_EXHAUSTED: 'search_exhaustion',
  // S3.3 bounded replanning: the replan phase ended without a better verified scene
  REPLAN_EXHAUSTED: 'search_exhaustion',
  // propose.service.ts post-checks
  POST_SAVE_GATE: 'physical_infeasibility', POST_PHYSICAL_SAFETY: 'physical_infeasibility', POST_PRODUCT_RULES: 'integration_conflict', POST_LEDGER: 'missing_requirement',
  // S3.1 integrity / HTTP level
  EDITOR_MERGE_UNSUPPORTED: 'integration_conflict', USER_REQUEST_MISMATCH: 'integration_conflict', USER_REQUEST_UNBOUND: 'integration_conflict',
  PLAN_FIELD_FORBIDDEN: 'integration_conflict', VERSION_CONFLICT: 'revision_conflict', SCENE_STALE: 'revision_conflict', PLAN_EXECUTOR_DISABLED: 'integration_conflict',
  ACCEPT_STALE: 'revision_conflict', ACCEPT_SCENE_MISMATCH: 'integration_conflict', ACCEPT_NOT_ELIGIBLE: 'integration_conflict', ACCEPT_NOT_APPROVED: 'integration_conflict', ACCEPT_NOT_APPLIED: 'integration_conflict',
  // attribution (S3.1)
  QUANTITY_MODEL_ATTRIBUTED: 'quantity_mismatch', DIRECTION_MODEL_ATTRIBUTED: 'direction_mismatch',
};

/** The plan outcomes that name a failure by themselves (a refusal code, when present, is reported instead). */
const CATEGORY_OF_OUTCOME: Readonly<Record<string, FailureCategory>> = {
  infeasible: 'physical_infeasibility', not_found: 'search_exhaustion', budget_exhausted: 'search_exhaustion', unsupported: 'unsupported',
  contradictory: 'contradiction', unresolved: 'wrong_target', stale: 'revision_conflict', unsafe: 'physical_infeasibility',
};
const CATEGORY_OF_UNMET: Readonly<Record<string, FailureCategory>> = { infeasible: 'physical_infeasibility', not_found: 'search_exhaustion', budget_exhausted: 'search_exhaustion' };
/** A requirement row that is not satisfied: by its status first, then by what kind of row it is. */
const CATEGORY_OF_ROW_STATUS: Readonly<Record<string, FailureCategory>> = { infeasible: 'physical_infeasibility', unsupported: 'unsupported', unverified: 'missing_requirement' };

export const PLAN_FAILURES_MAX = 16;

/** The category of a code (case-sensitive, as the codes are), or undefined when the code is not a plan failure. */
export const failureCategoryOf = (code: string): FailureCategory | undefined => FAILURE_CATEGORY_OF_CODE[code];

/**
 * One failure of an HTTP-level or free-standing refusal code (VERSION_CONFLICT / SCENE_STALE -> revision_conflict, COMPOSITION_MEMBER_UNSUPPORTED
 * -> unsupported ...). Unknown codes map to undefined: the caller keeps the raw code and reports no category.
 */
export function failureOfCode(code: string, extra: { actionId?: string; requirementId?: string; detail?: string } = {}): PlanFailure | undefined {
  const category = failureCategoryOf(code);
  if (!category) return undefined;
  return { category, code: code.slice(0, 60), ...(extra.actionId ? { actionId: extra.actionId } : {}), ...(extra.requirementId ? { requirementId: extra.requirementId } : {}),
    ...(extra.detail ? { detail: extra.detail.slice(0, 80) } : {}) };
}

export interface PlanFailureInput {
  outcome: string;
  refusal?: { code: string; detail?: string } | undefined;
  unmetReason?: string | undefined;
  /** A S1 recovery reason (a plan veto carries one). */
  recoveryReason?: string | undefined;
  /** Per-action verdicts: the unmet requirement rows (statuses and sources are the verifier's own). */
  actions?: readonly { actionId: string; status: string; requirements: readonly { id: string; source: string; status: string }[] }[] | undefined;
  residual?: readonly { text: string; status: 'unsupported' | 'deferred' }[] | undefined;
  attribution?: readonly { actionId: string; quantity: string; direction: string }[] | undefined;
  /** A number the user stated that no action carries (exchange-only plan): S3.1 review fix. */
  quantityNotCarried?: boolean | undefined;
}

/**
 * The `failures[]` of a plan report. Deduplicated by (category, code, actionId, requirementId) and capped. A satisfied plan with nothing
 * residual and nothing model-attributed has none.
 */
export function planFailuresOf(input: PlanFailureInput): PlanFailure[] {
  const out: PlanFailure[] = [];
  const seen = new Set<string>();
  const add = (failure: PlanFailure | undefined) => {
    if (!failure) return;
    const key = [failure.category, failure.code, failure.actionId ?? '', failure.requirementId ?? ''].join('|');
    if (seen.has(key) || out.length >= PLAN_FAILURES_MAX) return;
    seen.add(key);
    out.push(failure);
  };
  // Residual requirements first (review fix): they are never crowded out of the capped list by per-action rows.
  for (const entry of input.residual ?? []) {
    add(entry.status === 'unsupported' ? { category: 'unsupported', code: 'RESIDUAL_UNSUPPORTED', detail: entry.text.slice(0, 80) } : { category: 'missing_requirement', code: 'RESIDUAL_DEFERRED', detail: entry.text.slice(0, 80) });
  }
  if (input.quantityNotCarried) add({ category: 'missing_requirement', code: 'QUANTITY_NOT_CARRIED' });
  const leading = out.length;
  if (input.refusal) add(failureOfCode(input.refusal.code, input.refusal.detail ? { detail: input.refusal.detail } : {}));
  if (input.recoveryReason) add(failureOfCode(input.recoveryReason));
  if (input.unmetReason) {
    const category = CATEGORY_OF_UNMET[input.unmetReason];
    if (category) add({ category, code: input.unmetReason.toUpperCase() });
  }
  // An outcome that names a failure by itself, when no code already did.
  if (out.length === leading) {
    const category = CATEGORY_OF_OUTCOME[input.outcome];
    if (category) add({ category, code: input.outcome.toUpperCase() });
  }
  for (const action of input.actions ?? []) {
    if (action.status === 'satisfied') continue;
    let named = false;
    for (const row of action.requirements) {
      if (row.status === 'satisfied') continue;
      const guard = row.source === 'keep' || row.source === 'prohibition';
      const category = guard ? 'contradiction' : CATEGORY_OF_ROW_STATUS[row.status] ?? 'missing_requirement';
      add({ category, code: guard ? 'GUARD_BREACHED' : `REQUIREMENT_${row.status.toUpperCase()}`.slice(0, 60), actionId: action.actionId, requirementId: row.id });
      named = true;
    }
    if (!named) add({ category: 'missing_requirement', code: 'ACTION_UNMET', actionId: action.actionId });
  }
  for (const entry of input.attribution ?? []) {
    if (entry.quantity === 'model_attributed') add({ category: 'quantity_mismatch', code: 'QUANTITY_MODEL_ATTRIBUTED', actionId: entry.actionId });
    if (entry.direction === 'model_attributed') add({ category: 'direction_mismatch', code: 'DIRECTION_MODEL_ATTRIBUTED', actionId: entry.actionId });
  }
  return out;
}
