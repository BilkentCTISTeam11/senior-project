import { seededRandom } from './hash';
import type { CellResult } from './cell-types';
import { LAYERS } from './score';

export const BOOTSTRAP_RESAMPLES = 1000;
export const BOOTSTRAP_SEED = 20261029;

export const mean = (values: readonly number[]): number => (values.length === 0 ? NaN : values.reduce((a, b) => a + b, 0) / values.length);

/** Sample standard deviation (n - 1). */
export function sd(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((n, v) => n + (v - m) ** 2, 0) / (values.length - 1));
}

/** Nearest-rank quantile of an unsorted list. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

export interface Interval { mean: number; lo: number; hi: number; n: number }

/** Mean and bootstrap 95% CI (1 000 resamples, fixed seed). Also used for paired differences (resample the per-cell deltas). */
export function bootstrapMean(values: readonly number[], seed = BOOTSTRAP_SEED, resamples = BOOTSTRAP_RESAMPLES): Interval {
  const n = values.length;
  if (n === 0) return { mean: NaN, lo: NaN, hi: NaN, n: 0 };
  const rand = seededRandom(seed);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[Math.floor(rand() * n)]!;
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  return { mean: mean(values), lo: means[Math.floor(0.025 * resamples)]!, hi: means[Math.min(resamples - 1, Math.floor(0.975 * resamples))]!, n };
}

const pairId = (c: Pick<CellResult, 'briefId' | 'templateKey'>): string => `${c.briefId}|${c.templateKey}`;
/** Cells that count for scores, rates and comparisons. */
export const live = (cells: readonly CellResult[]): CellResult[] => cells.filter((c) => !c.excluded);
export const scoredCells = (cells: readonly CellResult[]): CellResult[] => live(cells).filter((c) => c.scored && c.score !== null);

export interface Noise { sigmaC: number; sigmaDelta32: number; sigmaDelta16: number; pairs: number }

/**
 * Per-cell noise from two repeats: `d_i = score(rep1) - score(rep2)` over scored train cells, `sigmaC = sd(d) / sqrt(2)`.
 * `sigmaDelta(n)` is `sigmaC x sqrt(2/n)` when both runs have one repeat and `sigmaC x sqrt(1.5/n)` when the experiment (one
 * repeat) is compared with the mean of two baseline repeats. `sigmaDelta32` is the train comparison (two baseline repeats),
 * `sigmaDelta16` the validation one (the validation baseline runs once). Zero repeats give zero: candidates mode is deterministic.
 */
export function noiseFromRepeats(cells: readonly CellResult[], scoreOf: (c: CellResult) => number | null = (c) => c.scoreAdj): Noise {
  return noiseFromDiffs(repeatDiffs(cells, scoreOf));
}

/** The repeat differences `score(rep1) - score(rep2)` over the scored train cells of one run. */
export function repeatDiffs(cells: readonly CellResult[], scoreOf: (c: CellResult) => number | null = (c) => c.scoreAdj): number[] {
  const train = scoredCells(cells).filter((c) => c.split === 'train');
  const byPair = new Map<string, Map<number, number>>();
  for (const c of train) {
    const s = scoreOf(c);
    if (s === null) continue;
    const id = pairId(c);
    byPair.set(id, (byPair.get(id) ?? new Map()).set(c.repeat, s));
  }
  return [...byPair.values()].filter((m) => m.has(1) && m.has(2)).map((m) => m.get(1)! - m.get(2)!);
}

const noiseFromDiffs = (d: readonly number[]): Noise => {
  const sigmaC = d.length < 2 ? 0 : sd(d) / Math.SQRT2;
  return { sigmaC, sigmaDelta32: sigmaDelta(sigmaC, 32, 2), sigmaDelta16: sigmaDelta(sigmaC, 16, 1), pairs: d.length };
};

