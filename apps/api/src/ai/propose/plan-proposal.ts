import { DestinationSchema, layoutUnreachableOpenings, type CompletenessSpec, type GraphEntity, type PreservationPolicy, type ProductDims, type SpatialDestination } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { validateActionPlan, sceneDigestOf, type ActionPlanContext, type ActionPlanValidation } from './action-plan';
import { arrangeIntentOf, type ArrangeIntent } from './arrange-intent';
import { authoritativeIntentOf, verifyAuthoritativeIntentComplete, type AuthoritativeIntent } from './authoritative-intent';
import { completenessOf, preservationPolicyOf } from './candidate-pool';
import { canonicalProhibitionVeto, primeIntentSafety } from './intent-safety';
import { executeActionPlan, refusalOf, refusedPlanOutcome, validatePlanBudget, type PlanBudget, type PlanExecution, type PlanOutcome } from './plan-executor';
import { planFailuresOf } from './plan-failures';
import { exchangeMovementView, isOriginalPoseClause, lowerOriginalPose, OriginalPoseClauseSchema, priorPoseOf } from './prior-pose';
import { attributeActions, type ActionAttribution } from './quantity-attribution';
import { graphEntitiesOf } from './relation-graph';
import { canonicalReferenceIds, MOVE_ITEM_IDS_MAX, targetedMoveIds } from './targeted-move';
import { canonicalResiduals, type Residual } from './residuals';
import { planQuantityCheck } from './semantic-contract';
import type { PlanReport } from './propose.types';

/*
 * S2.3 Phases B+C: the server side of a coordinated multi-action plan.
 *  - `PlanProposal` is the UNTRUSTED request a chat card carries (real item ids, structured destinations, an explicit mode per action).
 *  - `buildServerPlan` is the TRUSTED rebuild: the server derives the whole authority ledger (requirements, keep rows, the user's own
 *    prohibitions, scope, policy) from the proposal and the SAVED scene, exactly like the bench recipe (`plan-cases.ts` `buildPlan`).
 *    Nothing in the proposal can carry a validation, a digest, an authority entry or a scope.
 *  - `executeServerPlan` runs validateActionPlan -> executeActionPlan with the saved scene as `current` and a server-owned budget.
 */

/** Env flag `AI_ACTION_PLAN_EXECUTOR`: on (default when unset) | shadow | off (the kill switch). Any other value reads as off (the env schema fails startup first). */
export type ActionPlanMode = 'off' | 'shadow' | 'on';
export const actionPlanMode = (env: NodeJS.ProcessEnv = process.env): ActionPlanMode => {
  const value = (env.AI_ACTION_PLAN_EXECUTOR ?? '').trim().toLowerCase();
  if (value === '') return 'on'; // owner decision 2026-12-09: on unless set
  return value === 'shadow' || value === 'on' ? value : 'off';
};

/** S3.3 env flag `AI_PLAN_REPLAN` (off default): bounded geometric replanning inside the executor budget; a replanned result is approval-gated. */
export const planReplanEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => (env.AI_PLAN_REPLAN ?? '').trim().toLowerCase() === 'on';
/** S3.3 `AI_TOOL_RECOVERY` (on unless set to off) or `AI_SEMANTIC_CORRECTION=on`: a card with a parent attempt (a corrected / repaired card) is approval-gated. */
export const correctedCardGateEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  ['', 'on'].includes((env.AI_TOOL_RECOVERY ?? '').trim().toLowerCase()) || (env.AI_SEMANTIC_CORRECTION ?? '').trim().toLowerCase() === 'on';

export const PLAN_MODES = ['move', 'achieve', 'maintain'] as const;
export type PlanActionMode = (typeof PLAN_MODES)[number];
export const PLAN_ACTIONS_MAX = MOVE_ITEM_IDS_MAX;
export const PLAN_UNSUPPORTED_MAX = 4;
export const PLAN_UNSUPPORTED_TEXT_MAX = 120;
export const PLAN_USER_REQUEST_MAX = 2000;

