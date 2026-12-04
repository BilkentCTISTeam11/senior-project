import type { ComparativeAmount, DisplacementDirection, DisplacementFrame, SpatialDestination } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { analyseBrief, fallbackFromBrief, type MoveFallback, type RelationLike } from './intent-safety';

/**
 * AI-30 Y2: env `AI_TARGETED_MOVE` (default off) enables the whole targeted move: the chat tool fields (`moveTargets`, `moveItemIds`,
 * `moveReference`, `moveReferenceItemId`), the server referent resolver (target-resolver.ts) and the lock (`enforceTargetedLock`), which the
 * propose service only lets run for a request that carries `moveItemIds`. It is independent of `AI_SEATING_GROUPS`, which gates only the
 * seating generator. Same reader style as `seatingGroupsEnabled`: 1/true/on.
 */
export const targetedMoveEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => ['1', 'true', 'on'].includes((env.AI_TARGETED_MOVE ?? '').trim().toLowerCase());

/** A targeted move names a handful of items; more than this is a rearrange of the room. */
export const MOVE_ITEM_IDS_MAX = 8;

/**
 * AI-29 targeted move: the ids of the items a rearrange may move when the user named specific existing items ("move the armchair next
 * to the other armchair"): the named items plus everything resting on them (a lamp on a moved table travels with it). Every other
 * item is fixed. Pure; ids that are not in the scene are ignored (the service refuses them before the pipeline runs).
 */
export function targetedMoveIds(items: readonly Pick<PlacedItem, 'id' | 'parentItemId'>[], ids: readonly string[] | undefined): Set<string> | null {
  if (!ids?.length) return null;
  const moved = new Set(items.filter((i) => ids.includes(i.id)).map((i) => i.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const i of items) if (i.parentItemId && moved.has(i.parentItemId) && !moved.has(i.id)) { moved.add(i.id); grew = true; }
  }
  return moved;
}

/** The fixed reference item of a targeted move, identified by its request-local `eN` alias. */
export interface TargetedReference { alias: string; category: string; /** the moved items are of this category too ("the other armchair") */ sameCategory: boolean }

/**
 * Server-made line appended to the A5 brief of a targeted move so the relations stay on the named items (aliases are request-local).
 * A resolved reference tells A5 which fixed item the user means.
 */
export function targetedBriefNote(brief: string, movedAliases: readonly string[], reference?: TargetedReference | null): string {
  const moved = movedAliases.join(', ');
  const destination = reference ? ` The request refers to the fixed item ${reference.alias} (${reference.sameCategory ? 'the other ' : ''}${reference.category}). Use that alias for the requested spatial relation.` : '';
  return `${brief}\n[Targeted move: only ${moved} may move; every other item stays exactly where it is and is only a reference. Place ${moved} as the request says, relative to those fixed items.${destination}]`;
}

/** What the analyser WOULD have suggested for an answer without a destination clause (defined with the analyser, re-exported here). */
export type { MoveFallback } from './intent-safety';

/**
 * S1.3 W1: the STRUCTURED destination of a follow-up request ("a bit more", "undo that, the other way"), derived by the chat tool from the
 * last APPLIED operation and the follow-up mode (`interaction-context.ts`). It is positive authorisation from structured model intent, never
 * from a phrase: the pipeline turns it into an explicit destination clause for the target. `referenceId` is an item id of the design.
 */
export interface DestinationHint {
  kind: 'closer' | 'farther' | 'near' | 'displacement';
  referenceId?: string;
  direction?: DisplacementDirection;
  frame?: DisplacementFrame;
  amount?: ComparativeAmount;
  /** displacement only; replaces `amount` (exactly one of the two). */
  distanceM?: number;
}