/**
 * AI-07 E9c harness fix: the noise of several runs of one comparison batch (e.g. the train runs `ta`/`tb` beside a
 * validation-only run), pooling each run's own repeat differences (runs are never mixed into one pairing).
 */
export function pooledNoise(runs: readonly (readonly CellResult[])[]): Noise {
  return noiseFromDiffs(runs.flatMap((cells) => repeatDiffs(cells)));
}

export const sigmaDelta = (sigmaC: number, n: number, baselineRepeats: 1 | 2): number => sigmaC * Math.sqrt((baselineRepeats === 2 ? 1.5 : 2) / n);

/**
 * Paired difference `candidate - baseline` of one metric over the cells both runs scored. A baseline with several repeats
 * contributes the mean of them. A pair with an excluded or unscored cell on either side is dropped.
 */
export function pairedDifference(
  baseline: readonly CellResult[], candidate: readonly CellResult[], pick: (c: CellResult) => number | null = (c) => c.scoreAdj,
  seed = BOOTSTRAP_SEED,
): { deltas: number[]; interval: Interval; dropped: number } {
  const collect = (cells: readonly CellResult[]) => {
    const m = new Map<string, number[]>();
    const bad = new Set<string>();
    for (const c of cells) {
      if (c.excluded || !c.scored) { bad.add(pairId(c)); continue; }
      const v = pick(c);
      if (v === null) { bad.add(pairId(c)); continue; }
      m.set(pairId(c), [...(m.get(pairId(c)) ?? []), v]);
    }
    return { m, bad };
  };
  const a = collect(baseline);
  const b = collect(candidate);
  const ids = new Set([...a.m.keys(), ...b.m.keys(), ...a.bad, ...b.bad]);
  const deltas: number[] = [];
  let dropped = 0;
  for (const id of [...ids].sort()) {
    const x = a.m.get(id);
    const y = b.m.get(id);
    if (a.bad.has(id) || b.bad.has(id) || !x || !y) { dropped++; continue; }
    deltas.push(mean(y) - mean(x));
  }
  return { deltas, interval: bootstrapMean(deltas, seed), dropped };
}

const group = <T>(items: readonly T[], keyOf: (t: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const i of items) m.set(keyOf(i), [...(m.get(keyOf(i)) ?? []), i]);
  return m;
};
const nm = (values: readonly number[]): { n: number; mean: number } => ({ n: values.length, mean: mean(values) });
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

export interface Aggregates {
  cells: { total: number; excluded: number; scored: number };
  overall: { score: number; scoreAdj: number; essentialCoverage: number; essentialCoverageAdj: number; slotCoverage: number; slotCoverageAdj: number; layerCoverage: number; budgetFit: number };
  perSplit: Record<string, Interval & { scoreAdjMean: number }>;
  perRoom: Record<string, { n: number; mean: number }>;
  perTier: Record<string, { n: number; mean: number }>;
  perRoomTier: Record<string, { n: number; mean: number }>;
  perLayer: Record<string, { placed: number; requested: number; coverage: number }>;
  unplacedHistogram: Record<string, number>;
  noMatchByCause: Record<string, number>;
  noMatchTopCategories: { category: string; noMatch: number; unplacedReasons: Record<string, number> }[];
  strictWindowOnly: number;
  expectMetRate: number | null;
  failureRate: number;
  finishesOnlyRate: { overall: number; perTier: Record<string, number> };
  cheapPickRate: number;
  requestedInstances: number;
  cost: { mean: number; p95: number; tokenCostMean: number; total: number; okMean: number };
  latency: { p50: number; p95: number };
  hardGateViolations: number;
  e6: E6Aggregates;
  layout: LayoutAggregates;
}

/**
 * AI-07 E9a: the `layoutQuality` metrics aggregated and paired (spec 6.1); `orientationErrors` and `windowFrontItems` are counts.
 * E9b adds the default/named split of `orientationErrors`, E9c `groupCohesion` (cells captured before them lack the fields and are
 * skipped; the replay back-computes both arms with the current code, S1).
 */
