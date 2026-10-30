import { CURTAIN_CATEGORIES, layoutQuality, solveLayout, type LayoutInput, type LayoutQuality, type LayoutResult } from '@keyif/scene-engine';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { LAYOUT_METRICS, layoutMetricMeans, mean, quantile, type LayoutMetric } from './aggregate';
import { seedOf } from './hash';
import { buildJudgeBatches, MAX_SUBAGENTS, RUBRIC_MD, RUBRIC_VERSION, type RenderItem } from './judge';
import { deserialiseLayoutInput, loadCorpus, rebuildCore, renderNamesOf, type Corpus, type CorpusEntry } from './layout-capture';
import { runDir } from './out-dir';
import { RENDER_VERSION, renderProposalText } from './render-proposal';

/**
 * AI-07 E9a: re-solves a captured layout corpus with the working-tree solver, $0 and offline (spec section 5 E9a.4, review R12/R13).
 * The API resolves `@keyif/scene-engine` through its `dist`, so rebuild it first (`pnpm --filter @keyif/scene-engine build`):
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/layout-replay.ts <runId> [<runId> ...] [--split hard] [--out <dir>] [--render]
 *     [--expect-identical]
 *
 * The baseline arm is the captured result (the solver of the capture run), the candidate arm the working-tree solve of the same
 * input. Printed: reproduction (byte-identical results; the E9a acceptance gate) and determinism (two solves), per-metric
 * `layoutQuality` means and paired deltas, solve time p50/p95, the solver's search budget, placed counts, unplaced reasons (curtains
 * per reason) and items moved by more than 0.5 m. `--out` writes `report.md` and `replay.json`; `--render` also writes a blind judge
 * inbox of both arms under `<out>/judge` (new opaque ids, `key.json` for the orchestrator only). Ids and numbers only, except the
 * judge renders, which carry the synthetic brief text like the live run's renders.
 */

export interface ArmStats {
  placed: number;
  unplaced: Record<string, number>;
  /** Curtain (`perde`) requests that ended unplaced, per reason. */
  curtainUnplaced: Record<string, number>;
  quality: LayoutQuality;
  solveMs: number;
  search: { cost: number; total: number };
}

export interface ReplayRow {
  runId: string; cellKey: string; briefId: string; templateKey: string; repeat: number; split: string;
  /** The candidate's result is byte-identical to the captured one. */
  identical: boolean;
  /** Two candidate solves are byte-identical. */
  deterministic: boolean;
  /** Items placed in both arms whose position moved by more than 0.5 m. */
  moved: number;
  baseline: ArmStats;
  candidate: ArmStats;
}

export interface ReplaySummary {
  inputs: number; orphans: number; missing: number; identical: number; deterministic: number; moved: number;
  metrics: Record<LayoutMetric, { baseline: { n: number; mean: number }; candidate: { n: number; mean: number }; pairs: number; delta: number }>;
  arms: Record<'baseline' | 'candidate', {
    placed: number; unplaced: Record<string, number>; curtainUnplaced: Record<string, number>;
    solveMs: { p50: number; p95: number; max: number }; search: { costMean: number; costMax: number; totalMean: number; totalMax: number };
  }>;
  rows: ReplayRow[];
}

const MOVED_M = 0.5;

const histogram = (keys: readonly string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of [...keys].sort()) out[k] = (out[k] ?? 0) + 1;
  return out;
};

function armStats(input: LayoutInput, result: LayoutResult, solveMs: number): ArmStats {
  const curtain = new Set(input.requests.filter((r) => CURTAIN_CATEGORIES.has(input.products.get(r.productId)?.categorySlug ?? '')).map((r) => r.itemId));
  return {
    placed: result.placed.length,
    unplaced: histogram(result.unplaced.map((u) => u.reason)),
    curtainUnplaced: histogram(result.unplaced.filter((u) => curtain.has(u.itemId)).map((u) => u.reason)),
    quality: layoutQuality(input, result), solveMs, search: { ...result.search },
  };
}

/** One input: solve twice with the working-tree solver, compare with the capture. */
export function replayEntry(entry: CorpusEntry): { row: ReplayRow; candidate: LayoutResult; input: LayoutInput } {
  const { capture } = entry;
  const input = deserialiseLayoutInput(capture.input);
  const started = performance.now();
  const candidate = solveLayout(input);
  const ms = performance.now() - started;
  const again = solveLayout(deserialiseLayoutInput(capture.input));
  const text = JSON.stringify(candidate);
  const before = new Map(capture.result.placed.map((i) => [i.id, i]));
  const moved = candidate.placed.filter((i) => {
    const b = before.get(i.id);
    return b !== undefined && Math.hypot(i.position.x - b.position.x, i.position.z - b.position.z) > MOVED_M;
  }).length;
  return {
    row: {
      runId: entry.runId, cellKey: capture.cellKey, briefId: capture.briefId, templateKey: capture.templateKey, repeat: capture.repeat, split: capture.split,
      identical: text === JSON.stringify(capture.result), deterministic: text === JSON.stringify(again), moved,
      baseline: armStats(input, capture.result, capture.solveMs), candidate: armStats(input, candidate, ms),
    },
    candidate, input,
  };
}

