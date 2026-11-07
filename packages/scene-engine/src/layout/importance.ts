import type { LayoutInput, LayoutResult } from './types';

/**
 * AI-07 E10 (spec 3.1): the importance of a layout request, the only reader of the optional `LayoutRequest.priority` /
 * `essential` fields. Pure and deterministic; every E10 rule reads it, nothing reads the raw fields.
 */
export interface RequestImportance {
  /** Integer 0-5, higher is more important (the brief's slot priority scale). */
  priority: number;
  /** A must-have, pinned or moved item: never traded or yielded. */
  essential: boolean;
}

/** The priority and the flag a request without them reads as, once the input has importance: never traded, never yielded. */
const UNKNOWN: RequestImportance = Object.freeze({ priority: 5, essential: true });

/**
 * Whether at least one request carries `priority` or `essential`. Without importance every E10 rule is off and the solve is
 * exactly E9 (spec 3.1, 4.8).
 */
export function hasImportance(input: Pick<LayoutInput, 'requests'>): boolean {
  return input.requests.some((r) => r.priority !== undefined || r.essential !== undefined);
}

/**
 * Every request's importance by item id. A missing `priority` reads as 5 and a missing `essential` as `true` (partial presence
 * is conservative: an unknown item is never traded or yielded). Meaningful only when `hasImportance(input)`; callers check that
 * first.
 */
export function importanceOf(input: Pick<LayoutInput, 'requests'>): Map<string, RequestImportance> {
  return new Map(
    input.requests.map((r) => [
      r.itemId,
      { priority: r.priority ?? UNKNOWN.priority, essential: r.essential ?? UNKNOWN.essential },
    ]),
  );
}

/**
 * Reporting vector of a result (spec 3.2): `[essential, p5, p4, p3, p2, p1, p0, total]` placed requests. A placed item that is no
 * request (an existing scene item) is left out. Not the keep rule: replay trades and metrics only.
 */
export function counts(input: Pick<LayoutInput, 'requests'>, result: Pick<LayoutResult, 'placed'>): number[] {
  const importance = importanceOf(input);
  const out = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const item of result.placed) {
    const i = importance.get(item.id);
    if (!i) continue;
    if (i.essential) out[0]!++;
    // E10a1 review finding 6: total on an unvalidated input (a fractional or out-of-range priority is rounded and clamped).
    out[1 + 5 - Math.min(5, Math.max(0, Math.round(i.priority)))]!++;
    out[7]!++;
  }
  return out;
}

/** Whether count vector `a` is lexicographically greater than `b` (equal vectors: false). Reporting only. */
export function better(a: readonly number[], b: readonly number[]): boolean {
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const d = (a[k] ?? 0) - (b[k] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}
