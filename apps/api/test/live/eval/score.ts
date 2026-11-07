import type { Layer } from '../../../src/ai/propose/vocabulary';
import type { PlanSlot, SlotPlan } from '../../../src/ai/propose/slots';
import type { ProposalCore } from '../../../src/ai/propose/propose.types';
import { aiCostMicroUsd } from '../../../src/ai/ai-pricing';
import type { AiOperationUsage } from '../../../src/ai/ai.types';
import type { EvalBrief } from './briefs';
import { categoryKey } from './catalogue';
import type { CellRelations, CellResult } from './cell-types';
import type { RelationStatsView } from './recorder';

export const LAYERS: readonly Layer[] = ['FLOOR', 'WALL', 'CEILING', 'DOOR', 'WINDOW', 'LIGHTING', 'APPLIANCE', 'TEXTILE', 'FURNITURE'];
const FINISH_LAYERS = new Set<Layer>(['FLOOR', 'WALL', 'CEILING', 'DOOR', 'WINDOW']);
export const STOPPED = 'STOPPED_AT_SELECTION';
export const OK = 'OK';

/** One requested slot, normalised for both modes (a placed instance in propose mode, an available one in candidates mode). */
export interface SlotRow {
  slotId: string;
  category: string;
  layer: Layer;
  kind: 'OBJECT' | 'SURFACE';
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  /** Finish slot: a surface or a door/window slot (1 or 0), not a counted object slot. */
  finish: boolean;
  /** Requested instances (1 for a finish slot and for a slot the plan dropped). */
  count: number;
  placed: number;
}

const isFinishLayer = (layer: Layer): boolean => FINISH_LAYERS.has(layer);
const keyOfRow = (r: Pick<SlotRow, 'category' | 'kind' | 'surfaceTarget'>): string => categoryKey(r.category, r.kind, r.surfaceTarget);

/** Rows of a finished proposal: placed instances are the slot's `itemIds`, a finish counts 1. Dropped plan slots count 1 requested, 0 placed. */
export function rowsFromCore(plan: SlotPlan, core: ProposalCore | null): SlotRow[] {
  const bySlot = new Map((core?.slots ?? []).map((s) => [s.slotId, s]));
  const rows: SlotRow[] = plan.slots.map((s) => {
    const finish = s.kind === 'SURFACE' || s.openingId !== undefined;
    const got = bySlot.get(s.slotId);
    const count = finish ? 1 : s.count;
    const placed = finish ? (got?.status === 'FINISH' ? 1 : 0) : Math.min(got?.itemIds.length ?? 0, count);
    return { slotId: s.slotId, category: s.category, layer: s.layer, kind: s.kind, ...(s.surfaceTarget ? { surfaceTarget: s.surfaceTarget } : {}), finish, count, placed };
  });
  for (const d of plan.dropped) rows.push(droppedRow(d));
  return rows;
}

/** Rows before selection: a slot with at least one candidate is "available" (all its instances), a finish counts 1. */
export function rowsFromCandidates(plan: SlotPlan, eligible: ReadonlySet<string>): SlotRow[] {
  const rows: SlotRow[] = plan.slots.map((s) => {
    const finish = s.kind === 'SURFACE' || s.openingId !== undefined;
    const count = finish ? 1 : s.count;
    return {
      slotId: s.slotId, category: s.category, layer: s.layer, kind: s.kind, ...(s.surfaceTarget ? { surfaceTarget: s.surfaceTarget } : {}),
      finish, count, placed: eligible.has(s.slotId) ? count : 0,
    };
  });
  for (const d of plan.dropped) rows.push(droppedRow(d));
  return rows;
}

function droppedRow(d: SlotPlan['dropped'][number]): SlotRow {
  const finish = isFinishLayer(d.layer);
  const surface = d.layer === 'FLOOR' || d.layer === 'WALL' || d.layer === 'CEILING';
  return {
    slotId: d.slotId, category: d.category, layer: d.layer, kind: surface ? 'SURFACE' : 'OBJECT', ...(surface ? { surfaceTarget: d.layer as 'FLOOR' | 'WALL' | 'CEILING' } : {}),
    finish, count: 1, placed: 0,
  };
}

export interface Coverage {
  essentialCoverage: number;
  essentialCoverageAdj: number;
  slotCoverage: number;
  slotCoverageAdj: number;
  layerCoverage: number;
  requestedInstances: number;
  layers: Record<string, { placed: number; requested: number }>;
}

