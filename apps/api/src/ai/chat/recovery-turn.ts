import { untrustedData } from './tool-data';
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
  'KEEP_IS_MOVE_TARGET', 'PLAN_INVALID', 'CANONICAL_INVALID', 'OPENING_AND_ITEM_REFERENCE',
]);
/** A model-chosen number / clause / reference that disagrees with the user's own words (the veto and the recovery reasons). */
// Review fix: MISSING_DESTINATION / MISSING_REFERENCE mean the user did not say it: they are clarifications, never a model-filled retry.
const SEMANTIC = new Set(['CONTRADICTORY', 'MISSING_QUANTITY']);
const AMBIGUOUS = new Set(['OPENING_AMBIGUOUS', 'OPENING_NOT_FOUND', 'MISSING_DESTINATION', 'MISSING_REFERENCE', 'ITEM_AMBIGUOUS', 'ITEM_NOT_FOUND', 'TARGET_NOT_FOUND', 'SELECTOR_UNAVAILABLE', 'TOO_MANY_TARGETS', 'AMBIGUOUS_INSTRUCTION']);
const UNSUPPORTED = new Set(['MOVE_UNAVAILABLE', 'COMPOSITION_MEMBER_UNSUPPORTED', 'EXCHANGE_NOOP', 'UNSUPPORTED_OPERATION', 'PLAN_DISABLED', 'NOTHING_TO_ARRANGE', 'NO_PREVIOUS_MOVEMENT', 'EDITOR_MERGE_UNSUPPORTED', 'MOVE_UNAVAILABLE', 'DESTINATION_UNSUPPORTED']);
const PHYSICAL = new Set(['INFEASIBLE', 'UNSAFE_BASELINE', 'DESTINATION_INFEASIBLE']);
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
  /** FIX-02: the destination kinds the failed call asked for, and the kinds its error hint OFFERED instead (e.g. beside -> near): a single-card repair may swap a kind only for an offered one. */
  destKinds?: string[]; offeredKinds?: string[];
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
  const nextKinds = (next.canonicalDestination ?? []).map(c => c.kind);
  if (!next.planProposal && scope.destKinds?.length && nextKinds.some(kind => !scope.destKinds!.includes(kind) && !(scope.offeredKinds ?? []).includes(kind)))
    failures.push({ category: 'integration_conflict', code: 'CORRECTION_DESTINATION_CHANGED' });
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

/** The kinds a repaired single card uses INSTEAD of the ones the failed call asked for (offered by the error hint): the model must tell the user. */
export const substitutedKinds = (scope: RecoveryScope | undefined, next: Rearrange): string[] =>
  next.planProposal || !scope?.destKinds?.length ? [] : [...new Set((next.canonicalDestination ?? []).map(c => c.kind).filter(kind => !scope.destKinds!.includes(kind)))];

