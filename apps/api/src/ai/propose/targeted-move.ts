import { isDeepStrictEqual } from 'node:util';
import { COMPARATIVE_AMOUNTS, DISPLACEMENT_DIRECTIONS, DISPLACEMENT_FRAMES, destinationInconsistency, frameOfDirection, type ComparativeAmount, type DisplacementDirection, type CanonicalDestination, type DisplacementFrame, type SpatialDestination } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { analyseBrief, canonicalProhibitionVeto, fallbackFromBrief, type MoveFallback, type RelationLike } from './intent-safety';
import { canonicalQuantityCheck, type IntentRecovery } from './semantic-contract';

/**
 * AI-30 Y2: env `AI_TARGETED_MOVE` (default ON when unset; 0 / false / off disables) enables the whole targeted move: the chat tool fields (`moveTargets`, `moveItemIds`,
 * `moveReference`, `moveReferenceItemId`), the server referent resolver (target-resolver.ts) and the lock (`enforceTargetedLock`), which the
 * propose service only lets run for a request that carries `moveItemIds`. It is independent of `AI_SEATING_GROUPS`, which gates only the
 * seating generator. Same reader style as `seatingGroupsEnabled`: 1/true/on.
 */
export const targetedMoveEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => {
  const value = (env.AI_TARGETED_MOVE ?? '').trim().toLowerCase();
  return value === '' || ['1', 'true', 'on'].includes(value); // owner decision 2026-12-09: on unless set; 0 / false / off (anything else) is the kill switch
};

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

// -- S1.4 W1: the CANONICAL destination ------------------------------------------------------------------------------------------------

/**
 * S1.4: the ONE structured representation of where a targeted move goes. The chat model states it as slot-referenced flat clauses
 * (`DestinationSlotClause`, refs `ref1` / `ref2` = the resolved `moveReference(s)`), the chat tool resolves the slots to real scene item
 * ids and produces `canonicalDestination` (engine `SpatialDestination[]`, 1-2 clauses). A follow-up fills the SAME structure from the last
 * applied operation (`canonicalOfHint`); the legacy `destinationHint` is only a wire-compatible spelling of a one-clause canonical.
 * `referenceId` / `otherReferenceId` are item ids of FIXED items (never a moved item or one resting on it).
 * Not expressible here (so the model omits `destination` and the arrangement step A5 reads the note): centeredOn an item or a zone,
 * beside / against / under / on a surface, facing, a corner.
 */
export const CANONICAL_DESTINATION_MAX = 2;
export const PLAN_SLOT_KINDS = ['closer', 'farther', 'near', 'distance', 'displacement', 'between'] as const;
export const DESTINATION_SLOT_KINDS = [...PLAN_SLOT_KINDS, 'facing', 'beside', 'against_wall', 'rotate', 'in_front_of', 'corner', 'opposite', 'away_from_wall'] as const;
/** FIX-01 Part 6: the slot kinds only the targeted executor can realise (chat refuses them with DESTINATION_UNSUPPORTED while it is not `on`). */
export const EXECUTOR_ONLY_SLOT_KINDS = ['facing', 'beside', 'against_wall', 'rotate', 'in_front_of', 'corner', 'opposite', 'away_from_wall'] as const;
export const SLOT_WALL_SELECTORS = ['nearest', 'behind', 'opposite-window', 'opposite-door'] as const;
export const DESTINATION_SLOT_REFS = ['ref1', 'ref2'] as const;
export type DestinationSlotRef = (typeof DESTINATION_SLOT_REFS)[number];
export interface DestinationSlotClause {
  kind: (typeof DESTINATION_SLOT_KINDS)[number];
  ref?: DestinationSlotRef; otherRef?: 'ref2';
  distanceM?: number; direction?: DisplacementDirection; frame?: DisplacementFrame; amount?: ComparativeAmount;
  /**
   * ONE free member for the kinds that need a value (the provider caps optional parameters, so side / wall / deg share it; the server parses it
   * strictly and refuses anything else): beside = `left` | `right` (only when the user said sol / sağ, else omit) | `both` ("iki yanına": exactly two moved items, one per side); against_wall = the editor's
   * 1-based wall number, `nearest` or `behind` (omit = nearest); rotate = the signed degrees as a number text ("90", "-45"), 1 <= |deg| < 360.
   */
  arg?: string;
}
/**
 * The flat clause the chat tool takes (strict: an unknown member is an INVALID_TOOL_INPUT, never silently dropped).
 * The provider caps optional parameters at 20 and `arg` (FIX-01 Part 6) needed one: `frame` is no longer a model-facing member because it has
 * exactly one legal value (the one `frameOfDirection` derives). A call that still names that value (every archived call does) is accepted and
 * the member is dropped; any other value stays and is refused as an unknown member.
 */
