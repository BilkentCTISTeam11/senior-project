import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { sameJson } from './mergeProposal';
import { type AiProposal, type AiSelection, type AiSlot, type AiUnplaced, FINISHES_SLOT_ID } from './ai.types';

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
  'finishes',
];

export type RowKind = 'slot' | 'baseboard' | 'lightPreset' | 'moved' | 'finishes';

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
}

/** The layers of the review (pure). */
export function buildReview({ proposal, current, room, allowMove, products }: ReviewInput): ReviewModel {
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
  if (wantsBoard && !sameJson(wantsBoard, current.baseboard)) {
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

  return {
    groups: GROUP_ORDER.filter((key) => (groups.get(key)?.length ?? 0) > 0).map((key) => ({ key, rows: groups.get(key)! })),
    picked,
    unplaced: proposal.unplaced,
  };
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
  return { removedSlots, removedItems, skipBaseboard: false, skipLightPreset: false, swaps: {} };
}

export function isRowOn(row: ReviewRow, selection: AiSelection): boolean {
  switch (row.kind) {
    case 'baseboard':
      return !selection.skipBaseboard;
    case 'lightPreset':
      return !selection.skipLightPreset;
    case 'moved':
      return !selection.removedItems.has(row.itemIds[0]!);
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
  if (!isRowOn(row, selection)) return 0;
  return row.itemIds.filter((id) => !selection.removedItems.has(id)).length;
}

export function rowTotal(row: ReviewRow, selection: AiSelection): number | null {
  if (row.kind === 'moved') return 0; // moving an item costs nothing
  if (row.unitPrice === null) return null;
  const count = row.itemIds.length === 0 ? 1 : keptItemCount(row, selection);
  return row.unitPrice * count;
}
