import { effectiveAnchor, type CapturedObject, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  candidateOrientation,
  capturedAxisMask,
  capturedEditFor,
  capturedPermissions,
  createLevelIndex,
  effectiveCapturedObjects,
  effectiveProduct,
  frontVeto,
  levelFromShares,
  levelSharesOfFootprint,
  MATCH_PLACEMENT_CAP,
  matchYawClass,
  matchYawContexts,
  normaliseAngle,
  type MatchYawContexts,
  resolveMatchYaw,
  sameYaw,
  type LevelIndex,
  type MatchAxisMask,
} from '@keyif/scene-engine';
import { withCapturedEdit } from '../capturedEdits';
import type { EditorProduct } from '../editor.api';
import { guestsOf } from '../guests';
import { hangMatchedCurtain, hangMatchedCurtainOnNewOpening, type CurtainOpeningKind } from './matchCurtain';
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

/** S1c: the curtain question ("is there a window or a balcony door behind it?"); its answers are `CURTAIN_YES` or `none`. */
export const isCurtainQuestion = (e: Pick<MatchEntry, 'kind' | 'question'>): boolean => e.kind === 'question' && e.question?.key === 'curtain-behind';
export const CURTAIN_YES: readonly string[] = ['window', 'balcony-door'];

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
  // LOW: an answer stored for an entry that is no question any more (a later run bound the curtain to an opening) is ignored.
  // A curtain placed after "Evet" kept its answer on the review mark: after an undo the row is answered again (the answer is not lost).
  const keptAnswer = (d === 'accepted' || d === 'swapped') && isCurtainQuestion(row.entry) && CURTAIN_YES.includes(decisions?.entries[row.entry.capturedId]?.answer ?? '');
  if ((d === 'answered' || keptAnswer) && row.entry.kind === 'question') return { state: 'answered', itemIds };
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

export type MatchSkipReason = 'gone' | 'guests' | 'replaced' | 'edited' | 'anchor' | 'limit' | 'blocked' | 'noProduct' | MatchBlockReason | `opening:${string}`;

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
  /**
   * M9-7a (spec 4.5): the turn the user gave an item this pick replaces, by captured id (see `keepTurns`). It is added to the resolved front
   * yaw, so a product swap in a row keeps a flip or turn the user made.
   */
  keepTurn?: ReadonlyMap<string, number>;
  /**
   * LV-8f-4 (the curtain question answered "Evet"): present only when designed wall openings are available. `answers` maps a curtain-question entry (by captured id) to its
   * answer; such a pick adds a window / balcony door of the curtain span's width to THIS design, then rail and curtain, in the pick's one commit.
   */
  curtainOpenings?: { answers: ReadonlyMap<string, CurtainOpeningKind>; sharedWallIds?: ReadonlySet<string> };
}

/** What the front-direction helpers read: the room, the design's scene, the loaded products and (optionally) one shared batch of contexts (`matchYawContexts`; built per call when absent). */
export interface YawPlanContext {
  room: RoomDocument;
  scene: SceneDocument;
  products: Readonly<Record<string, EditorProduct>>;
  yawContexts?: MatchYawContexts;
}

/**
 * The level an uncorrected DETECTOR FLOOR box stands on, for `buildMatchedItem` (its saved y is 0 whatever it stands on). Unmoved: the matcher's `entry.level`
 * (raised levels only; absent = the room floor, today's path). Moved by the user: the level under the MOVED footprint, with the share rule the hints use, so a box
 * moved onto or off a podium is placed on the level it now stands on (the stale y = 0 is not tested against it).
 */
function levelOfPick(room: RoomDocument, index: LevelIndex, entry: MatchEntry, object: CapturedObject, moved: boolean): { levelId: string | null; y: number } | undefined {
  if (!moved) return entry.level;
  if (object.source !== 'DETECTOR' || object.userCorrected || effectiveAnchor(object) !== 'FLOOR' || index.levels.length === 0) return undefined;
  const fit = levelFromShares(levelSharesOfFootprint(room, { cx: object.position.x, cz: object.position.z, width: object.width, depth: object.depth, rotationY: object.rotationY }, index));
  return { levelId: fit.levelId, y: fit.y };
}

const allowedAnchorsOf = (p: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>) => p.allowedAnchors ?? [p.anchorType];

/**
 * The measured axes of an entry's scanned box. A p1b.4 proposal carries `axisMask` on every DETECTOR entry that has an unmeasured axis; a stale p1b.3 run has none,
 * so for a DETECTOR box the mask is inferred from the box itself (`capturedAxisMask`, the same inference manual replace uses). RoomPlan, manual and corrected boxes: none.
 */
