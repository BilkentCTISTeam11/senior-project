/**
 * S3.3 (AI_TOOL_RECOVERY=on): deterministic normalisation of a propose_rearrange call, only where the rewrite is UNAMBIGUOUS. It runs inside
 * the tool BEFORE the authoritative validation; the resolver, the veto and the card path after it are the unchanged ones. It never invents a
 * reference, a quantity or a movement authorisation: it only moves information the model already stated into the field the contract expects.
 * Every rewrite is named in `applied` (provenance on the tool output), so it is never confused with a model or a semantic correction.
 */

import type { SpatialDestination } from '@keyif/scene-engine';
import { PlanProposalSchema, type PlanProposal } from '../propose/plan-proposal';

type Descriptor = { category: string; selector: string };
interface Clause { kind: string; ref?: string | undefined; [key: string]: unknown }
interface ActionLike {
  target: Descriptor; mode: string; references?: Descriptor[] | undefined; destination: Clause[];
  dependsOn?: number[] | undefined; jointWith?: number[] | undefined;
}
/** The fields of a parsed propose_rearrange call the rules read (structural subset of the tool input). */
export interface RearrangeFields {
  actions?: ActionLike[] | undefined; moveTargets?: Descriptor[] | undefined; moveReference?: Descriptor | undefined; moveReferences?: Descriptor[] | undefined;
  moveItemIds?: unknown; moveReferenceItemId?: unknown; followUp?: unknown; destination?: Clause[] | undefined; extraConstraints?: unknown;
  addProductIds?: unknown; unsupported?: string[] | undefined; deferred?: string[] | undefined;
}

export const NORMALIZATIONS = ['EXCHANGE_REFERENCES_FILLED', 'LEGACY_MOVE_TO_ACTION', 'LEGACY_GROUP_TO_ACTIONS'] as const;
export type Normalization = (typeof NORMALIZATIONS)[number];

const sameDescriptor = (a: Descriptor, b: Descriptor) => a.category === b.category && a.selector === b.selector;
const isExchangeAction = (action: ActionLike, otherNumber: number) => {
  const [clause] = action.destination;
  return action.destination.length === 1 && clause?.kind === 'original_pose_of' && clause.ref === 'ref1' && Object.keys(clause).every((key) => key === 'kind' || key === 'ref')
    && action.mode === 'move' && !action.references?.length && !action.dependsOn?.length
    && (!action.jointWith?.length || (action.jointWith.length === 1 && action.jointWith[0] === otherNumber));
};

/** Exactly two exchange actions, each with an empty reference slot: each one's reference is the OTHER action's target. Anything else is untouched. */
function fillExchangeReferences<T extends RearrangeFields>(fields: T): T | undefined {
  const { actions } = fields;
  if (actions?.length !== 2) return undefined;
  const [first, second] = actions as [ActionLike, ActionLike];
  if (!isExchangeAction(first, 2) || !isExchangeAction(second, 1) || sameDescriptor(first.target, second.target)) return undefined;
  return { ...fields, actions: [{ ...first, references: [{ ...second.target }] }, { ...second, references: [{ ...first.target }] }] };
}

/**
 * ONE legacy movement (moveTargets with one descriptor + destination, optional moveReference(s) / keepTargets / note) together with deferred and/or
 * unsupported: a plan card with ONE action is the only shape that can carry the residual, so the movement becomes that action and the residual
 * lists stay verbatim. Several targets, followUp, extraConstraints, addProductIds, item ids or no destination are NOT converted.
 */
function legacyMoveToAction<T extends RearrangeFields>(fields: T): T | undefined {
  const { moveTargets, destination, actions } = fields;
  if (actions || moveTargets?.length !== 1 || !destination?.length) return undefined;
  if (!fields.deferred?.length && !fields.unsupported?.length) return undefined;
  if (fields.moveItemIds || fields.moveReferenceItemId || fields.followUp || fields.addProductIds || (Array.isArray(fields.extraConstraints) && fields.extraConstraints.length)) return undefined;
  const references = fields.moveReferences ?? (fields.moveReference ? [fields.moveReference] : undefined);
  const rest = { ...fields } as RearrangeFields;
  delete rest.moveTargets; delete rest.moveReference; delete rest.moveReferences; delete rest.destination;
  return { ...rest, actions: [{ target: { ...moveTargets[0]! }, mode: 'move', ...(references?.length ? { references: references.map((reference) => ({ ...reference })) } : {}), destination: destination.map((clause) => ({ ...clause })) }] } as T;
}

