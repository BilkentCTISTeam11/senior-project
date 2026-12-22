import { type CostSummary, type SurfaceCostLine, wallArea } from '@keyif/scene-engine';
import { isSkirtingBaseboard, type MaterialRef, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { sameJson, suggestionProblem } from './mergeProposal';
import { type AiProposal, type AiSelection, type AiSlot, type AiSuggestion, type AiUnplaced, FINISHES_SLOT_ID } from './ai.types';

export type GroupKey =
  | 'floor'
  | 'walls'
  | 'baseboard'
  | 'ceiling'
  | 'openings'
  | 'lighting'
  | 'furniture'
  | 'appliances'
  | 'textiles'
  | 'curtains'
  | 'moved'
  | 'suggestions'
  | 'finishes';

/** Owner's order. */
export const GROUP_ORDER: GroupKey[] = [
  'floor',
  'walls',
  'baseboard',
  'ceiling',
  'openings',
  'lighting',
  'furniture',
  'appliances',
  'textiles',
  'curtains',
  'moved',
  'suggestions',
  'finishes',
];

export type RowKind = 'slot' | 'baseboard' | 'lightPreset' | 'moved' | 'suggestion' | 'finishes';

export interface ReviewRow {
  /** Stable id (used in `data-testid="ai-review-row-<id>"`): the slot id, or a derived-row name. */
  id: string;
  kind: RowKind;
  group: GroupKey;
  slot?: AiSlot;
  /** Product shown on the row (current product of a moved item, the slot's product otherwise). */
  productId: string | null;
  /** Item ids the row controls (new items of a slot; the one moved item of a moved row). */
  itemIds: string[];
  quantity: number;
  /** `null` = the product has no price ("fiyat yok"). */
  unitPrice: number | null;
  pinned: boolean;
  /** A product can be swapped through "Başka öner". */
  swappable: boolean;
  /** For wall / opening rows: what to call it. */
  wall?: number | 'all';
  openingType?: 'DOOR' | 'WINDOW';
  openingWall?: number;
  /** For the "all walls" row: how many walls the user finished one by one that applying it replaces (absent = none). */
  replacesWalls?: number;
  /** AI-20b: the existing-item suggestion of a `suggestion` row. */
  suggestion?: AiSuggestion;
  /** AI-20b: why the row cannot be turned on (an i18n key); absent = it can. */
  disabledReason?: string;
}

export interface ReviewModel {
  groups: { key: GroupKey; rows: ReviewRow[] }[];
  /** PICK_ONLY object rows: informational during review, "Ekle" after apply. */
  picked: ReviewRow[];
  unplaced: AiUnplaced[];
}

const isPinned = (slotId: string) => /^p\d+$/.test(slotId);

/** Pose of an item for the "moved since the request" drift check. */
function samePose(a: PlacedItem, b: PlacedItem): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  return (
    near(a.position.x, b.position.x) &&
    near(a.position.y, b.position.y) &&
    near(a.position.z, b.position.z) &&
    near(a.rotationY, b.rotationY) &&
    a.wallIndex === b.wallIndex &&
    a.parentItemId === b.parentItemId
  );
}

export interface ReviewInput {
  proposal: AiProposal;
  current: SceneDocument;
  room: RoomDocument | null;
  /** The request was `PLACE_ONLY` with consent: its moved items get a group. */
  allowMove: boolean;
  products: Record<string, EditorProduct>;
  /**
   * AI-20b (architect review 4): the editor scene differs from the scene the request carried. The server's subset guarantee holds
   * for that scene only, so every suggestion row is disabled.
   */
  drift?: boolean;
}

