import { CURTAIN_CATEGORIES, layoutQuality, solveLayout, type LayoutInput, type LayoutQuality, type LayoutResult } from '@keyif/scene-engine';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { LAYOUT_METRICS, layoutMetricMeans, mean, quantile, type LayoutMetric } from './aggregate';
import { loadBriefsFile, loadHardBriefs, loadHardSuiteBriefs } from './briefs';
import { seedOf, sha256 } from './hash';
import { BriefIndex, simulateDensity } from './density-sim';
import { buildJudgeBatches, MAX_SUBAGENTS, RUBRIC_MD, RUBRIC_VERSION, type RenderItem } from './judge';
import { deserialiseLayoutInput, loadCorpus, rebuildCore, renderNamesOf, type Corpus, type CorpusEntry } from './layout-capture';
import { runDir } from './out-dir';
import { RENDER_VERSION, renderProposalText } from './render-proposal';

/**
 * AI-07 E9a: re-solves a captured layout corpus with the working-tree solver, $0 and offline (spec section 5 E9a.4, review R12/R13).
 * The API resolves `@keyif/scene-engine` through its `dist`, so rebuild it first (`pnpm --filter @keyif/scene-engine build`):
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/layout-replay.ts <runId> [<runId> ...] [--split hard] [--out <dir>] [--render]
 *     [--density] [--gate | --expect-identical]
 *
 * `--density` (AI-07 E9e) applies the simulated pre-A5 density drop (`density-sim.ts`) to the candidate arm; its instances are
 * reported on their own line and left out of the placed-drop gate, the lost items and the solver's essentials line.
 * `--gate` (every part, spec 6.2) exits 2 on an empty corpus, a missing capture, a non-deterministic solve, or a candidate arm the
 * pipeline would reject (validator not ok, an unreachable opening, total over the band) where the captured arm was shippable.
 * `--expect-identical` (E9a acceptance) adds: every candidate result byte-identical to its capture. The report names the
 * scene-engine `dist` it ran (sha256) and warns when `src/layout` is newer than it.
 *
 * The baseline arm is the captured result (the solver of the capture run), the candidate arm the working-tree solve of the same
 * input. Printed: reproduction (byte-identical results; the E9a acceptance gate) and determinism (two solves), per-metric
 * `layoutQuality` means and paired deltas, solve time p50/p95, the solver's search budget, placed counts, unplaced reasons (curtains
 * per reason) and items moved by more than 0.5 m. `--out` writes `report.md` and `replay.json`; `--render` also writes a blind judge
 * inbox of both arms under `<out>/judge` (new opaque ids, `key.json` for the orchestrator only). Ids and numbers only, except the
 * judge renders, which carry the synthetic brief text like the live run's renders.
 */

export interface ArmStats {
  status: LayoutResult['status'];
  /** The final validation had no BLOCK issue. */
  ok: boolean;
  unreachable: number;
  /** The rebuilt proposal total is above the band's max; null when the cell has no proposal to rebuild. */
  overBand: boolean | null;
  /** What the pipeline would ship (its `SAVE_RULES` checks): ok, every opening reachable, within the band. */
  shippable: boolean;
  placed: number;
  unplaced: Record<string, number>;
  /** Curtain (`perde`) requests that ended unplaced, per reason. */
  curtainUnplaced: Record<string, number>;
  quality: LayoutQuality;
  solveMs: number;
  search: {
    cost: number; total: number;
    preferenceResolve?: { kept: 'preference' | 'plain'; preferenceUnplaced: number };
    noLossRetry?: { kept: 'retry' | 'relaxed' | 'first' | 'skipped'; promoted: number; relaxed?: 'rejected' | 'skipped' };
  };
}

