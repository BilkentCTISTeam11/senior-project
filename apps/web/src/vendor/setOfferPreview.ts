/**
 * OC-43: what the vendor form says about the saving of the set on the screen, before it is saved. The rule for a piece stays on the
 * server (`setPiecePrice`: a number, or null for a piece that is not published or has no fixed price); only the sum is made here.
 */
export type SetOfferPreview =
  | { kind: 'offer' | 'offerDraft' | 'noOfferPrice'; amount: number }
  | { kind: 'noOfferPieces' | 'noOfferVariants' };

const kurus = (value: number): number => Math.round(value * 100);

/** `piecePrice` returns undefined for a piece whose price is not known yet. Null = nothing to say yet. */
export function setOfferPreview(input: {
  price: string;
  hasVariants: boolean;
  memberIds: readonly string[];
  piecePrice: (productId: string) => number | null | undefined;
  published: boolean;
}): SetOfferPreview | null {
  const price = kurus(Number(input.price));
  if (!(price > 0) || input.memberIds.length === 0) return null;
  const pieces = input.memberIds.map(input.piecePrice);
  if (pieces.includes(undefined)) return null;
  if (input.hasVariants) return { kind: 'noOfferVariants' };
  let total = 0;
  for (const piece of pieces) {
    if (piece == null) return { kind: 'noOfferPieces' };
    total += kurus(piece);
  }
  if (total <= price) return { kind: 'noOfferPrice', amount: total / 100 };
  return { kind: input.published ? 'offer' : 'offerDraft', amount: (total - price) / 100 };
}