const merge = (hs: readonly Record<string, number>[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const h of hs) for (const [k, n] of Object.entries(h)) out[k] = (out[k] ?? 0) + n;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
};

export function summarise(corpus: Corpus, rows: readonly ReplayRow[]): ReplaySummary {
  const arm = (side: 'baseline' | 'candidate') => {
    const s = rows.map((r) => r[side]);
    const ms = s.map((x) => x.solveMs);
    const max = (v: number[]) => (v.length ? Math.max(...v) : NaN);
    return {
      placed: s.reduce((n, x) => n + x.placed, 0), unplaced: merge(s.map((x) => x.unplaced)), curtainUnplaced: merge(s.map((x) => x.curtainUnplaced)),
      solveMs: { p50: quantile(ms, 0.5), p95: quantile(ms, 0.95), max: max(ms) },
      search: {
        costMean: mean(s.map((x) => x.search.cost)), costMax: max(s.map((x) => x.search.cost)),
        totalMean: mean(s.map((x) => x.search.total)), totalMax: max(s.map((x) => x.search.total)),
      },
    };
  };
  const base = layoutMetricMeans(rows.map((r) => r.baseline.quality));
  const cand = layoutMetricMeans(rows.map((r) => r.candidate.quality));
  const metrics = Object.fromEntries(LAYOUT_METRICS.map((m) => {
    const deltas = rows.flatMap((r) => {
      const x = r.baseline.quality[m], y = r.candidate.quality[m];
      return x === null || y === null ? [] : [y - x];
    });
    return [m, { baseline: base[m], candidate: cand[m], pairs: deltas.length, delta: mean(deltas) }];
  })) as ReplaySummary['metrics'];
  return {
    inputs: rows.length, orphans: corpus.orphans, missing: corpus.missing.length,
    identical: rows.filter((r) => r.identical).length, deterministic: rows.filter((r) => r.deterministic).length,
    moved: rows.reduce((n, r) => n + r.moved, 0), metrics, arms: { baseline: arm('baseline'), candidate: arm('candidate') }, rows: [...rows],
  };
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const hist = (h: Record<string, number>): string => Object.entries(h).map(([k, v]) => `${k}:${v}`).join(' ') || '-';
const table = (head: string[], rows: (string | number)[][]): string =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

export function renderReplayReport(s: ReplaySummary, runIds: readonly string[]): string {
  const out: string[] = [`# AI-07 layout replay over ${runIds.join(', ')}`, ''];
  out.push(`inputs ${s.inputs}, orphans ignored ${s.orphans}, missing captures ${s.missing}`);
  out.push(`reproduced byte for byte ${s.identical}/${s.inputs}, deterministic ${s.deterministic}/${s.inputs}, items moved > ${MOVED_M} m ${s.moved}`, '');
  out.push('## Metrics (baseline = captured solve, candidate = working tree)', '');
  out.push(table(['metric', 'n base', 'baseline', 'n cand', 'candidate', 'pairs', 'paired delta'], LAYOUT_METRICS.map((m) => {
    const x = s.metrics[m];
    return [m, x.baseline.n, f(x.baseline.mean), x.candidate.n, f(x.candidate.mean), x.pairs, f(x.delta, 4)];
  })), '');
  out.push('## Placement and budget', '');
  const b = s.arms.baseline, c = s.arms.candidate;
  out.push(table(['quantity', 'baseline', 'candidate'], [
    ['placed', b.placed, c.placed], ['unplaced reasons', hist(b.unplaced), hist(c.unplaced)], ['curtain unplaced reasons', hist(b.curtainUnplaced), hist(c.curtainUnplaced)],
    ['solve ms p50 / p95 / max', `${f(b.solveMs.p50, 0)} / ${f(b.solveMs.p95, 0)} / ${f(b.solveMs.max, 0)}`, `${f(c.solveMs.p50, 0)} / ${f(c.solveMs.p95, 0)} / ${f(c.solveMs.max, 0)}`],
    ['search cost mean / max', `${f(b.search.costMean, 0)} / ${f(b.search.costMax, 0)}`, `${f(c.search.costMean, 0)} / ${f(c.search.costMax, 0)}`],
    ['validations mean / max', `${f(b.search.totalMean, 0)} / ${f(b.search.totalMax, 0)}`, `${f(c.search.totalMean, 0)} / ${f(c.search.totalMax, 0)}`],
  ]), '');
  out.push('Baseline solve times were measured inside the capture run\'s pipeline, candidate times here: compare them on the same machine.', '');
  const diff = s.rows.filter((r) => !r.identical || !r.deterministic || r.moved > 0);
  out.push(`## Inputs that differ (${diff.length})`, '');
  if (diff.length) {
    out.push(table(['cell', 'brief', 'room', 'split', 'identical', 'deterministic', 'placed b/c', 'unplaced baseline', 'unplaced candidate', 'curtains b / c', 'moved', 'cost b/c'], diff.map((r) => [
      r.cellKey.slice(0, 12), r.briefId, r.templateKey, r.split, r.identical ? 'yes' : 'NO', r.deterministic ? 'yes' : 'NO', `${r.baseline.placed}/${r.candidate.placed}`,
      hist(r.baseline.unplaced), hist(r.candidate.unplaced), `${hist(r.baseline.curtainUnplaced)} / ${hist(r.candidate.curtainUnplaced)}`, r.moved,
      `${r.baseline.search.cost}/${r.candidate.search.cost}`,
    ])), '');
  }
  return `${out.join('\n')}\n`;
}

/**
 * Both arms rendered with `renderProposalText` from the captured core (R13) and mixed into one blind inbox, written like
 * `judge-export.ts`: `inbox/` for the subagents, `key.json` (arm and cell per opaque id) for the orchestrator only.
 */
export function writeReplayJudge(dir: string, items: readonly { entry: CorpusEntry; input: LayoutInput; candidate: LayoutResult }[], seedText: string): number {
  const renders: RenderItem[] = items.flatMap(({ entry, input, candidate }) => {
    const p = entry.capture.proposal;
    if (!p || entry.cell.outcome !== 'OK') return [];
    const names = renderNamesOf(p);
    const pairId = `${entry.capture.briefId}|${entry.capture.templateKey}|${entry.capture.repeat}`;
    const text = (arm: LayoutResult) => renderProposalText(rebuildCore(p, input, entry.capture.result, arm), input.room, names);
    return [
      { run: 'baseline' as const, cellKey: entry.capture.cellKey, pairId, text: text(entry.capture.result) },
      { run: 'candidate' as const, cellKey: entry.capture.cellKey, pairId, text: text(candidate) },
    ];
  });
  const { files, key } = buildJudgeBatches(renders, seedOf(`layout-replay:${seedText}`));
  mkdirSync(join(dir, 'inbox'), { recursive: true });
  mkdirSync(join(dir, 'outbox'), { recursive: true });
  for (const [id, body] of files) writeFileSync(join(dir, 'inbox', `${id}.txt`), body);
  for (const [batch, ids] of Object.entries(key.batches)) writeFileSync(join(dir, 'inbox', `${batch}.json`), JSON.stringify({ batch, files: ids }, null, 2));
  writeFileSync(join(dir, 'rubric.md'), RUBRIC_MD);
  writeFileSync(join(dir, 'key.json'), JSON.stringify({ ...key, arms: { baseline: 'captured solver', candidate: 'working-tree solver' }, cells: renders.length }, null, 2));
  writeFileSync(join(dir, 'judge.meta.json'), JSON.stringify({
    rubric: RUBRIC_VERSION, render: RENDER_VERSION, model: 'sonnet', maxSubagents: MAX_SUBAGENTS, maxConcurrent: 3, usageBefore: null, usageAfter: null, subagents: 0, batchesDone: 0,
  }, null, 2));
  return renders.length;
}

export interface ReplayOptions { split?: string; out?: string; render?: boolean }

export function replayRuns(runIds: readonly string[], options: ReplayOptions = {}, env: NodeJS.ProcessEnv = process.env): ReplaySummary {
  const corpus = loadCorpus(runIds.map((runId) => ({ runId, dir: runDir(runId, env) })));
  const entries = corpus.entries.filter((e) => !options.split || e.capture.split === options.split);
  const solved = entries.map((entry) => ({ entry, ...replayEntry(entry) }));
  const summary = summarise(corpus, solved.map((s) => s.row));
  if (options.out) {
    mkdirSync(options.out, { recursive: true });
    writeFileSync(join(options.out, 'report.md'), renderReplayReport(summary, runIds));
    writeFileSync(join(options.out, 'replay.json'), JSON.stringify({ runIds, manifests: corpus.manifests, ...summary }, null, 2));
    if (options.render) writeReplayJudge(join(options.out, 'judge'), solved, runIds.join(','));
  }
  return summary;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(name);
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const valued = new Set(['--split', '--out']);
  const runIds = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? ''));
  const out = value('--out');
  if (runIds.length === 0 || (flag('--render') && !out)) {
    process.stderr.write('usage: layout-replay <runId> [<runId> ...] [--split <split>] [--out <dir>] [--render] [--expect-identical]\n');
    process.exit(1);
  }
  const summary = replayRuns(runIds, { split: value('--split'), out: out ? resolve(out) : undefined, render: flag('--render') });
  process.stdout.write(renderReplayReport(summary, runIds));
  if (flag('--expect-identical') && (summary.identical !== summary.inputs || summary.deterministic !== summary.inputs || summary.inputs === 0)) process.exit(2);
}