const ratio = (num: number, den: number): number => (den <= 0 ? 1 : num / den);

/**
 * Instance-level coverage. `slotCoverage` = Σ min(placed, count) / Σ count over object slots plus 1/0 for finish slots (placing
 * 1 of 4 chairs earns 1/4). `essentialCoverage` is independent of what the model planned: the brief's frozen essential
 * categories with at least one placed instance. The `Adj` variants drop whatever has no eligible product in the fixture at all
 * (`CATEGORY_EMPTY_STATIC`, no room type): those are catalogue gaps, not pipeline defects.
 */
export function coverageOf(rows: readonly SlotRow[], essentials: readonly string[], emptyStatic: ReadonlySet<string>): Coverage {
  const placedByCategory = new Map<string, number>();
  for (const r of rows) if (!r.finish) placedByCategory.set(r.category, (placedByCategory.get(r.category) ?? 0) + r.placed);
  const essentialHit = (e: string) => (placedByCategory.get(e) ?? 0) >= 1;
  const essentialsAdj = essentials.filter((e) => !emptyStatic.has(categoryKey(e, 'OBJECT')));
  const sum = (list: readonly SlotRow[], pick: (r: SlotRow) => number) => list.reduce((n, r) => n + pick(r), 0);
  const adjRows = rows.filter((r) => !emptyStatic.has(keyOfRow(r)));
  const layers: Coverage['layers'] = {};
  for (const layer of LAYERS) {
    const inLayer = rows.filter((r) => r.layer === layer);
    layers[layer] = { placed: sum(inLayer, (r) => Math.min(r.placed, r.count)), requested: sum(inLayer, (r) => r.count) };
  }
  const requestedLayers = LAYERS.filter((l) => layers[l]!.requested > 0);
  return {
    essentialCoverage: ratio(essentials.filter(essentialHit).length, essentials.length),
    essentialCoverageAdj: ratio(essentialsAdj.filter(essentialHit).length, essentialsAdj.length),
    slotCoverage: ratio(sum(rows, (r) => Math.min(r.placed, r.count)), sum(rows, (r) => r.count)),
    slotCoverageAdj: ratio(sum(adjRows, (r) => Math.min(r.placed, r.count)), sum(adjRows, (r) => r.count)),
    layerCoverage: ratio(requestedLayers.filter((l) => layers[l]!.placed > 0).length, requestedLayers.length),
    requestedInstances: sum(rows.filter((r) => !r.finish), (r) => r.count),
    layers,
  };
}

/** Weights of the composite code score (AI-07 "Code scoring"). Cost and latency are constraints, never part of it. */
export const WEIGHTS = { essential: 0.4, slot: 0.3, layer: 0.15, budget: 0.15 } as const;

export function composite(c: { essential: number; slot: number; layer: number; budgetFit: number }, gate: boolean): number {
  if (!gate) return 0;
  return WEIGHTS.essential * c.essential + WEIGHTS.slot * c.slot + WEIGHTS.layer * c.layer + WEIGHTS.budget * c.budgetFit;
}

/** Candidates mode has no scene and no total: the same weights renormalised without the budget term. */
export function compositeCandidates(c: { essential: number; slot: number; layer: number }, gate: boolean): number {
  if (!gate) return 0;
  const w = WEIGHTS.essential + WEIGHTS.slot + WEIGHTS.layer;
  return (WEIGHTS.essential * c.essential + WEIGHTS.slot * c.slot + WEIGHTS.layer * c.layer) / w;
}

/** The harness's own re-evaluation of a scene (`designs.evaluate` + `layoutUnreachableOpenings`); it trusts nothing the pipeline asserts. */
export interface ReEval {
  blockIssues: number;
  warnCodes: string[];
  unreachable: number;
  total: number;
  unpriced: string[];
}

export interface Gates {
  outcomeOk: boolean;
  noBlockIssues: boolean;
  walkwayOk: boolean;
  withinMax: boolean;
  allPriced: boolean;
  totalsMatch: boolean;
  all: boolean;
}

