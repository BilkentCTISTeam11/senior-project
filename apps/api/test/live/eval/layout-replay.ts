import {
  counts, CURTAIN_CATEGORIES, essentialTradeOk, hasImportance, importanceOf, layoutQuality, solveLayout, type LayoutInput, type LayoutQuality, type LayoutResult,
} from '@keyif/scene-engine';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CapacityRule } from '../../../src/ai/propose/capacity';
import { densityCapFor } from '../../../src/ai/propose/density';
import { LAYOUT_METRICS, layoutMetricMeans, mean, quantile, type LayoutMetric } from './aggregate';
import { loadBriefsFile, loadHardBriefs, loadHardSuiteBriefs } from './briefs';
import { armMeta, simulateCapacity, type CapacityArm, type CapacitySim } from './capacity-sim';
import { loadFootprints, simulateCompact, type CompactRuns, type CompactSim } from './compact-sim';
import { flags, REGISTERED_CRAMPED_PROXY } from './cramped-proxy';
import { BriefIndex, fillImportance, frozenBriefIndex, simulateDensity, stripImportance, type SlotMeta } from './density-sim';
import { seedOf, sha256 } from './hash';
import { buildJudgeBatches, MAX_SUBAGENTS, RUBRIC_MD, RUBRIC_VERSION, type RenderItem } from './judge';
import { deserialiseLayoutInput, loadCorpus, rebuildCore, renderNamesOf, type Corpus, type CorpusEntry } from './layout-capture';
import { loadArms, matchArms, parseRenderArms, pickSlice, readSelection, renderArmCount, writeArmsJudge, type Selection } from './judge-arms';
import { runDir } from './out-dir';
import { RENDER_VERSION, renderProposalText } from './render-proposal';

/**
 * AI-07 E9a: re-solves a captured layout corpus with the working-tree solver, $0 and offline (spec section 5 E9a.4, review R12/R13).
 * The API resolves `@keyif/scene-engine` through its `dist`, so rebuild it first (`pnpm --filter @keyif/scene-engine build`):
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/layout-replay.ts <runId> [<runId> ...] [--split hard] [--out <dir>] [--render]
 *     [--density] [--importance | --strip-importance] [--reversed-check] [--brief-manifest <file>] [--gate | --expect-identical]
 *   ... layout-replay.ts --render-arms <run>[+<run>]:<arm>,... (--count [--slice <n> --slice-seed <s>] | --out <dir> [--select <file>])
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
 *
 * AI-07 E10a2 (spec 4.3):
 * - `--density` and `--importance` read the brief cache through the committed frozen index (`brief-index.manifest.json`; its
 *   list hash is printed and written to `replay.json`); `--brief-manifest <file>` names another manifest.
 * - `--importance` fills `priority` / `essential` on a corpus captured without them (`importance: none`) from the brief
 *   (`fillImportance`); refused on a `captured` corpus. `--strip-importance` removes them from the candidate input (the E9 arm
 *   of a v2 corpus). Coverage line: inputs exact / ambiguous / none, and the requests filled, moved, headboards and unfilled.
 * - `--reversed-check` also solves each candidate input with its requests, relation items and products reversed and compares
 *   canonically (placed, unplaced and scene items sorted by id, the rest as is); a difference fails `--gate`.
 * - Per split and arm: `essentialPlacedShare`, `evalEssentialCoverage`, solver `ROOM_FULL`, `search.displaceRetry` /
 *   `search.yielded` histograms and the registered CRAMPED proxy (`cramped-proxy.ts`); per input the trades (via `counts`).
 * - With importance, the placed-drop gate leaves out non-essential solver `ROOM_FULL` items (`yieldDrops`) and non-essential
 *   items given up in a trade that placed more essentials (`essentialTrades`); both are listed by cell. An essential the baseline
 *   places and the candidate does not (`essentialLost`) is never left out and fails `--gate`, unless the cell and its lost
 *   categories are exactly a reviewed residual in `ESSENTIAL_LOST_ALLOWED` (E10b review finding 3; listed in the report). Without
 *   importance the gate is unchanged.
 *
 * AI-07 E10e-a (spec 4.6.5.2): `--capacity g1 raw|emulated [--capacity-a <a>]` applies the simulated capacity guard G1
 * (`capacity-sim.ts`) to the candidate arm before the density drop, with importance filled from the brief (implied on a corpus
 * without importance). `emulated` treats the eval brief's essentials as named (exempt and must-have); `raw` exempts only the
 * brief's `mustHave`. `--capacity-a` replaces the frozen `CAPACITY_RULE` by `N = floor(usable / a)` (calibration only). Removed
 * instances are reported on their own line (guard rows, essentials lost to the guard) and, like the E9e drop, left out of the
 * placed-drop gate and the lost items. G2 is not built (spec 4.6.1.4).
 */

/** AI-07 E10a2: how the replay treats the importance fields of the candidate input. */
export type ImportanceMode = 'none' | 'captured' | 'reconstructed' | 'stripped';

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
    /** AI-07 E10b / E10d (spec 4.4.3, 4.5.4): absent without importance; read here before the solver reports them. */
    displaceRetry?: string;
    yielded?: { count: number; walkway?: number; useZone?: number; skipped?: boolean };
  };
  /** AI-07 E10a2: essential requests of the arm's input and how many it places; null when the input carries no importance. */
  essential: { requests: number; placed: number } | null;
  /** Brief essentials (categories) among the requested categories, and how many the arm places at least once. */
  evalEssentials: { requested: number; placed: number };
  /** Solver `ROOM_FULL` unplaced items (E10d yields). */
  roomFullSolver: number;
  /** The registered CRAMPED proxy fires on this arm's scene. */
  crampedProxy: boolean;
}

/** AI-07 E10a2: the importance view of an input. */
export interface RowImportance {
  source: 'captured' | 'reconstructed';
  /** Brief match of the reconstruction (`captured` when the capture carried the fields). */
  match: SlotMeta['match'] | 'captured';
  fromSlot: number; moved: number; headboards: number; unfilled: number;
  /** `counts` vectors `[essential, p5, p4, p3, p2, p1, p0, total]` of both arms (null when the input has no importance). */
  counts: { baseline: number[]; candidate: number[] } | null;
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
  /** AI-07 E10a2 (4.3.2): the importance of the input (captured or reconstructed), or null when the replay has none. */
  importance?: RowImportance | null;
  /** Trades against the baseline arm, `-category(pN[,e])` / `+category(pN[,e])`, sorted; empty without importance or a change. */
  trades?: string[];
  /** AI-07 E10a2 (4.3.5), with importance only: categories the baseline places that the candidate reports as solver `ROOM_FULL`. */
  yieldDrops?: string[];
  /** With importance only: categories the baseline places that the candidate gave up while placing more essentials. */
  essentialTrades?: string[];
  /** With importance only (review finding 1): essential items the baseline places and the candidate does not (E9e drop left out). */
  essentialLost?: string[];
  /** `--reversed-check`: the reversed solve equals the candidate canonically (null when not checked). */
  reversed?: boolean | null;
  /** AI-07 E10e-a (`--capacity`): the simulated guard of this input, or null. */
  capacity?: RowCapacity | null;
  /** AI-07 E10e-c (`--compact-sim`): the same-rank substitution of this input (footprints m², prices TRY). */
  compact?: {
    tight: boolean; eligible: number; unranked: number; beforeM2: number; afterM2: number;
    substitutions: { category: string; rank: number; fromM2: number; toM2: number; priceDelta: number }[];
    priceDeltaPlaced: number; totalAfter: number | null; bandMax: number | null;
  };
  baseline: ArmStats;
  candidate: ArmStats;
}