const Id = z.string().min(1).max(128);
const Ids = z.array(Id).max(PLAN_ACTIONS_MAX);
/** S3.1: the engine clauses plus the one plan-only clause, `original_pose_of` (position exchange; the server lowers it from the SAVED scene). */
const Destination = z.array(z.union([DestinationSchema, OriginalPoseClauseSchema])).min(1).max(2);
export const PlanTurnSourceSchema = z.object({ conversationId: z.string().uuid(), messageId: z.string().uuid() }).strict();
export const PlanCardSourceSchema = PlanTurnSourceSchema.extend({
  assistantMessageId: z.string().uuid(), attemptId: z.string().uuid(), parentAttemptId: z.string().uuid().optional(), semanticAssessment: z.literal('model_attributed').optional(),
});

/** The untrusted plan a chat card carries and the editor sends back. Strict at every level: an unknown key is a rejection, never ignored. */
export const PlanProposalSchema = z.object({
  designId: Id,
  designVersion: z.number().int().nonnegative(),
  userRequest: z.string().trim().min(1).max(PLAN_USER_REQUEST_MAX),
  /** The tool attaches the user turn. Chat adds persisted card identity when issuing a plan. */
  source: z.union([PlanCardSourceSchema, PlanTurnSourceSchema]).optional(),
  actions: z.array(z.object({
    id: Id, targetId: Id, mode: z.enum(PLAN_MODES), destination: Destination, dependsOn: Ids.optional(), jointWith: Ids.optional(),
  }).strict()).min(1).max(PLAN_ACTIONS_MAX),
  /** Requirements the model cannot express. Carried to the ledger as residual requirements (status 'unsupported'), never satisfied, never dropped. */
  unsupported: z.array(z.string().trim().min(1).max(PLAN_UNSUPPORTED_TEXT_MAX)).min(1).max(PLAN_UNSUPPORTED_MAX).optional(),
  /** S3.1: requirements the model will handle with another tool or turn (painting a wall). Residual with status 'deferred', never satisfied, never dropped. */
  deferred: z.array(z.string().trim().min(1).max(PLAN_UNSUPPORTED_TEXT_MAX)).min(1).max(PLAN_UNSUPPORTED_MAX).optional(),
  keepItemIds: Ids.min(1).optional(),
}).strict();
export type PlanProposal = z.infer<typeof PlanProposalSchema>;
export type PlanProposalAction = PlanProposal['actions'][number];

/** The server's own search budget. Validated by `validatePlanBudget` on every run; nothing from a request ever reaches it. */
export const SERVER_PLAN_BUDGET: PlanBudget = { maxCandidatesPerAction: 24, maxJointCombinations: 64, beamWidth: 6, maxBacktracks: 2, maxSceneEvaluations: 400, maxMs: 2500 };

export type PlanBuildCode = 'PLAN_INVALID' | 'PLAN_DESIGN_MISMATCH' | 'PLAN_STALE' | 'PLAN_ITEM_UNKNOWN' | 'PLAN_VETO' | 'COMPOSITION_MEMBER_UNSUPPORTED' | 'EXCHANGE_NOOP' | 'EXCHANGE_INVALID';
export type PlanBuildFailure = { ok: false; status: 400 | 409; code: PlanBuildCode; detail?: string; recovery?: { reason: string; detail?: string } };

export interface BuiltServerPlan {
  /** The ActionPlan a validated model would send: designId / baseVersion are the server's own. */
  plan: { designId: string; baseVersion: number; actions: object[] };
  context: ActionPlanContext;
  arrange: ArrangeIntent;
  policy: PreservationPolicy;
  entities: GraphEntity[];
  completeness: CompletenessSpec;
  baseline: SceneDocument;
  /** Proposal action id -> its mode (the executor reports per action; the mode is the server's record). */
  modes: ReadonlyMap<string, PlanActionMode>;
  hasUnsupported: boolean;
  /** S3.1: requirements the plan does not do (unsupported / deferred). They never enter the ActionPlan; they cap the outcome at 'partial'. */
  residual: readonly Residual[];
  /** S3.1: per action, whose number / direction it is (`source_verified` only when it cannot be wrong). */
  attribution: ReadonlyMap<string, ActionAttribution>;
  /** S3.1: some number or direction was attributed by the model: the plan needs the user's approval. */
  modelAttributed: boolean;
  /** A stated number no action carries (exchange-only plan): approval, and a QUANTITY_NOT_CARRIED failure. */
  statedButUnused: boolean;
  /** S3.1: actions whose destination is an exchange (`original_pose_of`), lowered from the saved scene. */
  exchangeActionIds: ReadonlySet<string>;
}

