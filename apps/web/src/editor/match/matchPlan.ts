import { effectiveAnchor, type CapturedObject, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { capturedEditFor, capturedPermissions, createLevelIndex, MATCH_PLACEMENT_CAP, effectiveCapturedObjects, type LevelIndex } from '@keyif/scene-engine';
import { withCapturedEdit } from '../capturedEdits';
import type { EditorProduct } from '../editor.api';
import { guestsOf } from '../guests';
import { buildMatchedItem, type MatchBlockReason } from './matchPlacement';
import type { MatchDesignDecisions, MatchEntry, MatchProposal, MatchTier } from './matchTypes';

/**
 * M9-4 P1c, the pure planner (spec 3.3, 4.1, 5.2). Nothing here reads a store, a clock or a network.
 *
 * `AUTO_APPLY_TIERS` is the one switch for what an editor may place by itself on a fresh design. The matcher produces an AUTO entry only when the owner
 * approved a per-family threshold table with `autoApply` (P1d-2, the owner's own test accounts, photo basis); otherwise this path never fires; `approximate` CHOOSE entries are never in it (spec rule 1).
 */
export const AUTO_APPLY_TIERS: readonly MatchTier[] = ['AUTO'];

/** A fresh design: nothing but the default ceiling spots of a new room, no replaced scan, no match claim or review yet. */
export function isFreshDesign(scene: Pick<SceneDocument, 'items' | 'lighting' | 'capturedEdits'>, decisions?: MatchDesignDecisions): boolean {
  const defaults = new Set(scene.lighting.defaultSpotIds ?? []);
  if (!scene.items.every((item) => defaults.has(item.id))) return false;
  if (scene.capturedEdits?.some((edit) => edit.replacedByItemId)) return false;
  return !decisions || (!decisions.applied && Object.keys(decisions.entries).length === 0);
}

export const matchedItemIds = (scene: Pick<SceneDocument, 'items'>): string[] =>
  scene.items.filter((item) => item.origin === 'MATCH').map((item) => item.id);

// ───────────────────────────── rows (the sheet's model) ─────────────────────────────

export type RowKind = 'question' | 'choose' | 'generic' | 'keep';
/**
 * `open` needs a decision; `placed` is a MATCH item the user has not reviewed ("Önerildi"); `reviewed` a placed one that was accepted
 * or swapped; `userPlaced` a scan the user replaced themselves; `kept` / `hidden` / `answered` follow the review decisions.
 */
export type RowState = 'open' | 'placed' | 'reviewed' | 'userPlaced' | 'kept' | 'hidden' | 'answered';

export interface MatchRow {
  key: string;
  /** The first entry (sorted by id): carries the candidates and the question. */
  entry: MatchEntry;
  /** Every captured object the row stands for (a group, plus curtain boxes merged into the leader). */
  entries: MatchEntry[];
  kind: RowKind;
  state: RowState;
  /** The MATCH or user items that replaced the row's objects. */
  itemIds: string[];
}

const rowKind = (e: MatchEntry): RowKind => (e.kind === 'question' ? 'question' : e.tier === 'CHOOSE' || e.tier === 'AUTO' ? 'choose' : e.tier === 'GENERIC' ? 'generic' : 'keep');

function stateOf(row: Pick<MatchRow, 'entries' | 'entry'>, scene: SceneDocument, decisions: MatchDesignDecisions | undefined): { state: RowState; itemIds: string[] } {
  const itemIds: string[] = [];
  let match = 0;
  let user = 0;
  let hidden = 0;
  for (const e of row.entries) {
    const edit = capturedEditFor(scene, e.capturedId);
    const item = edit?.replacedByItemId ? scene.items.find((i) => i.id === edit.replacedByItemId) : undefined;
    if (item) {
      if (!itemIds.includes(item.id)) itemIds.push(item.id);
      if (item.origin === 'MATCH') match++;
      else user++;
    } else if (edit?.hidden) hidden++;
  }
  const d = decisions?.entries[row.entry.capturedId]?.state;
  if (match > 0) return { state: d === 'accepted' || d === 'swapped' ? 'reviewed' : 'placed', itemIds };
  if (user > 0) return { state: 'userPlaced', itemIds };
  if (hidden === row.entries.length) return { state: 'hidden', itemIds };
  if (d === 'kept') return { state: 'kept', itemIds };
  if (d === 'answered') return { state: 'answered', itemIds };
  return { state: 'open', itemIds };
}

const ORDER: Record<RowState, number> = { open: 1, answered: 1, placed: 3, reviewed: 3, userPlaced: 4, kept: 5, hidden: 5 };
const KIND_ORDER: Record<RowKind, number> = { question: 0, choose: 1, generic: 2, keep: 3 };

/**
 * One row per group (curtain boxes merged into a leader fold into the leader's row). Entries of objects that are no longer in the room
 * or were hidden in the room, and `kitchen-config` entries (out of scope), are dropped. Sorted: questions, choices, placed, generic, keep.
 */
export function buildRows(proposal: MatchProposal, room: Pick<RoomDocument, 'capturedObjects'>, scene: SceneDocument, decisions?: MatchDesignDecisions): MatchRow[] {
  const alive = new Map<string, CapturedObject>(room.capturedObjects.filter((o) => o.visible).map((o) => [o.id, o]));
  const usable = proposal.entries.filter((e) => e.kind !== 'kitchen-config' && alive.has(e.capturedId));
  const byId = new Map(usable.map((e) => [e.capturedId, e]));
  const byKey = new Map<string, MatchEntry[]>();
  for (const e of usable) {
    const leader = e.mergedInto && byId.has(e.mergedInto) ? byId.get(e.mergedInto)! : e;
    const key = leader.kind === 'question' || !leader.groupId ? `e:${leader.capturedId}` : `g:${leader.groupId}`;
    const list = byKey.get(key) ?? [];
    list.push(e);
    byKey.set(key, list);
  }
  const rows: MatchRow[] = [];
  for (const [key, entries] of byKey) {
    entries.sort((a, b) => (a.mergedInto ? 1 : 0) - (b.mergedInto ? 1 : 0) || (a.capturedId < b.capturedId ? -1 : 1));
    const entry = entries[0]!;
    const base = { key, entry, entries, kind: rowKind(entry) };
    rows.push({ ...base, ...stateOf(base, scene, decisions) });
  }
  return rows.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || ORDER[a.state] - ORDER[b.state] || (a.key < b.key ? -1 : 1));
}

