import { CanonicalDestinationSchema, COMPARATIVE_AMOUNTS, DISPLACEMENT_DIRECTIONS, DISPLACEMENT_FRAMES, destinationInconsistency, frameOfDirection, type ComparativeAmount, type DisplacementDirection, type DisplacementFrame, type CanonicalDestination, type SpatialDestination } from '@keyif/scene-engine';
import { z } from 'zod';
import { canonicalOfHint, canonicalReferenceIds, ExtraConstraintsSchema, type DestinationHint } from './targeted-move';

/**
 * S1.3 W1: the INTERACTION CONTEXT of a chat turn (what the user has selected and which movements they applied, previewed or rejected in the
 * editor). The web sends it with the chat message; the API keeps no copy. Principle: the LLM understands the language ("a bit more",
 * "the other one"), deterministic code validates the structured intent against the CURRENT design. Nothing here reads words; a follow-up
 * is a structured `{ mode }` resolved against the last APPLIED operation, and an item reference is a selector resolved against ids.
 */

const id = z.string().min(1).max(128);
const pose = z.object({ x: z.number().finite(), z: z.number().finite(), rotationY: z.number().finite() }).strict();

export const OPERATION_STATUSES = ['proposed', 'previewing', 'applied', 'rejected', 'undone'] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];
/** At most this many operations ride with a message (newest last). */
export const INTERACTION_OPERATIONS_MAX = 5;

export const InteractionOperationSchema = z.object({
  id,
  status: z.enum(OPERATION_STATUSES),
  kind: z.string().min(1).max(40).optional(),
  targetIds: z.array(id).max(8),
  referenceIds: z.array(id).max(4),
  canonicalDestination: z.array(CanonicalDestinationSchema.refine((clause) => !destinationInconsistency(clause) && (clause.kind !== 'between' || clause.referenceId !== clause.otherReferenceId))).min(1).max(2).optional(),
  extraConstraints: ExtraConstraintsSchema.optional(),
  direction: z.string().min(1).max(20).optional(),
  amount: z.string().min(1).max(40).optional(),
  frame: z.enum(DISPLACEMENT_FRAMES).optional(),
  achievedM: z.number().finite().min(0).max(1000).optional(),
  appliedAtVersion: z.number().int().min(0).optional(),
  afterPoses: z.record(id, pose).refine((poses) => Object.keys(poses).length <= 12).optional(),
}).strict();
export type InteractionOperation = z.infer<typeof InteractionOperationSchema>;

export const InteractionContextSchema = z.object({
  designId: z.string().min(1).max(64),
  designVersion: z.number().int().min(0),
  selectedItemIds: z.array(id).max(20),
  operations: z.array(InteractionOperationSchema).max(INTERACTION_OPERATIONS_MAX),
}).strict();
export type InteractionContext = z.infer<typeof InteractionContextSchema>;

/** The one rule about what counts as a previous movement: only an operation whose status is `applied` (the newest entry per id wins). */
export function lastAppliedOperation(context: InteractionContext): InteractionOperation | undefined {
  const newest = new Map<string, InteractionOperation>();
  for (const operation of context.operations) { newest.delete(operation.id); newest.set(operation.id, operation); }
  return [...newest.values()].reverse().find((operation) => operation.status === 'applied');
}
/** Operations still open (proposed or previewing), newest first; never a previous movement. */
export function pendingOperations(context: InteractionContext): InteractionOperation[] {
  const newest = new Map<string, InteractionOperation>();
  for (const operation of context.operations) { newest.delete(operation.id); newest.set(operation.id, operation); }
  return [...newest.values()].filter((operation) => operation.status === 'proposed' || operation.status === 'previewing').reverse();
}

// -- the view the resolver reads --------------------------------------------------------------------------------------------------------

/** A pose may differ from the recorded `afterPoses` by this much before the context counts as stale. */
export const POSE_EPS_M = 0.01;
export const POSE_EPS_RAD = (1 * Math.PI) / 180;

export type StaleReason = 'ITEM_DELETED' | 'POSE_CHANGED';
export interface InteractionView {
  /** The saved design version of the request equals the version the context was recorded at. */
  versionMatches: boolean;
  selected: readonly string[];
  lastMoved: readonly string[];
  lastReference: readonly string[];
  /** Set when the design changed since and a recorded item was deleted or no longer stands where the last applied operation left it. */
  stale?: { reason: StaleReason; itemId: string };
}