/** Every key any level of an untrusted proposal may carry; used for the readable rejection of a forged field. */
const FORBIDDEN_KEY = /valid|authorit|scope|bind|digest|ledger|requirement|intent|protected|policy|budget/i;
/** Names the first key of a plan (any depth of its plain-object levels) that looks like server-owned state, else undefined. */
export function forgedPlanField(plan: unknown, depth = 0): string | undefined {
  if (!plan || typeof plan !== 'object' || depth > 3) return undefined;
  if (Array.isArray(plan)) { for (const entry of plan) { const found = forgedPlanField(entry, depth + 1); if (found) return found; } return undefined; }
  for (const [key, value] of Object.entries(plan)) {
    if (FORBIDDEN_KEY.test(key) && key !== 'userRequest') return key;
    const found = forgedPlanField(value, depth + 1);
    if (found) return found;
  }
  return undefined;
}

const fail = (status: 400 | 409, code: PlanBuildCode, detail?: string, recovery?: PlanBuildFailure['recovery']): PlanBuildFailure => ({ ok: false, status, code, ...(detail ? { detail } : {}), ...(recovery ? { recovery } : {}) });

/**
 * Prohibition + quantity checks of a proposal against the user's OWN words. Prohibitions are checked per action (a `maintain` action is a
 * hold, so a keep cue is not a stop); quantities once over the union of every clause (a number in the message belongs to SOME action).
 */
export function vetoOfProposal(proposal: Pick<PlanProposal, 'userRequest' | 'actions' | 'keepItemIds'>): { reason: string; detail?: string; actionId?: string } | undefined {
  const scopedKeep = Boolean(proposal.keepItemIds?.length);
  for (const action of proposal.actions) {
    if (action.mode === 'maintain') continue;
    // An exchange clause is a movement toward its reference for the prohibition veto; it never carries a number.
    const veto = canonicalProhibitionVeto(proposal.userRequest, action.destination.map(c => (isOriginalPoseClause(c) ? exchangeMovementView(c) : c)), { scopedKeep });
    if (veto) return { ...veto, actionId: action.id };
  }
  const moving = proposal.actions.filter(a => a.mode !== 'maintain');
  const perAction = (moving.length ? moving : proposal.actions).map(a => a.destination.filter(c => !isOriginalPoseClause(c)) as SpatialDestination[]);
  // A plan of exchange clauses only states no number and is never asked for one.
  if (perAction.every(clauses => !clauses.length)) return undefined;
  return planQuantityCheck(proposal.userRequest, perAction);
}

/**
 * The trusted rebuild. `design` is the server's own saved design (id, version, scene); `room` the effective room; `products` the catalogue
 * dims of that scene. Pure: no I/O, no randomness.
 */
