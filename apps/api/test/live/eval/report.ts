import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAYOUT_LIMITS } from '@keyif/scene-engine';
import { aggregate, LAYOUT_METRICS, noiseFromRepeats, nonInferiorText, type Aggregates, type LayoutComparison, type Noise, type RunComparison } from './aggregate';
import type { CellResult, EvalMode } from './cell-types';
import type { MergedJudge } from './judge';
import { NO_MATCH_CAUSES } from './classify';
import { LAYERS } from './score';
import { readCells } from './spend';

export interface RunResults {
  runId: string;
  label: string;
  mode: EvalMode;
  matrix: string;
  split: string;
  repeat: number;
  /** False as soon as any cell is invalid or aborted: such a run is not comparable with another. */
  comparable: boolean;
  catalogue: { hash: string; products: number; emptyCategories: string[]; categoryEmptyStatic: string[] };
  config: {
    hash: string; diffHash: string; diffStat: string; headSha: string; model: string;
    effort: Record<string, string>; maxTokens: Record<string, number>; env: Record<string, string>; promptHashes: Record<string, string>; briefsHash: string;
    hardProbesHash?: string;
    hardSuiteHash?: string;
  };
  spend: { usd: number; cap: number; aborted?: string; margin: number };
  cells: CellResult[];
  noise: Noise;
  aggregates: Aggregates;
  /** Paired `scoreAdj` deltas against the compared run and the E6 anchor (AI_EVAL_COMPARE_RUN / AI_EVAL_ANCHOR_RUN). */
  comparisons?: RunComparison[];
  /** AI-07 E9a: paired layout-metric deltas against the same compared runs (cells that report a layout on both sides). */
  layoutComparisons?: LayoutComparison[];
  judge?: MergedJudge;
}

export interface BuildInput {
  runId: string; label: string; mode: EvalMode; matrix: string; split: string; repeat: number;
  catalogue: RunResults['catalogue']; config: RunResults['config']; cells: CellResult[]; cap: number; aborted?: string; comparisons?: RunComparison[];
  layoutComparisons?: LayoutComparison[];
}

/** What a compared run must share with this one; `config.hash` legitimately differs (the anchor is another code state). */
export interface BaselineKey { mode: EvalMode; catalogueHash: string; briefsHash: string; model: string }

/** Why a run cannot serve as the baseline of a paired comparison, or null when it can. */
export function baselineProblem(base: Pick<RunResults, 'mode' | 'comparable' | 'catalogue' | 'config'>, current: BaselineKey): string | null {
  if (!base.comparable) return 'is not comparable (excluded or aborted cells)';
  if (base.mode !== current.mode) return `mode ${base.mode} differs from ${current.mode}`;
  if (base.catalogue.hash !== current.catalogueHash) return 'catalogue hash differs';
  if (base.config.briefsHash !== current.briefsHash) return 'briefs.json hash differs';
  if (base.config.model !== current.model) return `model ${base.config.model} differs from ${current.model}`;
  return null;
}

/** The cells of a compared run (`<dir>/results.json` + `cells.jsonl`); throws on a missing run or a mismatched one, never yields n=0. */
export function loadBaseline(dir: string, runId: string, current: BaselineKey): CellResult[] {
  const file = join(dir, 'results.json');
  if (!existsSync(file) || !existsSync(join(dir, 'cells.jsonl'))) throw new Error(`eval: compared run ${runId} not found`);
  const problem = baselineProblem(JSON.parse(readFileSync(file, 'utf8')) as RunResults, current);
  if (problem) throw new Error(`eval: compared run ${runId} ${problem}`);
  return readCells(join(dir, 'cells.jsonl'));
}

