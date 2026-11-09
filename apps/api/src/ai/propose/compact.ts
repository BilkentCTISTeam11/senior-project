import type { CompactCandidate } from '../candidate-query.types';
import { isFloorObjectCategory, isTightRoom } from './capacity';

/**
 * AI-07 E10e-c (spec 4.6.3, owner decision 5a, re-review 2 R2-2, Q24): size-aware A3 selection in tight rooms. Deterministic code
 * reorders what A3 offers; Haiku still picks among the candidates (the selection prompt and schema are unchanged, and candidate
 * rows already carry `sizeM`). Nothing is filtered: every product offered comes from the same query with the same filters.
 */

/** Candidates offered per slot (`CANDIDATE_LIMIT` of the pipeline). */
export const COMPACT_LIMIT = 8;
/** Of them, the smallest footprints (the rest come from today's order, so the size range the user may want stays offered). */
export const COMPACT_KEEP = 6;
/** Same-thing floor (R2-2a): a compact candidate's footprint is at least this share of the median footprint of today's top 8. */
export const COMPACT_MIN_SHARE = 0.6;

/**
 * Frozen exclusions (R2-2b/c): categories whose size defines what was asked for.
 * - `yatak`: an adult bed; a single bed is not a compact double.
 * - `yemek-masasi` when seats (`sandalye`, `tabure`) are planned: seat capacity cannot be derived from the fixture's dims.
 */
export const COMPACT_EXCLUDED: ReadonlySet<string> = new Set(['yatak']);
export const COMPACT_EXCLUDED_WITH_SEATS: ReadonlySet<string> = new Set(['yemek-masasi']);
export const COMPACT_SEAT_CATEGORIES: ReadonlySet<string> = new Set(['sandalye', 'tabure']);

/** Whether a slot of `category` gets compact-first selection in a tight room. */
export function compactEligible(category: string, seatsPlanned: boolean): boolean {
  if (!isFloorObjectCategory(category) || COMPACT_EXCLUDED.has(category)) return false;
  return !(seatsPlanned && COMPACT_EXCLUDED_WITH_SEATS.has(category));
}

const footprintOf = (c: CompactCandidate): number => (c.kind === 'OBJECT' ? c.dimsM[0] * c.dimsM[1] : Number.POSITIVE_INFINITY);
const maxSideOf = (c: CompactCandidate): number => (c.kind === 'OBJECT' ? Math.max(c.dimsM[0], c.dimsM[1]) : Number.POSITIVE_INFINITY);
const lexical = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const median = (xs: readonly number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Compact-first ranking of one slot's pool (spec 4.6.3.4).
 * - `today`: the pool in today's order (price ascending as the service returns it, or `nearestToBudget` on the relaxed paths);
 *   its first `COMPACT_LIMIT` are what A3 offers today. `pool` and `today` hold the same candidates.
 * - Keeps `COMPACT_KEEP` candidates with the smallest footprint (`width × depth`; ties: smaller max side, lower price, id) among
 *   those whose footprint is at least `COMPACT_MIN_SHARE` × the median footprint of today's top `COMPACT_LIMIT`.
 * - Fills up to `COMPACT_LIMIT` with the first candidates of today's order not already kept; the cheapest of today's top
 *   `COMPACT_LIMIT` is always among them (review F3).
 * - Returns the compact ones first in footprint order, then the rest in today's order. Pure and deterministic; the compact part
 *   does not depend on the order of `pool`.
 */
export function compactFirst(pool: readonly CompactCandidate[], today: readonly CompactCandidate[] = pool, limit = COMPACT_LIMIT): CompactCandidate[] {
  const floor = COMPACT_MIN_SHARE * median(today.slice(0, limit).filter((c) => c.kind === 'OBJECT').map(footprintOf));
  const compact = [...pool]
    // The tolerance only absorbs float error for a footprint at exactly 0.6 x the median (dims are mm-rounded metres).
    .filter((c) => c.kind === 'OBJECT' && footprintOf(c) >= floor - 1e-12)
    .sort((a, b) => footprintOf(a) - footprintOf(b) || maxSideOf(a) - maxSideOf(b) || a.price - b.price || lexical(a.id, b.id))
    .slice(0, Math.min(COMPACT_KEEP, limit));
  const kept = new Set(compact.map((c) => c.id));
  // E10e-c review F3 (spec note): the cheapest of today's offers always stays offered, on every path (the strict path's today
  // order is price ascending, so it is first there anyway; on the relaxed paths it is not), so `minimumTotal` and the budget's
  // downgrade options can never get worse than today's.
  const cheapest = [...today.slice(0, limit)].sort((a, b) => a.price - b.price || lexical(a.id, b.id))[0];
  const ordered = cheapest && !kept.has(cheapest.id) ? [cheapest, ...today.filter((c) => c.id !== cheapest.id)] : today;
  const rest = ordered.filter((c) => !kept.has(c.id)).slice(0, Math.max(0, limit - compact.length));
  return [...compact, ...rest];
}

export interface CompactPlan {
  /** The room is tight (`isTightRoom`). */
  tight: boolean;
  usableFloorM2: number;
  floorItems: number;
  /** Every planned floor-object instance (slots plus pinned floor products). */
  plannedFloorItems: number;
  /** The slots that get compact-first selection (empty when the room is not tight). */
  slotIds: Set<string>;
}

/**
 * Spec 4.6.3.1-2: the tight-room decision of one proposal, after `planSlots` and before A3, and the slots it applies to (every
 * floor-object OBJECT slot that is no opening and not excluded, named or not). `pinnedCategories`: one entry per pinned product.
 */
export function compactPlan(
  slots: readonly { slotId: string; category: string; kind: 'OBJECT' | 'SURFACE'; openingId?: string; count: number }[],
  pinnedCategories: readonly string[], capacity: { floorItems: number; usableFloorM2: number },
): CompactPlan {
  const objects = slots.filter((s) => s.kind === 'OBJECT' && s.openingId === undefined);
  const plannedFloorItems = objects.reduce((n, s) => n + (isFloorObjectCategory(s.category) ? s.count : 0), 0)
    + pinnedCategories.filter(isFloorObjectCategory).length;
  const tight = isTightRoom(plannedFloorItems, capacity);
  const seatsPlanned = objects.some((s) => COMPACT_SEAT_CATEGORIES.has(s.category)) || pinnedCategories.some((c) => COMPACT_SEAT_CATEGORIES.has(c));
  const slotIds = new Set(tight ? objects.filter((s) => compactEligible(s.category, seatsPlanned)).map((s) => s.slotId) : []);
  return { tight, usableFloorM2: capacity.usableFloorM2, floorItems: capacity.floorItems, plannedFloorItems, slotIds };
}