/** The layers of the review (pure). */
export function buildReview({ proposal, current, room, allowMove, products, drift = false }: ReviewInput): ReviewModel {
  const groups = new Map<GroupKey, ReviewRow[]>();
  const add = (row: ReviewRow) => groups.set(row.group, [...(groups.get(row.group) ?? []), row]);
  const picked: ReviewRow[] = [];
  const openings = room ? [...room.openings, ...(room.structureOpenings ?? [])] : [];
  let finishesAdded = false;

  for (const slot of proposal.slots) {
    if (slot.status === 'UNPLACED') continue;
    const base = {
      id: slot.slotId,
      kind: 'slot' as const,
      slot,
      productId: slot.productId,
      itemIds: slot.itemIds,
      quantity: Math.max(1, slot.itemIds.length),
      unitPrice: slot.unitPrice,
      pinned: isPinned(slot.slotId),
    };
    if (slot.status === 'PICKED') {
      picked.push({ ...base, group: 'furniture', swappable: false });
      continue;
    }
    if (slot.status === 'FINISH') {
      const target = slot.target;
      if (!target) {
        if (!finishesAdded) {
          finishesAdded = true;
          add({ ...base, id: FINISHES_SLOT_ID, kind: 'finishes', group: 'finishes', productId: null, itemIds: [], quantity: 1, unitPrice: null, swappable: false });
        }
        continue;
      }
      const swappable = !base.pinned && slot.productId !== null;
      if (target.openingId) {
        const opening = openings.find((o) => o.id === target.openingId);
        add({
          ...base,
          group: 'openings',
          swappable,
          openingType: slot.layer === 'DOOR' ? 'DOOR' : slot.layer === 'WINDOW' ? 'WINDOW' : opening?.type === 'DOOR' ? 'DOOR' : 'WINDOW',
          openingWall: opening && 'wallIndex' in opening ? opening.wallIndex : undefined,
        });
      } else if (target.surfaceTarget === 'FLOOR') add({ ...base, group: 'floor', swappable });
      else if (target.surfaceTarget === 'CEILING') add({ ...base, group: 'ceiling', swappable });
      else
        add({
          ...base,
          group: 'walls',
          swappable,
          wall: target.accentWallIndex !== undefined ? target.accentWallIndex : 'all',
          ...(target.accentWallIndex === undefined && current.walls.length > 0 ? { replacesWalls: current.walls.length } : {}),
        });
      continue;
    }
    const group: GroupKey =
      slot.layer === 'LIGHTING'
        ? 'lighting'
        : slot.layer === 'APPLIANCE'
          ? 'appliances'
          : slot.layer === 'TEXTILE'
            ? slot.category === 'perde'
              ? 'curtains'
              : 'textiles'
            : 'furniture';
    add({ ...base, group, swappable: !base.pinned && slot.productId !== null && slot.itemIds.length > 0 });
  }

  const wantsBoard = proposal.scene.baseboard;
  // CV2-25 §9: a baseboard with skirting-v1 content or a `skirting/*` key is never changed by the AI: no row.
  if (wantsBoard && !isSkirtingBaseboard(current.baseboard) && !sameJson(wantsBoard, current.baseboard)) {
    add({
      id: 'baseboard',
      kind: 'baseboard',
      group: 'baseboard',
      productId: null,
      itemIds: [],
      quantity: 1,
      unitPrice: null,
      pinned: false,
      swappable: false,
    });
  }
  if (proposal.scene.lighting.preset !== current.lighting.preset) {
    add({
      id: 'lightPreset',
      kind: 'lightPreset',
      group: 'lighting',
      productId: null,
      itemIds: [],
      quantity: 1,
      unitPrice: null,
      pinned: false,
      swappable: false,
    });
  }

  if (allowMove) {
    const currentById = new Map(current.items.map((item) => [item.id, item]));
    for (const id of proposal.aiItemIds) {
      const item = currentById.get(id);
      if (!item) continue;
      // An item the server left exactly where it is is not "moved": no row, so a no-op proposal lists nothing to toggle.
      const proposed = proposal.scene.items.find((candidate) => candidate.id === id);
      if (proposed && samePose(item, proposed)) continue;
      const product = products[item.productId];
      add({
        id: `moved:${id}`,
        kind: 'moved',
        group: 'moved',
        productId: item.productId,
        itemIds: [id],
        quantity: 1,
        unitPrice: product?.price ?? null,
        pinned: false,
        swappable: false,
      });
    }
  }

  // AI-20b: one row per existing-item suggestion, off by default; a row that can no longer apply is disabled with its reason.
  for (const suggestion of proposal.existingSuggestions ?? []) {
    const problem = drift ? 'editor.ai.suggestions.disabled.drift' : room ? suggestionProblem(suggestion, current, room, products) : 'editor.ai.suggestions.disabled.changed';
    add({
      id: suggestion.id,
      kind: 'suggestion',
      group: 'suggestions',
      productId: suggestion.action === 'SWAP' ? suggestion.swap!.productId : suggestion.from.productId,
      itemIds: [suggestion.itemId],
      quantity: 1,
      unitPrice: suggestion.action === 'SWAP' ? suggestion.swap!.unitPrice : null,
      pinned: false,
      swappable: false,
      suggestion,
      ...(problem ? { disabledReason: problem } : {}),
    });
  }

  return {
    groups: GROUP_ORDER.filter((key) => (groups.get(key)?.length ?? 0) > 0).map((key) => ({ key, rows: groups.get(key)! })),
    picked,
    unplaced: proposal.unplaced,
  };
}