const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/**
 * The context against the CURRENT design. Whatever the version, the items of the last applied operation must still stand where it left
 * them (afterPoses, 1 cm / 1 degree), else the context is STALE and the assistant must ask instead of guessing. A deleted item is stale
 * when the version moved on; with the same version a missing id is plain ITEM_NOT_FOUND at resolve time.
 */
export function interactionViewOf(context: InteractionContext, currentVersion: number, items: readonly { id: string; position: { x: number; z: number }; rotationY: number }[]): InteractionView {
  const last = lastAppliedOperation(context);
  const references = last ? operationReferenceIds(last) : [];
  const view: InteractionView = { versionMatches: context.designVersion === currentVersion, selected: context.selectedItemIds, lastMoved: last?.targetIds ?? [], lastReference: references };
  const byId = new Map(items.map((item) => [item.id, item]));
  // A deleted item only makes the context stale when the design moved on (with the same version a missing id is a plain ITEM_NOT_FOUND).
  if (!view.versionMatches) {
    for (const itemId of [...(last?.targetIds ?? []), ...references]) {
      if (!byId.has(itemId)) return { ...view, stale: { reason: 'ITEM_DELETED', itemId } };
    }
  }
  // The poses are compared whatever the version: an item the user dragged in this editor after the apply no longer stands where the
  // operation left it, so "again" / "more" / "the one I just moved" would act on a position the user has since changed.
  for (const [itemId, expected] of Object.entries(last?.afterPoses ?? {})) {
    const item = byId.get(itemId);
    if (!item) { if (view.versionMatches) continue; return { ...view, stale: { reason: 'ITEM_DELETED', itemId } }; }
    if (Math.hypot(item.position.x - expected.x, item.position.z - expected.z) > POSE_EPS_M || angleDiff(item.rotationY, expected.rotationY) > POSE_EPS_RAD) {
      return { ...view, stale: { reason: 'POSE_CHANGED', itemId } };
    }
  }
  return view;
}

// -- the digest the chat model reads (inside get_my_design) -----------------------------------------------------------------------------

export interface ItemLabel { itemId: string; name: string; category?: string }
export interface InteractionDigest {
  designVersion: number;
  currentVersion: number;
  /** True when the design changed since the context was recorded and something it names was deleted or moved: do not rely on `lastApplied`. */
  stale?: { reason: StaleReason; itemId: string };
  selected: ItemLabel[];
  /** The previous movement: the last operation that was APPLIED. Proposed, previewing, rejected and undone operations are never it. */
  lastApplied: { operationId: string; target: ItemLabel[]; reference: ItemLabel[]; kind?: string; direction?: string; amount?: string; frame?: string; achievedM?: number; canonicalDestination?: CanonicalDestination[]; extraConstraints?: string[] } | null;
  /** Open operations (not applied yet): context only, never a previous movement. */
  pending: { operationId: string; status: OperationStatus; kind?: string; target: ItemLabel[]; reference: ItemLabel[] }[];
}

export function interactionDigest(context: InteractionContext, currentVersion: number, items: readonly { id: string; position: { x: number; z: number }; rotationY: number }[], labelOf: (itemId: string) => ItemLabel | undefined): InteractionDigest {
  const view = interactionViewOf(context, currentVersion, items);
  const labels = (ids: readonly string[]) => ids.flatMap((itemId) => { const label = labelOf(itemId); return label ? [label] : []; });
  const last = lastAppliedOperation(context);
  return {
    designVersion: context.designVersion, currentVersion, ...(view.stale ? { stale: view.stale } : {}),
    selected: labels(context.selectedItemIds),
    lastApplied: last ? {
      operationId: last.id, target: labels(last.targetIds), reference: labels(view.lastReference),
      ...(last.kind ? { kind: last.kind } : {}), ...(last.direction ? { direction: last.direction } : {}), ...(last.amount ? { amount: last.amount } : {}),
      ...(last.canonicalDestination ? { canonicalDestination: last.canonicalDestination } : {}),
      ...(last.extraConstraints ? { extraConstraints: last.extraConstraints } : {}),
      ...(last.frame ? { frame: last.frame } : {}), ...(last.achievedM !== undefined ? { achievedM: last.achievedM } : {}),
    } : null,
    pending: pendingOperations(context).map((operation) => ({ operationId: operation.id, status: operation.status, ...(operation.kind ? { kind: operation.kind } : {}), target: labels(operation.targetIds), reference: labels(operation.referenceIds) })),
  };
}