/** AI-07 E10e-a: the simulated capacity guard of one input (`capacity-sim.ts`), numbers and categories only. */
export interface RowCapacity {
  arm: CapacityArm;
  usableFloorM2: number; band: string; floorItems: number;
  plannedFloorItems: number; exemptFloorItems: number; allowed: number; optionalBefore: number; optionalAfter: number;
  /** Guard rows (one per removed planned instance), their categories, the removed solver requests and how many the baseline placed. */
  removedInstances: number; removedCategories: string[]; removedRequests: string[]; removedPlaced: number;
  mustHaveRemoved: number; essentialInstancesRemoved: number; essentialsLost: string[];
}

/** AI-07 E10a2 (4.3.4): one arm's new metrics over the inputs of a split. */
export interface SplitArmMetrics {
  /** Essential requests placed / essential requests, over inputs with importance; null when none has it. */
  essentialPlacedShare: number | null;
  essentialRequests: number;
  /** Brief essentials placed at least once / brief essentials among the requested categories; null without any. */
  evalEssentialCoverage: number | null;
  evalEssentials: number;
  roomFullSolver: number;
  displaceRetry: Record<string, number>;
  yielded: Record<string, number>;
  /** Inputs on which the registered CRAMPED proxy fires. */
  crampedProxy: number;
}

/** AI-07 E10e-c: the same-rank substitution over the inputs of a split. */
export interface CompactSplit {
  inputs: number; tight: number; eligible: number; unranked: number; substituted: number; beforeM2: number; afterM2: number;
  /** Inputs whose substituted total is above the band max, and the placed price change (TRY, sum). */
  overBand: number; priceDelta: number;
  byCategory: Record<string, { substitutions: number; fromM2: number; toM2: number }>;
}

