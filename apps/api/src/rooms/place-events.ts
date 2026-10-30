/**
 * FR-REC-06 / CV2-05v-2c: which items of a saved scene count as "newly placed" (one PLACE interaction each).
 *
 * The identity of a placement is the `(item id, product id)` pair, not the item id alone: swapping a placed item to a
 * sibling (a colour/size family member) keeps the item id but places a different product, which must be logged for
 * that product (it feeds the placement count and review eligibility). An identical re-save, a move or a tint change
 * keeps the pair and logs nothing. A swap A -> B -> A across autosaves logs B again each time it comes back
 * (accepted, spec section 4.7).
 */
export interface PlacedItemRef {
  id: string;
  productId: string;
}

const pairKey = (item: PlacedItemRef): string => `${item.id}\u0000${item.productId}`;

export function newlyPlacedItems<T extends PlacedItemRef>(
  previous: readonly PlacedItemRef[],
  next: readonly T[],
  knownProducts: { has(productId: string): boolean },
): T[] {
  const before = new Set(previous.map(pairKey));
  return next.filter((i) => !before.has(pairKey(i)) && knownProducts.has(i.productId));
}