// -- follow-up: "more", "less", "reverse", "repeat" -------------------------------------------------------------------------------------

export const FOLLOW_UP_MODES = ['more', 'less', 'reverse', 'repeat'] as const;
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number];

const OPPOSITE: Readonly<Record<string, string>> = {
  left: 'right', right: 'left', forward: 'backward', backward: 'forward', north: 'south', south: 'north', east: 'west', west: 'east',
  toward: 'away', away: 'toward', closer: 'farther', farther: 'closer', near: 'farther',
};
const isAmount = (value: string | undefined): value is ComparativeAmount => !!value && (COMPARATIVE_AMOUNTS as readonly string[]).includes(value);
const isDirection = (value: string | undefined): value is DisplacementDirection => !!value && (DISPLACEMENT_DIRECTIONS as readonly string[]).includes(value);

export type FollowUpFailure = { error: 'FOLLOW_UP_UNSUPPORTED'; reason: string };
export type FollowUpResult = { ok: true; hint: DestinationHint } | ({ ok: false } & FollowUpFailure);

/**
 * The structured destination of a follow-up, derived ONLY from the last applied operation and the mode:
 *  - repeat  = the same operation (same kind / direction / frame / amount);
 *  - more    = the same direction, amount `userAmount` or 'little';
 *  - less    = the opposite direction, amount `userAmount` or 'slight';
 *  - reverse = the opposite direction, the same amount.
 * Kinds the follow-up cannot carry (between, an absolute distance, unknown) are refused, never approximated.
 */
export function followUpHintOf(op: InteractionOperation, mode: FollowUpMode, userAmount?: ComparativeAmount): FollowUpResult {
  const fail = (reason: string): FollowUpResult => ({ ok: false, error: 'FOLLOW_UP_UNSUPPORTED', reason });
  const kind = op.kind?.toLowerCase();
  const reference = op.referenceIds.length === 1 ? op.referenceIds[0] : undefined;
  // What the operation did, as one direction word: closer / farther / near, or a displacement direction.
  let word: string;
  let frame: DisplacementFrame | undefined;
  if (kind === 'closer' || kind === 'farther' || kind === 'near') word = kind;
  else if ((kind === 'displacement' || kind === undefined) && isDirection(op.direction)) { word = op.direction; frame = op.frame ?? frameOfDirection(op.direction); }
  else return fail(`kind ${kind ?? 'unknown'} cannot be followed up`);
  if (frame === 'reference' || word === 'closer' || word === 'farther' || word === 'near') {
    if (!reference) return fail('the previous movement had no single reference item');
  } else if (op.referenceIds.length) return fail('a view or world direction must not carry a reference');

  const opAmount = isAmount(op.amount) ? op.amount : undefined;
  // No amount word: a displacement's distance is what the operation achieved (never parsed from an amount string).
  const opDistance = !opAmount && op.achievedM !== undefined && op.achievedM > 0 ? Math.round(op.achievedM * 1000) / 1000 : undefined;
  const same = mode === 'repeat' || mode === 'more';
  const next = same ? word : OPPOSITE[word];
  if (!next) return fail(`no opposite of ${word}`);
  // near has no direction: "more" of it is closer, "repeat" is near again.
  const outWord = word === 'near' && mode === 'more' ? 'closer' : next;
  const amount: ComparativeAmount | undefined = mode === 'more' ? (userAmount ?? 'little') : mode === 'less' ? (userAmount ?? 'slight') : (userAmount ?? opAmount);
  const distanceM = (mode === 'repeat' || mode === 'reverse') && !userAmount && (frame !== undefined || word === 'toward' || word === 'away') ? opDistance : undefined;

  const isComparative = outWord === 'closer' || outWord === 'farther' || outWord === 'near';
  const hint: DestinationHint = isComparative
    ? { kind: outWord as 'closer' | 'farther' | 'near', referenceId: reference!, ...(outWord !== 'near' && amount ? { amount } : {}) }
    : { kind: 'displacement', direction: outWord as DisplacementDirection, frame: frame ?? frameOfDirection(outWord as DisplacementDirection),
        ...(frame === 'reference' ? { referenceId: reference! } : {}), ...(distanceM !== undefined ? { distanceM } : { amount: amount ?? 'default' }) };
  const inconsistent = hint.kind === 'displacement' ? destinationInconsistency(hint as CanonicalDestination) : undefined;
  if (inconsistent) return fail(`inconsistent follow-up (${inconsistent})`);
  return { ok: true, hint };
}

