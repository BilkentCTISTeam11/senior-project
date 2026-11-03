/**
 * Task 60-E: rank a category's products by how close they are in size to the product being replaced. Pure and
 * client-side (§7 Q4: the API has no dimension filter or size sort). The first batch (≤ 2 pages of 60) is ranked as a
 * whole; pages loaded later by scrolling are ranked among themselves and appended (owner decision 2026-11-03).
 */

/** What is being replaced: a placed item's product or a captured object's box. */
export interface EquivalentReference {
  /** Without a category there is no equivalents view (the sheet opens on the full catalogue). */
  categorySlug?: string;
  width: number;
  depth: number;
  height: number;
  /** 0 or absent skips the light price term (captured objects have none). */
  price?: number;
  /** The reference product's primary anchor; used only when the item's current anchor is unknown. */
  anchorType?: string;
}

export interface EquivalentCandidate {
  id: string;
  width: number;
  depth: number;
  height: number;
  price: number;
  anchorType: string;
}

/** Thin products (a rug's height, a frame's depth) are compared from 1 cm so their ratios don't explode. */
export const EQUIV_EPSILON = 0.01;
/** Pages of 60 the equivalents view loads before its first ranking (120 families); later pages load on scroll. */
export const EQUIV_PAGE_SIZE = 60;
export const EQUIV_PAGES = 2;
const WEIGHTS = { width: 1, depth: 0.6, height: 0.8 } as const;
const WEIGHT_SUM = WEIGHTS.width + WEIGHTS.depth + WEIGHTS.height;
const ANCHOR_PENALTY = 0.15;
/** A light price term: a 4× price gap (0.07) weighs less than a 10 % size gap in every dimension (0.095). */
const PRICE_WEIGHT = 0.05;
/** "Benzer boyut": every dimension within ±25 % (N3: the max, not the weighted mean). */
const SIMILAR_LIMIT = Math.log(1.25);

const ratio = (candidate: number, reference: number) =>
  Math.log(Math.max(candidate, EQUIV_EPSILON) / Math.max(reference, EQUIV_EPSILON));

function logRatios(candidate: EquivalentCandidate, reference: EquivalentReference) {
  return {
    width: ratio(candidate.width, reference.width),
    depth: ratio(candidate.depth, reference.depth),
    height: ratio(candidate.height, reference.height),
  };
}

/** Lower is closer. Scale-free and symmetric: half and double size score the same. */
export function equivalenceScore(
  candidate: EquivalentCandidate,
  reference: EquivalentReference,
  anchor: string | undefined,
): number {
  const r = logRatios(candidate, reference);
  const size = Math.sqrt(
    (WEIGHTS.width * r.width ** 2 + WEIGHTS.depth * r.depth ** 2 + WEIGHTS.height * r.height ** 2) / WEIGHT_SUM,
  );
  // N2: the replacement must suit the item's CURRENT anchor (a wall-mounted TV), not the product's primary one.
  const target = anchor ?? reference.anchorType;
  const anchorPenalty = target && candidate.anchorType !== target ? ANCHOR_PENALTY : 0;
  const price =
    candidate.price > 0 && reference.price && reference.price > 0
      ? PRICE_WEIGHT * Math.abs(Math.log(candidate.price / reference.price))
      : 0;
  return size + anchorPenalty + price;
}

export function isSimilarSize(candidate: EquivalentCandidate, reference: EquivalentReference): boolean {
  const r = logRatios(candidate, reference);
  return Math.max(Math.abs(r.width), Math.abs(r.depth), Math.abs(r.height)) <= SIMILAR_LIMIT;
}

/** Score ascending, then id ascending (stable); split into "Benzer boyut" and "Aynı kategoride". */
export function rankEquivalents<T extends EquivalentCandidate>(
  candidates: readonly T[],
  reference: EquivalentReference,
  anchor: string | undefined,
): { similar: T[]; rest: T[] } {
  const ranked = candidates
    .map((candidate) => ({ candidate, score: equivalenceScore(candidate, reference, anchor) }))
    .sort((a, b) => a.score - b.score || (a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0))
    .map((entry) => entry.candidate);
  const similar: T[] = [];
  const rest: T[] = [];
  for (const candidate of ranked) (isSimilarSize(candidate, reference) ? similar : rest).push(candidate);
  return { similar, rest };
}

/**
 * Owner decision 2026-11-03 (infinite scroll): what is already on screen never moves. The first `firstBatchPages` pages
 * are ranked together into "Benzer boyut" / "Aynı kategoride"; every later page is ranked within itself (its similar-size
 * items first) and appended in page order to `more`, after everything shown before it. A card id seen on an earlier
 * page is dropped (offset pagination can repeat a card when the catalogue changes between requests).
 */
export function rankEquivalentPages<T extends EquivalentCandidate>(
  pages: readonly (readonly T[])[],
  firstBatchPages: number,
  reference: EquivalentReference,
  anchor: string | undefined,
): { similar: T[]; rest: T[]; more: T[] } {
  const seen = new Set<string>();
  const fresh = (items: readonly T[]) =>
    items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  const first = rankEquivalents(fresh(pages.slice(0, firstBatchPages).flat()), reference, anchor);
  const more: T[] = [];
  for (const page of pages.slice(firstBatchPages)) {
    const ranked = rankEquivalents(fresh(page), reference, anchor);
    more.push(...ranked.similar, ...ranked.rest);
  }
  return { ...first, more };
}