export function hardGates(outcome: string, core: ProposalCore | null, reEval: ReEval | null, band: { max: number }): Gates {
  const outcomeOk = outcome === OK && core !== null;
  const noBlockIssues = !!reEval && reEval.blockIssues === 0;
  const walkwayOk = !!reEval && reEval.unreachable === 0;
  const withinMax = !!reEval && reEval.total <= band.max + 1e-6;
  const allPriced = !!reEval && reEval.unpriced.length === 0;
  const totalsMatch = !!reEval && !!core && Math.abs(core.band!.proposalTotal - reEval.total) <= 0.01;
  return { outcomeOk, noBlockIssues, walkwayOk, withinMax, allPriced, totalsMatch, all: outcomeOk && noBlockIssues && walkwayOk && withinMax && allPriced && totalsMatch };
}

/** 1 inside the band, `total/min` below it, 0 for a failed cell. */
export function budgetFit(total: number | null, band: { min: number; max: number }, ok: boolean): { budgetFit: number; utilisation: number | null } {
  if (!ok || total === null) return { budgetFit: 0, utilisation: null };
  const fit = total >= band.min - 1e-9 && total <= band.max + 1e-6 ? 1 : total < band.min ? total / band.min : 0;
  return { budgetFit: fit, utilisation: total / band.max };
}