/** The explicit destination clause of a hint (the reference id replaced by its request-local alias), or undefined when the reference cannot be named. */
export function destinationClauseOf(hint: DestinationHint, aliasOf: (itemId: string) => string | undefined): SpatialDestination | undefined {
  const reference = hint.referenceId === undefined ? undefined : aliasOf(hint.referenceId);
  if (hint.referenceId !== undefined && reference === undefined) return undefined;
  if (hint.kind === 'near') return reference === undefined ? undefined : { kind: 'near', referenceId: reference };
  if (hint.kind === 'closer' || hint.kind === 'farther') {
    return reference === undefined ? undefined : { kind: hint.kind, referenceId: reference, ...(hint.amount ? { amount: hint.amount } : {}) };
  }
  return { kind: 'displacement', ...(hint.direction ? { direction: hint.direction } : {}), ...(hint.frame ? { frame: hint.frame } : {}),
    ...(reference !== undefined ? { referenceId: reference } : {}), ...(hint.distanceM !== undefined ? { distanceM: hint.distanceM } : hint.amount ? { amount: hint.amount } : {}) };
}

/** Positional fields a structured destination replaces (a non-positional `facing` stays). */
const POSITIONAL_FIELDS = ['zone', 'centeredOn', 'beside', 'against', 'under', 'above', 'onSurface', 'onWindow'] as const;
/** The relation with exactly this destination clause: the structured hint is authoritative over the model's own positional hints. */
export function withDestination<R extends RelationLike>(relation: R, clause: SpatialDestination): R {
  const rest: Record<string, unknown> = { ...relation };
  for (const field of POSITIONAL_FIELDS) delete rest[field];
  return { ...rest, destination: [clause] } as unknown as R;
}

/**
 * S1.2 compatibility analyser for an A5 answer WITHOUT a destination clause. Since S1.3 it NEVER creates a clause: a missing movement
 * clause is not permission to move. What it would have suggested is kept as a DIAGNOSTIC only (`assessTargetedIntent().suggested`).
 * Rules of the suggestion (unchanged): (1) only NON-negated clauses; never against a prohibition of the same brief; (2) a brief with a
 * number and unit is the model's; (3) closer / farther need exactly one of the two; (4) a vague amount word picks the amount
 * (`intent-vocabulary.ts`); (5) a bare view direction maps to a displacement and is never combined with a comparative.
 */
export const intentFallbackOf = (brief: string): MoveFallback | undefined => fallbackFromBrief(brief);

/** True when the brief negates a movement ("yaklaştırma", "not closer", "leave it where it is"): no implied proximity or movement may be added for it. */
export const negatedMoveBrief = (brief: string): boolean => analyseBrief(brief).negated;

/** Compatibility for old A5 answers to simple comparative briefs with a server-resolved reference. */
export function comparativeMoveOf(brief: string): 'closer' | 'farther' | undefined {
  const fallback = intentFallbackOf(brief);
  return fallback && fallback.kind !== 'displacement' ? fallback.kind : undefined;
}

const POSE_EPS = 1e-9;
const samePose = (a: PlacedItem, b: PlacedItem) =>
  Math.abs(a.position.x - b.position.x) <= POSE_EPS && Math.abs(a.position.y - b.position.y) <= POSE_EPS && Math.abs(a.position.z - b.position.z) <= POSE_EPS
  && Math.abs(a.rotationY - b.rotationY) <= POSE_EPS && a.anchor === b.anchor && a.wallIndex === b.wallIndex && a.parentItemId === b.parentItemId;

/**
 * Final invariant of a targeted move: every item that is not a target (or resting on one) has exactly its input pose, and is still
 * there. Anything the pipeline changed or dropped is put back from the input; `restored` lists those ids (empty = invariant held),
 * so the caller can log it. The restored scene still goes through the normal validation afterwards.
 */
export function enforceTargetedLock(input: SceneDocument, output: SceneDocument, targeted: ReadonlySet<string>): { scene: SceneDocument; restored: string[] } {
  const restored: string[] = [];
  const out = new Map(output.items.map((item) => [item.id, item]));
  for (const original of input.items) {
    if (targeted.has(original.id)) continue;
    const now = out.get(original.id);
    if (!now || !samePose(original, now)) { restored.push(original.id); out.set(original.id, original); }
  }
  if (!restored.length) return { scene: output, restored };
  const order = new Map(input.items.map((item, index) => [item.id, index]));
  const kept = output.items.map((item) => out.get(item.id)!);
  const added = restored.filter((id) => !output.items.some((item) => item.id === id)).map((id) => out.get(id)!);
  return { scene: { ...output, items: [...kept, ...added].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)) }, restored };
}
