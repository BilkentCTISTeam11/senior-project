/** What a listing counts for as a piece of a set; null = not published or no fixed price. */
export type SetPiecePrice = number | 'SOLD_OUT' | null;

/**
 * OC-43: what the vendor form says about the saving of the set on the screen, before it is saved. The rule for a piece stays on the
 * server (`setPiecePrice`); only the sum is made here.
 */
export type SetOfferPreview =
  | { kind: 'offer' | 'offerDraft' | 'noOfferPrice'; amount: number; partsTotal: number }
  | { kind: 'noOfferStore' | 'noOfferSoldOut' | 'noOfferPieces' | 'noOfferVariants' };

const kurus = (value: number): number => Math.round(value * 100);

/** `piecePrice` returns undefined for a piece whose price is not known yet. Null = nothing to say yet. */
export function setOfferPreview(input: {
  price: string;
  hasVariants: boolean;
  memberIds: readonly string[];
  piecePrice: (productId: string) => SetPiecePrice | undefined;
  /** The store is approved; until then none of its products is public, whatever their own state. */
  storeApproved: boolean;
  published: boolean;
}): SetOfferPreview | null {
  const price = kurus(Number(input.price));
  if (!(price > 0) || input.memberIds.length === 0) return null;
  const pieces = input.memberIds.map(input.piecePrice);
  if (pieces.includes(undefined)) return null;
  if (!input.storeApproved) return { kind: 'noOfferStore' };
  if (input.hasVariants) return { kind: 'noOfferVariants' };
  if (pieces.includes(null)) return { kind: 'noOfferPieces' };
  let total = 0;
  for (const piece of pieces) {
    if (typeof piece !== 'number') return { kind: 'noOfferSoldOut' };
    total += kurus(piece);
  }
  const partsTotal = total / 100;
  if (total <= price) return { kind: 'noOfferPrice', amount: partsTotal, partsTotal };
  return { kind: input.published ? 'offer' : 'offerDraft', amount: (total - price) / 100, partsTotal };
}