/** Rows that still ask the user for something (the banner's count). */
export const openRows = (rows: readonly MatchRow[]): MatchRow[] => rows.filter((r) => r.state === 'open' && (r.kind === 'question' || r.kind === 'choose'));

// ───────────────────────────── apply ─────────────────────────────

export type MatchSkipReason = 'gone' | 'guests' | 'replaced' | 'edited' | 'anchor' | 'limit' | 'blocked' | 'noProduct' | MatchBlockReason;

export interface MatchPick {
  entry: MatchEntry;
  productId: string;
}

export interface MatchApplyPlan {
  scene: SceneDocument;
  placed: { capturedId: string; itemId: string }[];
  skipped: { capturedId: string; reason: MatchSkipReason }[];
}

export interface MatchApplyContext {
  room: RoomDocument;
  scene: SceneDocument;
  products: Readonly<Record<string, EditorProduct>>;
  newId: () => string;
  /** True when `after` has a BLOCK issue that `before` did not (the caller owns validation). */
  blocksNew: (before: SceneDocument, after: SceneDocument) => boolean;
  /** A tap on a row may replace a scan the user edited (moved or recoloured); an automatic apply never does. */
  allowEdited?: boolean;
  index?: LevelIndex;
}

const allowedAnchorsOf = (p: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>) => p.allowedAnchors ?? [p.anchorType];

/**
 * The scene after placing every pick, one item per captured object, plus what was skipped and why. A pick that cannot be placed (the
 * object is gone or replaced already, edited by the user, the product does not allow the anchor or has no model, the plan limit, a
 * floor-level refusal, a new BLOCK issue) is skipped and the others continue. A merged curtain run places one item (at the run's
 * centre) and its other boxes point at it.
 */