/**
 * AI-20b (architect review 4): validation codes the layout solver treats as unsafe although `validateScene` reports them as
 * warnings (`unsafeCodes` in scene-engine `layout/solve.ts`). A new one that names an approved suggestion's item blocks "Uygula".
 */
export const UNSAFE_WARNING_CODES: ReadonlySet<string> = new Set([
  'DOOR_SWING', 'DOOR_CLEARANCE', 'ITEM_OVERLAP', 'CAPTURED_OVERLAP', 'WALKWAY_CLEARANCE', 'WALL_TOO_SHORT', 'CURTAIN_NOT_ON_WINDOW',
]);

/** Item ids of the approved, usable suggestions. */
export function acceptedSuggestionItems(review: ReviewModel | null, selection: AiSelection): Set<string> {
  const rows = review?.groups.find((g) => g.key === 'suggestions')?.rows ?? [];
  return new Set(rows.filter((row) => isRowOn(row, selection)).map((row) => row.itemIds[0]!));
}

/** Selection with everything on, except products that cannot be saved and moved items the user changed since the request. */
export function initialSelection(
  review: ReviewModel,
  input: { current: SceneDocument; products: Record<string, EditorProduct>; baseline?: SceneDocument | null },
): AiSelection {
  const removedSlots = new Set<string>();
  const removedItems = new Set<string>();
  for (const { rows } of review.groups) {
    for (const row of rows) {
      if (row.kind === 'slot' && row.productId && input.products[row.productId]?.available === false) removedSlots.add(row.id);
      if (row.kind === 'moved' && input.baseline) {
        const now = input.current.items.find((i) => i.id === row.itemIds[0]);
        const then = input.baseline.items.find((i) => i.id === row.itemIds[0]);
        if (now && then && !samePose(now, then)) removedItems.add(row.itemIds[0]!);
      }
    }
  }
  // AI-20b (owner R2): every existing-item suggestion starts off; only the user's toggle adds one.
  return { removedSlots, removedItems, skipBaseboard: false, skipLightPreset: false, swaps: {}, acceptedSuggestions: new Set() };
}

export function isRowOn(row: ReviewRow, selection: AiSelection): boolean {
  switch (row.kind) {
    case 'baseboard':
      return !selection.skipBaseboard;
    case 'lightPreset':
      return !selection.skipLightPreset;
    case 'moved':
      return !selection.removedItems.has(row.itemIds[0]!);
    case 'suggestion':
      return row.disabledReason === undefined && selection.acceptedSuggestions.has(row.id);
    case 'finishes':
      return !selection.removedSlots.has(FINISHES_SLOT_ID);
    default:
      return (
        !selection.removedSlots.has(row.id) &&
        (row.itemIds.length === 0 || row.itemIds.some((id) => !selection.removedItems.has(id)))
      );
  }
}

export function setRowOn(selection: AiSelection, row: ReviewRow, on: boolean): AiSelection {
  switch (row.kind) {
    case 'baseboard':
      return { ...selection, skipBaseboard: !on };
    case 'lightPreset':
      return { ...selection, skipLightPreset: !on };
    case 'moved': {
      const removedItems = new Set(selection.removedItems);
      if (on) removedItems.delete(row.itemIds[0]!);
      else removedItems.add(row.itemIds[0]!);
      return { ...selection, removedItems };
    }
    case 'suggestion': {
      if (on && row.disabledReason !== undefined) return selection;
      const acceptedSuggestions = new Set(selection.acceptedSuggestions);
      if (on) acceptedSuggestions.add(row.id);
      else acceptedSuggestions.delete(row.id);
      return { ...selection, acceptedSuggestions };
    }
    default: {
      const removedSlots = new Set(selection.removedSlots);
      const removedItems = new Set(selection.removedItems);
      const key = row.kind === 'finishes' ? FINISHES_SLOT_ID : row.id;
      if (on) {
        removedSlots.delete(key);
        for (const id of row.itemIds) removedItems.delete(id);
      } else removedSlots.add(key);
      return { ...selection, removedSlots, removedItems };
    }
  }
}