export function entryAxisMask(entry: Pick<MatchEntry, 'capturedId' | 'axisMask'>, room: Pick<RoomDocument, 'capturedObjects' | 'ceilingHeight'>): MatchAxisMask | undefined {
  if (entry.axisMask) return entry.axisMask;
  const raw = room.capturedObjects.find((o) => o.id === entry.capturedId);
  return raw ? capturedAxisMask(raw, room.ceilingHeight) : undefined;
}

/** What the matcher scored for this product on this entry (`direct` / `swapped` / `unknown`), read back from the candidate's size delta. */
function orientationOf(entry: MatchEntry, productId: string, product: EditorProduct, box: { width: number; depth: number }, mask?: MatchAxisMask) {
  const candidate = entry.candidates.find((c) => c.productId === productId);
  return candidate ? candidateOrientation(box, candidate.sizeDeltaCm, product, mask) : ('unknown' as const);
}

/** The front yaw of a pick (M9-7a `resolveMatchYaw`), or undefined when the box is not in the room. The inputs ignore replacement, so it is stable. */
function yawFor(yawContexts: MatchYawContexts, room: RoomDocument, capturedId: string, entry: MatchEntry, product: EditorProduct): number | undefined {
  const yawCtx = yawContexts(capturedId);
  const mask = entryAxisMask(entry, room);
  return yawCtx ? resolveMatchYaw(yawCtx, product, orientationOf(entry, product.id, product, yawCtx.box, mask), mask).rotationY : undefined;
}

/**
 * The scene after placing every pick, one item per captured object, plus what was skipped and why. A pick that cannot be placed (the
 * object is gone or replaced already, edited by the user, the product does not allow the anchor or has no model, the plan limit, a
 * floor-level refusal, a new BLOCK issue) is skipped and the others continue. A merged curtain run places one item (at the run's
 * centre) and its other boxes point at it.
 */
export function planMatchApply(ctx: MatchApplyContext, picks: readonly MatchPick[]): MatchApplyPlan {
  const { room, products } = ctx;
  const index = ctx.index ?? createLevelIndex(room);
  // One batch of front-direction contexts for the whole apply (the effective room and every pose are the same for all picks).
  const yawContexts = matchYawContexts(room, ctx.scene);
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
    // M9-7a: the front direction (a front-less product the matcher scored sideways is turned 90, a fronted one keeps the scan's front). A merged
    // curtain run (`entry.place`) is a wall item: the wall decides its yaw, as before.
    const yaw = entry.place ? undefined : yawFor(yawContexts, room, object.id, entry, product);
    const rotationY = yaw === undefined ? undefined : normaliseAngle(yaw + (ctx.keepTurn?.get(object.id) ?? 0));
    // M9-7b: the level a detector box stands on (its saved y is a structural 0, never an observation). The matcher's `entry.level` is for the box where the scan saw
    // it; a box the user moved (a row tap may place over one) takes the level under its moved footprint instead (owner Q3 (a): a floor item on a raised area stands on it).
    const level = levelOfPick(room, index, entry, object, !!edit?.move);
    const built = buildMatchedItem(room, scene, product, object, {
      index,
      ...(rotationY !== undefined ? { rotationY } : {}),
      ...(entry.place ? { at: { x: entry.place.x, z: entry.place.z } } : {}),
      ...(level ? { level } : {}),
    });
    if (!built.ok) { skip(object.id, built.reason); continue; }
    const item = { id: ctx.newId(), ...built.item };
    // H2: a curtain the matcher bound to a window or door hangs on that opening's rail, made in this same commit when it has none (the validator's rail rule is unchanged).
    const added = { ...scene, items: [...scene.items, item] };
    const openingKind = isCurtainQuestion(entry) ? ctx.curtainOpenings?.answers.get(entry.capturedId) : undefined;
    let hung: SceneDocument;
    if (openingKind) {
      // The answered question: a window / balcony door of the curtain span's width joins THIS design with its rail and the curtain; a refusal skips the whole pick (no window without its curtain).
      const made = hangMatchedCurtainOnNewOpening(room, added, item, product, ctx.newId, { kind: openingKind, width: entry.place?.width ?? object.width, ...(ctx.curtainOpenings?.sharedWallIds ? { sharedWallIds: ctx.curtainOpenings.sharedWallIds } : {}) });
      if (!made.ok) { skip(object.id, `opening:${made.code}`); continue; }
      hung = made.scene;
    } else hung = hangMatchedCurtain(room, added, item, product, ctx.newId) ?? added;
    const next = withCapturedEdit(hung, object.id, { replacedByItemId: item.id });
    if (ctx.blocksNew(scene, next)) { skip(object.id, 'blocked'); continue; }
    scene = next;
    placed.push({ capturedId: object.id, itemId: item.id });
    done.add(object.id);
    // A curtain run: the boxes merged into this leader disappear behind its one item.
    for (const memberId of entry.place?.members ?? []) {
      if (memberId === object.id || !roomObjects.has(memberId)) continue;
      // The schema allows one replacing item per scan only (`index.ts:851`): the other boxes of the run are hidden, not replaced. The hiding is marked with the item,
      // so a revert brings back exactly the boxes this apply hid (never one the user hid before).
      if (!capturedEditFor(scene, memberId)?.hidden) scene = withCapturedEdit(scene, memberId, { hidden: true, hiddenByItemId: item.id });
      done.add(memberId);
    }
    // M9-7b (R5): the second boxes of the same item go with it. Only a twin that is still in the room, visible and untouched by the user (no move, colour, hiding or
    // replacement of its own) is hidden; it comes back with the kept box on every revert, and an undo restores the whole commit.
    for (const twinId of entry.absorbs ?? []) {
      const twin = roomObjects.get(twinId);
      if (!twin?.visible || twinId === object.id || done.has(twinId) || capturedEditFor(scene, twinId)) continue;
      scene = withCapturedEdit(scene, twinId, { hidden: true, hiddenByItemId: item.id });
    }
  }
  return { scene, placed, skipped };
}

