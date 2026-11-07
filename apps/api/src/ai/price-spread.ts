import type { CompactCandidate } from './candidate-query.types';

/**
 * AI-14 F8: keeps `limit` candidates spread evenly over the price order (cheapest and dearest included), so an architect-first
 * selection sees the whole range of what fits. Deterministic (price, then id); a pool within the limit is returned sorted.
 */
export function spreadByPrice(pool: readonly CompactCandidate[], limit: number): CompactCandidate[] {
  const ordered = [...pool].sort((a, b) => a.price - b.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (ordered.length <= limit) return ordered;
  if (limit <= 1) return ordered.slice(0, limit);
  const picked = new Set<number>();
  for (let k = 0; k < limit; k++) picked.add(Math.round((k * (ordered.length - 1)) / (limit - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => ordered[i]!);
}
