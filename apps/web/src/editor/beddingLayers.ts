import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import {
  BEDDING_STACK_ALLOWANCE,
  beddingLayerItemOf,
  beddingLayerOf,
  beddingLayerY,
  isDrapedLayerZero,
  isLowerBeddingLayer,
  itemDims,
  itemSurfaceSupport,
  guestBaseY,
  type ProductDims,
  type SurfaceSupport,
} from '@keyif/scene-engine';

/**
 * Task 66-D (part 4): the layer lift. Bedding on one bed may overlap in a fixed order (bedspread or duvet, throw, pillow); an
 * upper layer rests on the lower ones it overlaps instead of on the seat plane. These helpers are pure and shared by the
 * store (support, preview, move, delete, replace) and 66-A's `onTopSpot`; the rule itself is the engine's `beddingLayerY`.
 */

type Sibling = { item: PlacedItem; dims: ProductDims };

/** The y of `guest` (bottom): the seat plane, or on the lower-layer `siblings` it overlaps (never above the soft host's seat range). */
export function layeredBase(
  support: Extract<SurfaceSupport, { supported: true }>,
  guest: PlacedItem,
  guestDims: ProductDims,
  siblings: readonly Sibling[],
  polygon: readonly Vec2[],
): number {
  const seat = guestBaseY(support.topY, guestDims, guest);
  if ((beddingLayerOf(guestDims.categorySlug) ?? 0) === 0) return seat;
  const lowerSiblings = siblings.filter((sibling) => isLowerBeddingLayer(guestDims.categorySlug, sibling.dims.categorySlug));
  const lower = lowerSiblings.map((sibling) => beddingLayerItemOf(sibling.item, sibling.dims, polygon));
  if (lower.length === 0) return seat;
  const footprint = beddingLayerItemOf(guest, guestDims, polygon).footprint;
  // 66-E D1: over a draped or folded layer-0 cover the cap is the seat range plus the stack allowance (the lift itself never
  // exceeds the top of the sibling it overlaps), the same bound validation accepts; flat covers keep the seat range.
  const covered = lowerSiblings.some((sibling) => isDrapedLayerZero(sibling.item, sibling.dims));
  const cap = (support.range?.max ?? Infinity) + (covered ? BEDDING_STACK_ALLOWANCE : 0);
  return beddingLayerY(seat, { footprint, categorySlug: guestDims.categorySlug }, lower, cap);
}

/** The guests of `hostId` other than `guestId`, with the dims the cache knows (an unknown one cannot be a lower layer). */
function siblingsOn(items: readonly PlacedItem[], hostId: string, guestId: string, dims: ReadonlyMap<string, ProductDims>): Sibling[] {
  const result: Sibling[] = [];
  for (const item of items) {
    if (item.parentItemId !== hostId || item.id === guestId || item.anchor !== 'SURFACE') continue;
    const d = itemDims(item, dims);
    if (d) result.push({ item, dims: d });
  }
  return result;
}

/** `layeredBase` with the siblings read from the scene's item list. */
export function layeredGuestBase(
  support: Extract<SurfaceSupport, { supported: true }>,
  guest: PlacedItem,
  guestDims: ProductDims,
  items: readonly PlacedItem[],
  hostId: string,
  dims: ReadonlyMap<string, ProductDims>,
  polygon: readonly Vec2[],
): number {
  if ((beddingLayerOf(guestDims.categorySlug) ?? 0) === 0) return guestBaseY(support.topY, guestDims, guest);
  return layeredBase(support, guest, guestDims, siblingsOn(items, hostId, guest.id, dims), polygon);
}

const SAME_Y = 1e-9;

/**
 * Re-seats the upper bedding layers (throw, pillow) on `hostIds` (default: every host) after a lower layer was deleted, moved,
 * replaced or added: each guest's y becomes the seat plane plus the lower layers under it, lowest layer first so a pillow over a
 * throw over a duvet stacks. Idempotent; returns the same array when nothing changes.
 */
export function reseatBeddingLayers(
  items: readonly PlacedItem[],
  dims: ReadonlyMap<string, ProductDims>,
  polygon: readonly Vec2[],
  hostIds?: ReadonlySet<string>,
): readonly PlacedItem[] {
  const upper: { id: string; layer: number }[] = [];
  for (const item of items) {
    if (item.anchor !== 'SURFACE' || !item.parentItemId || (hostIds && !hostIds.has(item.parentItemId))) continue;
    const d = itemDims(item, dims);
    const layer = d ? beddingLayerOf(d.categorySlug) : null;
    if (layer !== null && layer > 0) upper.push({ id: item.id, layer });
  }
  if (upper.length === 0) return items;
  upper.sort((a, b) => a.layer - b.layer);
  let current = items;
  for (const { id } of upper) {
    const guest = current.find((item) => item.id === id)!;
    const host = current.find((item) => item.id === guest.parentItemId);
    const guestDims = itemDims(guest, dims), hostDims = host && itemDims(host, dims);
    if (!host || !guestDims || !hostDims) continue;
    const support = itemSurfaceSupport(host, hostDims, guest, guestDims, polygon);
    if (!support.supported) continue;
    const y = layeredGuestBase(support, guest, guestDims, current, host.id, dims, polygon);
    if (Math.abs(y - guest.position.y) <= SAME_Y) continue;
    current = current.map((item) => (item.id === id ? { ...item, position: { ...item.position, y } } : item));
  }
  return current;
}