export interface ReplayRow {
  runId: string; cellKey: string; briefId: string; templateKey: string; repeat: number; split: string;
  /** The candidate's result is byte-identical to the captured one. */
  identical: boolean;
  /** Two candidate solves are byte-identical. */
  deterministic: boolean;
  /** Items placed in both arms whose position moved by more than 0.5 m. */
  moved: number;
  /** No-loss review: categories of the items the baseline places and the candidate does not (sorted, one per item). */
  lostItems: string[];
  /** Brief essentials (categories) the baseline places at least once and the candidate not at all (E9e drops left out). */
  lostEssentials: string[];
  /**
   * AI-07 E9e (`--density`): the simulated pre-A5 drop (`density-sim.ts`) applied to the candidate arm. `roomFull`: dropped
   * instance ids that were solver requests; `orphanGuests`: surface guests removed with their dropped host (simulation only);
   * `roomFullPlaced`: how many of both the baseline arm places; `roomFullEssentials`: essentials the baseline places that the
   * candidate loses entirely because of the drop. Empty without `--density`.
   */
  roomFull: string[];
  roomFullCategories: string[];
  orphanGuests: string[];
  roomFullPlaced: number;
  roomFullEssentials: string[];
  densityBefore: number | null;
  baseline: ArmStats;
  candidate: ArmStats;
}

export interface SolverBuild { dist: string; sha256: string; stale: boolean }

export interface ReplaySummary {
  inputs: number; orphans: number; missing: number; identical: number; deterministic: number; moved: number;
  solver: SolverBuild;
  /** Arms the pipeline would reject; `regressed`: candidate arms rejected where the captured arm was shippable. */
  unshippable: { baseline: number; candidate: number; regressed: string[] };
  /** Inputs whose candidate places at least `PLACED_DROP_GATE` items fewer than the baseline arm (`brief|template|repeat cell`). */
  placedDrops: string[];
  /** Inputs losing a brief essential against the baseline arm (`brief|template|repeat cell12: categories`). */
  essentialDrops: string[];
  /** Inputs whose candidate drops at least one item the baseline places (whatever the count does; E9e drops left out). */
  itemDrops: number;
  /** AI-07 E9e (`--density`): inputs with a `ROOM_FULL` drop, the instances dropped, those the baseline placed, and more. */
  density: {
    enabled: boolean; cells: string[]; items: number; placedInBaseline: number; orphanGuests: number;
    categories: Record<string, number>; essentials: string[]; mustHave: number; match: Record<string, number>;
  };
  metrics: Record<LayoutMetric, { baseline: { n: number; mean: number }; candidate: { n: number; mean: number }; pairs: number; delta: number }>;
  arms: Record<'baseline' | 'candidate', {
    placed: number; unplaced: Record<string, number>; curtainUnplaced: Record<string, number>;
    solveMs: { p50: number; p95: number; max: number }; search: { costMean: number; costMax: number; totalMean: number; totalMax: number };
  }>;
  rows: ReplayRow[];
}

const MOVED_M = 0.5;
/** AI-07 E9 judge follow-up: an input whose candidate places this many items fewer than the baseline fails `--gate`. */
export const PLACED_DROP_GATE = 2;

const histogram = (keys: readonly string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of [...keys].sort()) out[k] = (out[k] ?? 0) + 1;
  return out;
};

function armStats(input: LayoutInput, result: LayoutResult, solveMs: number, overBand: boolean | null): ArmStats {
  const ok = result.validation.ok;
  const unreachable = result.unreachableOpeningIds.length;
  const curtain = new Set(input.requests.filter((r) => CURTAIN_CATEGORIES.has(input.products.get(r.productId)?.categorySlug ?? '')).map((r) => r.itemId));
  return {
    status: result.status, ok, unreachable, overBand, shippable: ok && unreachable === 0 && overBand !== true,
    placed: result.placed.length,
    unplaced: histogram(result.unplaced.map((u) => u.reason)),
    curtainUnplaced: histogram(result.unplaced.filter((u) => curtain.has(u.itemId)).map((u) => u.reason)),
    quality: layoutQuality(input, result), solveMs, search: { ...result.search },
  };
}

/**
 * Categories of the requests `baseline` places and `candidate` does not, and the essentials among them lost entirely. Requests in
 * `excluded` (AI-07 E9e: dropped before the solve) count as placed for both lists; `excludedEssentials` lists the essentials lost
 * entirely only once they are not.
 */