export function buildServerPlan(args: {
  proposal: PlanProposal; design: { id: string; version: number; scene: SceneDocument }; room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>; viewHeadingRad?: number;
}): { ok: true; built: BuiltServerPlan } | PlanBuildFailure {
  const parsed = PlanProposalSchema.safeParse(args.proposal);
  if (!parsed.success) return fail(400, 'PLAN_INVALID', parsed.error.issues[0]?.path.join('.'));
  const proposal = parsed.data;
  const { design } = args;
  if (proposal.designId !== design.id) return fail(400, 'PLAN_DESIGN_MISMATCH');
  if (proposal.designVersion !== design.version) return fail(409, 'PLAN_STALE', 'designVersion');
  const baseline = design.scene;
  const known = new Set(baseline.items.map(i => i.id));
  const ids = new Set(proposal.actions.map(a => a.id));
  if (ids.size !== proposal.actions.length) return fail(400, 'PLAN_INVALID', 'actions.id');
  const named = [...proposal.actions.flatMap(a => [a.targetId, ...canonicalReferenceIds(a.destination as SpatialDestination[])]), ...(proposal.keepItemIds ?? [])];
  const unknown = named.find(id => !known.has(id));
  if (unknown !== undefined) return fail(400, 'PLAN_ITEM_UNKNOWN', unknown);
  // A mover is not a reference of its own action and a kept item is never moved; the validator re-checks every relation, these are the
  // cheap structural refusals that name the field.
  if (proposal.actions.some(a => a.dependsOn?.some(d => !ids.has(d) || d === a.id) || a.jointWith?.some(d => !ids.has(d) || d === a.id))) return fail(400, 'PLAN_INVALID', 'dependsOn');
  // S3.1: a composition member (kitchen run, modular piece) cannot be moved or carried by a plan: the editor merge skips it, so the report
  // would say "moved" while nothing moves. Refused here, with the item named, before anything runs.
  for (const action of proposal.actions) {
    const travelling = targetedMoveIds(baseline.items, [action.targetId]) ?? new Set<string>();
    const member = baseline.items.find(i => travelling.has(i.id) && i.compositionId !== undefined);
    if (member) return fail(400, 'COMPOSITION_MEMBER_UNSUPPORTED', member.id);
  }
  const veto = vetoOfProposal(proposal);
  if (veto) return fail(400, 'PLAN_VETO', veto.reason, { reason: veto.reason, ...(veto.detail ? { detail: veto.detail } : {}) });
  // S3.1: an exchange clause is lowered HERE from the saved scene (never from numbers in the proposal). It stands alone in a `move` action.
  const lowered = new Map<string, SpatialDestination[]>();
  const exchangeActionIds = new Set<string>();
  for (const action of proposal.actions) {
    const exchange = action.destination.filter(isOriginalPoseClause);
    if (!exchange.length) { lowered.set(action.id, action.destination as SpatialDestination[]); continue; }
    if (action.destination.length !== 1 || action.mode !== 'move') return fail(400, 'EXCHANGE_INVALID', 'clauses');
    const subject = priorPoseOf(design, action.targetId), reference = priorPoseOf(design, exchange[0]!.referenceId);
    if (!subject || !reference) return fail(400, 'PLAN_ITEM_UNKNOWN', exchange[0]!.referenceId);
    const clause = lowerOriginalPose(subject, reference);
    if (!clause.ok) return fail(400, clause.code, action.id);
    lowered.set(action.id, [clause.clause]);
    exchangeActionIds.add(action.id);
  }
  const attributed = attributeActions(proposal.userRequest,
    proposal.actions.map(a => ({ id: a.id, clauses: a.destination.filter(c => !isOriginalPoseClause(c)) as SpatialDestination[] })),
    proposal.source && 'semanticAssessment' in proposal.source && proposal.source.semanticAssessment === 'model_attributed');

  // One authority entry per action: the clauses, the keep rows and the user's own prohibitions (scoped by keepItemIds), all rebuilt here.
  const authority: { id: string; intent: AuthoritativeIntent }[] = [];
  const actions: object[] = [];
  const modes = new Map<string, PlanActionMode>();
  const travelling = targetedMoveIds(baseline.items, proposal.actions.map(a => a.targetId)) ?? new Set<string>();
  const restItemIds = baseline.items.filter(i => !travelling.has(i.id)).map(i => i.id);
  for (const action of proposal.actions) {
    const request = {
      brief: proposal.userRequest, userRequest: proposal.userRequest, moveItemIds: [action.targetId], canonicalDestination: lowered.get(action.id)!, movementMode: action.mode,
      ...(proposal.keepItemIds?.length ? { keepItemIds: proposal.keepItemIds } : {}),
    };
    const safety = primeIntentSafety(request, proposal.userRequest);
    // S4.0: "leave the rest of the room alone" is a keep of every item NO action moves (or carries): the same keep rows an explicit keepTargets list
    // produces, checked pose-exact on the final scene. It is not a prohibition of the requested targets (the safety state above holds none for it).
    const withRest = safety.keepRest ? { ...request, keepItemIds: [...new Set([...(proposal.keepItemIds ?? []), ...restItemIds])] } : request;
    // The movement mode lives on the canonical requirement rows (set by the server from the proposal's `mode`, never a client row field).
    const intent: AuthoritativeIntent = authoritativeIntentOf(withRest, safety.prohibitions);
    authority.push({ id: action.id, intent });
    modes.set(action.id, action.mode);
    // A move action binds only its clause rows; keep and prohibition rows stay in the ledger and are checked from there.
    actions.push({
      id: action.id, kind: 'move', targetId: action.targetId,
      requirements: intent.requirements.filter(r => 'clause' in r).map(r => ({ intentId: action.id, requirementId: r.id })),
      ...(action.dependsOn?.length ? { dependsOn: [...action.dependsOn] } : {}), ...(action.jointWith?.length ? { jointWith: [...action.jointWith] } : {}),
    });
  }
  // S3.1: unsupported / deferred requirements are RESIDUAL: they never enter the executable plan (a residual used to refuse the whole plan),
  // they are carried to the report and cap the outcome at 'partial' (never satisfied, never dropped).
  const residual = canonicalResiduals(proposal);

  const targets = proposal.actions.map(a => a.targetId);
  const scope = targetedMoveIds(baseline.items, targets) ?? new Set<string>();
  const instances = [...scope].map(requestId => {
    const moved = baseline.items.find(i => i.id === requestId)!;
    return { requestId, productId: moved.productId, primaryAnchor: 'FLOOR' as const, moved, keep: false, userPinned: false, priority: 1 };
  });
  const arrange = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working: baseline, moveItemIds: targets }, instances);
  const base = preservationPolicyOf(arrange, { moveItemIds: targets });
  // Proximity is never implied: every relation of a plan is an explicit clause.
  const policy: PreservationPolicy = base.targeted ? { ...base, targeted: { ...base.targeted, implicitNear: false } } : base;
  const context: ActionPlanContext = {
    designId: design.id, baseVersion: design.version, authority,
    arrange: { baseline, scopeIds: arrange.scopeIds, lockedIds: arrange.lockedIds },
    ...(args.viewHeadingRad !== undefined && Number.isFinite(args.viewHeadingRad) ? { viewHeadingRad: args.viewHeadingRad } : {}),
  };
  return {
    ok: true,
    built: {
      plan: { designId: design.id, baseVersion: design.version, actions }, context, arrange, policy,
      entities: graphEntitiesOf(baseline, instances), completeness: completenessOf(instances), baseline, modes,
      hasUnsupported: Boolean(proposal.unsupported?.length), residual, attribution: attributed.byAction, modelAttributed: attributed.modelAttributed, statedButUnused: Boolean(attributed.statedButUnused), exchangeActionIds,
    },
  };
}

