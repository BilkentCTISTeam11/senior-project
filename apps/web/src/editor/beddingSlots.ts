import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { beddingSlotOf, beddingSlotsConflict, itemDims, type BeddingSlotKind, type ProductDims } from '@keyif/scene-engine';
import { beddingDrapeDeclared } from './beddingDrapeGate';
import type { EditorProduct } from './editor.api';
import { reseatBeddingLayers } from './beddingLayers';

/**
 * 66-E E6b: the exclusive bedding slots in the editor. A bed holds at most one `sheet` (fitted sheet) and one `top` (duvet or bedspread);
 * a new guest in such a slot REPLACES the old one in the same commit. Pillows and throws stay additive. Everything here is gated by the
 * build flag (`VITE_DECLARE_BEDDING_DRAPE`): with it off the editor behaves as before (the engine only warns about two of them).
 */

/** Whether `sibling` would be replaced by a new `guest` (same exclusive slot) and so does not block the guest's spot. Flag off: never. */
export function slotReplaced(guest: Pick<ProductDims, 'categorySlug'>, sibling: Pick<ProductDims, 'categorySlug'>): boolean {
  return beddingDrapeDeclared() && beddingSlotsConflict(guest, sibling);
}

/** The slot kind label key of a category slug (guest list row), null without the flag or for a category that is not a bedding slot. */
export function slotLabelKey(categorySlug: string | undefined): string | null {
  const kind: BeddingSlotKind | null = beddingDrapeDeclared() ? beddingSlotOf(categorySlug) : null;
  return kind ? `editor.bedding.slot.${kind}` : null;
}

/** The notice key for a replaced guest of `kind`. */
export const slotReplacedNotice = (kind: 'sheet' | 'top'): string => (kind === 'sheet' ? 'editor.bedding.sheetReplaced' : 'editor.bedding.topReplaced');

export interface SlotReplacement {
  items: PlacedItem[];
  /** The ids of the guests that were pushed out (the caller cleans selection, hover and lighting like a delete). */
  removedIds: ReadonlySet<string>;
  /** The notice key and the names of the replaced products (top wins over sheet when both were replaced). */
  notice: { key: string; names: string[] } | null;
}

/**
 * The scene's items after `after` replaced `before` with every exclusive-slot guest that a NEW or SWAPPED guest of the same bed pushes out
 * removed, and the layers over the host re-seated (a throw that lay over a removed duvet comes down). `after` itself when nothing is replaced.
 * New = an id that was not in `before`, or the same id with another `productId` (replace) or another `parentItemId` (moved to a bed). A guest that was already there, unchanged, is the
 * one that goes; two new guests in one slot (a bundle) are not touched.
 */
export function replaceExclusiveSlots(
  before: readonly PlacedItem[],
  after: readonly PlacedItem[],
  dims: ReadonlyMap<string, ProductDims>,
  products: Readonly<Record<string, EditorProduct>>,
  polygon: readonly Vec2[],
): SlotReplacement | null {
  if (!beddingDrapeDeclared()) return null;
  const was = new Map(before.map((i) => [i.id, i]));
  const isNew = (i: PlacedItem) => {
    const old = was.get(i.id);
    // Another product (replace) or another bed (a move onto a bed that already holds the slot) also counts as new on that bed.
    return !old || old.productId !== i.productId || old.parentItemId !== i.parentItemId;
  };
  const removed = new Map<string, { kind: 'sheet' | 'top'; name: string }>();
  const hosts = new Set<string>();
  for (const guest of after) {
    if (guest.anchor !== 'SURFACE' || !guest.parentItemId || !isNew(guest)) continue;
    const gd = itemDims(guest, dims);
    const kind = beddingSlotOf(gd?.categorySlug);
    if (!gd || (kind !== 'sheet' && kind !== 'top')) continue;
    for (const other of after) {
      if (other.id === guest.id || other.parentItemId !== guest.parentItemId || other.anchor !== 'SURFACE' || isNew(other) || removed.has(other.id)) continue;
      const od = itemDims(other, dims);
      if (od && beddingSlotsConflict(gd, od)) {
        removed.set(other.id, { kind, name: products[other.productId]?.name ?? other.productId });
        hosts.add(guest.parentItemId);
      }
    }
  }
  if (removed.size === 0) return null;
  const kept = after.filter((i) => !removed.has(i.id));
  const items = [...reseatBeddingLayers(kept, dims, polygon, hosts)];
  const entries = [...removed.values()];
  const kind = entries.some((e) => e.kind === 'top') ? 'top' : 'sheet';
  return { items, removedIds: new Set(removed.keys()), notice: { key: slotReplacedNotice(kind), names: entries.filter((e) => e.kind === kind).map((e) => e.name) } };
}