export function histogram(values: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

export interface UnplacedStats {
  unplacedHistogram: Record<string, number>;
  unplacedByCategory: Record<string, Record<string, number>>;
  noMatchSlots: number;
  noMatchByCategory: Record<string, number>;
}

export function unplacedStats(unplaced: readonly { category: string; reason: string }[]): UnplacedStats {
  const unplacedByCategory: Record<string, Record<string, number>> = {};
  const noMatchByCategory: Record<string, number> = {};
  for (const u of unplaced) {
    (unplacedByCategory[u.category] ??= {})[u.reason] = (unplacedByCategory[u.category]![u.reason] ?? 0) + 1;
    if (u.reason === 'NO_MATCH') noMatchByCategory[u.category] = (noMatchByCategory[u.category] ?? 0) + 1;
  }
  return {
    unplacedHistogram: histogram(unplaced.map((u) => u.reason)), unplacedByCategory,
    noMatchSlots: unplaced.filter((u) => u.reason === 'NO_MATCH').length, noMatchByCategory,
  };
}

/** Picks whose unit price is below a quarter of the slot's unit budget: "coverage by junk" from the relaxed query. */
export function cheapPicks(
  core: ProposalCore, plan: SlotPlan, budgets: ReadonlyMap<string, { unitBudget: number }>,
): { picks: number; cheap: number } {
  const objectSlots = new Map(plan.slots.filter((s): s is PlanSlot => s.kind === 'OBJECT').map((s) => [s.slotId, s]));
  let picks = 0;
  let cheap = 0;
  for (const s of core.slots) {
    if (!objectSlots.has(s.slotId) || s.productId === null || s.unitPrice === null || s.status === 'UNPLACED') continue;
    picks++;
    const unit = budgets.get(s.slotId)?.unitBudget ?? 0;
    if (unit > 0 && s.unitPrice < 0.25 * unit) cheap++;
  }
  return { picks, cheap };
}

export interface LedgerStats {
  costUsd: number;
  tokenCostUsd: number;
  calls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** `issues`: the value-free parse diagnostics of an `invalid_output` call (AI-07 E10c), absent otherwise. */
  /** AI-17b: `inputTokens`/`outputTokens` of the row (absent when the ledger has none), e.g. per relations chunk. */
  stageCosts: { feature: string; outcome: string; costUsd: number; durationMs: number; inputTokens?: number; outputTokens?: number; issues?: readonly string[] }[];
}

/** `tokenCostUsd` = (input + cacheRead + cacheWrite) x input rate + output x output rate: cache-neutral, used by the cost rule. */
export function ledgerStats(ledger: AiOperationUsage, model: string): LedgerStats {
  const tokenMicro = (() => {
    try {
      return aiCostMicroUsd(model, {
        inputTokens: ledger.inputTokens + ledger.cacheReadTokens + ledger.cacheWriteTokens, outputTokens: ledger.outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0,
      });
    } catch { return 0n; }
  })();
  return {
    costUsd: Number(ledger.costMicroUsd) / 1_000_000,
    tokenCostUsd: Number(tokenMicro) / 1_000_000,
    calls: ledger.calls,
    tokens: { input: ledger.inputTokens, output: ledger.outputTokens, cacheRead: ledger.cacheReadTokens, cacheWrite: ledger.cacheWriteTokens },
    stageCosts: ledger.rows.map((r) => ({
      feature: r.feature, outcome: r.outcome, costUsd: Number(r.costMicroUsd ?? 0n) / 1_000_000, durationMs: r.durationMs,
      ...(r.inputTokens !== null && r.inputTokens !== undefined ? { inputTokens: r.inputTokens } : {}),
      ...(r.outputTokens !== null && r.outputTokens !== undefined ? { outputTokens: r.outputTokens } : {}),
      ...(r.issues && r.issues.length > 0 ? { issues: [...r.issues] } : {}),
    })),
  };
}

/** A cell is a failure when it is neither OK, nor a candidates-mode stop, nor the failure its brief expects. */
export function isFailure(outcome: string, expect: EvalBrief['expect']): boolean {
  if (outcome === OK || outcome === STOPPED) return false;
  return !(expect === 'BUDGET_TOO_LOW' && outcome === 'BUDGET_TOO_LOW');
}

/** `BUDGET_TOO_LOW` briefs must end in that failure code; everything else has no expectation to meet (null). */
export function expectMet(outcome: string, expect: EvalBrief['expect']): boolean | null {
  return expect === 'BUDGET_TOO_LOW' ? outcome === 'BUDGET_TOO_LOW' : null;
}

/** Cells with `expect != PLACED`-style constants never enter the score: a constant-1 cell would only dilute a difference. */
export const entersScore = (expect: EvalBrief['expect']): boolean => expect !== 'BUDGET_TOO_LOW';

/**
 * AI-07 E6a `relations`: the pipeline's `relationStats` (zeros when A5 did not run or the cell failed before it) plus two flags from
 * the ledger: a relations row that ended `truncated`, and a feature with two rows (the proposal's one retry was used).
 */
export function cellRelations(stats: RelationStatsView | null, stageCosts: LedgerStats['stageCosts']): CellRelations {
  const rowsPerFeature = histogram(stageCosts.map((r) => r.feature));
  const chunks = stats?.chunks;
  // AI-17b: a chunked A5 writes one relations row per chunk plus one per chunk retry; only rows beyond those are the proposal retry.
  const chunkRetries = chunks?.filter((c) => c.retryReason !== undefined).length ?? 0;
  // Chunked: the relations stage never uses the proposal's single retry (each chunk has its own), so `retried` can only come from
  // another feature or from rows beyond the chunks and their retries.
  const retried = Object.entries(rowsPerFeature).some(([feature, n]) => (feature === 'relations' && chunks ? n > chunks.length + chunkRetries : n >= 2));
  return {
    a5Items: stats?.a5Items ?? 0, dropped: stats?.dropped ?? 0, trimmed: stats?.trimmed ?? 0, forgotten: stats?.forgotten ?? 0, nullItemDrops: stats?.nullItemDrops ?? 0,
    bare: stats?.bare ?? 0, belowFloor: stats?.belowFloor ?? 0,
    truncated: stageCosts.some((r) => r.feature === 'relations' && r.outcome === 'truncated'),
    retried,
    ...(chunks ? {
      chunks: chunks.map((c) => ({ ...c })), failedChunks: chunks.filter((c) => c.outcome === 'failed').length, retriedChunks: chunkRetries,
      maxChunkMs: Math.max(0, ...chunks.map((c) => c.ms)), foreign: stats?.foreign ?? 0, splitClosures: stats?.splitClosures ?? 0, cycleBreaks: stats?.cycleBreaks ?? 0,
    } : {}),
  };
}

/** Response fields that later E6 parts add (`unmet`, `slots[].wish`, `openingResizes`); read loosely so a core without them gives zeros. */
type LooseCore = ProposalCore & { unmet?: readonly unknown[]; openingResizes?: readonly unknown[] };
type LooseWish = { colours?: readonly string[]; matched?: boolean };

export function e6Metrics(core: ProposalCore | null): Required<Pick<CellResult, 'unmetCount' | 'surfaceWish' | 'resizeSuggestions' | 'unplacedCauseHistogram'>> {
  const loose = core as LooseCore | null;
  const wishes = (core?.slots ?? []).map((s) => (s as { wish?: LooseWish }).wish).filter((w): w is LooseWish => !!w);
  return {
    unmetCount: loose?.unmet?.length ?? 0,
    surfaceWish: { wished: wishes.length, matched: wishes.filter((w) => w.matched === true).length },
    resizeSuggestions: loose?.openingResizes?.length ?? 0,
    unplacedCauseHistogram: histogram((core?.unplaced ?? []).flatMap((u) => (u.cause ? [u.cause] : []))),
  };
}