export const LAYOUT_METRICS = ['floatingRatio', 'orientationErrors', 'orientationErrorsDefault', 'orientationErrorsNamed', 'nearestRelatedGapM', 'relatedExcessGapM', 'relatedFarShare', 'walkwayWidthM', 'densityRatio', 'windowFrontItems', 'groupCohesion', 'useZoneIntrusions', 'useZoneIntrusionM2', 'useZoneWallBlocked'] as const;
export type LayoutMetric = (typeof LAYOUT_METRICS)[number];

export interface LayoutAggregates {
  /** Live cells that report a layout. */
  cells: number;
  /** Per metric: cells with a value (null values are skipped) and their mean. */
  metrics: Record<LayoutMetric, { n: number; mean: number }>;
  solveMs: { p50: number; p95: number; max: number };
  /** The solver's search budget used per cell: cost (against `LAYOUT_LIMITS.cost`) and validations (against `.total`). */
  search: { costMean: number; costMax: number; totalMean: number; totalMax: number };
  placed: number;
  requests: number;
  unplacedHistogram: Record<string, number>;
}

/** Mean of each metric over the given qualities, skipping nulls (shared by the report and `layout-replay.ts`). */
export function layoutMetricMeans(qualities: readonly { [K in LayoutMetric]?: number | null }[]): Record<LayoutMetric, { n: number; mean: number }> {
  return Object.fromEntries(LAYOUT_METRICS.map((m) => {
    const values = qualities.map((q) => q[m]).filter((v): v is number => typeof v === 'number');
    return [m, { n: values.length, mean: mean(values) }];
  })) as Record<LayoutMetric, { n: number; mean: number }>;
}

export function layoutAggregates(allCells: readonly CellResult[]): LayoutAggregates {
  const layouts = live(allCells).flatMap((c) => (c.layout ? [c.layout] : []));
  const max = (values: number[]) => (values.length === 0 ? NaN : Math.max(...values));
  const unplacedHistogram: Record<string, number> = {};
  for (const l of layouts) for (const [k, n] of Object.entries(l.unplaced)) unplacedHistogram[k] = (unplacedHistogram[k] ?? 0) + n;
  const ms = layouts.map((l) => l.solveMs);
  return {
    cells: layouts.length,
    metrics: layoutMetricMeans(layouts.map((l) => l.quality)),
    solveMs: { p50: quantile(ms, 0.5), p95: quantile(ms, 0.95), max: max(ms) },
    search: {
      costMean: mean(layouts.map((l) => l.search.cost)), costMax: max(layouts.map((l) => l.search.cost)),
      totalMean: mean(layouts.map((l) => l.search.total)), totalMax: max(layouts.map((l) => l.search.total)),
    },
    placed: sum(layouts.map((l) => l.placed)),
    requests: sum(layouts.map((l) => l.requests)),
    unplacedHistogram,
  };
}

/** One paired layout-metric comparison (this run - compared run) over the cells both report, paired by brief, room and repeat. */
export interface LayoutComparison { label: string; runId: string; metric: LayoutMetric; delta: Interval }

export function compareLayout(label: string, runId: string, baseline: readonly CellResult[], candidate: readonly CellResult[]): LayoutComparison[] {
  const key = (c: CellResult) => `${c.briefId}|${c.templateKey}|${c.repeat}`;
  const base = new Map(live(baseline).flatMap((c) => (c.layout ? [[key(c), c.layout.quality] as const] : [])));
  const pairs = live(candidate).flatMap((c) => {
    const b = c.layout ? base.get(key(c)) : undefined;
    return b && c.layout ? [{ key: key(c), base: b, cand: c.layout.quality }] : [];
  }).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return LAYOUT_METRICS.map((metric) => {
    const deltas = pairs.flatMap((p) => {
      const x = p.base[metric], y = p.cand[metric];
      return typeof x !== 'number' || typeof y !== 'number' ? [] : [y - x];
    });
    return { label, runId, metric, delta: bootstrapMean(deltas) };
  });
}