/** One item of a multi-item slot. Turning the last one off removes the slot's switch state too (it reads as off). */
export function setItemOn(selection: AiSelection, row: ReviewRow, itemId: string, on: boolean): AiSelection {
  const removedItems = new Set(selection.removedItems);
  if (on) removedItems.delete(itemId);
  else removedItems.add(itemId);
  const removedSlots = new Set(selection.removedSlots);
  if (on) removedSlots.delete(row.id);
  return { ...selection, removedItems, removedSlots };
}

export function setGroupOn(selection: AiSelection, rows: readonly ReviewRow[], on: boolean): AiSelection {
  return rows.reduce((acc, row) => setRowOn(acc, row, on), selection);
}

export function setSwap(selection: AiSelection, row: ReviewRow, productId: string | null): AiSelection {
  const swaps = { ...selection.swaps };
  if (productId === null) delete swaps[row.id];
  else swaps[row.id] = { productId };
  // A swap keeps the slot's toggle state and resets its single-item removals.
  const removedItems = new Set(selection.removedItems);
  for (const id of row.itemIds) removedItems.delete(id);
  return { ...selection, swaps, removedItems };
}

/** Number of items a row will add / move under this selection. */
export function keptItemCount(row: ReviewRow, selection: AiSelection): number {
  if (row.kind === 'suggestion' || !isRowOn(row, selection)) return 0;
  return row.itemIds.filter((id) => !selection.removedItems.has(id)).length;
}

/** AI-14 F11: what a floor / wall / ceiling finish row adds, from the client cost diff. */
export interface FinishCost {
  unit: SurfaceCostLine['unit'];
  unitPrice: number;
  quantity: number;
  total: number;
}

