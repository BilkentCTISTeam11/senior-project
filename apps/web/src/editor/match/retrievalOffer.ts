/**
 * RS-03 (PR-2): the catalogue offer of the room-scan chain as the editor reads it (worker `roomscan/similarity.ts` `decideMatch`, policy
 * `ask`): at most 5 candidates with the three-part breakdown and a "none of these" that keeps the generated model. Defensive like
 * `matchTypes.ts`: a malformed offer is `null`, a malformed candidate is dropped on its own. Not yet produced by any production run:
 * the proposal wiring is the next step (RS-03 spec), so nothing mounts `RetrievalOfferList` today.
 */
export interface RetrievalOfferCandidate {
  productId: string;
  rank: number;
  score: number;
  breakdown: { image: number | null; dimensions: number; category: number; colour: number | null };
}

export interface RetrievalOffer {
  candidates: RetrievalOfferCandidate[];
  none: 'generated';
}

export type RetrievalChoice = { kind: 'product'; productId: string } | { kind: 'none' };

export const OFFER_MAX = 5;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const unitOrNull = (v: unknown): v is number | null => v === null || unit(v);

function parseCandidate(v: unknown): RetrievalOfferCandidate | null {
  if (!isRecord(v) || typeof v.productId !== 'string' || !v.productId || v.productId.length > 64 || !unit(v.score)) return null;
  if (typeof v.rank !== 'number' || !Number.isInteger(v.rank) || v.rank < 1 || v.rank > OFFER_MAX) return null;
  const b = v.breakdown;
  if (!isRecord(b) || !unitOrNull(b.image) || !unit(b.dimensions) || !unit(b.category) || !unitOrNull(b.colour)) return null;
  return { productId: v.productId, rank: v.rank, score: v.score, breakdown: { image: b.image, dimensions: b.dimensions, category: b.category, colour: b.colour } };
}

export function parseRetrievalOffer(raw: unknown): RetrievalOffer | null {
  if (!isRecord(raw) || raw.kind !== 'ask' || raw.none !== 'generated' || !Array.isArray(raw.candidates)) return null;
  const seen = new Set<string>();
  const ranks = new Set<number>();
  const candidates = raw.candidates.slice(0, OFFER_MAX).flatMap((c) => {
    const p = parseCandidate(c);
    if (!p || seen.has(p.productId) || ranks.has(p.rank)) return [];
    seen.add(p.productId);
    ranks.add(p.rank);
    return [p];
  });
  candidates.sort((a, b) => a.rank - b.rank);
  return { candidates, none: 'generated' };
}

/** Category and colour are shown as one number (the founder's third part): their mean, or the category alone without colours. */
export function categoryColour(b: RetrievalOfferCandidate['breakdown']): number {
  return b.colour === null ? b.category : (b.category + b.colour) / 2;
}