const OPENING_PLACEHOLDER = '\u0000opening';

export function operationReferenceIds(op: InteractionOperation): string[] {
  return op.canonicalDestination ? canonicalReferenceIds(op.canonicalDestination) : op.referenceIds;
}

/** Keep all clauses. A directional follow-up needs a single clause that can supply the direction. */
export function followUpDestinationOf(op: InteractionOperation, mode: FollowUpMode, amount?: ComparativeAmount):
  { ok: true; destination: CanonicalDestination[] } | ({ ok: false } & FollowUpFailure) {
  const clauses = op.canonicalDestination;
  if (!clauses) {
    const result = followUpHintOf(op, mode, amount);
    return result.ok ? { ok: true, destination: canonicalOfHint(result.hint) } : result;
  }
  // FIX-01 Part 5: facing / beside / against_wall are states, not movements: there is no "a bit more" and no opposite. Refused explicitly
  // (never mapped through the displacement rules below). `rotate` is the one new kind with a follow-up: repeat the same turn, or reverse it.
  if (clauses.some((clause) => clause.kind === 'facing' || clause.kind === 'beside' || clause.kind === 'against_wall' || clause.kind === 'in_front_of' || clause.kind === 'corner' || clause.kind === 'opposite' || clause.kind === 'away_from_wall')) {
    return { ok: false, error: 'FOLLOW_UP_UNSUPPORTED', reason: 'The previous request placed the item relative to a reference or a wall; a follow-up cannot adjust it.' };
  }
  const rotates = clauses.filter((clause) => clause.kind === 'rotate');
  if (rotates.length) {
    if (clauses.length !== 1 || amount) return { ok: false, error: 'FOLLOW_UP_UNSUPPORTED', reason: 'A follow-up can only repeat or reverse a plain rotation.' };
    const [turn] = rotates;
    if (mode === 'repeat') return { ok: true, destination: clauses };
    if (mode === 'reverse' && turn?.kind === 'rotate') return { ok: true, destination: [{ kind: 'rotate', deg: -turn.deg }] };
    return { ok: false, error: 'FOLLOW_UP_UNSUPPORTED', reason: 'A rotation cannot be made more or less; repeat or reverse it.' };
  }
  if (mode === 'repeat' && !amount) return { ok: true, destination: clauses };

  const directional = clauses.filter((clause): clause is SpatialDestination => clause.kind !== 'between' && clause.kind !== 'distance' && clause.kind !== 'facing' && clause.kind !== 'beside' && clause.kind !== 'against_wall' && clause.kind !== 'rotate');
  const [clause] = directional;
  if (directional.length !== 1 || !clause) {
    return { ok: false, error: 'FOLLOW_UP_UNSUPPORTED', reason: 'The previous movement does not identify a single direction to adjust.' };
  }
  // FIX-01 Part 7: a wall opening is the reference: the hint machinery works on one reference id, so a placeholder stands for the opening and is swapped back.
  const openingId = (clause as { openingId?: string }).openingId;
  const result = followUpHintOf({
    ...op, kind: clause.kind, referenceIds: openingId !== undefined ? [OPENING_PLACEHOLDER] : canonicalReferenceIds([clause]),
    direction: clause.kind === 'displacement' ? clause.direction : undefined,
    frame: clause.kind === 'displacement' ? clause.frame : undefined,
    amount: 'amount' in clause ? clause.amount : undefined, achievedM: undefined,
  }, mode, amount);
  if (!result.ok) return result;
  const [hinted] = canonicalOfHint(result.hint);
  const adjusted = hinted && openingId !== undefined && 'referenceId' in hinted && hinted.referenceId === OPENING_PLACEHOLDER
    ? ((({ referenceId: _drop, ...rest }) => ({ ...rest, openingId }))(hinted) as unknown as CanonicalDestination) : hinted;
  if (!adjusted) return { ok: false, error: 'FOLLOW_UP_UNSUPPORTED', reason: 'The adjusted movement is incomplete.' };
  const replacement = mode === 'reverse' && !amount && clause.kind === 'displacement' && adjusted.kind === 'displacement' && clause.distanceM !== undefined
    ? { ...adjusted, amount: undefined, distanceM: clause.distanceM }
    : adjusted;
  return { ok: true, destination: clauses.map((entry) => entry === clause ? replacement : entry) };
}