export type ServerPlanRun =
  | { stage: 'refused'; outcome: PlanOutcome; refusal: { code: string; detail?: string }; issues?: readonly { code: string; actionIds?: readonly string[]; detail?: string }[] }
  | { stage: 'executed'; execution: PlanExecution; validation: Extract<ActionPlanValidation, { ok: true }> };

/** validateActionPlan -> executeActionPlan. `current` is the saved scene, the budget is the server's; every refusal carries a stable code. */
export function executeServerPlan(built: BuiltServerPlan, args: { design: { id: string; version: number; scene: SceneDocument }; room: RoomDocument; products: ReadonlyMap<string, ProductDims>; replan?: boolean }): ServerPlanRun {
  // Residual requirements only (nothing executable): refused as unsupported, as before S3.1.
  if (!built.plan.actions.length) return { stage: 'refused', outcome: 'unsupported', refusal: { code: 'UNSUPPORTED_OPERATION', detail: 'unsupported' } };
  const validation = validateActionPlan(built.plan, built.context);
  if (!validation.ok) {
    const outcome = refusedPlanOutcome(validation);
    return { stage: 'refused', outcome, refusal: refusalOf(validation), issues: validation.issues };
  }
  const budget = validatePlanBudget(SERVER_PLAN_BUDGET);
  if (!budget.ok) return { stage: 'refused', outcome: 'rejected', refusal: { code: 'INVALID_BUDGET', detail: String(budget.field) } };
  const execution = executeActionPlan({
    validation, current: { designId: args.design.id, version: args.design.version, scene: args.design.scene }, room: args.room, products: args.products,
    baseline: built.baseline, intent: built.arrange, policy: built.policy, entities: built.entities, completeness: built.completeness,
    ...(built.context.viewHeadingRad !== undefined ? { viewHeadingRad: built.context.viewHeadingRad } : {}), budget: budget.budget,
    ...(args.replan ? { replan: true } : {}),
  });
  return { stage: 'executed', execution: cappedExecution(built, execution), validation };
}