/**
 * S4.0 (AI_ACTION_PLAN_EXECUTOR != off): a legacy targeted movement of SEVERAL resolved items with one structured destination (S3.4 S24: four items
 * 40 cm south) becomes the authoritative plan: ONE action per resolved target (mode move), every action with the SAME destination, so the group is
 * translated rigidly and the executor measures and orders every member. Item ids are the SERVER-resolved ones (never the model's), the keep list becomes
 * keepItemIds, the user's own message and the chat-turn source bind the card exactly as for any plan card. The caller has already refused followUp,
 * addProductIds, unverified free-text constraints, seating / variant requests and residual lists, so nothing is dropped. Returns undefined when the
 * result is not a valid plan (the caller then keeps the legacy card path unchanged).
 */
export function legacyGroupToPlan(a: {
  designId: string; designVersion: number; userRequest: string; source?: { conversationId: string; messageId: string } | undefined;
  targetIds: readonly string[]; destination: readonly SpatialDestination[]; keepItemIds?: readonly string[] | undefined;
  /** FIX-01 Part 8: residual free-text phrases the server cannot verify; the plan carries them as `unsupported` (honest partial, never a silent pass). */
  unsupported?: readonly string[] | undefined;
}): PlanProposal | undefined {
  const checked = PlanProposalSchema.safeParse({
    designId: a.designId, designVersion: a.designVersion, userRequest: a.userRequest, ...(a.source ? { source: { ...a.source } } : {}),
    actions: a.targetIds.map((targetId, index) => ({ id: `a${index + 1}`, targetId, mode: 'move', destination: a.destination.map((clause) => ({ ...clause })) })),
    ...(a.keepItemIds?.length ? { keepItemIds: [...a.keepItemIds] } : {}),
    ...(a.unsupported?.length ? { unsupported: [...a.unsupported] } : {}),
  });
  return checked.success ? checked.data : undefined;
}

export function normalizeRearrange<T extends RearrangeFields>(fields: T): { fields: T; applied: Normalization[] } {
  const exchange = fillExchangeReferences(fields);
  if (exchange) return { fields: exchange, applied: ['EXCHANGE_REFERENCES_FILLED'] };
  const legacy = legacyMoveToAction(fields);
  if (legacy) return { fields: legacy, applied: ['LEGACY_MOVE_TO_ACTION'] };
  return { fields, applied: [] };
}

/** Flag-on hints: say exactly how to express the request instead of a generic error. */
export const EXCHANGE_HINT = 'An exchange is exactly TWO actions. Each has mode move, ONE clause {kind: original_pose_of, ref: ref1} and references: [the OTHER item] (never empty), and lists the other action in jointWith. No number.';
export function unsupportedNeedsActionsHint(fields: RearrangeFields): string {
  const movements = fields.moveTargets?.length ?? 0;
  if (fields.followUp || fields.moveItemIds) return 'unsupported / deferred need at least one structured action. followUp and moveItemIds cannot carry them: describe the item to move in actions (target {category, selector}, mode move, references, destination), keep the residual lists as they are.';
  if (fields.extraConstraints || fields.addProductIds) return 'unsupported / deferred need actions. Put the movement into ONE action (target, mode move, references, destination) and the leftover requirement into unsupported or deferred; do not use extraConstraints or addProductIds in the same call.';
  if (movements > 1) return 'unsupported / deferred need actions. Several items move: give EACH one its own action (target, mode move, references, destination), one number per action, and keep the unsupported / deferred lists.';
  if (!fields.destination?.length) return 'unsupported / deferred need at least one action with a destination. Say where the item goes in actions[].destination; with nothing to move, tell the user in text.';
  return 'unsupported / deferred need actions. Use actions (even ONE action is valid together with them) instead of moveTargets, and keep the unsupported / deferred lists.';
}