/** AI-07 E6a metrics. Cells written before E6a lack the fields and count as zeros. */
export interface E6Aggregates {
  /** Σ(dropped + trimmed + forgotten) / Σ a5Items over scored OK cells (NaN without A5 items); the E6b guard is <= 0.10 on train. */
  relationDropRate: number;
  relationDropRateBySplit: Record<string, number>;
  /** Σ bare / Σ a5Items over scored OK cells: model-sent `{ item }` relations pass the usability rule but carry no intent (info). */
  relationBareRate: number;
  /** Share of live cells whose relations stage was truncated / that used the proposal's one retry. */
  relationsTruncRate: number;
  retryRate: number;
  unmetCount: number;
  surfaceWish: { wished: number; matched: number };
  /** Σ matched / Σ wished (NaN when nothing was wished). */
  surfaceWishMatchRate: number;
  resizeSuggestions: number;
  unplacedCauseHistogram: Record<string, number>;
  /** AI-07 E6d: candidate phase over cells that report it (NaN without any): mean and max wall time, slowest slot, cut-off slots. */
  candidatePhase: { cells: number; meanMs: number; maxMs: number; maxSlotMs: number; maxSlotQueries: number; unfinished: number };
}

/**
 * The drop rate is conservative: one item can count twice (a trimmed relation plus a dropped duplicate, or an unknown-alias drop
 * plus the item it therefore forgot).
 */
const dropRate = (cells: readonly CellResult[]): number => {
  const items = sum(cells.map((c) => c.relations?.a5Items ?? 0));
  return items === 0 ? NaN : sum(cells.map((c) => (c.relations?.dropped ?? 0) + (c.relations?.trimmed ?? 0) + (c.relations?.forgotten ?? 0))) / items;
};

const bareRate = (cells: readonly CellResult[]): number => {
  const items = sum(cells.map((c) => c.relations?.a5Items ?? 0));
  return items === 0 ? NaN : sum(cells.map((c) => c.relations?.bare ?? 0)) / items;
};

function phaseOf(cells: readonly CellResult[]): E6Aggregates['candidatePhase'] {
  const phases = cells.flatMap((c) => (c.candidatePhase ? [c.candidatePhase] : []));
  const max = (values: number[]) => (values.length === 0 ? NaN : Math.max(...values));
  return {
    cells: phases.length, meanMs: phases.length === 0 ? NaN : sum(phases.map((p) => p.phaseMs)) / phases.length, maxMs: max(phases.map((p) => p.phaseMs)),
    maxSlotMs: max(phases.map((p) => p.maxSlotMs)), maxSlotQueries: max(phases.map((p) => p.maxSlotQueries)), unfinished: sum(phases.map((p) => p.unfinished)),
  };
}

function e6Aggregates(cells: readonly CellResult[], scored: readonly CellResult[]): E6Aggregates {
  const scoredOk = scored.filter((c) => c.outcome === 'OK');
  const share = (pick: (c: CellResult) => boolean) => (cells.length === 0 ? 0 : cells.filter(pick).length / cells.length);
  const wished = sum(cells.map((c) => c.surfaceWish?.wished ?? 0));
  const matched = sum(cells.map((c) => c.surfaceWish?.matched ?? 0));
  const causes: Record<string, number> = {};
  for (const c of cells) for (const [k, n] of Object.entries(c.unplacedCauseHistogram ?? {})) causes[k] = (causes[k] ?? 0) + n;
  return {
    relationDropRate: dropRate(scoredOk),
    relationDropRateBySplit: Object.fromEntries([...group(scoredOk, (c) => c.split)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, dropRate(v)])),
    relationBareRate: bareRate(scoredOk),
    relationsTruncRate: share((c) => !!c.relations?.truncated),
    retryRate: share((c) => !!c.relations?.retried),
    unmetCount: sum(cells.map((c) => c.unmetCount ?? 0)),
    surfaceWish: { wished, matched },
    surfaceWishMatchRate: wished === 0 ? NaN : matched / wished,
    resizeSuggestions: sum(cells.map((c) => c.resizeSuggestions ?? 0)),
    unplacedCauseHistogram: causes,
    candidatePhase: phaseOf(cells),
  };
}