const dropDerivedMembers = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const clause = { ...(value as Record<string, unknown>) };
  if (clause.kind === 'displacement' && typeof clause.direction === 'string' && (DISPLACEMENT_DIRECTIONS as readonly string[]).includes(clause.direction)
    && clause.frame === frameOfDirection(clause.direction as DisplacementDirection)) delete clause.frame;
  return clause;
};
/** The slot clause schema for a kind list: the full list (parsing) or, with the targeted executor not `on`, the plan kinds only (what the tool advertises). */
export const makeDestinationSlotClauseSchema = (kinds: readonly [string, ...string[]]) => z.preprocess(dropDerivedMembers, z.object({
  kind: z.enum(kinds as [(typeof DESTINATION_SLOT_KINDS)[number], ...(typeof DESTINATION_SLOT_KINDS)[number][]]),
  ref: z.enum(DESTINATION_SLOT_REFS).optional(), otherRef: z.literal('ref2').optional(),
  distanceM: z.number().finite().positive().max(100).optional(),
  direction: z.enum(DISPLACEMENT_DIRECTIONS).optional(), amount: z.enum(COMPARATIVE_AMOUNTS).optional(),
  arg: z.string().trim().min(1).max(16).optional(),
}).strict());
export const DestinationSlotClauseSchema = makeDestinationSlotClauseSchema(DESTINATION_SLOT_KINDS);
/** Short phrases of spatial constraints the model could not express as a clause (carried with a destination; the pipeline then needs A5). */
export const EXTRA_CONSTRAINTS_MAX = 4;
export const ExtraConstraintsSchema = z.array(z.string().trim().min(1).max(60)).min(1).max(EXTRA_CONSTRAINTS_MAX);
/** The user's own chat message, verbatim (the model's `note` is not it). */
export const USER_REQUEST_MAX = 2000;

export type CanonicalFailure = { ok: false; error: 'DESTINATION_SLOT_UNRESOLVED' | 'DESTINATION_INVALID' | 'DESTINATION_CONTRADICTORY'; reason: string };
export type CanonicalResult = { ok: true; destination: CanonicalDestination[] } | CanonicalFailure;
/**
 * FIX-01 Part 7: a slot reference that is a WALL OPENING (door / window of `room.openings`) is carried in the `refs` list as `opening:<id>`
 * (the prefix starts with a NUL character, which no item id contains). `canonicalFromSlots` turns it into `openingId`; the kinds with no opening form refuse it.
 */
export const OPENING_REF_PREFIX = '\u0000opening:';
export const openingRef = (openingId: string): string => `${OPENING_REF_PREFIX}${openingId}`;
export const isOpeningRef = (ref: string): boolean => ref.startsWith(OPENING_REF_PREFIX);
/** Chat-time resolution of what the user did not state (see the engine's `resolveBesideSide` / `resolveAgainstWall`); `undefined` = nothing fits. */
export interface SlotResolver {
  side(referenceId: string, named: 'left' | 'right' | undefined): 'left' | 'right' | undefined;
  /** The free sides of an item reference for the FIRST moved item (several items: used to pick `both` or the one free side). */
  freeSides?(referenceId: string): ('left' | 'right')[];
  /** The side of a wall opening (seen from inside facing it); same rules as `side`. */
  openingSide?(openingId: string, named: 'left' | 'right' | undefined): 'left' | 'right' | undefined;
  wall(which: 'nearest' | 'behind' | 'opposite-window' | 'opposite-door'): number | undefined;
  /** Number of walls of the room (a wall number past it is invalid). */
  wallCount: number;
  /** More than one item moves: an unstated side / wall cannot be resolved (one answer per item would be needed). */
  several?: boolean;
  /** Number of items that move; exactly two with `beside` and no stated side means `both` (one per side). */
  count?: number;
}
const bad = (error: CanonicalFailure['error'], reason: string): CanonicalFailure => ({ ok: false, error, reason });