export function planMatchApply(ctx: MatchApplyContext, picks: readonly MatchPick[]): MatchApplyPlan {
  const { room, products } = ctx;
  const index = ctx.index ?? createLevelIndex(room);
  let scene = ctx.scene;
  const placed: MatchApplyPlan['placed'] = [];
  const skipped: MatchApplyPlan['skipped'] = [];
  const skip = (capturedId: string, reason: MatchSkipReason) => skipped.push({ capturedId, reason });
  const roomObjects = new Map(room.capturedObjects.map((o) => [o.id, o]));
  // A row tap on an object the user moved places at its effective pose (the move applied); `colorHex` is deliberately not carried over.
  const effective = new Map(effectiveCapturedObjects(room, ctx.scene).map((o) => [o.id, o]));
  const done = new Set<string>();
  for (const { entry, productId } of picks) {
    if (done.has(entry.capturedId)) continue;
    const object = effective.get(entry.capturedId) ?? roomObjects.get(entry.capturedId);
    const product = products[productId];
    if (!object || !roomObjects.get(object.id)?.visible) { skip(entry.capturedId, 'gone'); continue; }
    if (!capturedPermissions(object).replace) { skip(object.id, 'anchor'); continue; }
    if (!product || !product.asset?.glbUrl || product.available === false || product.isBundle) { skip(object.id, 'noProduct'); continue; }
    const edit = capturedEditFor(scene, object.id);
    if (edit?.replacedByItemId && scene.items.some((i) => i.id === edit.replacedByItemId)) { skip(object.id, 'replaced'); continue; }
    // A box the user hid is never placed over; a moved or recoloured one only by an explicit row tap.
    if (edit?.hidden || (!ctx.allowEdited && (edit?.move || edit?.colorHex))) { skip(object.id, 'edited'); continue; }
    // The scanned anchor (the box never changes anchor here), like `capturedReplaceRefusal`.
    if (!allowedAnchorsOf(product).includes(effectiveAnchor(object))) { skip(object.id, 'anchor'); continue; }
    // Matcher placements do not use the plan quota (owner decision 2026-11-14); the per-design cap of MATCH items is the abuse limit.
    if (scene.items.filter((i) => i.origin === 'MATCH').length >= MATCH_PLACEMENT_CAP) { skip(object.id, 'limit'); continue; }
    const built = buildMatchedItem(room, scene, product, object, { index, ...(entry.place ? { at: { x: entry.place.x, z: entry.place.z } } : {}) });
    if (!built.ok) { skip(object.id, built.reason); continue; }
    const item = { id: ctx.newId(), ...built.item };
    const next = withCapturedEdit({ ...scene, items: [...scene.items, item] }, object.id, { replacedByItemId: item.id });
    if (ctx.blocksNew(scene, next)) { skip(object.id, 'blocked'); continue; }
    scene = next;
    placed.push({ capturedId: object.id, itemId: item.id });
    done.add(object.id);
    // A curtain run: the boxes merged into this leader disappear behind its one item.
    for (const memberId of entry.place?.members ?? []) {
      if (memberId === object.id || !roomObjects.has(memberId)) continue;
      // The schema allows one replacing item per scan only (`index.ts:851`): the other boxes of the run are hidden, not replaced.
      scene = withCapturedEdit(scene, memberId, { hidden: true });
      done.add(memberId);
    }
  }
  return { scene, placed, skipped };
}

/** The automatic path: the top candidate of every entry whose tier is in `tiers` (today none). */
export function autoPicks(proposal: MatchProposal, tiers: readonly MatchTier[] = AUTO_APPLY_TIERS): MatchPick[] {
  return proposal.entries.flatMap((entry) => (entry.kind === 'replace' && !entry.approximate && tiers.includes(entry.tier) && entry.candidates[0] ? [{ entry, productId: entry.candidates[0].productId }] : []));
}

/**
 * The picks of one row for a product: a group places every member with it (members share candidates, spec 11.6); merged curtain
 * boxes are placed by their leader.
 */