/** The tool result of an accepted substitution, with the instruction to say it. */
export function withSubstitution(content: string, from: string[], to: string[]): string {
  try {
    const data = JSON.parse(content.slice(content.indexOf('\n') + 1, content.lastIndexOf('\n'))) as Record<string, unknown>;
    return untrustedData({ ...data, substitution: { asked: from, placed: to, instruction: `Tell the user in ONE short sentence that you placed it with "${to.join(', ')}" instead of "${from.join(', ')}", because the requested placement was not possible.` } });
  } catch { return content; }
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

// -- the final clarification (FIX-01 P2b.2) ----------------------------------------------------------------------------------------------------

/** One short question per cause (Turkish, English), named by the typed code that ended the turn. The generic text is only for a code nobody mapped. */
const QUESTION: Readonly<Record<string, readonly [string, string]>> = (() => {
  const ask = (codes: string[], tr: string, en: string) => codes.map((code) => [code, [tr, en] as const] as const);
  return Object.fromEntries([
    ...ask(['ITEM_AMBIGUOUS', 'AMBIGUOUS_REFERENCE', 'AMBIGUOUS_INSTRUCTION', 'UNRESOLVED_ACTION', 'OUT_OF_SCOPE'],
      'Hangi eşyayı kastettiğinizi tam olarak anlayamadım. Hangisini taşımamı istiyorsunuz?', 'I could not tell exactly which item you mean. Which one should I move?'),
    ...ask(['OPENING_AMBIGUOUS', 'OPENING_NOT_FOUND'],
      'Hangi kapıyı ya da pencereyi kastettiğinizi anlayamadım. Hangisi (örneğin duvar numarası ya da boyutu)?', 'I could not tell which door or window you mean. Which one (for example its wall number or size)?'),
    ...ask(['TARGET_NOT_FOUND', 'ITEM_NOT_FOUND', 'PLAN_ITEM_UNKNOWN', 'SELECTOR_UNAVAILABLE', 'TOO_MANY_TARGETS'],
      'Taşımamı istediğiniz eşyayı odada bulamadım. Hangi eşyayı kastediyorsunuz?', 'I could not find the item you want moved in this room. Which item do you mean?'),
    ...ask(['MISSING_DESTINATION', 'SEMANTIC_CLAUSE_MISSING', 'SEMANTIC_MOVE_MISSING'],
      'Eşyanın nereye taşınmasını istediğinizi anlayamadım. Nereye koyayım?', 'I could not tell where the item should go. Where should I put it?'),
    ...ask(['MISSING_REFERENCE', 'DESTINATION_SLOT_UNRESOLVED', 'REFERENCE_NEEDS_TARGETS', 'REFERENCE_IS_TARGET', 'REFERENCES_NOT_DISTINCT', 'SEMANTIC_REFERENCE_MISMATCH'],
      'Hangi eşyaya (ya da kapıya / pencereye) göre taşıyacağımı anlayamadım. Hangisi?', 'I could not tell which item (or door / window) it should be placed relative to. Which one?'),
    ...ask(['MISSING_QUANTITY', 'SEMANTIC_AMOUNT_MISMATCH', 'SEMANTIC_DISTANCE_MISMATCH'],
      'Ne kadar taşımamı istediğinizi netleştirir misiniz (örneğin 50 cm)?', 'How far should it move (for example 50 cm)?'),
    ...ask(['SEMANTIC_DIRECTION_MISMATCH', 'SEMANTIC_FRAME_MISMATCH'],
      'Hangi yöne taşımamı istediğinizi netleştirir misiniz (sol, sağ, ileri, geri)?', 'Which direction should it move (left, right, forward, back)?'),
    ...ask(['CANONICAL_INVALID'],
      'Bu hareketi bu şekilde birleştiremiyorum (örneğin döndürme ile bir şeye baktırma ya da duvara yaslama aynı anda). Hangisini yapayım?', 'I cannot combine those moves in one step (for example turning together with facing something or against a wall). Which one should I do?'),
    ...ask(['ACTION_TARGET_NOT_SINGLE', 'ACTION_TARGET_DUPLICATE', 'EXTRA_CONSTRAINTS_NEEDS_TARGETS', 'DESTINATION_NEEDS_TARGETS', 'ACTION_LINK_INVALID'],
      'Her taşıma için hangi eşyanın nereye gideceğini ayrı ayrı söyler misiniz?', 'For each move, could you tell me which item goes where?'),
    ...ask(['UNSUPPORTED_OPERATION', 'UNVERIFIED_REQUIREMENTS', 'SEMANTIC_UNASSESSED_EXTRA_CONSTRAINTS', 'SEMANTIC_RESIDUAL_MISSING', 'SEMANTIC_RESIDUAL_UNMATCHED', 'SEMANTIC_RESIDUAL_STATUS_MISMATCH', 'SEMANTIC_RESIDUAL_STATUS_CONFLICT', 'DESTINATION_UNSUPPORTED'],
      'İstediğiniz koşullardan biri (örneğin yön, köşe ya da stil) güvenle doğrulanamıyor. Yalnızca konumu mu değiştireyim, yoksa o koşulu başka bir şekilde mi söylersiniz?',
      'One of the conditions you asked for (for example a direction, corner or style) cannot be checked reliably. Should I only change the position, or can you phrase that condition differently?'),
    ...ask(['PROHIBITED_BY_USER', 'CONTRADICTORY', 'DESTINATION_CONTRADICTORY', 'KEEP_IS_MOVE_TARGET', 'SEMANTIC_PROHIBITION_BREACH', 'SEMANTIC_PROHIBITION_MISSING', 'SEMANTIC_KEEP_MISSING'],
      'Hangi eşyanın yerinde kalacağı ve hangisinin taşınacağı çelişiyor. Hangisini taşıyayım, hangisine dokunmayayım?', 'It is unclear which item stays and which one moves. Which should I move and which should I leave alone?'),
    ...ask(['DESTINATION_INFEASIBLE', 'INFEASIBLE'],
      'İstediğiniz yer odaya sığmıyor. Daha kısa bir mesafe ya da başka bir yer söyler misiniz?', 'That spot does not fit the room. Could you give a shorter distance or another place?'),
  ]);
})();

/** The question for the NEWEST typed code that has one (the last failure is why the turn ended); undefined when none is mapped (the caller keeps the generic text). */
export function clarificationOf(codes: readonly (string | undefined)[]): { tr: string; en: string } | undefined {
  for (const code of [...codes].reverse()) {
    const pair = code ? QUESTION[code] : undefined;
    if (pair) return { tr: pair[0], en: pair[1] };
  }
  return undefined;
}

const FIXED = new Set(Object.values(QUESTION).map(([tr, en]) => `${tr}\n\n${en}`));
/** True for a stored answer that is one of the questions above, in both languages. */
export const isFixedClarification = (text: string): boolean => FIXED.has(text);