/**
 * M9-7a R7 (owner Q2a): a size-AUTO entry of a FRONTED or SEAT product that fits the scanned box only turned sideways is not auto-placed; it stays an
 * open one-tap row. Runs after the AUTO products are loaded (`autoPicks` only decides what to fetch). A pick whose product or box is unknown is kept
 * (`planMatchApply` skips it as before). Group-wide: when one pick of a group is vetoed, every pick of that group is dropped, so a group never splits
 * (the row is `placed` as soon as one member is, and the vetoed members could then not be placed from it).
 */
export function applyFrontVeto(picks: readonly MatchPick[], ctx: YawPlanContext): MatchPick[] {
  const yawContexts = ctx.yawContexts ?? matchYawContexts(ctx.room, ctx.scene);
  const vetoedPick = (pick: MatchPick): boolean => {
    const product = ctx.products[pick.productId];
    const yawCtx = product ? yawContexts(pick.entry.capturedId) : undefined;
    if (!product || !yawCtx) return false;
    const mask = entryAxisMask(pick.entry, ctx.room);
    const orientation = orientationOf(pick.entry, pick.productId, product, yawCtx.box, mask);
    return frontVeto(pick.entry, matchYawClass(yawCtx.box, product), orientation, yawCtx.box, product, mask);
  };
  const flags = picks.map(vetoedPick);
  const groups = new Set(picks.flatMap((p, i) => (flags[i] && p.entry.groupId ? [p.entry.groupId] : [])));
  return picks.filter((p, i) => !flags[i] && !(p.entry.groupId && groups.has(p.entry.groupId)));
}

/**
 * M9-7a (spec 4.5) and review L3: the turn the user gave the items a product swap is about to remove, by captured id, as the value `planMatchApply` adds to the new
 * product's resolved yaw. The user's intent is their ABSOLUTE facing, not a turn relative to what the old product's resolver said: the facing offset they chose is
 * `old.rotationY - box.rotationY - (the old footprint turn)`, and the new product is placed at `box + its own footprint turn + that offset`. So a flip survives "Seç"
 * even when the new product's resolver would decide differently (an R3-flipped sofa turned back to the wall and swapped for a chair stays facing the wall, and is not
 * flipped by a second R3).
 *
 * Nothing is kept (the entry is absent) when the old product is not loaded, when the old item is gone, when the new product is unknown, or when the old item still
 * sits at the box yaw and the resolver's own turn for it was not 180: an item placed before M9-7a was always put at the box yaw, a 90 degree footprint turn at the
 * box yaw cannot be told from one, so neither carries a user turn. A 180 at the box yaw is the user turning an R3-flipped item back, which survives.
 * `scene` is the scene BEFORE the removal.
 */