/** Members a kind may carry (anything else is refused, never dropped). */
const SLOT_MEMBERS: Readonly<Record<DestinationSlotClause['kind'], readonly (keyof Omit<DestinationSlotClause, 'kind'>)[]>> = {
  closer: ['ref', 'amount', 'distanceM'], farther: ['ref', 'amount', 'distanceM'], near: ['ref'], distance: ['ref', 'distanceM'],
  displacement: ['ref', 'direction', 'frame', 'amount', 'distanceM'], between: ['ref', 'otherRef'],
  facing: ['ref'], beside: ['ref', 'arg'], against_wall: ['arg'], rotate: ['arg'], in_front_of: ['ref', 'distanceM'], corner: [], opposite: ['ref'], away_from_wall: ['distanceM'],
};

/**
 * Slot clauses -> engine clauses, with `refs` = the resolved reference item ids in slot order ([ref1, ref2?]). Deterministic, no
 * reading of words. closer / farther WITH a metric distance are the displacement toward / away from that reference (the engine has no
 * metric closer); the clause is spelled exactly as a follow-up spells it. A missing slot, a member the kind does not take, a clause the
 * engine finds inconsistent or two clauses that cancel out is a failure (the model asks), never a repair.
 */
export function canonicalFromSlots(clauses: readonly DestinationSlotClause[], refs: readonly string[], resolver?: SlotResolver): CanonicalResult {
  if (!clauses.length || clauses.length > CANONICAL_DESTINATION_MAX) return bad('DESTINATION_INVALID', `1 to ${CANONICAL_DESTINATION_MAX} clauses`);
  const slot = (name: DestinationSlotRef | 'ref2' | undefined): string | CanonicalFailure => {
    if (name === undefined) return bad('DESTINATION_INVALID', 'a reference slot is missing');
    const itemId = refs[name === 'ref1' ? 0 : 1];
    return itemId ?? bad('DESTINATION_SLOT_UNRESOLVED', `${name} names no resolved reference (give moveReference / moveReferences)`);
  };
  const out: CanonicalDestination[] = [];
  for (const clause of clauses) {
    const given = (Object.keys(clause) as (keyof DestinationSlotClause)[]).filter((key) => key !== 'kind' && clause[key] !== undefined);
    const extra = given.filter((key) => !(SLOT_MEMBERS[clause.kind] as readonly string[]).includes(key));
    if (extra.length) return bad('DESTINATION_INVALID', `${clause.kind} does not take ${extra.join(', ')}`);
    let next: CanonicalDestination;
    if (clause.kind === 'rotate') {
      if (clause.arg === undefined) return bad('DESTINATION_INVALID', 'rotate needs arg = the degrees');
      const deg = /^[+-]?\d{1,3}(\.\d{1,3})?$/.test(clause.arg) ? Number(clause.arg) : Number.NaN;
      if (!Number.isFinite(deg) || Math.abs(deg) < 1 || Math.abs(deg) >= 360) return bad('DESTINATION_INVALID', 'rotate needs arg = degrees with 1 <= |deg| < 360');
      next = { kind: 'rotate', deg };
    } else if (clause.kind === 'against_wall') {
      const wall: number | (typeof SLOT_WALL_SELECTORS)[number] | undefined = clause.arg === undefined ? 'nearest' : /^\d{1,2}$/.test(clause.arg) ? Number(clause.arg)
        : (SLOT_WALL_SELECTORS as readonly string[]).includes(clause.arg) ? (clause.arg as (typeof SLOT_WALL_SELECTORS)[number]) : undefined;
      if (wall === undefined) return bad('DESTINATION_INVALID', 'against_wall needs arg = a wall number, nearest, behind, opposite-window or opposite-door');
      let wallIndex: number | undefined;
      if (typeof wall === 'number') {
        if (wall < 1 || (resolver && wall > resolver.wallCount)) return bad('DESTINATION_INVALID', resolver ? `the room has ${resolver.wallCount} walls, not ${wall}` : 'wall numbers start at 1');
        wallIndex = wall - 1;
      } else {
        if (!resolver) return bad('DESTINATION_SLOT_UNRESOLVED', `against_wall "${wall}" needs the room to resolve`);
        wallIndex = resolver.wall(wall);
        if (wallIndex === undefined) return bad('DESTINATION_INVALID', resolver.several ? `several items move: give the wall number as arg (a "${wall}" wall is per item)` : `no wall can hold the item (${wall})`);
      }
      next = { kind: 'against_wall', wallIndex };
    } else if (clause.kind === 'beside') {
      const reference = slot(clause.ref);
      if (typeof reference !== 'string') return reference;
      if (clause.arg !== undefined && clause.arg !== 'left' && clause.arg !== 'right' && clause.arg !== 'both') return bad('DESTINATION_INVALID', 'beside needs arg = left, right or both (or omit it)');
      const named = clause.arg as 'left' | 'right' | 'both' | undefined;
      // Exactly two moved items and no stated side: one per side when both sides are free; the ONE free side for both (they stand beside each other); none: refused.
      const pair = !named && resolver?.several && resolver.count === 2 && !isOpeningRef(reference) ? (resolver.freeSides?.(reference) ?? ['left', 'right']) : undefined;
      if (pair && !pair.length) return bad('DESTINATION_INVALID', 'neither side of the reference is free inside the room: use near instead of beside');
      const side = named ?? (pair ? (pair.length === 2 ? 'both' as const : pair[0]) : undefined) ?? (resolver ? (isOpeningRef(reference) ? resolver.openingSide?.(reference.slice(OPENING_REF_PREFIX.length), undefined) : resolver.side(reference, undefined)) : undefined);
      if (!side) return bad(resolver ? 'DESTINATION_INVALID' : 'DESTINATION_SLOT_UNRESOLVED', resolver ? (resolver.several ? 'several items move: give arg left or right (a side cannot be picked for each)' : 'neither side of the reference is free inside the room: use near {ref} instead of beside') : 'beside needs a side');
      next = isOpeningRef(reference) ? { kind: 'beside', openingId: reference.slice(OPENING_REF_PREFIX.length), side } : { kind: 'beside', referenceId: reference, side };
    } else if (clause.kind === 'away_from_wall') {
      if (clause.distanceM === undefined) return bad('DESTINATION_INVALID', 'away_from_wall needs distanceM');
      next = { kind: 'away_from_wall', distanceM: clause.distanceM };
    } else if (clause.kind === 'corner') {
      next = { kind: 'corner' }; // the nearest convex corner the item fits in; users never see corner numbers
    } else if (clause.kind === 'opposite') {
      const reference = slot(clause.ref);
      if (typeof reference !== 'string') return reference;
      if (isOpeningRef(reference)) return bad('DESTINATION_INVALID', 'opposite takes an item, not a door or window');
      next = { kind: 'opposite', referenceId: reference };
    } else if (clause.kind === 'in_front_of') {
      const reference = slot(clause.ref);
      if (typeof reference !== 'string') return reference;
      if (clause.distanceM !== undefined && clause.distanceM > 3) return bad('DESTINATION_INVALID', 'in_front_of takes a gap of at most 3 m');
      next = { kind: 'in_front_of', ...(isOpeningRef(reference) ? { openingId: reference.slice(OPENING_REF_PREFIX.length) } : { referenceId: reference }), ...(clause.distanceM !== undefined ? { gapM: clause.distanceM } : {}) };
    } else if (clause.kind === 'facing') {
      const reference = slot(clause.ref);
      if (typeof reference !== 'string') return reference;
      next = isOpeningRef(reference) ? { kind: 'facing', openingId: reference.slice(OPENING_REF_PREFIX.length) } : { kind: 'facing', referenceId: reference };
    } else if (clause.kind === 'displacement') {
      if (!clause.direction) return bad('DESTINATION_INVALID', 'displacement needs a direction');
      const frame = clause.frame ?? frameOfDirection(clause.direction);
      let referenceId: string | undefined;
      if (clause.ref !== undefined) { const r = slot(clause.ref); if (typeof r !== 'string') return r; referenceId = r; }
      const openingId = referenceId !== undefined && isOpeningRef(referenceId) ? referenceId.slice(OPENING_REF_PREFIX.length) : undefined;
      if (openingId !== undefined) referenceId = undefined;
      next = { kind: 'displacement', direction: clause.direction, frame, ...(referenceId !== undefined ? { referenceId } : {}), ...(openingId !== undefined ? { openingId } : {}),
        ...(clause.distanceM !== undefined ? { distanceM: clause.distanceM } : {}), ...(clause.amount ? { amount: clause.amount } : {}) };
    } else {
      const reference = slot(clause.ref);
      if (typeof reference !== 'string') return reference;
      const opening = isOpeningRef(reference) ? reference.slice(OPENING_REF_PREFIX.length) : undefined;
      if (opening !== undefined && (clause.kind === 'between' || clause.kind === 'distance')) return bad('DESTINATION_INVALID', `${clause.kind} takes items, not a door or window`);
      if (clause.kind === 'between') {
        const other = slot(clause.otherRef);
        if (typeof other !== 'string') return other;
        if (isOpeningRef(other)) return bad('DESTINATION_INVALID', 'between takes items, not a door or window');
        if (other === reference) return bad('DESTINATION_INVALID', 'between needs two different references');
        next = { kind: 'between', referenceId: reference, otherReferenceId: other };
      } else if (clause.kind === 'near') next = opening !== undefined ? { kind: 'near', openingId: opening } : { kind: 'near', referenceId: reference };
      else if (clause.kind === 'distance') {
        if (clause.distanceM === undefined) return bad('DESTINATION_INVALID', 'distance needs distanceM');
        next = { kind: 'distance', referenceId: reference, distanceM: clause.distanceM };
      } else if (clause.distanceM !== undefined) {
        if (clause.amount) return bad('DESTINATION_INVALID', `${clause.kind} takes a distance or an amount, not both`);
        next = { kind: 'displacement', direction: clause.kind === 'closer' ? 'toward' : 'away', frame: 'reference', ...(opening !== undefined ? { openingId: opening } : { referenceId: reference }), distanceM: clause.distanceM };
      } else next = { kind: clause.kind, ...(opening !== undefined ? { openingId: opening } : { referenceId: reference }), ...(clause.amount ? { amount: clause.amount } : {}) };
    }
    const inconsistent = destinationInconsistency(next);
    if (inconsistent) return bad('DESTINATION_INVALID', inconsistent);
    out.push(next);
  }
  const refOf = (c: CanonicalDestination) => ('referenceId' in c && c.referenceId !== undefined ? c.referenceId : 'openingId' in c && c.openingId !== undefined ? openingRef(c.openingId) : undefined);
  const wants = (kind: string, id: string | undefined) => id !== undefined && out.some((c) => c.kind === kind && refOf(c) === id);
  for (const c of out) {
    if ((c.kind === 'closer' && wants('farther', refOf(c))) || (c.kind === 'near' && wants('farther', refOf(c)))) return bad('DESTINATION_CONTRADICTORY', 'closer and farther of the same item');
  }
  return { ok: true, destination: out };
}