export function lostCategories(
  input: LayoutInput, baseline: LayoutResult, candidate: LayoutResult, essentials: readonly string[], excluded: ReadonlySet<string> = new Set(),
): { lostItems: string[]; lostEssentials: string[]; excludedEssentials: string[] } {
  const category = new Map(input.requests.map((r) => [r.itemId, input.products.get(r.productId)?.categorySlug ?? '?']));
  const kept = new Set(candidate.placed.map((i) => i.id));
  const lostItems = baseline.placed.filter((i) => !kept.has(i.id) && !excluded.has(i.id)).map((i) => category.get(i.id) ?? '?').sort();
  const placedIn = (r: LayoutResult) => new Set(r.placed.map((i) => category.get(i.id)));
  const before = placedIn(baseline), after = placedIn(candidate);
  const withExcluded = new Set([...after, ...baseline.placed.filter((i) => excluded.has(i.id)).map((i) => category.get(i.id))]);
  const unique = [...new Set(essentials)];
  return {
    lostItems,
    lostEssentials: unique.filter((e) => before.has(e) && !withExcluded.has(e)).sort(),
    excludedEssentials: unique.filter((e) => before.has(e) && !after.has(e) && withExcluded.has(e)).sort(),
  };
}

/** Brief id -> essentials over the core, hard-probe and hard-suite brief files (ids are disjoint by schema: b, h, c). */
export function briefEssentials(): Map<string, readonly string[]> {
  return new Map<string, readonly string[]>([
    ...loadBriefsFile().briefs.map((b) => [b.id, b.essentials] as const),
    ...loadHardBriefs().map((b) => [b.id, b.essentials] as const),
    ...loadHardSuiteBriefs().map((b) => [b.id, b.essentials] as const),
  ]);
}

/** Must-have instances the simulated drop removed, per cell (filled by `replayEntry`; 0 by construction). */
const mustHaveDropped = new Map<string, number>();

/** One input: solve twice with the working-tree solver, compare with the capture. */
export function replayEntry(
  entry: CorpusEntry, essentials: readonly string[] = [], briefs: BriefIndex | null = null,
): { row: ReplayRow; candidate: LayoutResult; input: LayoutInput } {
  const { capture } = entry;
  const input = deserialiseLayoutInput(capture.input);
  // AI-07 E9e (`--density`): the candidate arm solves the input without the instances the pre-A5 drop removes.
  const meta = briefs?.metaOf(capture);
  const simulate = () => (meta ? simulateDensity(capture, deserialiseLayoutInput(capture.input), meta) : null);
  const sim = simulate();
  mustHaveDropped.set(capture.cellKey, sim?.mustHaveDropped ?? 0);
  const candInput = sim ? sim.input : input;
  // The faster of two timed solves (review L3): the first one of a process also pays for JIT warm-up.
  let started = performance.now();
  const candidate = solveLayout(candInput);
  const first = performance.now() - started;
  started = performance.now();
  const again = solveLayout(simulate()?.input ?? deserialiseLayoutInput(capture.input));
  const ms = Math.min(first, performance.now() - started);
  const p = capture.proposal;
  const overBand = (arm: LayoutResult, armInput: LayoutInput = input): boolean | null => {
    if (!p) return null;
    const core = rebuildCore(p, armInput, capture.result, arm);
    return core.band.proposalTotal > core.band.max + 1e-9;
  };
  const text = JSON.stringify(candidate);
  const before = new Map(capture.result.placed.map((i) => [i.id, i]));
  const moved = candidate.placed.filter((i) => {
    const b = before.get(i.id);
    return b !== undefined && Math.hypot(i.position.x - b.position.x, i.position.z - b.position.z) > MOVED_M;
  }).length;
  const excluded = new Set([...(sim?.droppedRequests ?? []), ...(sim?.orphanGuests ?? [])]);
  const lostOf = () => {
    const lost = lostCategories(input, capture.result, candidate, essentials, excluded);
    const baselinePlaced = new Set(capture.result.placed.map((i) => i.id));
    return {
      lostItems: lost.lostItems, lostEssentials: lost.lostEssentials, roomFullEssentials: lost.excludedEssentials,
      roomFull: [...(sim?.droppedRequests ?? [])], roomFullCategories: sim?.categories ?? [], orphanGuests: sim?.orphanGuests ?? [],
      roomFullPlaced: [...excluded].filter((id) => baselinePlaced.has(id)).length, densityBefore: sim ? sim.drop.before : null,
    };
  };
  return {
    row: {
      runId: entry.runId, cellKey: capture.cellKey, briefId: capture.briefId, templateKey: capture.templateKey, repeat: capture.repeat, split: capture.split,
      identical: text === JSON.stringify(capture.result), deterministic: text === JSON.stringify(again), moved,
      ...lostOf(),
      baseline: armStats(input, capture.result, capture.solveMs, overBand(capture.result)),
      candidate: armStats(candInput, candidate, ms, overBand(candidate, candInput)),
    },
    candidate, input,
  };
}