/**
 * One paired `scoreAdj` comparison of this run with an earlier one (AI-07 E6 non-inferiority: `Δ >= -2 x σΔ`). `nonInferior` is
 * null when no σ is available (no repeat pairs anywhere): the test cannot be run, which is not a failure (AI-07 E9c fix).
 */
export interface RunComparison {
  label: string; runId: string; split: string; delta: Interval; dropped: number; sigmaDelta: number; nonInferior: boolean | null;
  /** Where σ came from: the baseline's repeats, the candidate's, the batch's train runs (`AI_EVAL_NOISE_RUNS`), or none. */
  sigmaSource: 'baseline' | 'candidate' | 'batch' | 'none';
}

/**
 * Paired deltas per split against `baseline`, with σΔ(32) for train and σΔ(16) for validation from the baseline's repeats, else
 * the candidate's, else the pooled train repeats of the other runs of the same comparison batch (`batch`, e.g. `ta`/`tb` for a
 * validation-only run), each needing at least two repeat pairs. Without any, σ is unavailable and `nonInferior` is null. Hard
 * cells are never compared.
 */
export function compareRuns(
  label: string, runId: string, baseline: readonly CellResult[], candidate: readonly CellResult[], batch: readonly (readonly CellResult[])[] = [],
): RunComparison[] {
  const options: [RunComparison['sigmaSource'], Noise][] = [
    ['baseline', noiseFromRepeats(baseline)], ['candidate', noiseFromRepeats(candidate)], ['batch', pooledNoise(batch)],
  ];
  const [sigmaSource, noise] = options.find(([, n]) => n.pairs >= 2 && n.sigmaC > 0) ?? ['none' as const, noiseFromDiffs([])];
  const splits = [...new Set(scoredCells(candidate).map((c) => c.split))].filter((s) => s !== 'hard').sort();
  return splits.map((split) => {
    const diff = pairedDifference(baseline.filter((c) => c.split === split), candidate.filter((c) => c.split === split));
    const sigma = split === 'train' ? noise.sigmaDelta32 : noise.sigmaDelta16;
    const nonInferior = sigmaSource === 'none' ? null : diff.interval.n > 0 && diff.interval.mean >= -2 * sigma;
    return { label, runId, split, delta: diff.interval, dropped: diff.dropped, sigmaDelta: sigma, nonInferior, sigmaSource };
  });
}

/** The report's non-inferiority cell: `yes`, `NO`, or `sigma unavailable` when no σ could be estimated. */
export const nonInferiorText = (c: Pick<RunComparison, 'nonInferior'>): string =>
  c.nonInferior === null ? 'sigma unavailable' : c.nonInferior ? 'yes' : 'NO';

