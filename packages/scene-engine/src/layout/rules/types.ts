import type { PlacedItem, RoomType } from '@keyif/scene-schema';
import type { LayoutInput } from '../types';

/** AI-31: how a rule takes part. `off` is skipped, `shadow` is measured and reported only, `active` may also steer a generator. */
export type RuleMode = 'off' | 'shadow' | 'active';
/** Context a rule cannot run without; a missing one makes the rule `skipped` (and is named) instead of guessing. */
export type ContextNeed = 'roomType' | 'servingSource' | 'tv' | 'diningTable';

/**
 * Lazy per-evaluation memo (walls, shapes, walkway grids, flood results). A rule asks `get(key, build)`; the first caller builds the
 * value, later rules of the same evaluation reuse it. One cache per `evaluateRules` call, so nothing outlives a layout.
 */
export interface RuleCaches {
  get<T>(key: string, build: () => T): T;
}

export function createRuleCaches(): RuleCaches {
  const memo = new Map<string, unknown>();
  return {
    get<T>(key: string, build: () => T): T {
      if (!memo.has(key)) memo.set(key, build());
      return memo.get(key) as T;
    },
  };
}

export interface RuleContext {
  /** Includes `input.context` (section 3). */
  input: LayoutInput;
  /** The layout being scored. */
  items: readonly PlacedItem[];
  caches: RuleCaches;
}

export interface RuleSpec<M extends Record<string, number> = Record<string, number>> {
  /** Dot id, e.g. 'dining.servingPath', 'tv.screenGlare'. Unique in the registry. */
  id: string;
  rooms: readonly (RoomType | 'ANY')[];
  needs: readonly ContextNeed[];
  /** Pure geometry. `null` = not applicable to this layout. */
  measure(ctx: RuleContext): M | null;
  /** Points on the generators' scale (1 mild, >= 5 serious); 0 = satisfied. */
  cost(m: M): number;
  weight: number;
  /** The most a rule may do without an override: the global flag `shadow` caps it at shadow. */
  defaultMode: RuleMode;
  /** Where the rule comes from (rulebook id, owner rating, standard). */
  source: string;
  explain?(m: M, locale: 'tr' | 'en'): string;
}

export interface RuleResult {
  id: string;
  mode: RuleMode;
  status: 'pass' | 'penalty' | 'skipped' | 'n/a' | 'error';
  /** Unweighted `cost(m)`; the weight is the rule's, applied by whoever consumes it. */
  cost: number;
  metrics: Record<string, number>;
  missing?: ContextNeed[];
  explain?: string;
}