const merge = (hs: readonly Record<string, number>[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const h of hs) for (const [k, n] of Object.entries(h)) out[k] = (out[k] ?? 0) + n;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
};

/** The scene-engine build the API resolves (its `dist`), and whether `src/layout` was edited after it was built (review L4). */
export function solverBuild(): SolverBuild {
  const dist = createRequire(join(__dirname, 'layout-replay.ts')).resolve('@keyif/scene-engine');
  const src = resolve(dirname(dist), '../src/layout');
  const newest = existsSync(src) ? Math.max(0, ...readdirSync(src).map((f) => statSync(join(src, f)).mtimeMs)) : 0;
  return { dist, sha256: sha256(readFileSync(dist, 'utf8')), stale: newest > statSync(dist).mtimeMs };
}

/** Inputs losing `PLACED_DROP_GATE` or more placed items against the baseline arm, labelled `brief|template|repeat cell12`. */
export function placedDrops(rows: readonly ReplayRow[]): string[] {
  // AI-07 E9e: instances the pre-A5 drop removed are reported separately (spec 6.2), not counted as solver losses.
  return rows
    .filter((r) => r.baseline.placed - (r.roomFullPlaced ?? 0) - r.candidate.placed >= PLACED_DROP_GATE)
    .map((r) => `${r.briefId}|${r.templateKey}|${r.repeat} ${r.cellKey.slice(0, 12)} (${r.baseline.placed} -> ${r.candidate.placed})`);
}

export function summarise(corpus: Corpus, rows: readonly ReplayRow[], solver: SolverBuild = solverBuild(), density = false): ReplaySummary {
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
    moved: rows.reduce((n, r) => n + r.moved, 0), solver,
    unshippable: {
      baseline: rows.filter((r) => !r.baseline.shippable).length, candidate: rows.filter((r) => !r.candidate.shippable).length,
      regressed: rows.filter((r) => r.baseline.shippable && !r.candidate.shippable).map((r) => r.cellKey),
    },
    placedDrops: placedDrops(rows),
    essentialDrops: rows
      .filter((r) => r.lostEssentials.length)
      .map((r) => `${r.briefId}|${r.templateKey}|${r.repeat} ${r.cellKey.slice(0, 12)}: ${r.lostEssentials.join(', ')}`),
    itemDrops: rows.filter((r) => r.lostItems.length).length,
    density: {
      enabled: density,
      cells: rows.filter((r) => r.roomFull?.length).map((r) => `${r.briefId}|${r.templateKey}|${r.repeat} ${r.cellKey.slice(0, 12)} (${r.densityBefore === null ? '-' : r.densityBefore.toFixed(3)}: ${r.roomFullCategories.join(', ')})`),
      items: rows.reduce((n, r) => n + (r.roomFull?.length ?? 0), 0),
      placedInBaseline: rows.reduce((n, r) => n + (r.roomFullPlaced ?? 0), 0),
      orphanGuests: rows.reduce((n, r) => n + (r.orphanGuests?.length ?? 0), 0),
      categories: histogram(rows.flatMap((r) => r.roomFullCategories ?? [])),
      essentials: rows.filter((r) => r.roomFullEssentials?.length).map((r) => `${r.briefId}|${r.templateKey}|${r.repeat}: ${r.roomFullEssentials.join(', ')}`),
      mustHave: 0,
      match: {},
    },
    metrics, arms: { baseline: arm('baseline'), candidate: arm('candidate') }, rows: [...rows],
  };
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const hist = (h: Record<string, number>): string => Object.entries(h).map(([k, v]) => `${k}:${v}`).join(' ') || '-';
const table = (head: string[], rows: (string | number)[][]): string =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