export function keepTurns(ctx: YawPlanContext, picks: readonly MatchPick[], removeItemIds: readonly string[]): Map<string, number> {
  const turns = new Map<string, number>();
  if (removeItemIds.length === 0) return turns;
  const yawContexts = ctx.yawContexts ?? matchYawContexts(ctx.room, ctx.scene);
  const removed = new Set(removeItemIds);
  for (const edit of ctx.scene.capturedEdits ?? []) {
    if (!edit.replacedByItemId || !removed.has(edit.replacedByItemId)) continue;
    const old = ctx.scene.items.find((i) => i.id === edit.replacedByItemId);
    const pick = picks.find((p) => p.entry.capturedId === edit.capturedId);
    const oldProduct = old ? effectiveProduct(old, ctx.products[old.productId]) : undefined;
    const newProduct = pick ? ctx.products[pick.productId] : undefined;
    const yawCtx = yawContexts(edit.capturedId);
    if (!old || !pick || !oldProduct || !newProduct || !yawCtx) continue;
    const mask = entryAxisMask(pick.entry, ctx.room);
    const before = resolveMatchYaw(yawCtx, oldProduct, orientationOf(pick.entry, oldProduct.id, oldProduct, yawCtx.box, mask), mask);
    if (sameYaw(old.rotationY, before.rotationY)) continue; // the user did not touch it: the new product is resolved on its own
    if (sameYaw(old.rotationY, yawCtx.box.rotationY) && before.turn !== 180) continue;
    const after = resolveMatchYaw(yawCtx, newProduct, orientationOf(pick.entry, newProduct.id, newProduct, yawCtx.box, mask), mask);
    // A 90 degree turn is the footprint (front-less); 180 is a facing guess. The user's facing offset is what is left of the old yaw once the footprint turn is taken off.
    const footprint = (turn: number) => (turn === 90 ? Math.PI / 2 : 0);
    const facing = normaliseAngle(old.rotationY - yawCtx.box.rotationY - footprint(before.turn));
    const wanted = normaliseAngle(yawCtx.box.rotationY + footprint(after.turn) + facing);
    const residual = normaliseAngle(wanted - after.rotationY);
    if (Math.abs(residual) > 1e-6) turns.set(edit.capturedId, residual);
  }
  return turns;
}

/**
 * M9-7a (spec 5.2): the MATCH items of a placed row whose front the scan could not vouch for ("Yönü doğru mu?"): the item is on a floor or surface, its
 * resolved confidence is below `high`, and it still sits exactly at the resolved yaw (any flip or turn by the user ends the question). The resolver
 * reads the raw boxes with moves applied and ignores replacement, so the answer is the same as at apply time and stays after a partner was replaced.
 */
export function facingQuestionItemIds(row: Pick<MatchRow, 'entries' | 'state'>, ctx: YawPlanContext): string[] {
  if (row.state !== 'placed') return [];
  const yawContexts = ctx.yawContexts ?? matchYawContexts(ctx.room, ctx.scene);
  const ids: string[] = [];
  for (const entry of row.entries) {
    if (entry.mergedInto) continue;
    const itemId = capturedEditFor(ctx.scene, entry.capturedId)?.replacedByItemId;
    const item = itemId ? ctx.scene.items.find((i) => i.id === itemId) : undefined;
    const product = item ? effectiveProduct(item, ctx.products[item.productId]) : undefined;
    if (!item || !product || item.origin !== 'MATCH' || (item.anchor !== 'FLOOR' && item.anchor !== 'SURFACE')) continue;
    const yawCtx = yawContexts(entry.capturedId);
    if (!yawCtx) continue;
    const mask = entryAxisMask(entry, ctx.room);
    const yaw = resolveMatchYaw(yawCtx, product, orientationOf(entry, product.id, product, yawCtx.box, mask), mask);
    if (yaw.confidence !== 'high' && sameYaw(item.rotationY, yaw.rotationY)) ids.push(item.id);
  }
  return ids;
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

/**
 * The picks of "Tümünü yerleştir": the top candidate of every open choice row, and (when designed wall openings are available, `curtainAnswer` given) of every curtain
 * question the user answered "Evet" (its window / balcony door joins the design with the curtain).
 */
export function choosePicks(rows: readonly MatchRow[], available: (productId: string) => boolean = () => true, curtainAnswer?: (capturedId: string) => string | undefined): MatchPick[] {
  return rows.flatMap((r) => {
    const open = r.state === 'open' && r.kind === 'choose';
    const yes = !!curtainAnswer && r.state === 'answered' && isCurtainQuestion(r.entry) && CURTAIN_YES.includes(curtainAnswer(r.entry.capturedId) ?? '');
    const top = open || yes ? r.entry.candidates.find((c) => available(c.productId)) : undefined;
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
  // H1: the boxes an apply hid (a curtain run's other boxes, R5 twins) carry the id of the item that hid them; exactly those come back. A box the user hid has no
  // marker and stays hidden, whatever the current proposal lists (a rerun may list nothing). Boxes hidden by an apply before the marker existed stay hidden.
  const removedSet = new Set(removed);
  for (const edit of scene.capturedEdits ?? []) {
    if (edit.hidden && edit.hiddenByItemId && removedSet.has(edit.hiddenByItemId)) next = withCapturedEdit(next, edit.capturedId, { hidden: undefined });
  }
  return { scene: next, removed, chosen, keptSurface, keptGuests, capturedIds };
}
