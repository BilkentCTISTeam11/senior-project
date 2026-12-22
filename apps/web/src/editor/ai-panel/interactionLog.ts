/**
 * S1.3: the conversation lifecycle of targeted moves, as the chat tool needs it. The model answers "a little more", "move it back",
 * "the other chair" from this, never from its own memory: every chat message of the open design carries an `InteractionContext`
 * (the design version, the editor selection and the last 5 move operations with their lifecycle).
 *
 * Lifecycle of one card (key = the card's outcome key):
 *   shown -> 'proposed' ; partial preview waiting for Approve / Reject -> 'previewing' ; applied -> 'applied' (with the poses the moved
 *   items ended in) ; Reject / discard / failed -> 'rejected' ; the apply undone (the card's Undo or the global undo) -> 'undone'
 *   (and back to 'applied' on a redo). 'rejected' and 'proposed' are never reported as applied.
 *
 * Session only: nothing here is persisted. The scenes (`before`/`after`) are held only to recognise an undo; they are never sent.
 *
 * designVersion = the editor's saved design version (`editor.version`, the same value a proposal carries as `baseVersion`).
 * `appliedAtVersion` = the first saved version that holds the apply: an apply is unsaved when it happens (the editor is dirty), so it
 * is resolved when the context is built, after `saveOpenDesignBeforeChat` flushed the save; while the editor is still dirty (the save
 * failed, read-only) it is left out, so the server never reads an unsaved apply as part of the version it sees.
 */