/** Everything the report and the loop need, from the non-excluded cells only. */
export function aggregate(allCells: readonly CellResult[]): Aggregates {
  const cells = live(allCells);
  const scored = scoredCells(allCells);
  const m = (pick: (c: CellResult) => number) => mean(scored.map(pick));
  const perSplit: Aggregates['perSplit'] = {};
  for (const [split, list] of group(scored, (c) => c.split)) {
    const adj = list.map((c) => c.scoreAdj ?? 0);
    perSplit[split] = { ...bootstrapMean(adj), scoreAdjMean: mean(adj) };
  }
  const table = (keyOf: (c: CellResult) => string) => Object.fromEntries([...group(scored, keyOf)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, nm(v.map((c) => c.scoreAdj ?? 0))]));
  const perLayer: Aggregates['perLayer'] = {};
  for (const layer of LAYERS) {
    const placed = sum(scored.map((c) => c.coverage.layers[layer]?.placed ?? 0));
    const requested = sum(scored.map((c) => c.coverage.layers[layer]?.requested ?? 0));
    perLayer[layer] = { placed, requested, coverage: requested === 0 ? NaN : placed / requested };
  }
  const unplacedHistogram: Record<string, number> = {};
  const noMatchByCause: Record<string, number> = {};
  const byCat = new Map<string, { noMatch: number; unplacedReasons: Record<string, number> }>();
  for (const c of cells) {
    for (const [r, n] of Object.entries(c.unplacedHistogram)) unplacedHistogram[r] = (unplacedHistogram[r] ?? 0) + n;
    for (const [r, n] of Object.entries(c.noMatch.causeHistogram)) noMatchByCause[r] = (noMatchByCause[r] ?? 0) + n;
    for (const [cat, reasons] of Object.entries(c.unplacedByCategory)) {
      const row = byCat.get(cat) ?? { noMatch: 0, unplacedReasons: {} };
      for (const [r, n] of Object.entries(reasons)) { row.unplacedReasons[r] = (row.unplacedReasons[r] ?? 0) + n; if (r === 'NO_MATCH') row.noMatch += n; }
      byCat.set(cat, row);
    }
  }
  const expectCells = cells.filter((c) => c.expectMet !== null);
  const okCells = cells.filter((c) => c.outcome === 'OK');
  const picks = sum(cells.map((c) => c.cheap.picks));
  const costs = cells.map((c) => c.costUsd);
  const finishesByTier = Object.fromEntries([...group(okCells, (c) => c.tier)].map(([tier, list]) => [tier, list.filter((c) => c.finishesOnly).length / list.length]));
  return {
    cells: { total: allCells.length, excluded: allCells.length - cells.length, scored: scored.length },
    overall: {
      score: m((c) => c.score ?? 0), scoreAdj: m((c) => c.scoreAdj ?? 0), essentialCoverage: m((c) => c.coverage.essentialCoverage), essentialCoverageAdj: m((c) => c.coverage.essentialCoverageAdj),
      slotCoverage: m((c) => c.coverage.slotCoverage), slotCoverageAdj: m((c) => c.coverage.slotCoverageAdj), layerCoverage: m((c) => c.coverage.layerCoverage), budgetFit: m((c) => c.budgetFit),
    },
    perSplit,
    perRoom: table((c) => c.templateKey),
    perTier: table((c) => c.tier),
    perRoomTier: table((c) => `${c.templateKey}|${c.tier}`),
    perLayer,
    unplacedHistogram,
    noMatchByCause,
    noMatchTopCategories: [...byCat].map(([category, v]) => ({ category, ...v })).filter((r) => r.noMatch > 0).sort((a, b) => b.noMatch - a.noMatch || (a.category < b.category ? -1 : 1)).slice(0, 10),
    strictWindowOnly: noMatchByCause.STRICT_WINDOW_ONLY ?? 0,
    expectMetRate: expectCells.length === 0 ? null : expectCells.filter((c) => c.expectMet).length / expectCells.length,
    failureRate: cells.length === 0 ? 0 : cells.filter((c) => c.failure).length / cells.length,
    finishesOnlyRate: { overall: okCells.length === 0 ? 0 : okCells.filter((c) => c.finishesOnly).length / okCells.length, perTier: finishesByTier },
    cheapPickRate: picks === 0 ? 0 : sum(cells.map((c) => c.cheap.cheap)) / picks,
    requestedInstances: mean(scored.map((c) => c.coverage.requestedInstances)),
    cost: { mean: mean(costs), p95: quantile(costs, 0.95), tokenCostMean: mean(cells.map((c) => c.tokenCostUsd)), total: sum(costs), okMean: mean(okCells.map((c) => c.costUsd)) },
    latency: { p50: quantile(cells.map((c) => c.latencyMs), 0.5), p95: quantile(cells.map((c) => c.latencyMs), 0.95) },
    hardGateViolations: cells.filter((c) => c.hardGateViolation).length,
    e6: e6Aggregates(cells, scored),
    layout: layoutAggregates(allCells),
  };
}