export function rowPicks(row: MatchRow, productId: string): MatchPick[] {
  return row.entries.filter((e) => !e.mergedInto).map((entry) => ({ entry, productId }));
}

/** The picks of "Tümünü yerleştir": the top candidate of every open choice row. */
export function choosePicks(rows: readonly MatchRow[], available: (productId: string) => boolean = () => true): MatchPick[] {
  return rows.flatMap((r) => {
    const top = r.state === 'open' && r.kind === 'choose' ? r.entry.candidates.find((c) => available(c.productId)) : undefined;
    return top ? rowPicks(r, top.productId) : [];
  });
}

// ───────────────────────────── revert ─────────────────────────────

export interface MatchRevertPlan {
  scene: SceneDocument;
  removed: string[];
  /** Of the removed items, how many the user had confirmed or swapped himself (the confirmation says so: "siz seçtiğiniz"). */
  chosen: number;
  /** Surface guests (the user's own tap on a chip): never removed. */
  keptSurface: number;
  /** MATCH items left alone because products sit on them. */
  keptGuests: number;
  /** The scanned object each removed item stood for (to record `reverted` and to restore the decisions on "Geri al"). */
  capturedIds: string[];
}

/**
 * "Tümünü geri al" (the owner's one action): removes EVERY MATCH item that replaced a scanned box, the ones the user tapped included, clears their
 * scan replacements and un-hides the boxes of a merged curtain run. Left alone: items that carry products (the user's own, named in the
 * confirmation) and surface guests. `only` (a row's "Kutuya dön" or the banner's "Geri al") removes exactly those items. `remove` is the store's item
 * removal (lighting entries, fixtures, replacements); it is injected so this stays pure.
 */
export function planMatchRevert(
  ctx: {
    scene: SceneDocument;
    proposal: MatchProposal | null;
    decisions: MatchDesignDecisions | undefined;
    remove: (scene: SceneDocument, ids: ReadonlySet<string>) => SceneDocument;
  },
  only?: readonly string[],
): MatchRevertPlan {
  const { scene } = ctx;
  const capturedOf = new Map<string, string>();
  for (const edit of scene.capturedEdits ?? []) if (edit.replacedByItemId) capturedOf.set(edit.replacedByItemId, edit.capturedId);
  const removed: string[] = [];
  let chosen = 0;
  let keptSurface = 0;
  let keptGuests = 0;
  for (const id of only ?? matchedItemIds(scene)) {
    const item = scene.items.find((i) => i.id === id);
    if (!item || item.origin !== 'MATCH') continue;
    // A surface guest (MATCH, owner decision 2026-11-15) replaces no scanned object: it comes from the user's own tap (a keyed chip, state accepted),
    // so neither the bulk revert nor a row's "Kutuya dön" removes it.
    if (!capturedOf.has(id) && item.anchor === 'SURFACE' && item.parentItemId !== undefined) { if (!only) keptSurface++; continue; }
    // Products the user put on a matched item are never removed with it (neither by the bulk revert nor by a row's "Kutuya dön").
    if (guestsOf(scene, id).length > 0) { keptGuests++; continue; }
    const state = ctx.decisions?.entries[capturedOf.get(id) ?? '']?.state;
    if (state === 'accepted' || state === 'swapped') chosen++;
    removed.push(id);
  }
  const capturedIds = removed.flatMap((id) => (capturedOf.has(id) ? [capturedOf.get(id)!] : []));
  if (removed.length === 0) return { scene, removed, chosen, keptSurface, keptGuests, capturedIds };
  let next = ctx.remove(scene, new Set(removed));
  const entries = new Map((ctx.proposal?.entries ?? []).map((e) => [e.capturedId, e]));
  for (const id of removed) {
    const leader = capturedOf.get(id);
    for (const memberId of (leader && entries.get(leader)?.place?.members) || []) {
      if (memberId !== leader && capturedEditFor(next, memberId)?.hidden) next = withCapturedEdit(next, memberId, { hidden: undefined });
    }
  }
  return { scene: next, removed, chosen, keptSurface, keptGuests, capturedIds };
}