/** A floor, wall or ceiling finish row (priced by area, not per item). Door and window rows are priced per item. */
export function isSurfaceFinishRow(row: ReviewRow): boolean {
  return row.kind === 'slot' && row.slot?.status === 'FINISH' && (row.group === 'floor' || row.group === 'walls' || row.group === 'ceiling');
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Same grouping key as `summarizeCost` (variant by name: the line carries no variant id). */
const lineKey = (productId: string, variantName: string | null, target: SurfaceCostLine['target']) =>
  `${productId}:${variantName ?? ''}:${target}`;

/** The material a finish row puts on its surface in the merged scene (swaps included). */
function rowMaterial(row: ReviewRow, merged: SceneDocument): MaterialRef | undefined {
  if (row.group === 'floor') return merged.floor;
  if (row.group === 'ceiling') return merged.ceiling ?? undefined;
  if (typeof row.wall === 'number') return merged.walls.find((w) => w.wallIndex === row.wall)?.material ?? merged.defaultWall;
  return merged.defaultWall;
}

/**
 * AI-14 F11: the area cost of each selected floor / wall / ceiling finish row, from `next.surfaceLines − current.surfaceLines`
 * keyed by product + variant + target (the server's `proposal.cost` goes stale after a swap). An accent wall takes its wall's
 * share of a wall line by area (`wallIndexes`); the default-wall row takes the rest. Rows that are off or match no added
 * line are absent (the row falls back to the unit price with its unit).
 */
export function finishCosts(input: {
  rows: readonly ReviewRow[];
  selection: AiSelection;
  merged: SceneDocument;
  room: RoomDocument | null;
  current: CostSummary;
  next: CostSummary;
  products: Record<string, EditorProduct>;
}): Map<string, FinishCost> {
  const { rows, selection, merged, room, current, next, products } = input;
  const result = new Map<string, FinishCost>();
  const before = new Map(current.surfaceLines.map((line) => [lineKey(line.productId, line.variantName, line.target), line]));
  const added = new Map<string, { line: SurfaceCostLine; area: number; quantity: number; total: number; walls: Set<number> }>();
  for (const line of next.surfaceLines) {
    const key = lineKey(line.productId, line.variantName, line.target);
    const old = before.get(key);
    const total = round2(line.total - (old?.total ?? 0));
    // A line that did not grow (e.g. an accent wall in the paint the default wall already had, while the default
    // changes): the row adds nothing here, so it shows its rate only and counts 0 in the header.
    if (total <= 0) continue;
    const oldWalls = new Set(old?.wallIndexes ?? []);
    added.set(key, {
      line,
      area: line.area - (old?.area ?? 0),
      quantity: round2(line.quantity - (old?.quantity ?? 0)),
      total,
      walls: new Set(line.wallIndexes.filter((index) => !oldWalls.has(index))),
    });
  }
  const claimants = new Map<string, ReviewRow[]>();
  for (const row of rows) {
    if (!isSurfaceFinishRow(row) || !isRowOn(row, selection)) continue;
    const material = rowMaterial(row, merged);
    if (!material?.productId) continue;
    const variantName = material.variantId ? products[material.productId]?.variants.find((v) => v.id === material.variantId)?.name ?? null : null;
    const target = row.group === 'floor' ? 'FLOOR' : row.group === 'ceiling' ? 'CEILING' : 'WALL';
    const key = lineKey(material.productId, variantName, target);
    if (!added.has(key)) continue;
    claimants.set(key, [...(claimants.get(key) ?? []), row]);
  }
  for (const [key, owners] of claimants) {
    const delta = added.get(key)!;
    const base = { unit: delta.line.unit, unitPrice: delta.line.unitPrice };
    if (owners.length === 1) {
      result.set(owners[0]!.id, { ...base, quantity: delta.quantity, total: delta.total });
      continue;
    }
    // Several rows paint with the same product (default wall + an accent wall): split by area, the last row takes the rest.
    const accentArea = (row: ReviewRow) =>
      typeof row.wall === 'number' && room && delta.walls.has(row.wall) ? wallArea(room, row.wall) : 0;
    const accents = owners.reduce((sum, row) => sum + (typeof row.wall === 'number' ? accentArea(row) : 0), 0);
    const shares = owners.map((row) => (typeof row.wall === 'number' ? accentArea(row) : Math.max(0, delta.area - accents)));
    const sum = shares.reduce((a, b) => a + b, 0);
    let quantityLeft = delta.quantity;
    let totalLeft = delta.total;
    owners.forEach((row, index) => {
      const last = index === owners.length - 1;
      const fraction = sum > 0 ? shares[index]! / sum : 1 / owners.length;
      const quantity = last ? round2(quantityLeft) : round2(delta.quantity * fraction);
      const total = last ? round2(totalLeft) : round2(delta.total * fraction);
      quantityLeft -= quantity;
      totalLeft -= total;
      result.set(row.id, { ...base, quantity, total });
    });
  }
  return result;
}

/**
 * What a row adds under this selection: 0 when off; for a floor / wall / ceiling finish row the area cost from `finishes`
 * (`null` when it has none: a unit price is not a total); unit price × kept items otherwise, where `swappedPrice` (the
 * "Başka öner" product's price) replaces the proposal's unit price.
 */
export function rowTotal(
  row: ReviewRow,
  selection: AiSelection,
  finishes?: ReadonlyMap<string, FinishCost>,
  swappedPrice?: number,
): number | null {
  if (row.kind === 'moved') return 0; // moving an item costs nothing
  if (!isRowOn(row, selection)) return 0;
  // AI-20b (D3): an approved suggestion adds its price change (negative for a removal or a cheaper swap).
  if (row.kind === 'suggestion') return row.suggestion?.priceDeltaTry ?? 0;
  if (finishes && isSurfaceFinishRow(row)) return finishes.get(row.id)?.total ?? null;
  const unitPrice = swappedPrice ?? row.unitPrice;
  if (unitPrice === null) return null;
  const count = row.itemIds.length === 0 ? 1 : keptItemCount(row, selection);
  return unitPrice * count;
}