export function compactSplit(rows: readonly ReplayRow[]): CompactSplit {
  const c = rows.flatMap((r) => (r.compact ? [r.compact] : []));
  const byCategory: CompactSplit['byCategory'] = {};
  for (const x of c.flatMap((r) => r.substitutions)) {
    const b = (byCategory[x.category] ??= { substitutions: 0, fromM2: 0, toM2: 0 });
    b.substitutions++; b.fromM2 += x.fromM2; b.toM2 += x.toM2;
  }
  return {
    inputs: c.length, tight: c.filter((x) => x.tight).length, eligible: c.reduce((n, x) => n + x.eligible, 0), unranked: c.reduce((n, x) => n + x.unranked, 0),
    substituted: c.reduce((n, x) => n + x.substitutions.length, 0), beforeM2: c.reduce((n, x) => n + x.beforeM2, 0), afterM2: c.reduce((n, x) => n + x.afterM2, 0),
    overBand: c.filter((x) => x.totalAfter !== null && x.bandMax !== null && x.totalAfter > x.bandMax + 1e-9).length,
    priceDelta: c.reduce((n, x) => n + x.priceDeltaPlaced, 0),
    byCategory: Object.fromEntries(Object.entries(byCategory).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}

/** AI-07 E10e-a: the simulated guard over the inputs of a split. */
export interface CapacitySplit {
  inputs: number;
  /** Inputs where the guard removed at least one planned instance. */
  acted: number;
  /** Guard rows (removed planned instances), removed solver requests, and those the baseline placed. */
  rows: number; requests: number; placed: number;
  /** Eval essentials removed entirely by the guard (category count), and instances of eval-essential categories removed. */
  essentialsLost: number; essentialInstances: number;
  /** Planned optional floor instances above max(0, N − E) (the model's plan vs the guide, R8): inputs within, and the mean excess. */
  withinGuide: number;
}

export function capacitySplit(rows: readonly ReplayRow[]): CapacitySplit {
  const c = rows.flatMap((r) => (r.capacity ? [r.capacity] : []));
  return {
    inputs: c.length, acted: c.filter((x) => x.removedInstances > 0).length, rows: c.reduce((n, x) => n + x.removedInstances, 0),
    requests: c.reduce((n, x) => n + x.removedRequests.length, 0), placed: c.reduce((n, x) => n + x.removedPlaced, 0),
    essentialsLost: c.reduce((n, x) => n + x.essentialsLost.length, 0), essentialInstances: c.reduce((n, x) => n + x.essentialInstancesRemoved, 0),
    withinGuide: c.filter((x) => x.optionalBefore <= x.allowed).length,
  };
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
  /** AI-07 E10a2 (4.3.1): the frozen brief index the brief-based flags read (null when none did). */
  /** `legacyMatches` (AI-07 E10e-w): captures matched only by the pre-E10e-w opening plan (`BriefIndex.legacyMatches`). */
  briefIndex: { manifestSha256: string; files: number; legacyMatches?: number } | null;
  /** AI-07 E10a2 (4.3.2): importance mode, reconstruction coverage and the inputs whose headboard was made 0/false. */
  importance: {
    mode: ImportanceMode;
    coverage: { exact: number; ambiguous: number; none: number; captured: number; without: number };
    requests: { fromSlot: number; moved: number; headboards: number; unfilled: number };
    headboardInputs: string[];
  };
  /** AI-07 E10a2 (4.3.4): the new metrics per split and over `all`, both arms. */
  splits: Record<string, { inputs: number; baseline: SplitArmMetrics; candidate: SplitArmMetrics }>;
  crampedProxy: string;
  /** Inputs with trades (`brief|template|repeat cell12: trades`), and the traded categories (lost / gained). */
  trades: string[];
  tradeCategories: { lost: Record<string, number>; gained: Record<string, number> };
  /** AI-07 E10a2 (4.3.5): cells with yield drops and with essential trades (left out of `placedDrops`). */
  yieldDrops: string[];
  essentialTrades: string[];
  /** Cells losing an essential item against the baseline (with importance); fails `--gate`. */
  essentialLost: string[];
  /** AI-07 E10b review finding 3: cells whose loss matches `ESSENTIAL_LOST_ALLOWED` exactly; listed, not failing. */
  essentialLostAllowed: string[];
  /** `--reversed-check`: inputs checked, canonical-identical, and the cells that differ; null when not checked. */
  reversed: { checked: number; identical: number; differing: string[] } | null;
  /** AI-07 E10e-c (`--compact-sim`): per split and `all`; null without it. */
  compact?: Record<string, CompactSplit> | null;
  /** AI-07 E10e-a (`--capacity`): the simulated guard per split and over `all`; null without `--capacity`. */
  capacity: { arm: CapacityArm; splits: Record<string, CapacitySplit>; essentialsLost: string[]; mustHaveRemoved: number } | null;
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

const B10_DRIFT_VETO =
  'b10 (e9c0, E8 baseline): the wardrobe fits only with an essential nightstand 1.8-2.2 m off its `beside` point (E8 had 2.33 m); ' +
  'the essential drift veto of spec 3.2 / Q2 rejects that, kept by decision (AI-07-E10b-review.md Q3)';
/**
 * AI-07 E10b review finding 3: reviewed residuals of the `essentialLost` gate, by the first 12 characters of the cell key, with
 * the exact categories lost. A row is allowed only when its cell is listed and its lost categories equal the listed ones; any
 * other loss, or one more category on a listed cell, still fails `--gate`. Additions need a review and a validation entry.
 */
export const ESSENTIAL_LOST_ALLOWED: Readonly<Record<string, { lost: readonly string[]; reason: string }>> = Object.freeze({
  '5a2c7b30f7ed': { lost: ['gardirop'], reason: B10_DRIFT_VETO },
  caf94fd797ca: { lost: ['gardirop'], reason: B10_DRIFT_VETO },
  df182ee181bc: { lost: ['gardirop'], reason: B10_DRIFT_VETO },
});

/** Whether a row's `essentialLost` is exactly a reviewed residual (`ESSENTIAL_LOST_ALLOWED`). */
export function essentialLossAllowed(row: Pick<ReplayRow, 'cellKey' | 'essentialLost'>): boolean {
  const allowed = ESSENTIAL_LOST_ALLOWED[row.cellKey.slice(0, 12)];
  const lost = row.essentialLost ?? [];
  return !!allowed && lost.length > 0 && JSON.stringify([...lost].sort()) === JSON.stringify([...allowed.lost].sort());
}

const histogram = (keys: readonly string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of [...keys].sort()) out[k] = (out[k] ?? 0) + 1;
  return out;
};

const categoryMap = (input: LayoutInput): Map<string, string> =>
  new Map(input.requests.map((r) => [r.itemId, input.products.get(r.productId)?.categorySlug ?? '?']));

/** What `armStats` needs beyond the arm itself (AI-07 E10a2). */
export interface ArmContext {
  /** The input whose fields define importance (the captured or reconstructed one), or null. */
  importanceRef: LayoutInput | null;
  /** Brief essentials (categories) requested by the input (all requests, before any density drop). */
  requestedEssentials: readonly string[];
  /** Category of every request of the full input. */
  category: ReadonlyMap<string, string>;
  /** The room type's density cap, for a cap-based CRAMPED proxy. */
  cap: number;
  estimate: number | null;
}

const NO_CONTEXT: ArmContext = { importanceRef: null, requestedEssentials: [], category: new Map(), cap: densityCapFor(null), estimate: null };

function armStats(input: LayoutInput, result: LayoutResult, solveMs: number, overBand: boolean | null, ctx: ArmContext = NO_CONTEXT): ArmStats {
  const ok = result.validation.ok;
  const unreachable = result.unreachableOpeningIds.length;
  const curtain = new Set(input.requests.filter((r) => CURTAIN_CATEGORIES.has(input.products.get(r.productId)?.categorySlug ?? '')).map((r) => r.itemId));
  const quality = layoutQuality(input, result);
  const placedIds = new Set(result.placed.map((i) => i.id));
  let essential: ArmStats['essential'] = null;
  if (ctx.importanceRef && hasImportance(ctx.importanceRef)) {
    const imp = importanceOf(ctx.importanceRef);
    const ids = input.requests.map((r) => r.itemId).filter((id) => imp.get(id)?.essential === true);
    essential = { requests: ids.length, placed: ids.filter((id) => placedIds.has(id)).length };
  }
  const placedCategories = new Set(result.placed.map((i) => ctx.category.get(i.id)));
  return {
    status: result.status, ok, unreachable, overBand, shippable: ok && unreachable === 0 && overBand !== true,
    placed: result.placed.length,
    unplaced: histogram(result.unplaced.map((u) => u.reason)),
    curtainUnplaced: histogram(result.unplaced.filter((u) => curtain.has(u.itemId)).map((u) => u.reason)),
    quality, solveMs, search: { ...result.search },
    essential,
    evalEssentials: { requested: ctx.requestedEssentials.length, placed: ctx.requestedEssentials.filter((e) => placedCategories.has(e)).length },
    roomFullSolver: result.unplaced.filter((u) => (u.reason as string) === 'ROOM_FULL').length,
    crampedProxy: flags(REGISTERED_CRAMPED_PROXY, { quality, cap: ctx.cap, estimate: ctx.estimate }),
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
  const category = categoryMap(input);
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

/**
 * AI-07 E10a2 (4.3.4, 4.3.5): the trades of `candidate` against `baseline` on an input with importance (`ref`), and the lost
 * items the placed-drop gate leaves out: non-essential solver `ROOM_FULL` items (`yieldDrops`) and, when the candidate places
 * more essentials, the non-essential items it gave up (`essentialTrades`). A lost essential is listed in `essentialLost` (review
 * finding 1; the replay compares arms, so it cannot assume the solver's own keep rule), except (E10b2, spec 4.4b) non-root
 * essentials given up in a trade the solver's `essentialTradeOk` allows (at least two more essentials each, no essential root
 * lost): those are `essentialTrades` too, labelled `category(e)`. That relabel is cross-arm accounting only: it applies neither
 * the drift veto nor the side-on cap (the solver's decision does), and `(e)` rows stay listed by cell in the report (E10b2
 * review E2-4). Items in `excluded` (the E9e drop) are none of these.
 */
export function tradesOf(
  ref: LayoutInput, baseline: LayoutResult, candidate: LayoutResult, excluded: ReadonlySet<string> = new Set(),
): { trades: string[]; yieldDrops: string[]; essentialTrades: string[]; essentialLost: string[]; counts: { baseline: number[]; candidate: number[] } } {
  const category = categoryMap(ref);
  const imp = importanceOf(ref);
  const label = (id: string) => {
    const i = imp.get(id);
    return `${category.get(id) ?? '?'}(p${i?.priority ?? '?'}${i?.essential ? ',e' : ''})`;
  };
  const before = new Set(baseline.placed.map((i) => i.id)), after = new Set(candidate.placed.map((i) => i.id));
  const lost = [...before].filter((id) => !after.has(id) && !excluded.has(id) && imp.has(id));
  const gained = [...after].filter((id) => !before.has(id) && imp.has(id));
  const roomFull = new Set(candidate.unplaced.filter((u) => (u.reason as string) === 'ROOM_FULL').map((u) => u.itemId));
  const optional = (id: string) => imp.get(id)?.essential === false;
  const yields = lost.filter((id) => roomFull.has(id) && optional(id));
  const cb = counts(ref, baseline), cc = counts(ref, candidate);
  const essentialTrades = cc[0]! > cb[0]! ? lost.filter((id) => !roomFull.has(id) && optional(id)) : [];
  const lostEssentials = lost.filter((id) => !optional(id));
  // E10b2: essentials given up in a trade the solver's own rule allows (vs the baseline arm's result).
  const traded = lostEssentials.length && essentialTradeOk(ref, baseline, candidate) ? lostEssentials : [];
  return {
    trades: [...lost.map((id) => `-${label(id)}`), ...gained.map((id) => `+${label(id)}`)].sort(),
    yieldDrops: yields.map((id) => category.get(id) ?? '?').sort(),
    essentialTrades: [
      ...essentialTrades.map((id) => category.get(id) ?? '?'),
      ...traded.map((id) => `${category.get(id) ?? '?'}(e)`),
    ].sort(),
    essentialLost: lostEssentials.filter((id) => !traded.includes(id)).map((id) => category.get(id) ?? '?').sort(),
    counts: { baseline: cb, candidate: cc },
  };
}

/** The same input with its requests, relation items and product map in reverse order (as `noLoss.test.ts`). */
export function reversedInput(input: LayoutInput): LayoutInput {
  const copy = structuredClone(input);
  const relations = copy.relations as { items: unknown[] };
  return {
    ...copy,
    products: new Map([...copy.products].reverse()),
    requests: [...copy.requests].reverse(),
    relations: { ...relations, items: [...relations.items].reverse() } as LayoutInput['relations'],
  };
}

/**
 * A result in canonical order (review finding 11): placed, unplaced and scene items sorted by id; every other field as is,
 * except `relationErrors` of an `INVALID_INPUT` result: their `requestIndex` / `relationIndex` are positions in the input arrays
 * the reversal permutes, so they are mapped to the request's item id and the relation item's `item` (null stays null) and sorted
 * (E10a2 validation, inputs b14|dining-room|2 and one more on `e9c0-*`; E10a2 review finding 2).
 */
export function canonicalResult(result: LayoutResult, input: Pick<LayoutInput, 'requests' | 'relations'>): string {
  const relationItems = (input.relations as { items?: { item?: string }[] }).items ?? [];
  const byId = <T>(list: readonly T[], id: (x: T) => string): T[] => [...list].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
  return JSON.stringify({
    ...result,
    placed: byId(result.placed, (i) => i.id),
    unplaced: byId(result.unplaced, (u) => u.itemId),
    scene: { ...result.scene, items: byId(result.scene.items, (i) => i.id) },
    relationErrors: byId(result.relationErrors.map((e) => ({
      code: e.code, itemId: e.itemId,
      request: e.requestIndex === null ? null : input.requests[e.requestIndex]?.itemId ?? `#${e.requestIndex}`,
      relation: e.relationIndex === null ? null : relationItems[e.relationIndex]?.item ?? `#${e.relationIndex}`,
    })), (e) => JSON.stringify(e)),
  });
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

/** AI-07 E10a2: how `replayEntry` builds the candidate input besides the density drop. */
export interface EntryOptions {
  /** `fill`: rebuild importance from the brief (`briefs` required); `strip`: remove it. */
  importance?: 'fill' | 'strip';
  /** The brief index `fill` reads (the density index when `briefs` is given). */
  importanceBriefs?: BriefIndex | null;
  reversedCheck?: boolean;
  /** AI-07 E10e-a: the simulated capacity guard G1 on the candidate arm (`fill` importance is implied on a none corpus). */
  capacity?: { arm: CapacityArm; rule?: CapacityRule };
  /** AI-07 E10e-c: the same-rank substitution of compact-first A3 (`compact-sim.ts`) on the candidate arm. */
  compactSim?: CompactRuns;
}

/** One input: solve twice with the working-tree solver, compare with the capture. */
export function replayEntry(
  entry: CorpusEntry, essentials: readonly string[] = [], briefs: BriefIndex | null = null, options: EntryOptions = {},
): { row: ReplayRow; candidate: LayoutResult; input: LayoutInput } {
  const { capture } = entry;
  const input = deserialiseLayoutInput(capture.input);
  const index = briefs ?? options.importanceBriefs ?? null;
  if ((options.importance === 'fill' || options.capacity) && !index) throw new Error('layout replay: --importance / --capacity need the brief index');
  const briefMeta = index && (briefs || options.importance === 'fill' || options.capacity) ? index.metaOf(capture) : undefined;
  // AI-07 E10e-a: the emulated arm marks eval essentials must-have (named), for the guard, the importance fill and the density drop.
  const meta = briefMeta && options.capacity ? armMeta(capture, briefMeta, essentials, options.capacity.arm) : briefMeta;
  // AI-07 E10a2: the candidate input before the density drop (importance filled or stripped), rebuilt fresh for every solve.
  const fill = options.importance === 'fill' ? fillImportance(capture, input, meta!) : null;
  const filled = (): LayoutInput => {
    const fresh = deserialiseLayoutInput(capture.input);
    if (options.importance === 'fill') return fillImportance(capture, fresh, meta!).input;
    if (options.importance === 'strip') return stripImportance(fresh);
    return fresh;
  };
  // AI-07 E10e-a (`--capacity`): the guard runs in `planSlots`, before the density drop.
  const guardOf = (): CapacitySim | null => (options.capacity && meta ? simulateCapacity(capture, filled(), meta, essentials, options.capacity.rule) : null);
  const guard = guardOf();
  const guarded = (): LayoutInput => (guard ? guardOf()!.input : filled());
  // AI-07 E10e-c (`--compact-sim`): A3 runs before the density drop, so the substitution does too.
  const compactOf = (): CompactSim | null => (options.compactSim ? simulateCompact(capture, guarded(), options.compactSim) : null);
  const compactSim = compactOf();
  const base = (): LayoutInput => (compactSim ? compactOf()!.input : guarded());
  // AI-07 E9e (`--density`): the candidate arm solves the input without the instances the pre-A5 drop removes.
  const simulate = () => (briefs && meta ? simulateDensity(capture, base(), meta) : null);
  const sim = simulate();
  mustHaveDropped.set(capture.cellKey, sim?.mustHaveDropped ?? 0);
  const candInput = sim ? sim.input : base();
  // The faster of two timed solves (review L3): the first one of a process also pays for JIT warm-up.
  let started = performance.now();
  const candidate = solveLayout(candInput);
  const first = performance.now() - started;
  started = performance.now();
  const again = solveLayout(simulate()?.input ?? base());
  const ms = Math.min(first, performance.now() - started);
  const p = capture.proposal;
  // AI-07 E10e-c: a substituted product's price change counts for the placed ones (`rebuildCore` prices by slot).
  const priceDeltaOf = (arm: LayoutResult) => {
    const placedIds = new Set(arm.placed.map((i) => i.id));
    return (compactSim?.substitutions ?? []).filter((x) => placedIds.has(x.itemId)).reduce((n, x) => n + x.toPrice - x.fromPrice, 0);
  };
  const overBand = (arm: LayoutResult, armInput: LayoutInput = input, delta = 0): boolean | null => {
    if (!p) return null;
    const core = rebuildCore(p, armInput, capture.result, arm);
    return core.band!.proposalTotal + delta > core.band!.max + 1e-9;
  };
  const text = JSON.stringify(candidate);
  const before = new Map(capture.result.placed.map((i) => [i.id, i]));
  const moved = candidate.placed.filter((i) => {
    const b = before.get(i.id);
    return b !== undefined && Math.hypot(i.position.x - b.position.x, i.position.z - b.position.z) > MOVED_M;
  }).length;
  const excluded = new Set([
    ...(sim?.droppedRequests ?? []), ...(sim?.orphanGuests ?? []), ...(guard?.removedRequests ?? []), ...(guard?.orphanGuests ?? []),
  ]);
  const lostOf = () => {
    const lost = lostCategories(input, capture.result, candidate, essentials, excluded);
    const baselinePlaced = new Set(capture.result.placed.map((i) => i.id));
    return {
      lostItems: lost.lostItems, lostEssentials: lost.lostEssentials, roomFullEssentials: lost.excludedEssentials,
      roomFull: [...(sim?.droppedRequests ?? [])], roomFullCategories: sim?.categories ?? [], orphanGuests: sim?.orphanGuests ?? [],
      roomFullPlaced: [...excluded].filter((id) => baselinePlaced.has(id)).length, densityBefore: sim ? sim.drop.before : null,
    };
  };
  // AI-07 E10a2: the importance reference (captured fields, or the reconstruction) and the new per-arm context.
  const ref = fill ? fill.input : input;
  const important = hasImportance(ref);
  const category = categoryMap(input);
  const requestedCategories = new Set(category.values());
  const ctx: ArmContext = {
    importanceRef: important ? ref : null, category,
    requestedEssentials: [...new Set(essentials)].filter((e) => requestedCategories.has(e)).sort(),
    cap: densityCapFor(meta?.roomType ?? null), estimate: sim ? sim.drop.before : null,
  };
  const trade = important ? tradesOf(ref, capture.result, candidate, excluded) : null;
  const importance: RowImportance | null = fill
    ? { source: 'reconstructed', match: fill.match, fromSlot: fill.fromSlot, moved: fill.moved, headboards: fill.headboards.length, unfilled: fill.unfilled, counts: trade?.counts ?? null }
    : important ? { source: 'captured', match: 'captured', fromSlot: 0, moved: 0, headboards: 0, unfilled: 0, counts: trade?.counts ?? null } : null;
  const reversedOf = () => {
    const back = reversedInput(simulate()?.input ?? base());
    return canonicalResult(solveLayout(back), back) === canonicalResult(candidate, candInput);
  };
  const reversed = options.reversedCheck ? reversedOf() : null;
  const baselinePlacedIds = new Set(capture.result.placed.map((i) => i.id));
  const capacity: RowCapacity | null = guard ? {
    arm: options.capacity!.arm, usableFloorM2: guard.capacity.usableFloorM2, band: guard.capacity.band, floorItems: guard.capacity.floorItems,
    plannedFloorItems: guard.plannedFloorItems, exemptFloorItems: guard.exemptFloorItems, allowed: guard.allowed,
    optionalBefore: guard.optionalBefore, optionalAfter: guard.optionalAfter,
    removedInstances: guard.removedInstances, removedCategories: guard.removedCategories, removedRequests: guard.removedRequests,
    removedPlaced: guard.removedRequests.filter((id) => baselinePlacedIds.has(id)).length,
    mustHaveRemoved: guard.mustHaveRemoved, essentialInstancesRemoved: guard.essentialInstancesRemoved, essentialsLost: guard.essentialsLost,
  } : null;
  return {
    row: {
      runId: entry.runId, cellKey: capture.cellKey, briefId: capture.briefId, templateKey: capture.templateKey, repeat: capture.repeat, split: capture.split,
      identical: text === JSON.stringify(capture.result), deterministic: text === JSON.stringify(again), moved,
      ...lostOf(),
      importance, trades: trade?.trades ?? [], yieldDrops: trade?.yieldDrops ?? [], essentialTrades: trade?.essentialTrades ?? [],
      essentialLost: trade?.essentialLost ?? [], reversed, capacity,
      ...(compactSim ? {
        compact: {
          tight: compactSim.tight, eligible: compactSim.eligible, unranked: compactSim.unranked, beforeM2: compactSim.beforeM2, afterM2: compactSim.afterM2,
          substitutions: compactSim.substitutions.map((x) => ({ category: x.category, rank: x.rank, fromM2: x.fromM2, toM2: x.toM2, priceDelta: x.toPrice - x.fromPrice })),
          priceDeltaPlaced: priceDeltaOf(candidate),
          totalAfter: p ? rebuildCore(p, candInput, capture.result, candidate).band!.proposalTotal + priceDeltaOf(candidate) : null,
          bandMax: p ? p.core.band!.max : null,
        },
      } : {}),
      baseline: armStats(input, capture.result, capture.solveMs, overBand(capture.result), ctx),
      candidate: armStats(candInput, candidate, ms, overBand(candidate, candInput, priceDeltaOf(candidate)), ctx),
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

const cellLabel = (r: ReplayRow) => `${r.briefId}|${r.templateKey}|${r.repeat} ${r.cellKey.slice(0, 12)}`;

/**
 * Inputs losing `PLACED_DROP_GATE` or more placed items against the baseline arm, labelled `brief|template|repeat cell12`.
 * AI-07 E10a2 (4.3.5): with importance, solver `ROOM_FULL` items and items given up in a trade that placed more essentials are
 * not counted (rows without importance carry neither, so the gate is unchanged for them).
 */
export function placedDrops(rows: readonly ReplayRow[]): string[] {
  // AI-07 E9e: instances the pre-A5 drop removed are reported separately (spec 6.2), not counted as solver losses.
  return rows
    .filter((r) => r.baseline.placed - (r.roomFullPlaced ?? 0) - (r.yieldDrops?.length ?? 0) - (r.essentialTrades?.length ?? 0) - r.candidate.placed >= PLACED_DROP_GATE)
    .map((r) => `${cellLabel(r)} (${r.baseline.placed} -> ${r.candidate.placed})`);
}

/** AI-07 E10a2 (4.3.4): one arm's new metrics over `rows`. */
export function splitArmMetrics(rows: readonly ReplayRow[], side: 'baseline' | 'candidate'): SplitArmMetrics {
  const s = rows.map((r) => r[side]);
  const ess = s.flatMap((x) => (x.essential ? [x.essential] : []));
  const essentialRequests = ess.reduce((n, e) => n + e.requests, 0);
  const evalEssentials = s.reduce((n, x) => n + (x.evalEssentials?.requested ?? 0), 0);
  return {
    essentialPlacedShare: essentialRequests ? ess.reduce((n, e) => n + e.placed, 0) / essentialRequests : null,
    essentialRequests,
    evalEssentialCoverage: evalEssentials ? s.reduce((n, x) => n + (x.evalEssentials?.placed ?? 0), 0) / evalEssentials : null,
    evalEssentials,
    roomFullSolver: s.reduce((n, x) => n + (x.roomFullSolver ?? 0), 0),
    displaceRetry: histogram(s.flatMap((x) => (x.search.displaceRetry ? [x.search.displaceRetry] : []))),
    yielded: histogram(s.flatMap((x) => (x.search.yielded ? [`${x.search.yielded.count}${x.search.yielded.skipped ? ' skipped' : ''}`] : []))),
    crampedProxy: s.filter((x) => x.crampedProxy).length,
  };
}

export interface SummaryExtras {
  importance?: ImportanceMode;
  briefIndex?: { manifestSha256: string; files: number } | null;
  reversedCheck?: boolean;
}

export function summarise(
  corpus: Corpus, rows: readonly ReplayRow[], solver: SolverBuild = solverBuild(), density = false, extras: SummaryExtras = {},
): ReplaySummary {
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
  const splitNames = [...new Set(rows.map((r) => r.split))].sort();
  const splitOf = (list: readonly ReplayRow[]) => ({ inputs: list.length, baseline: splitArmMetrics(list, 'baseline'), candidate: splitArmMetrics(list, 'candidate') });
  const imp = rows.flatMap((r) => (r.importance ? [r.importance] : []));
  const checked = rows.filter((r) => r.reversed !== null && r.reversed !== undefined);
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
      .map((r) => `${cellLabel(r)}: ${r.lostEssentials.join(', ')}`),
    itemDrops: rows.filter((r) => r.lostItems.length).length,
    density: {
      enabled: density,
      cells: rows.filter((r) => r.roomFull?.length).map((r) => `${cellLabel(r)} (${r.densityBefore === null ? '-' : r.densityBefore.toFixed(3)}: ${r.roomFullCategories.join(', ')})`),
      items: rows.reduce((n, r) => n + (r.roomFull?.length ?? 0), 0),
      placedInBaseline: rows.reduce((n, r) => n + (r.roomFullPlaced ?? 0), 0),
      orphanGuests: rows.reduce((n, r) => n + (r.orphanGuests?.length ?? 0), 0),
      categories: histogram(rows.flatMap((r) => r.roomFullCategories ?? [])),
      essentials: rows.filter((r) => r.roomFullEssentials?.length).map((r) => `${r.briefId}|${r.templateKey}|${r.repeat}: ${r.roomFullEssentials.join(', ')}`),
      mustHave: 0,
      match: {},
    },
    briefIndex: extras.briefIndex ?? null,
    importance: {
      mode: extras.importance ?? (imp.some((i) => i.source === 'captured') ? 'captured' : 'none'),
      coverage: {
        exact: imp.filter((i) => i.match === 'exact').length, ambiguous: imp.filter((i) => i.match === 'ambiguous').length,
        none: imp.filter((i) => i.match === 'none').length, captured: imp.filter((i) => i.match === 'captured').length,
        without: rows.length - imp.length,
      },
      requests: {
        fromSlot: imp.reduce((n, i) => n + i.fromSlot, 0), moved: imp.reduce((n, i) => n + i.moved, 0),
        headboards: imp.reduce((n, i) => n + i.headboards, 0), unfilled: imp.reduce((n, i) => n + i.unfilled, 0),
      },
      headboardInputs: rows.filter((r) => r.importance?.headboards).map(cellLabel),
    },
    splits: Object.fromEntries([...splitNames.map((s) => [s, splitOf(rows.filter((r) => r.split === s))] as const), ['all', splitOf(rows)] as const]),
    crampedProxy: REGISTERED_CRAMPED_PROXY.name,
    trades: rows.filter((r) => r.trades?.length).map((r) => `${cellLabel(r)}: ${r.trades!.join(' ')}`),
    tradeCategories: {
      lost: histogram(rows.flatMap((r) => (r.trades ?? []).filter((t) => t.startsWith('-')).map((t) => t.slice(1).replace(/\(.*$/, '')))),
      gained: histogram(rows.flatMap((r) => (r.trades ?? []).filter((t) => t.startsWith('+')).map((t) => t.slice(1).replace(/\(.*$/, '')))),
    },
    yieldDrops: rows.filter((r) => r.yieldDrops?.length).map((r) => `${cellLabel(r)}: ${r.yieldDrops!.join(', ')}`),
    essentialTrades: rows.filter((r) => r.essentialTrades?.length).map((r) => `${cellLabel(r)}: ${r.essentialTrades!.join(', ')}`),
    essentialLost: rows
      .filter((r) => r.essentialLost?.length && !essentialLossAllowed(r))
      .map((r) => `${cellLabel(r)}: ${r.essentialLost!.join(', ')}`),
    essentialLostAllowed: rows.filter((r) => essentialLossAllowed(r)).map((r) => `${cellLabel(r)}: ${r.essentialLost!.join(', ')}`),
    reversed: extras.reversedCheck || checked.length
      ? { checked: checked.length, identical: checked.filter((r) => r.reversed).length, differing: checked.filter((r) => !r.reversed).map(cellLabel) }
      : null,
    compact: rows.some((r) => r.compact)
      ? Object.fromEntries([...splitNames.map((s) => [s, compactSplit(rows.filter((r) => r.split === s))] as const), ['all', compactSplit(rows)] as const])
      : null,
    capacity: rows.some((r) => r.capacity)
      ? {
          arm: rows.find((r) => r.capacity)!.capacity!.arm,
          splits: Object.fromEntries([...splitNames.map((s) => [s, capacitySplit(rows.filter((r) => r.split === s))] as const), ['all', capacitySplit(rows)] as const]),
          essentialsLost: rows.filter((r) => r.capacity?.essentialsLost.length).map((r) => `${cellLabel(r)}: ${r.capacity!.essentialsLost.join(', ')}`),
          mustHaveRemoved: rows.reduce((n, r) => n + (r.capacity?.mustHaveRemoved ?? 0), 0),
        }
      : null,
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
  if (s.briefIndex) out.push(`frozen brief index: ${s.briefIndex.files} files, list sha256 ${s.briefIndex.manifestSha256}${s.briefIndex.legacyMatches !== undefined ? `, legacy opening-plan matches ${s.briefIndex.legacyMatches}` : ''}`);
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
  out.push(`reproduced byte for byte ${s.identical}/${s.inputs}, deterministic ${s.deterministic}/${s.inputs}, items moved > ${MOVED_M} m ${s.moved}`);
  if (s.reversed) out.push(`reversed input canonical-identical ${s.reversed.identical}/${s.reversed.checked}${s.reversed.differing.length ? ` (differ: ${s.reversed.differing.join('; ')})` : ''}`);
  out.push('');
  if (s.compact) {
    out.push('## Compact-first A3, same-rank substitution (AI-07 E10e-c, emulation; CRAMPED report-only)', '');
    out.push(table(['split', 'inputs', 'tight', 'eligible floor requests (unranked)', 'substituted', 'footprint sum m² before -> after', 'over band', 'placed price delta TRY'],
      Object.entries(s.compact).map(([split, x]) => [split, x.inputs, x.tight, `${x.eligible} (${x.unranked})`, x.substituted, `${f(x.beforeM2, 2)} -> ${f(x.afterM2, 2)}`, x.overBand, f(x.priceDelta, 0)])), '');
    const all = s.compact.all;
    if (all) out.push(`per category (all): ${Object.entries(all.byCategory).map(([k, v]) => `${k} ${v.substitutions} (${f(v.fromM2, 2)} -> ${f(v.toM2, 2)} m²)`).join('; ') || '-'}`, '');
  }
  if (s.capacity) {
    const c = s.capacity;
    out.push(`## Capacity guard G1 (AI-07 E10e-a, simulated, arm ${c.arm})`, '');
    out.push(`must-have instances removed ${c.mustHaveRemoved} (0 by construction); eval essentials removed entirely: ${c.essentialsLost.length}${c.essentialsLost.length ? ` (${c.essentialsLost.join('; ')})` : ''}`, '');
    out.push(table(['split', 'inputs', 'guard acts', 'guard rows', 'requests removed (placed by baseline)', 'eval essentials lost (instances)', 'plan within guide'],
      Object.entries(c.splits).map(([split, x]) => [
        split, x.inputs, `${x.acted} (${f(x.inputs ? x.acted / x.inputs : null)})`, x.rows, `${x.requests} (${x.placed})`, `${x.essentialsLost} (${x.essentialInstances})`,
        `${x.withinGuide} (${f(x.inputs ? x.withinGuide / x.inputs : null)})`,
      ])), '');
  }
  const im = s.importance;
  if (im.mode !== 'none' || im.coverage.captured > 0) {
    out.push(`## Importance (AI-07 E10a2): mode ${im.mode}`, '');
    out.push(`coverage: inputs exact ${im.coverage.exact} / ambiguous ${im.coverage.ambiguous} / none ${im.coverage.none}${im.coverage.captured ? ` / captured ${im.coverage.captured}` : ''}${im.coverage.without ? ` / without importance ${im.coverage.without}` : ''}; requests from slot ${im.requests.fromSlot}, moved ${im.requests.moved}, headboards 0/false ${im.requests.headboards}, unfilled ${im.requests.unfilled}`);
    out.push(`inputs with a headboard beside a bed (0/false): ${im.headboardInputs.length}${im.headboardInputs.length ? ` (${im.headboardInputs.join('; ')})` : ''}`);
    out.push(`placed-drop accounting: yield drops ${s.yieldDrops.length}${s.yieldDrops.length ? ` (${s.yieldDrops.join('; ')})` : ''}; essential trades ${s.essentialTrades.length}${s.essentialTrades.length ? ` (${s.essentialTrades.join('; ')})` : ''}; essentials lost ${s.essentialLost.length}${s.essentialLost.length ? ` (${s.essentialLost.join('; ')})` : ''}; reviewed residuals (ESSENTIAL_LOST_ALLOWED) ${s.essentialLostAllowed?.length ?? 0}${s.essentialLostAllowed?.length ? ` (${s.essentialLostAllowed.join('; ')})` : ''}`);
    out.push(`inputs with trades: ${s.trades.length}; lost ${hist(s.tradeCategories.lost)}; gained ${hist(s.tradeCategories.gained)}`, '');
  }
  out.push(`## E10 metrics per split (registered CRAMPED proxy: ${s.crampedProxy})`, '');
  const share = (v: number | null, n: number) => (v === null ? '-' : `${f(v)} (${n})`);
  out.push(table(['split', 'inputs', 'arm', 'essentialPlacedShare (n)', 'evalEssentialCoverage (n)', 'solver ROOM_FULL', 'displaceRetry', 'yielded', 'CRAMPED proxy'],
    Object.entries(s.splits).flatMap(([split, x]) => (['baseline', 'candidate'] as const).map((a) => [
      split, x.inputs, a, share(x[a].essentialPlacedShare, x[a].essentialRequests), share(x[a].evalEssentialCoverage, x[a].evalEssentials),
      x[a].roomFullSolver, hist(x[a].displaceRetry), hist(x[a].yielded), x[a].crampedProxy,
    ]))), '');
  if (s.trades.length) out.push('### Trades by input', '', ...s.trades.map((t) => `- ${t}`), '');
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
  const diff = s.rows.filter((r) => !r.identical || !r.deterministic || r.moved > 0 || !r.baseline.shippable || !r.candidate.shippable || r.reversed === false);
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
    const pairId = `${entry.capture.briefId}|${entry.capture.templateKey}|${entry.capture.repeat}`;
    return [
      { run: 'baseline' as const, cellKey: entry.capture.cellKey, pairId, text: armRender(entry, input, entry.capture.result) },
      { run: 'candidate' as const, cellKey: entry.capture.cellKey, pairId, text: armRender(entry, input, candidate) },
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

/** The judge render of one arm of a captured input (as `writeReplayJudge` writes it); the cell must carry a proposal. */
export function armRender(entry: CorpusEntry, input: LayoutInput, arm: LayoutResult): string {
  const p = entry.capture.proposal!;
  return renderProposalText(rebuildCore(p, input, entry.capture.result, arm), input.room, renderNamesOf(p));
}

export interface ReplayOptions {
  split?: string; out?: string; render?: boolean;
  /** AI-07 E9e: apply the simulated pre-A5 density drop to the candidate arm (`density-sim.ts`). */
  density?: boolean;
  /** AI-07 E10a2: rebuild importance from the brief on a `none` corpus (4.3.2). */
  importance?: boolean;
  /** AI-07 E10a2: remove importance from the candidate input. */
  stripImportance?: boolean;
  /** AI-07 E10a2: canonical comparison with the reversed input (4.3.3). */
  reversedCheck?: boolean;
  /** The frozen brief index manifest (default: the committed `brief-index.manifest.json`). */
  briefManifest?: string;
  /** A ready brief index (tests); replaces the frozen one. */
  briefIndex?: { index: BriefIndex; manifestSha256: string; files: number };
  /** Brief id -> essentials (default: the eval brief files). */
  essentials?: ReadonlyMap<string, readonly string[]>;
  /** AI-07 E10e-a: the simulated capacity guard G1 on the candidate arm (implies `importance` on a corpus without it). */
  capacity?: { arm: CapacityArm; rule?: CapacityRule };
  /** AI-07 E10e-c: `--compact-sim off1,off2:on1,on2` (candidates run ids of the off and on arms); implies `importance`. */
  compactSim?: { off: readonly string[]; on: readonly string[] } | CompactRuns;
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
  if (s.essentialLost?.length) out.push(`${s.essentialLost.length} inputs lose an essential item against the baseline: ${s.essentialLost.join('; ')}`);
  if (s.reversed && s.reversed.identical !== s.reversed.checked) out.push(`${s.reversed.checked - s.reversed.identical} inputs differ on the reversed input`);
  if (s.solver.stale) out.push('scene-engine dist is older than src/layout');
  return out;
}

export function replayRuns(runIds: readonly string[], options: ReplayOptions = {}, env: NodeJS.ProcessEnv = process.env): ReplaySummary {
  if (options.importance && options.stripImportance) throw new Error('layout replay: --importance and --strip-importance exclude each other');
  const corpus = loadCorpus(runIds.map((runId) => ({ runId, dir: runDir(runId, env) })));
  // Spec 4.3.2: a corpus captured with importance already carries the pipeline's own fields; never overwrite them.
  if (options.importance && corpus.manifests.some((m) => m.importance === 'captured')) {
    throw new Error('layout replay: --importance is refused on a corpus captured with importance (use --strip-importance for the E9 arm)');
  }
  // AI-07 E10e-a: the guard simulation rebuilds the plan from the frozen briefs of a pre-E10e corpus; an E10e corpus has the real one.
  if (options.capacity && (options.stripImportance || corpus.manifests.some((m) => m.importance === 'captured'))) {
    throw new Error('layout replay: --capacity simulates the guard on a corpus captured without importance only (not with --strip-importance)');
  }
  if (options.compactSim && (options.stripImportance || corpus.manifests.some((m) => m.importance === 'captured'))) {
    throw new Error('layout replay: --compact-sim runs on a corpus captured without importance only (it fills importance)');
  }
  const fillImportanceToo = !!options.importance || !!options.capacity || !!options.compactSim;
  const compactRuns: CompactRuns | null = !options.compactSim ? null
    : Array.isArray(options.compactSim.off)
      ? { off: loadFootprints(options.compactSim.off as readonly string[], env), on: loadFootprints(options.compactSim.on as readonly string[], env) }
      : options.compactSim as CompactRuns;
  const entries = corpus.entries.filter((e) => !options.split || e.capture.split === options.split);
  const essentials = options.essentials ?? briefEssentials();
  const frozen = options.density || fillImportanceToo ? options.briefIndex ?? frozenBriefIndex(env, options.briefManifest) : null;
  const briefs = options.density ? frozen!.index : null;
  const entryOptions: EntryOptions = {
    ...(fillImportanceToo ? { importance: 'fill' as const } : options.stripImportance ? { importance: 'strip' as const } : {}),
    importanceBriefs: frozen?.index ?? null, reversedCheck: !!options.reversedCheck,
    ...(options.capacity ? { capacity: options.capacity } : {}),
    ...(compactRuns ? { compactSim: compactRuns } : {}),
  };
  const solved = entries.map((entry) => ({ entry, ...replayEntry(entry, essentials.get(entry.capture.briefId) ?? [], briefs, entryOptions) }));
  const mode: ImportanceMode = fillImportanceToo ? 'reconstructed' : options.stripImportance ? 'stripped'
    : corpus.manifests.some((m) => m.importance === 'captured') ? 'captured' : 'none';
  const summary = summarise(corpus, solved.map((s) => s.row), solverBuild(), !!options.density, {
    importance: mode, briefIndex: frozen ? { manifestSha256: frozen.manifestSha256, files: frozen.files } : null, reversedCheck: !!options.reversedCheck,
  });
  if (briefs) {
    summary.density.match = histogram(entries.map((e) => briefs.metaOf(e.capture).match));
    // True by construction (`keep` includes must-have); a check of the simulation, not evidence about the cap.
    summary.density.mustHave = entries.reduce((n, e) => n + (mustHaveDropped.get(e.capture.cellKey) ?? 0), 0);
  }
  // AI-07 E10e-w (code review F2): a legacy-plan brief match is reported, never silent (after every `metaOf` call above).
  if (frozen && summary.briefIndex) summary.briefIndex.legacyMatches = frozen.index.legacyMatches;
  if (options.out) {
    mkdirSync(options.out, { recursive: true });
    writeFileSync(join(options.out, 'report.md'), renderReplayReport(summary, runIds));
    writeFileSync(join(options.out, 'replay.json'), JSON.stringify({ runIds, manifests: corpus.manifests, ...summary }, null, 2));
    if (options.render) writeReplayJudge(join(options.out, 'judge'), solved, runIds.join(','));
  }
  return summary;
}

/**
 * AI-07 J0 (spec 4.7): `--render-arms <run>[+<run>]:<arm>,...` (2-3 arms) renders each run's own captured proposal into one blind
 * inbox under `<out>/judge`, paired by `briefId|templateKey|repeat` (`judge-arms.ts`); no solve. Options:
 * - `--count`: the dry sizing check (spec R9): requests with every arm per split and the left-out list; nothing is rendered.
 * - `--slice <n> --slice-seed <seed> [--slice-split <split>]` (with `--count`): picks the held-out slice over the complete requests
 *   of the split (default `validation`), stratified by brief, and writes it to `<out>/selection.json` when `--out` is given.
 * - `--select <file>`: render only the selected requests of the selection's split (other splits unrestricted); the file must
 *   name its split.
 * - `--out <dir>` must not hold a `judge/` directory yet (never overwritten); the opaque-id seed takes a random nonce kept only in
 *   `key.json`.
 */
export function renderArmsCli(args: readonly string[], env: NodeJS.ProcessEnv = process.env): { text: string; code: number } {
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const specs = parseRenderArms(value('--render-arms') ?? '');
  const out = value('--out');
  const selectFile = value('--select');
  const selection = selectFile ? readSelection(resolve(selectFile)) : undefined;
  const match = matchArms(loadArms(specs, env), selection);
  const lines: string[] = [];
  if (args.includes('--count')) {
    lines.push(renderArmCount(match, selection));
    const n = value('--slice');
    if (n !== undefined) {
      const seed = Number(value('--slice-seed'));
      const split = value('--slice-split') ?? 'validation';
      if (!(Number(n) > 0) || !Number.isInteger(seed)) return { text: 'usage: --slice <n> --slice-seed <integer seed> [--slice-split <split>]\n', code: 1 };
      const keys = pickSlice(match.requests.filter((r) => r.split === split).map((r) => r.key), Number(n), seed);
      const picked: Selection = { split, seed, n: Number(n), keys };
      lines.push(`slice ${split}: ${keys.length} of ${match.requests.filter((r) => r.split === split).length} complete requests (seed ${seed}, ${new Set(keys.map((k) => k.split('|')[0])).size} briefs)`);
      if (out) {
        const file = join(resolve(out), 'selection.json');
        if (existsSync(file)) return { text: `render-arms: ${file} exists; refusing to overwrite a selection\n`, code: 1 };
        mkdirSync(resolve(out), { recursive: true });
        writeFileSync(file, JSON.stringify(picked, null, 2));
        lines.push(`wrote ${join(resolve(out), 'selection.json')}`);
      }
    }
    return { text: `${lines.join('\n')}\n`, code: 0 };
  }
  if (!out) return { text: 'render-arms: --out <dir> is required to render (or use --count)\n', code: 1 };
  const r = writeArmsJudge(join(resolve(out), 'judge'), match, `${value('--render-arms')}${selection ? `:${sha256(JSON.stringify(selection.keys))}` : ''}`, selection);
  lines.push(renderArmCount(match, selection));
  lines.push(`rendered ${r.renders} renders, ${r.files} inbox files, ${r.batches} batches into ${join(resolve(out), 'judge')}`);
  return { text: `${lines.join('\n')}\n`, code: 0 };
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(name);
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (flag('--render-arms')) {
    let r: { text: string; code: number };
    try { r = renderArmsCli(args); } catch (error) { r = { text: `${(error as Error).message}\n`, code: 1 }; }
    (r.code === 0 ? process.stdout : process.stderr).write(r.text);
    process.exit(r.code);
  }
  const valued = new Set(['--split', '--out', '--brief-manifest', '--capacity', '--capacity-a', '--compact-sim']);
  // `--capacity g1 raw|emulated`: the arm is the word after `g1` (not a run id).
  const capacityAt = args.indexOf('--capacity');
  const capacityArm = capacityAt >= 0 ? args[capacityAt + 2] : undefined;
  const runIds = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? '') && !(capacityAt >= 0 && i === capacityAt + 2));
  const out = value('--out');
  const manifest = value('--brief-manifest');
  const a = value('--capacity-a');
  // E10e-a review finding 8: `--capacity-a` without `--capacity` is an error, not silently ignored.
  const capacityBad = capacityAt >= 0 ? value('--capacity') !== 'g1' || (capacityArm !== 'raw' && capacityArm !== 'emulated') : a !== undefined;
  if (runIds.length === 0 || (flag('--render') && !out) || (flag('--importance') && flag('--strip-importance')) || capacityBad
    || (a !== undefined && !(Number(a) > 0))) {
    process.stderr.write('usage: layout-replay <runId> [<runId> ...] [--split <split>] [--out <dir>] [--render] [--density] [--importance | --strip-importance] [--capacity g1 raw|emulated [--capacity-a <m2>]] [--reversed-check] [--brief-manifest <file>] [--gate | --expect-identical]\n');
    process.exit(1);
  }
  const summary = replayRuns(runIds, {
    split: value('--split'), out: out ? resolve(out) : undefined, render: flag('--render'), density: flag('--density'),
    importance: flag('--importance'), stripImportance: flag('--strip-importance'), reversedCheck: flag('--reversed-check'),
    ...(manifest ? { briefManifest: resolve(manifest) } : {}),
    ...(value('--compact-sim') ? { compactSim: { off: value('--compact-sim')!.split(':')[0]!.split(','), on: (value('--compact-sim')!.split(':')[1] ?? '').split(',') } } : {}),
    ...(capacityAt >= 0 ? { capacity: { arm: capacityArm as CapacityArm, ...(a !== undefined ? { rule: { kind: 'perItem' as const, a: Number(a) } } : {}) } } : {}),
  });
  process.stdout.write(renderReplayReport(summary, runIds));
  if (flag('--gate') || flag('--expect-identical')) {
    const failures = gateFailures(summary, { identical: flag('--expect-identical') });
    if (failures.length) { process.stderr.write(`layout replay gate FAILED: ${failures.join('; ')}\n`); process.exit(2); }
  }
}