export function renderReplayReport(s: ReplaySummary, runIds: readonly string[]): string {
  const out: string[] = [`# AI-07 layout replay over ${runIds.join(', ')}`, ''];
  out.push(`solver dist ${s.solver.dist} sha256 ${s.solver.sha256.slice(0, 16)}${s.solver.stale ? ' WARNING: src/layout is newer than dist, rebuild scene-engine' : ''}`);
  out.push(`inputs ${s.inputs}, orphans ignored ${s.orphans}, missing captures ${s.missing}`);
  out.push(`unshippable arms (validator not ok, unreachable opening or over the band): baseline ${s.unshippable.baseline}, candidate ${s.unshippable.candidate}, regressed ${s.unshippable.regressed.length}${s.unshippable.regressed.length ? ` (${s.unshippable.regressed.map((k) => k.slice(0, 12)).join(', ')}; left out of --render)` : ''}`);
  out.push(`inputs losing >= ${PLACED_DROP_GATE} placed items against the baseline: ${s.placedDrops.length}${s.placedDrops.length ? ` (${s.placedDrops.join('; ')})` : ''}`);
  out.push(`inputs losing a brief essential against the baseline: ${s.essentialDrops.length}${s.essentialDrops.length ? ` (${s.essentialDrops.join('; ')})` : ''}`);
  out.push(`inputs dropping at least one item the baseline places: ${s.itemDrops}`);
  if (s.density.enabled) {
    const d = s.density;
    out.push(`E9e density drop (simulated before A5): ${d.cells.length} inputs, ${d.items} instances (${d.placedInBaseline} placed by the baseline, surface guests removed with a host ${d.orphanGuests}), must-have dropped ${d.mustHave} (0 by construction); categories ${hist(d.categories)}; essentials lost by the drop: ${d.essentials.length}${d.essentials.length ? ` (${d.essentials.join('; ')})` : ''}; brief match ${hist(d.match)}`);
    if (d.cells.length) out.push(`E9e inputs: ${d.cells.join('; ')}`);
  }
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
    // AI-07 E9d: inputs solved a second time without the E9d keys, and how many kept the plain result.
    ...(['baseline', 'candidate'] as const).some((arm) => s.rows.some((r) => r[arm].search.preferenceResolve))
      ? [(['baseline', 'candidate'] as const).map((arm) => {
          const runs = s.rows.flatMap((r) => (r[arm].search.preferenceResolve ? [r[arm].search.preferenceResolve!] : []));
          return `${runs.length} (plain kept ${runs.filter((x) => x.kept === 'plain').length})`;
        }).reduce((row, v) => [...row, v], ['E9d second solve (plain kept)'] as (string | number)[])]
      : [],
    // AI-07 E9 no-loss retry: inputs solved again with the unplaced items first, and how many kept the retry.
    ...(['baseline', 'candidate'] as const).some((arm) => s.rows.some((r) => r[arm].search.noLossRetry))
      ? [['no-loss retry (promoted kept / relaxed kept / skipped; relaxed rejected / relaxed skipped)', ...(['baseline', 'candidate'] as const).map((arm) => {
          const runs = s.rows.flatMap((r) => (r[arm].search.noLossRetry ? [r[arm].search.noLossRetry!] : []));
          const n = (kept: string) => runs.filter((x) => x.kept === kept).length;
          const relaxed = (v: string) => runs.filter((x) => x.relaxed === v).length;
          return `${runs.length} (${n('retry')} / ${n('relaxed')} / ${n('skipped')}; ${relaxed('rejected')} / ${relaxed('skipped')})`;
        })]]
      : [],
  ]), '');
  out.push('Baseline solve times were measured inside the capture run\'s pipeline, candidate times here (the faster of two solves): for',
    'the 1.5x gate, take baseline times from a replay at the capture commit on the same machine.', '');
  const valid = (a: ArmStats) => `${a.status}${a.ok ? '' : ' !ok'}${a.unreachable ? ` unreach ${a.unreachable}` : ''}${a.overBand ? ' overBand' : ''}`;
  const diff = s.rows.filter((r) => !r.identical || !r.deterministic || r.moved > 0 || !r.baseline.shippable || !r.candidate.shippable);
  out.push(`## Inputs that differ (${diff.length})`, '');
  if (diff.length) {
    out.push(table(['cell', 'brief', 'room', 'split', 'identical', 'deterministic', 'validity b / c', 'placed b/c', 'unplaced baseline', 'unplaced candidate', 'curtains b / c', 'moved', 'lost items', 'cost b/c'], diff.map((r) => [
      r.cellKey.slice(0, 12), r.briefId, r.templateKey, r.split, r.identical ? 'yes' : 'NO', r.deterministic ? 'yes' : 'NO',
      `${valid(r.baseline)} / ${valid(r.candidate)}`, `${r.baseline.placed}/${r.candidate.placed}`,
      hist(r.baseline.unplaced), hist(r.candidate.unplaced), `${hist(r.baseline.curtainUnplaced)} / ${hist(r.candidate.curtainUnplaced)}`, r.moved,
      r.lostItems.join(', ') || '-',
      `${r.baseline.search.cost}/${r.candidate.search.cost}`,
    ])), '');
  }
  return `${out.join('\n')}\n`;
}