/** The comparable flag follows the spec: any invalid or aborted cell (or a truncated run) marks the run not comparable. */
export function buildResults(input: BuildInput): RunResults {
  const usd = input.cells.reduce((n, c) => n + c.costUsd, 0);
  return {
    runId: input.runId, label: input.label, mode: input.mode, matrix: input.matrix, split: input.split, repeat: input.repeat,
    comparable: !input.aborted && !input.cells.some((c) => c.excluded),
    catalogue: input.catalogue, config: input.config,
    spend: { usd, cap: input.cap, ...(input.aborted ? { aborted: input.aborted } : {}), margin: input.cap - usd },
    cells: input.cells, noise: noiseFromRepeats(input.cells), aggregates: aggregate(input.cells), ...(input.comparisons ? { comparisons: input.comparisons } : {}),
    ...(input.layoutComparisons ? { layoutComparisons: input.layoutComparisons } : {}),
  };
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const pct = (n: number | null | undefined): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : `${(n * 100).toFixed(1)}%`);
const hist = (h: Record<string, number> | undefined): string => Object.entries(h ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}:${v}`).join(' ') || '-';
const table = (head: string[], rows: (string | number)[][]): string =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** The markdown report. Ids and numbers only: no brief text, product name or model output. */
export function renderReport(r: RunResults, expected?: number): string {
  const a = r.aggregates;
  const out: string[] = [];
  out.push(`# AI-07 eval report ${r.runId}`, '');
  out.push(`label ${r.label || '-'}, mode ${r.mode}, matrix ${r.matrix}, split ${r.split}, repeat ${r.repeat}, comparable ${r.comparable ? 'yes' : 'NO'}`);
  out.push(`catalogue ${r.catalogue.hash.slice(0, 12)} (${r.catalogue.products} products), config ${r.config.hash.slice(0, 12)}, head ${r.config.headSha.slice(0, 10)}, briefs ${r.config.briefsHash.slice(0, 12)}`);
  out.push(`cells ${a.cells.total - a.cells.excluded}/${expected ?? a.cells.total} run, ${a.cells.excluded} excluded, ${a.cells.scored} scored${r.spend.aborted ? `, ABORTED ${r.spend.aborted}` : ''}`);
  out.push(`spend ${f(r.spend.usd, 4)} USD of cap ${f(r.spend.cap, 2)} (margin ${f(r.spend.margin, 4)})`, '');

  out.push('## Headline', '');
  out.push(table(['metric', 'value'], [
    ['score (composite)', f(a.overall.score)], ['scoreAdj', f(a.overall.scoreAdj)], ['essentialCoverage / Adj', `${f(a.overall.essentialCoverage)} / ${f(a.overall.essentialCoverageAdj)}`],
    ['slotCoverage / Adj', `${f(a.overall.slotCoverage)} / ${f(a.overall.slotCoverageAdj)}`], ['layerCoverage', f(a.overall.layerCoverage)], ['budgetFit', f(a.overall.budgetFit)],
    ['expectMetRate', pct(a.expectMetRate)], ['failureRate', pct(a.failureRate)], ['finishesOnlyRate', pct(a.finishesOnlyRate.overall)], ['cheapPickRate', pct(a.cheapPickRate)],
    ['requestedInstances (mean)', f(a.requestedInstances, 2)], ['STRICT_WINDOW_ONLY', a.strictWindowOnly], ['hard-gate violations', a.hardGateViolations],
  ]), '');

  out.push('## Per split (scoreAdj, bootstrap 95% CI)', '');
  out.push(table(['split', 'n', 'mean', 'lo', 'hi'], Object.entries(a.perSplit).map(([k, v]) => [k, v.n, f(v.scoreAdjMean), f(v.lo), f(v.hi)])), '');

  out.push('## Room x tier (scoreAdj mean, n)', '');
  const rooms = Object.keys(a.perRoom);
  const tiers = ['tight', 'mid', 'generous'];
  out.push(table(['room', ...tiers, 'all'], rooms.map((room) => [
    room, ...tiers.map((t) => { const c = a.perRoomTier[`${room}|${t}`]; return c ? `${f(c.mean, 2)} (n=${c.n})` : '-'; }), `${f(a.perRoom[room]!.mean, 2)} (n=${a.perRoom[room]!.n})`,
  ])), '');

  out.push('## Layer coverage', '');
  out.push(table(['layer', 'placed', 'requested', 'coverage'], LAYERS.map((l) => [l, a.perLayer[l]!.placed, a.perLayer[l]!.requested, pct(a.perLayer[l]!.coverage)])), '');

  out.push('## Unplaced reasons', '');
  out.push(table(['reason', 'count'], Object.entries(a.unplacedHistogram).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, v])), '');
  out.push('## NO_MATCH causes', '');
  out.push(table(['cause', 'count'], NO_MATCH_CAUSES.map((c) => [c, a.noMatchByCause[c] ?? 0])), '');
  out.push('### Top categories by NO_MATCH', '');
  out.push(table(['category', 'NO_MATCH', 'reasons'], a.noMatchTopCategories.map((t) => [t.category, t.noMatch, Object.entries(t.unplacedReasons).map(([k, v]) => `${k}:${v}`).join(' ')])), '');

  const worst = r.cells.filter((c) => !c.excluded && c.scored).sort((x, y) => (x.scoreAdj ?? 0) - (y.scoreAdj ?? 0) || (x.cellKey < y.cellKey ? -1 : 1)).slice(0, 5);
  out.push('## Worst 5 cells', '');
  out.push(table(['brief', 'template', 'repeat', 'outcome', 'scoreAdj', 'cellKey'], worst.map((c) => [c.briefId, c.templateKey, c.repeat, c.outcome, f(c.scoreAdj), c.cellKey.slice(0, 12)])), '');

  out.push('## Cost and latency', '');
  out.push(table(['metric', 'value'], [
    ['cost per proposal, mean USD', f(a.cost.mean, 5)], ['cost per proposal, p95 USD', f(a.cost.p95, 5)], ['cost per OK proposal, mean USD', f(a.cost.okMean, 5)],
    ['token cost (cache-neutral), mean USD', f(a.cost.tokenCostMean, 5)], ['total USD', f(a.cost.total, 4)], ['latency p50 ms', f(a.latency.p50, 0)], ['latency p95 ms', f(a.latency.p95, 0)],
  ]), '');

  const e6 = a.e6;
  out.push('## E6 metrics', '');
  out.push(table(['metric', 'value'], [
    ['relationDropRate (scored OK, A5 items only)', `${f(e6.relationDropRate)} (${Object.entries(e6.relationDropRateBySplit).map(([k, v]) => `${k} ${f(v)}`).join(', ') || '-'})`],
    ['relationBareRate (model-sent { item }, info)', f(e6.relationBareRate)], ['relationsTruncRate', pct(e6.relationsTruncRate)], ['retryRate', pct(e6.retryRate)], ['unmetCount (sum)', e6.unmetCount],
    ['surfaceWishMatchRate', `${pct(e6.surfaceWishMatchRate)} (${e6.surfaceWish.matched}/${e6.surfaceWish.wished})`], ['resizeSuggestions (sum)', e6.resizeSuggestions],
    ['unplaced causes (server)', hist(e6.unplacedCauseHistogram)],
    ['candidate phase ms, mean / max (cells)', `${f(e6.candidatePhase.meanMs, 0)} / ${f(e6.candidatePhase.maxMs, 0)} (${e6.candidatePhase.cells})`],
    ['slowest slot ms / most queries per slot', `${f(e6.candidatePhase.maxSlotMs, 0)} / ${f(e6.candidatePhase.maxSlotQueries, 0)}`],
    ['slots cut off by the 5 s phase (sum)', e6.candidatePhase.unfinished],
  ]), '');
  out.push('relationDropRate shrinks its denominator once curtains and spots leave A5 (E6c): compare it only within the same side of E6c.', '');

  if (r.comparisons?.length) {
    out.push('## Paired deltas (scoreAdj, this run - compared run)', '');
    out.push(table(['against', 'run', 'split', 'n', 'delta', 'lo', 'hi', 'sigmaDelta', '-2 sigmaDelta', 'sigma from', 'dropped', 'non-inferior'], r.comparisons.map((c) => {
      // Older results.json files lack `sigmaSource` and stored a boolean; a zero σ there was the validation-only artefact.
      const none = c.nonInferior === null || (c.sigmaSource === undefined && c.sigmaDelta === 0);
      return [
        c.label, c.runId, c.split, c.delta.n, f(c.delta.mean, 4), f(c.delta.lo, 4), f(c.delta.hi, 4), none ? '-' : f(c.sigmaDelta, 4), none ? '-' : f(-2 * c.sigmaDelta, 4),
        c.sigmaSource ?? '-', c.dropped, none ? 'sigma unavailable' : nonInferiorText(c),
      ];
    })), '');
  }

  const hard = r.cells.filter((c) => c.split === 'hard' && !c.excluded);
  if (hard.length > 0) {
    out.push('## Hard probes (smoke checks, never scored)', '');
    out.push(table(['brief', 'room', 'repeat', 'outcome', 'unplaced', 'causes', 'relations d/t/f/bare of A5', 'unmet', 'wish', 'resizes'], hard.map((c) => [
      c.briefId, c.templateKey, c.repeat, c.outcome, hist(c.unplacedHistogram), hist(c.unplacedCauseHistogram),
      `${c.relations?.dropped ?? 0}/${c.relations?.trimmed ?? 0}/${c.relations?.forgotten ?? 0}/${c.relations?.bare ?? 0} of ${c.relations?.a5Items ?? 0}`,
      c.unmetCount ?? 0, `${c.surfaceWish?.matched ?? 0}/${c.surfaceWish?.wished ?? 0}`, c.resizeSuggestions ?? 0,
    ])), '');
  }

  const noted = r.cells.filter((c) => !c.excluded && c.notes !== undefined);
  if (noted.length > 0) {
    // AI-15: counts and kinds only; the note text is written per cell to notes/<cellKey>.json for hand judging.
    const rows = noted.flatMap((c) => c.stageCosts.filter((s) => s.feature === 'notes'));
    const kinds: Record<string, number> = {};
    for (const c of noted) for (const [k, v] of Object.entries(c.notes!.kinds)) kinds[k] = (kinds[k] ?? 0) + v;
    out.push('## Designer notes (AI-15)', '');
    out.push(table(['quantity', 'value'], [
      ['cells with notes / cells with a proposal', `${noted.filter((c) => c.notes!.count > 0).length} / ${noted.length}`],
      ['notes (sum)', noted.reduce((n, c) => n + c.notes!.count, 0)], ['kinds', hist(kinds)],
      ['notes calls by outcome', hist(rows.reduce<Record<string, number>>((h, s) => ({ ...h, [s.outcome]: (h[s.outcome] ?? 0) + 1 }), {}))],
      ['notes cost total / mean USD', `${f(rows.reduce((n, s) => n + s.costUsd, 0), 5)} / ${f(rows.length ? rows.reduce((n, s) => n + s.costUsd, 0) / rows.length : 0, 5)}`],
      ['notes ms mean', f(rows.length ? rows.reduce((n, s) => n + s.durationMs, 0) / rows.length : 0, 0)],
    ]), '');
  }

  const lay = a.layout;
  if (lay && lay.cells > 0) {
    out.push('## Layout (AI-07 E9a, code-scored)', '');
    out.push(table(['metric', 'n', 'mean'], LAYOUT_METRICS.map((m) => [m, lay.metrics[m].n, f(lay.metrics[m].mean)])), '');
    out.push(table(['quantity', 'value'], [
      ['cells with a layout', lay.cells], ['placed / requested', `${lay.placed} / ${lay.requests}`], ['solver unplaced', hist(lay.unplacedHistogram)],
      ['solve ms p50 / p95 / max', `${f(lay.solveMs.p50, 0)} / ${f(lay.solveMs.p95, 0)} / ${f(lay.solveMs.max, 0)}`],
      [`search cost mean / max (limit ${LAYOUT_LIMITS.cost})`, `${f(lay.search.costMean, 0)} / ${f(lay.search.costMax, 0)}`],
      [`validations mean / max (limit ${LAYOUT_LIMITS.total})`, `${f(lay.search.totalMean, 0)} / ${f(lay.search.totalMax, 0)}`],
    ]), '');
    if (r.layoutComparisons?.length) {
      out.push('### Paired layout deltas (this run - compared run)', '');
      out.push(table(['against', 'run', 'metric', 'n', 'delta', 'lo', 'hi'], r.layoutComparisons.map((c) => [
        c.label, c.runId, c.metric, c.delta.n, f(c.delta.mean, 4), f(c.delta.lo, 4), f(c.delta.hi, 4),
      ])), '');
    }
  }

  out.push('## Noise', '');
  out.push(table(['quantity', 'value'], [['sigmaC', f(r.noise.sigmaC, 4)], ['sigmaDelta(32), train vs mean of 2', f(r.noise.sigmaDelta32, 4)], ['sigmaDelta(16), validation vs 1', f(r.noise.sigmaDelta16, 4)], ['repeat pairs', r.noise.pairs]]), '');

  if (r.judge) {
    out.push('## Judge (second column, never in the score)', '');
    out.push(`judged ${r.judge.coverage.k}/${r.judge.coverage.n}, rubric ${r.judge.rubric}, double-graded ${r.judge.agreement.pairs}, mean abs diff ${f(r.judge.agreement.meanAbsDiff, 2)}, per-cell SD ${f(r.judge.agreement.perCellSd, 2)}`);
    if (r.judge.veto) out.push(`veto ${r.judge.veto.fires ? 'FIRES' : 'clear'}: mean drop ${f(r.judge.veto.meanDrop, 2)} vs threshold ${f(r.judge.veto.threshold, 2)} over ${r.judge.veto.pairs} pairs${r.judge.inconclusive ? ' (inconclusive: shown, not applied)' : ''}`);
    out.push('');
  }
  return `${out.join('\n')}\n`;
}

/** `results.json`, `report.md`; `cells.jsonl` is already there (append-only, written as each cell finished). */
export function writeOutputs(dir: string, results: RunResults, expected?: number): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'results.json'), JSON.stringify(results, null, 2));
  writeFileSync(join(dir, 'report.md'), renderReport(results, expected));
}
