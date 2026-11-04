/**
 * CV3-05a §4.4 — auto-fill of one free interval of a kitchen run with standard module widths and scribe fillers.
 * Pure integer arithmetic in centimetres: a DP over the exact module sum for the lowest (cost, pieces), a greedy
 * largest-first reconstruction for the lexicographic width order (m3), and an outer loop over the sum and the fillers.
 */

/** §4.4: the fill widths (cm) before the intersection with the fill template's standards. */
export const FILL_WIDTHS_CM: readonly number[] = [30, 40, 45, 50, 60, 80, 90];
/** §4.4 filler widths (cm) and the filler target (R2). */
export const FILLER_MIN_CM = 3;
export const FILLER_MAX_CM = 15;
export const FILLER_TARGET_CM = 5;

/** §4.4 module cost (×5 integers): 60 → 5; 80 and 90 → 10; 30/40/45/50 → 15. */
export const fillWidthCost = (cm: number): number => (cm === 60 ? 5 : cm === 80 || cm === 90 ? 10 : 15);
/** §4.4 filler cost (×5 integers): 25 + |f − 5|. */
export const fillerCost = (cm: number): number => 25 + Math.abs(cm - FILLER_TARGET_CM);

export interface FillOptions {
  /** Fillers forced at the interval's wall-closed ends (0–2, R2). */
  forced?: number;
  /** At most one optional filler at a corner end (a run without a wall-closed end). */
  optional?: boolean;
  /** The fill template's standard widths (cm); the fill uses `FILL_WIDTHS_CM ∩ standards`. Default: all. */
  standards?: readonly number[];
}

export interface FillResult {
  /** `N = floor(Λ·100 + 1e-6)`, cm. */
  n: number;
  /** Module widths, cm, largest first. */
  modules: number[];
  /** Filler widths, cm: the forced ones first (one per wall-closed end, in the order given), then the optional one. */
  fillers: number[];
  /** How many of `fillers` are forced (the rest is the optional one). */
  forcedCount: number;
  /** `ΣM + Σf`, cm. */
  coverage: number;
  /** Λ minus the coverage, metres (≥ 0). */
  rest: number;
  cost: number;
}

interface Dp { cost: Int32Array; pieces: Int32Array; widths: number[] }
const INF = 0x3fffffff;
const dpCache = new Map<string, Dp>();

/** Minimum (cost, pieces) for every exact module sum up to `n` (cached per width set; grown on demand). */
function dpFor(widths: readonly number[], n: number): Dp {
  const key = widths.join(',');
  const cached = dpCache.get(key);
  if (cached && cached.cost.length > n) return cached;
  const size = Math.max(n + 1, cached ? cached.cost.length * 2 : 512);
  const cost = new Int32Array(size).fill(INF);
  const pieces = new Int32Array(size).fill(INF);
  cost[0] = 0;
  pieces[0] = 0;
  for (let s = 1; s < size; s++)
    for (const w of widths) {
      if (w > s || cost[s - w]! >= INF) continue;
      const c = cost[s - w]! + fillWidthCost(w);
      const p = pieces[s - w]! + 1;
      if (c < cost[s]! || (c === cost[s]! && p < pieces[s]!)) {
        cost[s] = c;
        pieces[s] = p;
      }
    }
  const dp: Dp = { cost, pieces, widths: [...widths].sort((a, b) => b - a) };
  if (dpCache.size > 16) dpCache.clear();
  dpCache.set(key, dp);
  return dp;
}

/** m3: the largest-first multiset of an optimal exact sum `s` (w is taken when best[s − w] + c(w) = best[s]). */
function reconstruct(dp: Dp, s: number): number[] {
  const out: number[] = [];
  let rest = s;
  let from = 0;
  while (rest > 0) {
    let taken = false;
    for (let i = from; i < dp.widths.length; i++) {
      const w = dp.widths[i]!;
      if (w > rest || dp.cost[rest - w]! >= INF) continue;
      if (dp.cost[rest - w]! + fillWidthCost(w) === dp.cost[rest] && dp.pieces[rest - w]! + 1 === dp.pieces[rest]) {
        out.push(w);
        rest -= w;
        from = i;
        taken = true;
        break;
      }
    }
    if (!taken) throw new Error(`fillSegment: no reconstruction for ${s}`);
  }
  return out;
}

