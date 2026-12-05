import { FAILURE_CATEGORY_OF_CODE, type PlanFailure } from '../propose/plan-failures';
import type { PlanCardAttempt } from '../propose/plan-card-integrity';
import type { Placement } from './chat.events';

/**
 * S3.3: the recovery state machine of ONE user turn. A pure mapping from what the system already reports (a propose_rearrange error code, a
 * plan failure category, a refusal code) to a recovery category and the single mechanism that category gets. It detects nothing new and calls
 * no model. The one planner retry of a turn is shared by every correctable category (a tool-schema repair uses the SAME attempt a semantic
 * correction would use); geometric replanning happens inside the plan executor and is never a chat retry.
 */
export const RECOVERY_CATEGORIES = ['tool_contract', 'semantic', 'ambiguous', 'search_exhaustion', 'physical_infeasibility', 'unsupported', 'security_revision'] as const;
export type RecoveryCategory = (typeof RECOVERY_CATEGORIES)[number];
/** planner_retry: ONE repair attempt (shared budget); clarify: ask the user, no retry; report: tell the user, no retry; stop: no card, no retry. */
export type RecoveryMechanism = 'planner_retry' | 'clarify' | 'report' | 'stop';

const TOOL_CONTRACT = new Set([
  'INVALID_TOOL_INPUT', 'EXCHANGE_INVALID', 'UNSUPPORTED_NEEDS_ACTIONS', 'SINGLE_ACTION_USE_MOVE_TARGETS', 'ACTIONS_EXCLUSIVE', 'DESTINATION_NEEDS_TARGETS',
  'EXTRA_CONSTRAINTS_NEEDS_TARGETS', 'FOLLOW_UP_WITH_DESTINATION', 'ADD_NEEDS_TARGETS', 'ACTION_TARGET_NOT_SINGLE', 'ACTION_TARGET_DUPLICATE',
  'ACTION_LINK_INVALID', 'REFERENCES_NOT_DISTINCT', 'DESTINATION_SLOT_UNRESOLVED', 'DESTINATION_INVALID', 'DESTINATION_CONTRADICTORY', 'REFERENCE_IS_TARGET',
  'KEEP_IS_MOVE_TARGET', 'PLAN_INVALID',
]);
/** A model-chosen number / clause / reference that disagrees with the user's own words (the veto and the recovery reasons). */
// Review fix: MISSING_DESTINATION / MISSING_REFERENCE mean the user did not say it: they are clarifications, never a model-filled retry.
const SEMANTIC = new Set(['CONTRADICTORY', 'MISSING_QUANTITY']);
const AMBIGUOUS = new Set(['MISSING_DESTINATION', 'MISSING_REFERENCE', 'ITEM_AMBIGUOUS', 'ITEM_NOT_FOUND', 'TARGET_NOT_FOUND', 'SELECTOR_UNAVAILABLE', 'TOO_MANY_TARGETS', 'AMBIGUOUS_INSTRUCTION']);
const UNSUPPORTED = new Set(['COMPOSITION_MEMBER_UNSUPPORTED', 'EXCHANGE_NOOP', 'UNSUPPORTED_OPERATION', 'PLAN_DISABLED', 'NOTHING_TO_ARRANGE', 'NO_PREVIOUS_MOVEMENT', 'EDITOR_MERGE_UNSUPPORTED']);
const PHYSICAL = new Set(['INFEASIBLE', 'UNSAFE_BASELINE']);
const EXHAUSTED = new Set(['NOT_FOUND', 'BUDGET_EXHAUSTED', 'REPLAN_EXHAUSTED']);
const PLAN_CATEGORY: Readonly<Record<string, RecoveryCategory>> = {
  missing_requirement: 'semantic', wrong_target: 'semantic', wrong_reference: 'semantic', quantity_mismatch: 'semantic', direction_mismatch: 'semantic',
  contradiction: 'semantic', unsupported: 'unsupported', physical_infeasibility: 'physical_infeasibility', search_exhaustion: 'search_exhaustion',
  integration_conflict: 'security_revision', revision_conflict: 'security_revision',
};

/** The recovery category of a tool error code / refusal code. An unknown code stops (fail closed): it is never retried. */
export function recoveryCategoryOf(code: string): RecoveryCategory {
  if (code.startsWith('USER_REQUEST_') || code.startsWith('CORRECTION_') || code.startsWith('ACCEPT_') || code.startsWith('SEMANTIC_') || code.startsWith('STALE')
    || code === 'PROHIBITED_BY_USER') return 'security_revision';
  if (code.startsWith('CONTEXT_') || code.startsWith('AMBIGUOUS_') || AMBIGUOUS.has(code)) return 'ambiguous';
  if (TOOL_CONTRACT.has(code)) return 'tool_contract';
  if (SEMANTIC.has(code)) return 'semantic';
  if (UNSUPPORTED.has(code)) return 'unsupported';
  if (PHYSICAL.has(code) || code.startsWith('POST_')) return 'physical_infeasibility';
  if (EXHAUSTED.has(code)) return 'search_exhaustion';
  const planned = FAILURE_CATEGORY_OF_CODE[code];
  return planned ? PLAN_CATEGORY[planned]! : 'security_revision';
}
/** The category of a semantic-verifier / plan failure (its `category`, refined by its code where the code is more specific). */
export function recoveryCategoryOfFailure(failure: Pick<PlanFailure, 'category' | 'code'>): RecoveryCategory {
  const byCode = recoveryCategoryOf(failure.code);
  return byCode === 'security_revision' && !FAILURE_CATEGORY_OF_CODE[failure.code] ? PLAN_CATEGORY[failure.category] ?? 'security_revision' : byCode;
}
export const mechanismOf = (category: RecoveryCategory): RecoveryMechanism =>
  category === 'tool_contract' || category === 'semantic' ? 'planner_retry' : category === 'ambiguous' ? 'clarify'
    : category === 'security_revision' ? 'stop' : 'report';