/**
 * S3.1: a residual requirement (unsupported / deferred) or a model-attributed number or direction means the plan is at best PARTIAL: the
 * executable actions ran and verified, but the user must approve the card knowing what it does not do / who chose which number. A result
 * that is not satisfied or partial (infeasible, unsafe ...) is unchanged.
 */
export function cappedExecution(built: Pick<BuiltServerPlan, 'residual' | 'modelAttributed'> & Partial<Pick<BuiltServerPlan, 'statedButUnused'>>, execution: PlanExecution): PlanExecution {
  if (!built.residual.length && !built.modelAttributed && !built.statedButUnused) return execution;
  if (execution.outcome !== 'satisfied' && execution.outcome !== 'partial') return execution;
  return { ...execution, outcome: 'partial', applicable: false, requiresApproval: true };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Re-verifies the complete authority ledger on the returned scene: keep and prohibition rows must hold, and an action reported satisfied must have every clause row satisfied. */
export function reverifyLedger(args: {
  built: BuiltServerPlan; execution: PlanExecution; scene: SceneDocument; room: RoomDocument; products: ReadonlyMap<string, ProductDims>; viewHeadingRad?: number;
}): { ok: true } | { ok: false; detail: string } {
  const satisfied = new Set(args.execution.satisfiedActionIds);
  for (const { id, intent } of args.built.context.authority) {
    const complete = verifyAuthoritativeIntentComplete({
      intent, baseline: args.built.baseline, scene: args.scene, room: args.room, products: args.products,
      ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
    });
    const target = intent.targets[0];
    for (const row of complete.requirements) {
      const guard = row.source === 'keep' || row.source === 'prohibition';
      const claimed = satisfied.has(id) && row.itemId === target;
      if ((guard || claimed) && row.status !== 'satisfied') return { ok: false, detail: `${id}:${row.id}:${row.status}`.slice(0, 80) };
    }
  }
  return { ok: true };
}

/** What the plan's final scene must also pass: the catalog evaluation's hard checks are the caller's (they need the database). */
export function unreachableOpeningIdsOf(room: RoomDocument, products: ReadonlyMap<string, ProductDims>, scene: SceneDocument): string[] {
  return layoutUnreachableOpenings({ room, products: products as Map<string, ProductDims> }, scene);
}

/** Maps a plan outcome to the S1 intent status the editor guard understands (satisfied / partial are the only appliable ones). */
export function intentStatusOfPlan(outcome: PlanOutcome): 'satisfied' | 'partial' | 'unsupported' | 'infeasible' | 'unresolved' | 'recovery_needed' {
  switch (outcome) {
    case 'satisfied': return 'satisfied';
    case 'partial': return 'partial';
    case 'unsupported': return 'unsupported';
    case 'unresolved': return 'unresolved';
    case 'infeasible': case 'not_found': case 'budget_exhausted': return 'infeasible';
    default: return 'recovery_needed';
  }
}

/** The per-action report of an executed plan (`movedM` is the target's own measured translation between the saved and returned scene). */
export function planReportOf(args: {
  built: BuiltServerPlan; execution: PlanExecution; outcome: PlanOutcome; applicable: boolean; requiresApproval: boolean; baseVersion: number; scene: SceneDocument;
  /** The returned scene is the executed result (satisfied or partial preview), not the saved scene of a refusal. Per-action detail is reported only then. */
  withScene?: boolean;
  refusal?: { code: string; detail?: string };
  /** S3.3: the card has a parent attempt (corrected / repaired) and the correction gates are on. */
  corrected?: boolean;
}): PlanReport {
  const { built, execution } = args;
  const shown = args.withScene ?? args.applicable;
  const before = new Map(built.baseline.items.map(i => [i.id, i.position] as const));
  const after = new Map(args.scene.items.map(i => [i.id, i.position] as const));
  const actions = execution.verdicts.slice(0, PLAN_ACTIONS_MAX).map(v => {
    const from = before.get(v.targetId), to = after.get(v.targetId);
    const attribution = built.attribution.get(v.actionId);
    return {
      actionId: v.actionId, targetId: v.targetId, mode: v.mode ?? built.modes.get(v.actionId) ?? 'move', status: shown ? v.status : 'unmet' as 'satisfied' | 'unmet',
      effect: shown ? v.effect : 'unchanged' as 'moved' | 'unchanged', movedM: shown && from && to ? r3(Math.hypot(to.x - from.x, to.z - from.z)) : 0,
      effects: v.effects.slice(0, 16).map(e => ({ requirementId: e.requirementId, kind: e.kind, contributionM: r3(e.contributionM), status: e.status })),
      // An exchange clause is lowered to an engine displacement; the report names it as what the user asked for.
      requirements: v.requirements.slice(0, 16).map(r => ({
        id: r.id, itemId: r.itemId, source: r.source, predicate: built.exchangeActionIds.has(v.actionId) && r.source === 'canonical' ? 'original_pose_of' : String(r.predicate).slice(0, 160), status: r.status,
      })),
      ...(attribution ? { attribution: { quantity: attribution.quantity, direction: attribution.direction } } : {}),
    };
  });
  const failures = planFailuresOf({
    outcome: args.outcome, ...(args.refusal ?? execution.refusal ? { refusal: (args.refusal ?? execution.refusal)! } : {}), ...(execution.unmetReason ? { unmetReason: execution.unmetReason } : {}),
    ...(shown ? { actions } : {}), residual: built.residual, attribution: actions.flatMap(a => (a.attribution ? [{ actionId: a.actionId, ...a.attribution }] : [])),
    quantityNotCarried: built.statedButUnused,
  });
  return {
    outcome: args.outcome, applicable: args.applicable, requiresApproval: args.requiresApproval, baseVersion: args.baseVersion, sceneDigest: sceneDigestOf(args.scene),
    actions,
    ...(built.residual.length ? { residual: built.residual.map(r => ({ text: r.text, status: r.status })) } : {}),
    ...(failures.length ? { failures } : {}),
    ...(shown && execution.trace.replan?.improved ? { replanned: true as const } : {}),
    ...(args.corrected ? { corrected: true as const } : {}),
    ...(execution.unmetReason ? { unmetReason: execution.unmetReason } : {}),
    ...(args.refusal ? { refusal: { code: args.refusal.code.slice(0, 60), ...(args.refusal.detail ? { detail: args.refusal.detail.slice(0, 80) } : {}) } } : {}),
  };
}

/**
 * The report of a plan that never reached the executor (a validation / budget refusal): no actions, the SAVED scene, the residual and the
 * failures (taxonomy). The service uses this instead of an inline literal so a refusal carries `failures` too.
 */
export function refusedPlanReport(args: { built: Pick<BuiltServerPlan, 'residual'>; outcome: PlanOutcome; baseVersion: number; scene: SceneDocument; refusal: { code: string; detail?: string } }): PlanReport {
  const failures = planFailuresOf({ outcome: args.outcome, refusal: args.refusal, residual: args.built.residual });
  return {
    outcome: args.outcome, applicable: false, requiresApproval: false, baseVersion: args.baseVersion, sceneDigest: sceneDigestOf(args.scene), actions: [],
    ...(args.built.residual.length ? { residual: args.built.residual.map(r => ({ text: r.text, status: r.status })) } : {}),
    ...(failures.length ? { failures } : {}),
    refusal: { code: args.refusal.code.slice(0, 60), ...(args.refusal.detail ? { detail: args.refusal.detail.slice(0, 80) } : {}) },
  };
}
