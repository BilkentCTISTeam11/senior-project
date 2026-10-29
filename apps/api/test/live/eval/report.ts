import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aggregate, noiseFromRepeats, type Aggregates, type Noise } from './aggregate';
import type { CellResult, EvalMode } from './cell-types';
import type { MergedJudge } from './judge';
import { NO_MATCH_CAUSES } from './classify';
import { LAYERS } from './score';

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
  };
  spend: { usd: number; cap: number; aborted?: string; margin: number };
  cells: CellResult[];
  noise: Noise;
  aggregates: Aggregates;
  judge?: MergedJudge;
}

export interface BuildInput {
  runId: string; label: string; mode: EvalMode; matrix: string; split: string; repeat: number;
  catalogue: RunResults['catalogue']; config: RunResults['config']; cells: CellResult[]; cap: number; aborted?: string;
}

/** The comparable flag follows the spec: any invalid or aborted cell (or a truncated run) marks the run not comparable. */
export function buildResults(input: BuildInput): RunResults {
  const usd = input.cells.reduce((n, c) => n + c.costUsd, 0);
  return {
    runId: input.runId, label: input.label, mode: input.mode, matrix: input.matrix, split: input.split, repeat: input.repeat,
    comparable: !input.aborted && !input.cells.some((c) => c.excluded),
    catalogue: input.catalogue, config: input.config,
    spend: { usd, cap: input.cap, ...(input.aborted ? { aborted: input.aborted } : {}), margin: input.cap - usd },
    cells: input.cells, noise: noiseFromRepeats(input.cells), aggregates: aggregate(input.cells),
  };
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const pct = (n: number | null | undefined): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : `${(n * 100).toFixed(1)}%`);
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