/**
 * Both arms rendered with `renderProposalText` from the captured core (R13) and mixed into one blind inbox, written like
 * `judge-export.ts`: `inbox/` for the subagents, `key.json` (arm and cell per opaque id) for the orchestrator only.
 */
export function writeReplayJudge(
  dir: string, items: readonly { entry: CorpusEntry; input: LayoutInput; candidate: LayoutResult; row: ReplayRow }[], seedText: string,
): number {
  const renders: RenderItem[] = items.flatMap(({ entry, input, candidate, row }) => {
    const p = entry.capture.proposal;
    // A pair with an arm the pipeline would reject never reaches the judge (review M5); the report lists such cells.
    if (!p || entry.cell.outcome !== 'OK' || !row.baseline.shippable || !row.candidate.shippable) return [];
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

export interface ReplayOptions {
  split?: string; out?: string; render?: boolean;
  /** AI-07 E9e: apply the simulated pre-A5 density drop to the candidate arm (`density-sim.ts`). */
  density?: boolean;
  /** Brief id -> essentials (default: the eval brief files). */
  essentials?: ReadonlyMap<string, readonly string[]>;
}

/** Why the replay gate fails (empty when it passes); `identical` adds the E9a byte-identity requirement. */
export function gateFailures(s: ReplaySummary, options: { identical: boolean }): string[] {
  const out: string[] = [];
  if (s.inputs === 0) out.push('empty corpus');
  if (s.missing > 0) out.push(`${s.missing} cells report a layout but have no capture`);
  if (s.deterministic !== s.inputs) out.push(`${s.inputs - s.deterministic} non-deterministic inputs`);
  if (s.unshippable.regressed.length > 0) out.push(`${s.unshippable.regressed.length} candidate arms the pipeline would reject`);
  if (s.placedDrops.length > 0) out.push(`${s.placedDrops.length} inputs lose >= ${PLACED_DROP_GATE} placed items against the baseline: ${s.placedDrops.join('; ')}`);
  if (options.identical && s.identical !== s.inputs) out.push(`${s.inputs - s.identical} inputs not reproduced byte for byte`);
  if (s.solver.stale) out.push('scene-engine dist is older than src/layout');
  return out;
}

export function replayRuns(runIds: readonly string[], options: ReplayOptions = {}, env: NodeJS.ProcessEnv = process.env): ReplaySummary {
  const corpus = loadCorpus(runIds.map((runId) => ({ runId, dir: runDir(runId, env) })));
  const entries = corpus.entries.filter((e) => !options.split || e.capture.split === options.split);
  const essentials = options.essentials ?? briefEssentials();
  const briefs = options.density ? new BriefIndex() : null;
  const solved = entries.map((entry) => ({ entry, ...replayEntry(entry, essentials.get(entry.capture.briefId) ?? [], briefs) }));
  const summary = summarise(corpus, solved.map((s) => s.row), solverBuild(), !!options.density);
  if (briefs) {
    summary.density.match = histogram(entries.map((e) => briefs.metaOf(e.capture).match));
    // True by construction (`keep` includes must-have); a check of the simulation, not evidence about the cap.
    summary.density.mustHave = entries.reduce((n, e) => n + (mustHaveDropped.get(e.capture.cellKey) ?? 0), 0);
  }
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
    process.stderr.write('usage: layout-replay <runId> [<runId> ...] [--split <split>] [--out <dir>] [--render] [--density] [--gate | --expect-identical]\n');
    process.exit(1);
  }
  const summary = replayRuns(runIds, { split: value('--split'), out: out ? resolve(out) : undefined, render: flag('--render'), density: flag('--density') });
  process.stdout.write(renderReplayReport(summary, runIds));
  if (flag('--gate') || flag('--expect-identical')) {
    const failures = gateFailures(summary, { identical: flag('--expect-identical') });
    if (failures.length) { process.stderr.write(`layout replay gate FAILED: ${failures.join('; ')}\n`); process.exit(2); }
  }
}