// -- the authorised scope of a failed first attempt ------------------------------------------------------------------------------------------

const normalize = (value: string) => value.trim().normalize('NFC');
/** The same key `correctionIntegrity` uses for a residual of a card, so a repair is compared like for like. */
export const residualKey = (kind: 'deferred' | 'unsupported' | 'legacy', text: string) => `${kind}:${normalize(text)}`;

/**
 * What the user's first (rejected) attempt named, resolved by the SERVER from its raw input (never from the model's repair): the items it moved
 * (ceiling of a repair), the items it kept, the modes it stated and the residual strings. A repair may not widen the first, nor lose the rest.
 */
export interface RecoveryScope {
  designId: string; designVersion: number; moveIds: string[]; keepIds: string[]; modes: Record<string, string>; residuals: string[];
}
/** Side channel of ONE propose_rearrange call (filled only with AI_TOOL_RECOVERY=on): the typed error code, the scope and the normalisations applied. */
export interface RecoverySink { errorCode?: string; scope?: RecoveryScope; normalized?: string[] }

type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
const movableOf = (card: Rearrange) => card.planProposal ? card.planProposal.actions.filter(a => a.mode !== 'maintain').map(a => a.targetId) : card.moveItemIds ?? [];
const keepOf = (card: Rearrange) => card.planProposal?.keepItemIds ?? card.keepItemIds ?? [];
const residualsOf = (card: Rearrange) => [
  ...(card.planProposal?.unsupported ?? []).map(text => residualKey('unsupported', text)),
  ...(card.planProposal?.deferred ?? []).map(text => residualKey('deferred', text)),
  ...(card.extraConstraints ?? []).map(text => residualKey('legacy', text)),
];

/** Repair integrity for a first attempt that never produced a card: the repair is checked against the scope the server derived from the raw input. */
export function scopeIntegrity(scope: RecoveryScope, next: Rearrange): PlanFailure[] {
  const failures: PlanFailure[] = [];
  if (scope.designId !== next.designId || scope.designVersion !== next.designVersion)
    failures.push({ category: 'revision_conflict', code: 'CORRECTION_REVISION_CHANGED' });
  const permitted = new Set(scope.moveIds), moved = new Set(movableOf(next)), keep = new Set(keepOf(next));
  const modeChanged = Object.entries(scope.modes).some(([targetId, mode]) => {
    const action = next.planProposal?.actions.find(a => a.targetId === targetId);
    return next.planProposal ? Boolean(action) && action!.mode !== mode : mode !== 'move';
  });
  if ([...moved].some(id => !permitted.has(id)) || scope.keepIds.some(id => !keep.has(id)) || modeChanged
      || next.products.length > 0 || (!next.planProposal && !next.moveItemIds?.length))
    failures.push({ category: 'integration_conflict', code: 'CORRECTION_AUTHORIZATION_CHANGED' });
  if (scope.moveIds.some(id => !moved.has(id) && !next.planProposal?.actions.some(a => a.targetId === id)))
    failures.push({ category: 'missing_requirement', code: 'CORRECTION_TARGET_DROPPED' });
  const remaining = residualsOf(next);
  for (const residual of scope.residuals) {
    const index = remaining.indexOf(residual);
    if (index < 0) failures.push({ category: 'missing_requirement', code: 'CORRECTION_RESIDUAL_DROPPED' });
    else remaining.splice(index, 1);
  }
  return failures;
}

/**
 * The lineage record of a repaired card whose first attempt produced a tool error and NO card: a parent attempt (the failing round's message id)
 * that carries the first attempt's residual lists, so the stored card names its parent and the existing residual-retention check still applies.
 * It is never shown or applied; only `attemptId` and the residuals are read.
 */
export function recoveryParentOf(scope: RecoveryScope, attemptId: string, next: PlanCardAttempt): PlanCardAttempt {
  const strings = (kind: 'deferred' | 'unsupported') => scope.residuals.filter(r => r.startsWith(`${kind}:`)).map(r => r.slice(kind.length + 1));
  const { deferred: _d, unsupported: _u, ...kept } = next.proposal;
  const deferred = strings('deferred'), unsupported = strings('unsupported');
  return { attemptId, proposal: { ...kept, ...(deferred.length ? { deferred } : {}), ...(unsupported.length ? { unsupported } : {}) } };
}