/** Splits `total` cm over `count` fillers within 3–15, balanced (the smaller first); null when impossible. */
function splitFillers(total: number, count: number): number[] | null {
  if (count === 0) return total === 0 ? [] : null;
  if (total < FILLER_MIN_CM * count || total > FILLER_MAX_CM * count) return null;
  const out: number[] = [];
  let rest = total;
  for (let k = count; k > 0; k--) {
    const f = Math.floor(rest / k);
    out.push(f);
    rest -= f;
  }
  return out;
}

const compareDesc = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1, y = b[i] ?? -1;
    if (x !== y) return y - x; // larger first wins
  }
  return 0;
};

/**
 * §4.4 `fillSegment(Λ, {forced, optional})`. Order of choice: the largest coverage `ΣM + Σf ≤ N`, the lowest cost, the
 * fewest pieces, the widths largest-first, smaller fillers. A filler is never placed alone (R3b): below 30 cm nothing is
 * placed. The forced fillers are kept when any fill with them exists; otherwise fewer are used (an interval of 30–32 cm
 * at a wall then holds the module alone).
 */
export function fillSegment(lambda: number, opts: FillOptions = {}): FillResult {
  const n = Number.isFinite(lambda) ? Math.max(0, Math.floor(lambda * 100 + 1e-6)) : 0;
  const widths = FILL_WIDTHS_CM.filter((w) => !opts.standards || opts.standards.includes(w));
  const empty: FillResult = { n, modules: [], fillers: [], forcedCount: 0, coverage: 0, rest: Number.isFinite(lambda) ? Math.max(0, lambda) : 0, cost: 0 };
  if (!widths.length || n < Math.min(...widths)) return empty;
  const dp = dpFor(widths, n);
  const forced = Math.max(0, Math.min(2, opts.forced ?? 0));

  for (let k = forced; k >= 0; k--) {
    let best: { s: number; fillers: number[]; coverage: number; cost: number; pieces: number; modules: number[] } | null = null;
    for (let extra = 0; extra <= (opts.optional ? 1 : 0); extra++) {
      const count = k + extra;
      for (let s = n; s >= 1; s--) {
        // No smaller sum can reach the best coverage any more.
        if (best && s + FILLER_MAX_CM * count < best.coverage) break;
        if (dp.cost[s]! >= INF) continue;
        const room = n - s;
        const total = Math.min(room, FILLER_MAX_CM * count);
        const fillers = splitFillers(total, count);
        if (!fillers) continue;
        const coverage = s + total;
        const cost = dp.cost[s]! + fillers.reduce((sum, f) => sum + fillerCost(f), 0);
        const pieces = dp.pieces[s]! + count;
        if (best) {
          if (coverage !== best.coverage) {
            if (coverage < best.coverage) continue;
          } else if (cost !== best.cost) {
            if (cost > best.cost) continue;
          } else if (pieces !== best.pieces) {
            if (pieces > best.pieces) continue;
          } else {
            const modules = reconstruct(dp, s);
            const order = compareDesc(modules, best.modules);
            const smaller = fillers.reduce((a, b) => a + b, 0) < best.fillers.reduce((a, b) => a + b, 0);
            if (order > 0 || (order === 0 && !smaller)) continue;
            best = { s, fillers, coverage, cost, pieces, modules };
            continue;
          }
        }
        best = { s, fillers, coverage, cost, pieces, modules: reconstruct(dp, s) };
      }
    }
    if (best)
      return {
        n,
        modules: best.modules,
        fillers: best.fillers,
        forcedCount: Math.min(k, best.fillers.length),
        coverage: best.coverage,
        rest: Math.max(0, lambda - best.coverage / 100),
        cost: best.cost,
      };
  }
  return empty;
}

/** §4.4 `REACHABLE`: the module sums the fill widths reach (cm), as a membership test. */
export function fillReachable(cm: number, standards?: readonly number[]): boolean {
  if (cm === 0) return true;
  const widths = FILL_WIDTHS_CM.filter((w) => !standards || standards.includes(w));
  if (!widths.length || cm < 0) return false;
  return dpFor(widths, cm).cost[cm]! < INF;
}