/**
 * AI-07 J0: exact binomial helpers for the judge pairings (log space, so long series do not underflow).
 * `binomialCdf(k, n)` is P(X <= k) for X ~ Bin(n, 1/2).
 */
const lnFactorial = (() => {
  const cache = [0];
  return (n: number): number => {
    for (let i = cache.length; i <= n; i++) cache.push(cache[i - 1]! + Math.log(i));
    return cache[n]!;
  };
})();
/** Bin(n, 1/2) probabilities: the exact-as-doubles recurrence p(i+1) = p(i)(n-i)/(i+1) while 2^-n is representable, else log space. */
const binomialPmfs = (n: number): number[] => {
  const out: number[] = [];
  if (n <= 1000) {
    let p = 0.5 ** n;
    for (let i = 0; i <= n; i++) { out.push(p); p = (p * (n - i)) / (i + 1); }
  } else {
    for (let i = 0; i <= n; i++) out.push(Math.exp(lnFactorial(n) - lnFactorial(i) - lnFactorial(n - i) - n * Math.LN2));
  }
  return out;
};
export function binomialCdf(k: number, n: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  const pmf = binomialPmfs(n);
  let p = 0;
  for (let i = 0; i <= k; i++) p += pmf[i]!;
  return Math.min(1, p);
}
/** P(X >= k) for X ~ Bin(n, 1/2), summed directly (no `1 - cdf` cancellation for small tails). */
export function binomialUpper(k: number, n: number): number {
  if (k <= 0) return 1;
  const pmf = binomialPmfs(n);
  let p = 0;
  for (let i = n; i >= k; i--) p += pmf[i]!;
  return Math.min(1, p);
}

/** Two-sided exact sign test over wins and losses (ties left out): `min(1, 2 x P(X <= min(w, l)))`; 1 when there is no untied pair. */
export const signTest = (wins: number, losses: number): number => (wins + losses === 0 ? 1 : Math.min(1, 2 * binomialCdf(Math.min(wins, losses), wins + losses)));

/**
 * Exact paired McNemar test on a binary tag over the same requests: `aOnly` requests carry the tag in arm A only, `bOnly` in arm B
 * only (the concordant ones carry no information). `pTwoSided` is the exact binomial two-sided p of the discordant pairs, `pAWorse`
 * the one-sided p that A carries the tag more often (P(X >= aOnly) under Bin(aOnly + bOnly, 1/2)); both are 1 without discordant pairs.
 */
export function mcnemarExact(aOnly: number, bOnly: number): { aOnly: number; bOnly: number; pTwoSided: number; pAWorse: number } {
  const n = aOnly + bOnly;
  return { aOnly, bOnly, pTwoSided: signTest(aOnly, bOnly), pAWorse: n === 0 ? 1 : binomialUpper(aOnly, n) };
}

/** Paired deltas: mean, sample SD, SE, and the win / tie / loss sign test. */
export interface PairedStats { n: number; delta: number; sd: number; se: number; wins: number; ties: number; losses: number; signP: number }
export function pairedStats(deltas: readonly number[]): PairedStats {
  const n = deltas.length;
  const wins = deltas.filter((d) => d > 0).length;
  const losses = deltas.filter((d) => d < 0).length;
  const s = sd(deltas);
  return { n, delta: mean(deltas), sd: s, se: n === 0 ? NaN : s / Math.sqrt(n), wins, ties: n - wins - losses, losses, signP: signTest(wins, losses) };
}