/** The canonical (one-clause) form of a follow-up / legacy hint: the same structure `canonicalFromSlots` makes (item ids, not aliases). */
export const canonicalOfHint = (hint: DestinationHint): SpatialDestination[] => {
  const clause = destinationClauseOf(hint, (itemId) => itemId);
  return clause ? [clause] : [];
};

/**
 * FIX-01 Part 6: a turn the user asked for (`rotate`) cannot be combined with a clause that decides the final facing itself (`facing`,
 * `against_wall`) or with a second `rotate`: the two would fight over the same rotation. Refused, never reconciled.
 */
/**
 * FIX-01 Part 9: the kinds that fix the item's EXACT final position (in_front_of, corner, opposite, beside, against_wall) cannot be combined: each
 * generates its own poses, so two of them would leave no pose that satisfies both (and the search budget would go on nothing). At most one.
 */
export const positionConflict = (destination: readonly CanonicalDestination[]): boolean =>
  destination.filter((c) => c.kind === 'in_front_of' || c.kind === 'corner' || c.kind === 'opposite' || c.kind === 'beside' || c.kind === 'against_wall').length > 1;

export const turningConflict = (destination: readonly CanonicalDestination[]): boolean => {
  // every clause that fixes the final rotation (the executor treats `beside` as an exact pose too): more than one fights over it
  return destination.filter((c) => c.kind === 'rotate' || c.kind === 'facing' || c.kind === 'against_wall' || c.kind === 'beside' || c.kind === 'opposite' || c.kind === 'corner').length > 1;
};