import { create } from 'zustand';
import type { SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import type { AiIntentOutcome, CanonicalClause, PlanProposalWire } from '../ai/ai.types';

export type OperationStatus = 'proposed' | 'previewing' | 'applied' | 'rejected' | 'undone';
export interface InteractionOperation {
  id: string;
  status: OperationStatus;
  kind?: string;
  targetIds: string[];
  referenceIds: string[];
  canonicalDestination?: CanonicalClause[];
  extraConstraints?: string[];
  direction?: string;
  amount?: string;
  frame?: 'view' | 'world' | 'reference';
  achievedM?: number;
  appliedAtVersion?: number;
  afterPoses?: Record<string, { x: number; z: number; rotationY: number }>;
}
export interface InteractionContext {
  designId: string;
  designVersion: number;
  selectedItemIds: string[];
  operations: InteractionOperation[];
}
/** What a rearrange card says about itself (the chat placement's move fields). */
export interface DestinationHintLike { kind: string; referenceId?: string; direction?: string; frame?: string; amount?: string; distanceM?: number }
/**
 * S2.3: one action of a coordinated plan in the operation group (client side only). The context the server reads has ONE operation per card
 * (targets, references, the common kind, poses of every moved item); the per-action detail stays here so the card and the tests can read it.
 */
export interface PlanGroupAction {
  actionId: string;
  targetId: string;
  referenceIds: string[];
  kind?: string;
  achievedM?: number;
  afterPose?: { x: number; z: number; rotationY: number };
}
export interface CardMove {
  designId: string;
  /** S2.3: the actions of a coordinated plan (one operation group; absent for a single targeted move). */
  group?: readonly { actionId: string; targetId: string; referenceIds: readonly string[]; kind?: string }[];
  targetIds: readonly string[];
  referenceIds?: readonly string[];
  hint?: DestinationHintLike;
  canonicalDestination?: readonly CanonicalClause[];
  extraConstraints?: readonly string[];
}

export const MAX_OPERATIONS = 5;
const MAX_ENTRIES = 40;

interface Entry {
  key: string;
  designId: string;
  seq: number;
  op: InteractionOperation;
  /** The scenes either side of the apply (undo recognition only; never sent). */
  before: SceneDocument | null;
  after: SceneDocument | null;
  versionPending: boolean;
  /** S2.3: the plan's per-action record (see `PlanGroupAction`). */
  group?: PlanGroupAction[];
}
interface LogState {
  entries: Entry[];
  seq: number;
}
export const useInteractionLog = create<LogState>(() => ({ entries: [], seq: 0 }));

const FRAMES = ['view', 'world', 'reference'] as const;
const asFrame = (value: unknown): InteractionOperation['frame'] => (FRAMES as readonly unknown[]).includes(value) ? value as InteractionOperation['frame'] : undefined;
/** The server's strict bounds per field (kind 40, direction 20, amount 40): a longer value is left out, never cut. */
const bounded = (value: string | undefined, max: number) => (value && value.length <= max ? value : undefined);
const AMOUNT_WORDS: ReadonlySet<string> = new Set(['slight', 'little', 'default', 'significant']);

/** `card:<id>` -> `<id>`: the operation id the server sees is the chat message id of the card. */
const opId = (key: string) => key.replace(/^card:/, '');

function upsert(key: string, move: CardMove | undefined, patch: (entry: Entry) => Entry): void {
  useInteractionLog.setState((state) => {
    const existing = state.entries.find((entry) => entry.key === key);
    if (!existing && !move) return state;
    const base: Entry = existing ?? {
      key, designId: move!.designId, seq: state.seq + 1, before: null, after: null, versionPending: false,
      op: { id: opId(key), status: 'proposed', targetIds: [...move!.targetIds], referenceIds: [...(move!.referenceIds ?? [])] },
    };
    const next = patch(base);
    const entries = existing ? state.entries.map((entry) => entry === existing ? next : entry) : [...state.entries, next];
    return { entries: entries.slice(-MAX_ENTRIES), seq: existing ? state.seq : state.seq + 1 };
  });
}
const withHint = (op: InteractionOperation, hint: DestinationHintLike | undefined): InteractionOperation => {
  if (!hint) return op;
  return {
    ...op,
    ...(op.kind === undefined && bounded(hint.kind, 40) ? { kind: hint.kind } : {}),
    ...(op.direction === undefined && bounded(hint.direction, 20) ? { direction: hint.direction } : {}),
    // Only the contract's amount words travel as `amount`; a metric distance is carried by `achievedM` (S1.3 contract), never as text.
    ...(op.amount === undefined && hint.amount !== undefined && AMOUNT_WORDS.has(hint.amount) ? { amount: hint.amount } : {}),
    ...(op.frame === undefined && asFrame(hint.frame) ? { frame: asFrame(hint.frame) } : {}),
  };
};
/** What the engine reported for the first moved item (the kind the engine ran, its direction / frame, how far it got). */
const withOutcome = (op: InteractionOperation, outcome: AiIntentOutcome | undefined): InteractionOperation => {
  const item = outcome?.items[0];
  if (!item) return op;
  return {
    ...op,
    ...(op.kind === undefined && bounded(item.operation, 40) ? { kind: item.operation } : {}),
    ...(bounded(item.direction, 20) ? { direction: item.direction } : {}),
    ...(asFrame(item.frame) ? { frame: asFrame(item.frame) } : {}),
    ...(Number.isFinite(item.achievedM) ? { achievedM: item.achievedM } : {}),
    // A "now back" / "again" repeats the distance actually moved: the server reads it from achievedM (S1.3 contract).
  };
};
const withMove = (op: InteractionOperation, move: CardMove | undefined): InteractionOperation => move ? withHint({
  ...op,
  targetIds: [...move.targetIds],
  referenceIds: [...(move.referenceIds ?? [])],
  ...(move.canonicalDestination ? { canonicalDestination: move.canonicalDestination.map((clause) => ({ ...clause })) } : {}),
  ...(move.extraConstraints ? { extraConstraints: [...move.extraConstraints] } : {}),
}, move.hint) : op;

const REFERENCES_MAX = 4;
/** The operation of a coordinated plan card: every action's target and reference, the kind when every action shares one. */
function planMoveOf(designId: string, plan: PlanProposalWire): CardMove | null {
  const targetIds = [...new Set(plan.actions.map((action) => action.targetId))];
  if (targetIds.length === 0) return null;
  const refsOf = (action: PlanProposalWire['actions'][number]) => [...new Set(action.destination.flatMap((clause) => [clause.referenceId, clause.otherReferenceId].filter((id): id is string => id !== undefined)))];
  const group = plan.actions.map((action) => ({ actionId: action.id, targetId: action.targetId, referenceIds: refsOf(action), ...(bounded(action.destination[0]?.kind, 40) ? { kind: action.destination[0]!.kind } : {}) }));
  const referenceIds = [...new Set(group.flatMap((action) => action.referenceIds))].filter((id) => !targetIds.includes(id)).slice(0, REFERENCES_MAX);
  return { designId, targetIds, referenceIds, group };
}

/**
 * S2.3: a plan card records ONE operation for all its actions. What one engine item reports (kind / direction / frame / distance of the
 * FIRST item) cannot stand for several actions, so the operation keeps only what is common: the kind when every action shares it, the
 * distance only for a single action. Each action's own kind, achievedM and final pose are kept in the group.
 */
function withGroup(entry: Entry, move: CardMove, outcome: AiIntentOutcome | undefined, after: SceneDocument | null): Entry {
  if (!move.group) return entry;
  const kinds = new Set(move.group.map((action) => action.kind));
  const common = kinds.size === 1 ? [...kinds][0] : undefined;
  const { kind: _kind, direction: _direction, frame: _frame, achievedM: _achievedM, amount: _amount, ...rest } = entry.op;
  const single = move.group.length === 1 ? outcome?.items.find((item) => item.itemId === move.group![0]!.targetId) : undefined;
  const op: InteractionOperation = { ...rest, ...(common ? { kind: common } : {}), ...(single && Number.isFinite(single.achievedM) ? { achievedM: single.achievedM } : {}) };
  const group = move.group.map((action): PlanGroupAction => {
    const item = outcome?.items.find((candidate) => candidate.itemId === action.targetId);
    const pose = posesOf(after, [action.targetId])?.[action.targetId];
    return { actionId: action.actionId, targetId: action.targetId, referenceIds: [...action.referenceIds], ...(action.kind ? { kind: action.kind } : {}),
      ...(item && Number.isFinite(item.achievedM) ? { achievedM: item.achievedM } : {}), ...(pose ? { afterPose: pose } : {}) };
  });
  return { ...entry, op, group };
}
/** S2.3: the per-action record of a plan card's operation (undefined for a single targeted move or an unknown card). */
export function operationGroupOf(key: string): readonly PlanGroupAction[] | undefined {
  return useInteractionLog.getState().entries.find((entry) => entry.key === key)?.group?.map((action) => ({ ...action, referenceIds: [...action.referenceIds] }));
}

/** Shared by the chat receipt and editor execution so both record the same references and clauses. */
export function cardMoveOf(card: {
  designId: string;
  planProposal?: PlanProposalWire;
  moveItemIds?: readonly string[];
  moveReferenceItemId?: string;
  moveReferenceItemIds?: readonly string[];
  destinationHint?: DestinationHintLike;
  canonicalDestination?: readonly CanonicalClause[];
  extraConstraints?: readonly string[];
}): CardMove | null {
  if (card.planProposal) return planMoveOf(card.designId, card.planProposal);
  if (!card.moveItemIds?.length) return null;
  const referenceIds = card.canonicalDestination
    ? [...new Set(card.canonicalDestination.flatMap((clause) =>
        [clause.referenceId, clause.otherReferenceId].filter((id): id is string => id !== undefined)))]
    : card.moveReferenceItemIds ?? [card.moveReferenceItemId ?? card.destinationHint?.referenceId].filter((id): id is string => id !== undefined);
  return {
    designId: card.designId, targetIds: card.moveItemIds, referenceIds,
    hint: card.canonicalDestination?.[0] ?? card.destinationHint,
    canonicalDestination: card.canonicalDestination, extraConstraints: card.extraConstraints,
  };
}

/** The card was shown (a fresh chat answer): it is only proposed. A card that is already further along keeps its state. */
export function markProposed(key: string, move: CardMove): void {
  upsert(key, move, (entry) => entry.op.status === 'proposed' ? { ...entry, op: withMove(entry.op, move) } : entry);
}
/** A partial result waits as a preview: nothing is changed in the scene yet. */
export function markPreviewing(key: string, move: CardMove, outcome?: AiIntentOutcome): void {
  upsert(key, move, (entry) => withGroup({ ...entry, op: withOutcome(withMove({ ...entry.op, status: 'previewing' }, move), outcome) }, move, outcome, null));
}
/** The move is applied; `before` / `after` are the editor scenes either side of the one undo step. */
export function markApplied(key: string, move: CardMove, scenes: { before: SceneDocument | null; after: SceneDocument | null }, outcome?: AiIntentOutcome): void {
  upsert(key, move, (entry) => {
    const op = withOutcome(withMove({ ...entry.op, status: 'applied' }, move), outcome);
    const applied = { ...entry, before: scenes.before, after: scenes.after, versionPending: true, op: { ...op, afterPoses: posesOf(scenes.after, op.canonicalDestination ? [...op.targetIds, ...op.referenceIds] : op.targetIds) } };
    return withGroup(applied, move, outcome, scenes.after);
  });
}
/** Rejected, discarded or failed: nothing was applied. A card that was already applied is not touched (an undo is `markUndone`). */
export function markRejected(key: string, move?: CardMove): void {
  upsert(key, move, (entry) => entry.op.status === 'applied' || entry.op.status === 'undone' ? entry : { ...entry, op: { ...withMove(entry.op, move), status: 'rejected' } });
}
/** The apply was undone. */
export function markUndone(key: string): void {
  upsert(key, undefined, (entry) => entry.op.status === 'applied' ? { ...entry, versionPending: false, op: { ...entry.op, status: 'undone' } } : entry);
}
export function resetInteractionLog(): void { useInteractionLog.setState({ entries: [], seq: 0 }); }

/** The pose of each target in the scene (the applied scene for an apply); items the scene no longer holds are left out. */
export function posesOf(scene: SceneDocument | null, ids: readonly string[]): Record<string, { x: number; z: number; rotationY: number }> | undefined {
  if (!scene) return undefined;
  const poses: Record<string, { x: number; z: number; rotationY: number }> = {};
  for (const id of ids) {
    const item = scene.items.find((candidate) => candidate.id === id);
    if (item) poses[id] = { x: item.position.x, z: item.position.z, rotationY: item.rotationY };
  }
  return Object.keys(poses).length > 0 ? poses : undefined;
}

/**
 * The context of the open design for the next chat message, or `undefined` when the editor does not hold that design (no version to
 * report). Call it AFTER `saveOpenDesignBeforeChat`, so `designVersion` is the version that already holds the applied moves.
 */
export function buildInteractionContext(designId: string | undefined): InteractionContext | undefined {
  if (!designId) return undefined;
  const editor = useEditorStore.getState();
  if (editor.designId !== designId || !editor.scene) return undefined;
  // An apply not yet part of a saved version gets the version that holds it as soon as the editor is saved (nothing unsaved is left).
  if (!editor.dirty) {
    useInteractionLog.setState((state) => state.entries.some((entry) => entry.versionPending && entry.designId === designId)
      ? { entries: state.entries.map((entry) => entry.versionPending && entry.designId === designId ? { ...entry, versionPending: false, op: { ...entry.op, appliedAtVersion: editor.version } } : entry) }
      : state);
  }
  const operations = useInteractionLog.getState().entries
    .filter((entry) => entry.designId === designId)
    .sort((a, b) => a.seq - b.seq)
    .slice(-MAX_OPERATIONS)
    .map(({ op }) => ({ ...op, targetIds: [...op.targetIds], referenceIds: [...op.referenceIds],
      ...(op.canonicalDestination ? { canonicalDestination: op.canonicalDestination.map((clause) => ({ ...clause })) } : {}),
      ...(op.extraConstraints ? { extraConstraints: [...op.extraConstraints] } : {}) }));
  return { designId, designVersion: editor.version, selectedItemIds: editor.selectedId ? [editor.selectedId] : [], operations };
}

/**
 * Undo / redo recognition, from the editor's history: an applied card whose `after` scene moved to the redo stack was undone (the card's
 * Undo and the global undo both end there); one that is back in the scene or in the undo stack is applied again (a redo).
 * `after` is an exact scene object, so this never guesses from geometry.
 */
function reconcile(designId: string | null, scene: SceneDocument | null, past: readonly SceneDocument[], future: readonly SceneDocument[]): void {
  const { entries } = useInteractionLog.getState();
  if (!designId || entries.length === 0) return;
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.designId !== designId || !entry.after) return entry;
    const live = scene === entry.after || past.includes(entry.after);
    const restored = Boolean(entry.before) && scene === entry.before;
    if (entry.op.status === 'applied' && !live && (restored || future.includes(entry.after))) { changed = true; return { ...entry, versionPending: false, op: { ...entry.op, status: 'undone' as const } }; }
    if (entry.op.status === 'undone' && live && !restored) { changed = true; return { ...entry, versionPending: true, op: { ...entry.op, status: 'applied' as const } }; }
    return entry;
  });
  if (changed) useInteractionLog.setState({ entries: next });
}
useEditorStore.subscribe((state, prev) => {
  if (state.scene === prev.scene && state.past === prev.past && state.future === prev.future) return;
  reconcile(state.designId, state.scene, state.past, state.future);
});
