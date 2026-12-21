import {
  isSkirtingBaseboard,
  type MaterialRef,
  type OpeningFinish,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type WallFinish,
} from '@keyif/scene-schema';
import { CAPTURED_LIGHT_PREFIX, isCurtain, type PlacementIssue, type ValidationResult, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from '../editor.api';
import { computeReplacement, hangCurtains, railCarrying } from '../editor.store';
import { claimsGroup } from '../modularEditing';
import { productSurfaceRef } from '../surfaceProducts';
import { type AiMergeContext, type AiProposal, type AiSelection, type AiSuggestion, FINISHES_SLOT_ID } from './ai.types';

export class AiMergeError extends Error {
  readonly code: 'SWAP_FAILED' | 'PRODUCT_MISSING';
  constructor(code: 'SWAP_FAILED' | 'PRODUCT_MISSING', message?: string) {
    super(message ?? code);
    this.name = 'AiMergeError';
    this.code = code;
  }
}

export interface MergeInput extends AiMergeContext {
  current: SceneDocument;
  proposal: AiProposal;
  selection: AiSelection;
  room: RoomDocument;
  products: Record<string, EditorProduct>;
  /** CV2-21: `features.curtainLayers`. Off (the default) the solver's slots on an existing layered rail are not merged: the AI never writes layers then. */
  curtainLayersEnabled?: boolean;
}

/** Structural equality of plain JSON values (key order and `undefined` members do not matter). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || a === null || b === undefined || b === null) return (a ?? null) === (b ?? null);
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (!sameJson(left[key], right[key])) return false;
  return true;
}

const withoutVariant = <T extends { variantId?: string }>(value: T): Omit<T, 'variantId'> => {
  const { variantId: _variant, ...rest } = value;
  return rest;
};

const upsertOpening = (openings: readonly OpeningFinish[], entry: OpeningFinish): OpeningFinish[] => [
  ...openings.filter((o) => o.openingId !== entry.openingId),
  entry,
];
const upsertWall = (walls: readonly WallFinish[], entry: WallFinish): WallFinish[] => [
  ...walls.filter((w) => w.wallIndex !== entry.wallIndex),
  entry,
];

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/**
 * AI-20b: why an existing-item suggestion can no longer apply to `current` (an i18n key), or null when it can: the item is gone,
 * its product or pose changed since the request, it carries a guest now, or (SWAP) the product is missing, unavailable or cannot
 * replace the item where it stands (`computeReplacement`, the pure core of "Değiştir"). Pure.
 */
export function suggestionProblem(
  s: AiSuggestion,
  current: SceneDocument,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
): string | null {
  const item = current.items.find((i) => i.id === s.itemId);
  if (
    !item ||
    item.productId !== s.from.productId ||
    !near(item.position.x, s.from.position.x) ||
    !near(item.position.y, s.from.position.y) ||
    !near(item.position.z, s.from.position.z) ||
    !near(item.rotationY, s.from.rotationY) ||
    current.items.some((i) => i.parentItemId === s.itemId)
  )
    return 'editor.ai.suggestions.disabled.changed';
  // MOD-00 §4.6 / MOD-3b: a member of a sofa group is only ever changed through its group, never by a suggestion.
  if (claimsGroup(item)) return 'editor.ai.suggestions.disabled.changed';
  if (s.action === 'SWAP') {
    const product = s.swap ? products[s.swap.productId] : undefined;
    if (!product || product.available === false) return 'editor.ai.suggestions.disabled.product';
    if (!computeReplacement(room, current, products, s.itemId, product).ok) return 'editor.ai.suggestions.disabled.swap';
  }
  if (s.action === 'MOVE' && !s.to) return 'editor.ai.suggestions.disabled.changed';
  return null;
}

/**
 * AI-20b: the approved, still-usable suggestions applied to `scene`, in the order REMOVE, SWAP, MOVE (spec 3). A swap that the
 * scene built so far refuses throws `SWAP_FAILED` (the preview shows it), never a silent skip of something the user approved.
 */
function applySuggestions(
  scene: SceneDocument,
  current: SceneDocument,
  proposal: AiProposal,
  selection: AiSelection,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
): SceneDocument {
  const accepted = (proposal.existingSuggestions ?? []).filter(
    (s) => selection.acceptedSuggestions?.has(s.id) && suggestionProblem(s, current, room, products) === null,
  );
  if (accepted.length === 0) return scene;
  const removed = new Set(accepted.filter((s) => s.action === 'REMOVE').map((s) => s.itemId));
  let next: SceneDocument = removed.size > 0 ? { ...scene, items: scene.items.filter((i) => !removed.has(i.id)) } : scene;
  for (const s of accepted.filter((x) => x.action === 'SWAP')) {
    const result = computeReplacement(room, next, products, s.itemId, products[s.swap!.productId]!);
    // Web review 4: the message names the suggestion, so the review can mark its row.
    if (!result.ok) throw new AiMergeError('SWAP_FAILED', `suggestion:${s.id}`);
    next = result.value;
  }
  const moves = new Map(accepted.filter((s) => s.action === 'MOVE').map((s) => [s.itemId, s.to!]));
  if (moves.size > 0) {
    next = {
      ...next,
      items: next.items.map((i) => {
        const to = moves.get(i.id);
        return to ? { ...i, position: { ...to.position }, rotationY: to.rotationY } : i;
      }),
    };
  }
  return next;
}

/**
 * S3.1: the ids of a PLAN proposal's `aiItemIds` the merge cannot carry out exactly as the server returned them: not in the returned scene,
 * or a member of a group in either scene (a composition member is never moved by an AI proposal: `mergeAiProposal` skips it silently).
 * A plan with any of these must be refused as a whole: a silent partial merge would show and save a scene the server never produced.
 */
export function unmergeablePlanItemIds(proposal: Pick<AiProposal, 'scene' | 'aiItemIds'>, current: SceneDocument): string[] {
  const currentById = new Map(current.items.map((item) => [item.id, item]));
  const proposedById = new Map(proposal.scene.items.map((item) => [item.id, item]));
  return proposal.aiItemIds.filter((id) => {
    const before = currentById.get(id);
    const after = proposedById.get(id);
    return !after || claimsGroup(after) || (before !== undefined && claimsGroup(before));
  });
}

/** The part of the proposal the user still wants, merged onto `current` (see AI-06 section 5). Pure; returns `current` itself when nothing differs. */
export function mergeAiProposal(input: MergeInput): SceneDocument {
  const { current, proposal, selection, room, products } = input;
  const allowMove = input.allowMove === true;
  const currentById = new Map(current.items.map((item) => [item.id, item]));
  const proposalById = new Map(proposal.scene.items.map((item) => [item.id, item]));
  const aiIds = new Set(proposal.aiItemIds);
  const slotOfItem = new Map<string, string>();
  for (const slot of proposal.slots) for (const id of slot.itemIds) slotOfItem.set(id, slot.slotId);

  // MOD-00 §4.6 / MOD-3b: an AI proposal never moves, replaces or removes a composition member and never claims a group:
  // proposed moves of members are ignored (the member stays as it is), and new items carrying a `compositionId` are dropped.
  const newItems = proposal.scene.items.filter(
    (item) => aiIds.has(item.id) && !currentById.has(item.id) && !claimsGroup(item),
  );
  const movedItems = allowMove
    ? proposal.scene.items.filter(
        (item) => aiIds.has(item.id) && currentById.has(item.id) && !claimsGroup(currentById.get(item.id)) && !claimsGroup(item),
      )
    : [];

  // 1+2: which new items are dropped and which moved items go back, to a fixpoint over `parentItemId`.
  const dropped = new Set<string>();
  const reverted = new Set<string>();
  for (const item of newItems) {
    const slot = slotOfItem.get(item.id);
    if (!slot || selection.removedSlots.has(slot) || selection.removedItems.has(item.id)) dropped.add(item.id);
  }
  for (const item of movedItems) if (selection.removedItems.has(item.id)) reverted.add(item.id);
  for (let changed = true; changed; ) {
    changed = false;
    for (const item of newItems) {
      const parent = item.parentItemId;
      if (!dropped.has(item.id) && parent && (dropped.has(parent) || reverted.has(parent))) {
        dropped.add(item.id);
        changed = true;
      }
    }
    for (const item of movedItems) {
      if (reverted.has(item.id)) continue;
      const proposedParent = item.parentItemId;
      const currentParent = currentById.get(item.id)?.parentItemId;
      if (
        (proposedParent && (dropped.has(proposedParent) || reverted.has(proposedParent))) ||
        (currentParent && reverted.has(currentParent))
      ) {
        reverted.add(item.id);
        changed = true;
      }
    }
  }

  const keptNew = newItems.filter((item) => !dropped.has(item.id));
  const keptMovedIds = new Set(movedItems.filter((item) => !reverted.has(item.id)).map((item) => item.id));
  for (const item of keptNew) {
    if (!products[item.productId]) throw new AiMergeError('PRODUCT_MISSING', item.productId);
  }
  let items: PlacedItem[] = [
    ...current.items.map((item) => (keptMovedIds.has(item.id) ? proposalById.get(item.id)! : item)),
    ...keptNew,
  ];
  let scene: SceneDocument = { ...current, items };

  // 3: swapped OBJECT slots, item by item against the scene built so far.
  const keptNewIds = new Set(keptNew.map((item) => item.id));
  for (const slot of proposal.slots) {
    const swap = selection.swaps[slot.slotId];
    if (!swap || slot.status === 'FINISH' || slot.itemIds.length === 0) continue;
    const product = products[swap.productId];
    if (!product) throw new AiMergeError('PRODUCT_MISSING', swap.productId);
    for (const id of slot.itemIds) {
      if (!keptNewIds.has(id)) continue;
      const result = computeReplacement(room, scene, products, id, product);
      if (!result.ok) throw new AiMergeError('SWAP_FAILED', result.reason);
      scene = result.value;
    }
  }
  // 3b (AI-20b): approved existing-item suggestions, merged into the same scene (one commit, one undo).
  scene = applySuggestions(scene, current, proposal, selection, room, products);
  items = scene.items;

  // 4: finishes, copied verbatim from the proposal (a swap only replaces the product).
  const proposed = proposal.scene;
  const finishSlots = proposal.slots.filter((slot) => slot.status === 'FINISH');
  let floor = scene.floor;
  let ceiling = scene.ceiling;
  let defaultWall = scene.defaultWall;
  // A kept default-wall finish repaints every wall, as the server scene does (it clears `walls`): a wall the user finished one
  // by one would otherwise stay on top of it and the proposed colour would show nowhere. The accent walls of the proposal are
  // upserted below by their own slots.
  const repaintsWalls = finishSlots.some(
    (slot) =>
      !selection.removedSlots.has(slot.slotId) &&
      slot.target?.surfaceTarget === 'WALL' &&
      !slot.target.openingId &&
      slot.target.accentWallIndex === undefined,
  );
  // LV-8 ADR-1: per-wall free colours are the user's own and survive a default-wall repaint (as on the server).
  let walls = repaintsWalls ? scene.walls.filter((w) => w.material.colorHex !== undefined) : scene.walls;
  let openings = scene.openings;
  const swapped =(slotId: string, ref: MaterialRef): MaterialRef => {
    const swap = selection.swaps[slotId];
    return swap ? productSurfaceRef(ref, swap.productId) : ref;
  };
  for (const slot of finishSlots) {
    const target = slot.target;
    if (!target || selection.removedSlots.has(slot.slotId)) continue;
    if (target.openingId) {
      const entry = proposed.openings.find((o) => o.openingId === target.openingId);
      const swap = selection.swaps[slot.slotId];
      if (entry) openings = upsertOpening(openings, swap ? { ...withoutVariant(entry), productId: swap.productId } : entry);
    } else if (target.surfaceTarget === 'FLOOR') {
      floor = swapped(slot.slotId, proposed.floor);
    } else if (target.surfaceTarget === 'CEILING') {
      if (proposed.ceiling) ceiling = swapped(slot.slotId, proposed.ceiling);
    } else if (target.surfaceTarget === 'WALL') {
      if (target.accentWallIndex !== undefined) {
        const entry = proposed.walls.find((w) => w.wallIndex === target.accentWallIndex);
        if (entry) walls = upsertWall(walls, { ...entry, material: swapped(slot.slotId, entry.material) });
      } else {
        defaultWall = swapped(slot.slotId, proposed.defaultWall);
      }
    }
  }
  // A receipt stored before `slots[].target` existed: one "Kaplamalar" row copies whatever differs from the request scene.
  if (finishSlots.some((slot) => !slot.target) && !selection.removedSlots.has(FINISHES_SLOT_ID)) {
    const base = input.baseline ?? current;
    if (!sameJson(proposed.floor, base.floor)) floor = proposed.floor;
    if (proposed.ceiling && !sameJson(proposed.ceiling, base.ceiling)) ceiling = proposed.ceiling;
    if (!sameJson(proposed.defaultWall, base.defaultWall)) defaultWall = proposed.defaultWall;
    for (const entry of proposed.walls) {
      if (!sameJson(entry, base.walls.find((w) => w.wallIndex === entry.wallIndex))) walls = upsertWall(walls, entry);
    }
    for (const entry of proposed.openings) {
      if (!sameJson(entry, base.openings.find((o) => o.openingId === entry.openingId))) openings = upsertOpening(openings, entry);
    }
  }

  // 5: baseboard and lighting.
  const baseboard =
    !selection.skipBaseboard && proposed.baseboard && !isSkirtingBaseboard(scene.baseboard) && !sameJson(proposed.baseboard, scene.baseboard)
      ? proposed.baseboard
      : scene.baseboard;
  const itemIds = new Set(items.map((item) => item.id));
  const proposedFixture = proposed.lighting.fixtureItemId;
  const currentFixture = scene.lighting.fixtureItemId;
  const fixtureItemId =
    proposedFixture && keptNewIds.has(proposedFixture) && itemIds.has(proposedFixture)
      ? proposedFixture
      : currentFixture && itemIds.has(currentFixture)
        ? currentFixture
        : null;
  const fixtures = scene.lighting.fixtures?.filter(
    // `cap:<objectId>` overrides belong to scanned lamps (M9-1c2-c): an AI merge never drops them.
    (fixture) => itemIds.has(fixture.itemId) || fixture.itemId.startsWith(CAPTURED_LIGHT_PREFIX),
  );
  const lighting: SceneDocument['lighting'] = {
    ...scene.lighting,
    preset: selection.skipLightPreset ? scene.lighting.preset : proposed.lighting.preset,
    fixtureItemId,
    ...(fixtures ? { fixtures } : {}),
  };

  // 6: new curtain rails stay only while a kept curtain hangs on them.
  const walls2d = wallsOf(room.floorPolygon);
  const existingRails = scene.curtainRails ?? [];
  const known = new Set(existingRails.map((rail) => rail.id));
  const keptCurtains = items.filter(
    (item) => (keptNewIds.has(item.id) || keptMovedIds.has(item.id)) && item.wallIndex !== undefined,
  );
  const newRails = (proposed.curtainRails ?? []).filter((rail) => {
    if (known.has(rail.id)) return false;
    return keptCurtains.some((item) => {
      const product = products[item.productId];
      const wall = walls2d[item.wallIndex!];
      if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) return false;
      const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
      return railCarrying([rail], item.wallIndex, along) !== undefined;
    });
  });
  // CV2-21 (R10): on an existing layered rail the solver put each new curtain on a free layer (`slot.itemId` of the proposed rail); keep
  // exactly those slots for the curtains the user kept. A taken slot is never touched: existing curtains are never moved.
  const proposedRails = new Map((proposed.curtainRails ?? []).map((rail) => [rail.id, rail]));
  const itemIdsNow = new Set(items.map((item) => item.id));
  const slottedRails = existingRails.map((rail) => {
    const layers = rail.layers;
    const wanted = input.curtainLayersEnabled === true ? proposedRails.get(rail.id)?.layers : undefined;
    if (!layers || !wanted) return rail;
    let changedSlot = false;
    const next = layers.map((layer, k) => {
      const itemId = wanted[k]?.itemId;
      const free = layer.itemId === undefined || !itemIdsNow.has(layer.itemId);
      if (!free || itemId === undefined || !keptNewIds.has(itemId) || !itemIdsNow.has(itemId)) return layer;
      changedSlot = true;
      return { ...layer, itemId };
    });
    return changedSlot ? { ...rail, layers: next } : rail;
  });
  const curtainRails = [...slottedRails, ...newRails];

  const { baseboard: _b, ceiling: _c, curtainRails: _r, ...rest } = scene;
  let merged: SceneDocument = {
    ...rest,
    items,
    floor,
    defaultWall,
    walls,
    openings,
    lighting,
    ...(ceiling ? { ceiling } : {}),
    ...(baseboard ? { baseboard } : {}),
    ...(curtainRails.length > 0 ? { curtainRails } : {}),
  };
  if (curtainRails.length > 0) merged = hangCurtains(merged, room, products);
  // 8: nothing differs -> the very same object, so the caller can tell "nothing selected".
  return sameJson(merged, current) ? current : merged;
}

const issueKey = (issue: PlacementIssue) => `${issue.code}|${[...issue.itemIds].sort().join(',')}`;

/** BLOCK issues of `after` that `before` (the current scene) does not already have. */
export function newBlockIssues(before: ValidationResult | null, after: ValidationResult): PlacementIssue[] {
  const known = new Set((before?.issues ?? []).filter((i) => i.severity === 'BLOCK').map(issueKey));
  return after.issues.filter((i) => i.severity === 'BLOCK' && !known.has(issueKey(i)));
}

/** WARNING issues of `after` that `before` does not have. */
export function newWarningIssues(before: ValidationResult | null, after: ValidationResult): PlacementIssue[] {
  const known = new Set((before?.issues ?? []).filter((i) => i.severity === 'WARNING').map(issueKey));
  return after.issues.filter((i) => i.severity === 'WARNING' && !known.has(issueKey(i)));
}