/** Every item id a canonical destination names. */
export const canonicalReferenceIds = (destination: readonly CanonicalDestination[]): string[] =>
  [...new Set(destination.flatMap((c) => ('referenceId' in c && c.referenceId !== undefined ? [c.referenceId] : []).concat('otherReferenceId' in c ? [c.otherReferenceId] : [])))];

/** FIX-01 Part 7: every wall-opening id a canonical destination names (never an item id). */
export const canonicalOpeningIds = (destination: readonly CanonicalDestination[]): string[] =>
  [...new Set(destination.flatMap((c) => ('openingId' in c && c.openingId !== undefined ? [c.openingId] : [])))];

/** A view-frame clause cannot be measured without the request's camera heading (the pipeline recovers when it is absent). */
export const canonicalNeedsHeading = (destination: readonly CanonicalDestination[]): boolean =>
  destination.some((c) => c.kind === 'displacement' && (c.frame ?? (c.direction ? frameOfDirection(c.direction) : undefined)) === 'view');

/**
 * S1.4 deterministic, VETO-ONLY validation of a canonical destination against the user's own words. It never creates or changes a clause.
 *  - quantities: a number+unit in the request must be matched by every metric `distanceM` (CONTRADICTORY otherwise) and needs one
 *    (MISSING_QUANTITY otherwise);
 *  - authorisation: a stop / keep cue or a prohibition the clause violates (notCloser vs closer ...) is PROHIBITED_BY_USER; an
 *    unscoped negation is AMBIGUOUS_INSTRUCTION. `keepItemIds` scopes the brief's "do not move X" to those objects.
 * `userRequest` absent: no veto (nothing to compare against). Precedence: prohibition before quantity (acting against "no" is worse).
 */
export function canonicalVeto(args: { userRequest: string | undefined; destination: readonly CanonicalDestination[]; keepItemIds?: readonly string[] | undefined }): IntentRecovery | undefined {
  if (!args.userRequest?.trim()) return undefined;
  return canonicalProhibitionVeto(args.userRequest, args.destination, { scopedKeep: !!args.keepItemIds?.length }) ?? canonicalQuantityCheck(args.userRequest, args.destination);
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

/**
 * Final invariant of a targeted move: every non-target item retains its complete original record, and no existing item disappears.
 * Anything the pipeline changed or dropped is put back from the input; `restored` lists those ids (empty = invariant held),
 * so the caller can log it. The restored scene still goes through the normal validation afterwards.
 */
export function enforceTargetedLock(input: SceneDocument, output: SceneDocument, targeted: ReadonlySet<string>): { scene: SceneDocument; restored: string[] } {
  const restored: string[] = [];
  const out = new Map(output.items.map((item) => [item.id, item]));
  for (const original of input.items) {
    const now = out.get(original.id);
    if (!now || (!targeted.has(original.id) && !isDeepStrictEqual(original, now))) { restored.push(original.id); out.set(original.id, original); }
  }
  if (!restored.length) return { scene: output, restored };
  const order = new Map(input.items.map((item, index) => [item.id, index]));
  const kept = output.items.map((item) => out.get(item.id)!);
  const added = restored.filter((id) => !output.items.some((item) => item.id === id)).map((id) => out.get(id)!);
  return { scene: { ...output, items: [...kept, ...added].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)) }, restored };
}
