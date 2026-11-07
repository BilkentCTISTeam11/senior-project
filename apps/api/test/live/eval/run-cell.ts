import { layoutQuality, layoutUnreachableOpenings } from '@keyif/scene-engine';
import { emptyScene, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { AiLease } from '../../../src/ai/ai-lease.service';
import { AiError } from '../../../src/ai/ai.errors';
import type { AiOperationUsage } from '../../../src/ai/ai.types';
import { unitBudgets } from '../../../src/ai/propose/budget';
import { inlineLayoutRunner, ProposalPipeline, type CompactStats, type DensityStats, type LayoutCapture, type PipelinePorts } from '../../../src/ai/propose/pipeline';
import { AiProposalFailedException } from '../../../src/ai/propose/propose.errors';
import type { ProposalCore } from '../../../src/ai/propose/propose.types';
import { AI_MAX_NEW_ITEMS, planSlots, type SlotPlan } from '../../../src/ai/propose/slots';
import { newOperationId, type PipelineOptions } from '../../../src/ai/propose/stage-runner';
import { DEFAULT_BUDGET_SHARE, DEFAULT_STYLE_VOCABULARY } from '../../../src/ai/propose/vocabulary';
import type { CellSpec, RoomKey } from './briefs';
import { type CellLayout, type CellResult, type EvalMode } from './cell-types';
import { cellKeyOf } from './config-hash';
import { classifyNoMatch, type NoMatchCause } from './classify';
import { CandidateRecorder, cellCandidatePhase, RelationsRecorder, type BriefTrimView, type CandidatePhaseView, type CandidatesPort, type RelationStatsView } from './recorder';
import { trimBrief } from '../../../src/ai/propose/stages/brief';
import { EvalStop, ReplayAi, type AiPort, type BriefCache } from './replay-ai';
import { capturedProposal, LAYOUT_CAPTURE_VERSION, serialiseLayoutInput, type LayoutCaptureFile } from './layout-capture';
import { renderProposalText, type RenderNames, type RenderProduct } from './render-proposal';
import {
  OK, STOPPED, budgetFit, cellRelations, cheapPicks, compositeCandidates, composite, coverageOf, e6Metrics, entersScore, expectMet, hardGates, histogram, isFailure,
  ledgerStats, rowsFromCandidates, rowsFromCore, unplacedStats, type ReEval,
} from './score';
import { isSpendStop } from './spend';

/**
 * The fixed inputs of the harness that every cell of a run shares. AI-17: the new-item ceiling defaults to the production one
 * (`AI_MAX_NEW_ITEMS`, 50); `AI_EVAL_MAX_NEW_ITEMS=15` reproduces and replays the pre-AI-17 captures (their `keyParts.maxNewItems` is 15).
 */
export const MAX_NEW_ITEMS = evalMaxNewItems(process.env.AI_EVAL_MAX_NEW_ITEMS);

/** `AI_EVAL_MAX_NEW_ITEMS` as a whole number from 1 to `AI_MAX_NEW_ITEMS`; unset or empty means the production ceiling. */
export function evalMaxNewItems(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return AI_MAX_NEW_ITEMS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > AI_MAX_NEW_ITEMS) throw new Error(`AI_EVAL_MAX_NEW_ITEMS must be a whole number from 1 to ${AI_MAX_NEW_ITEMS}`);
  return n;
}

/** AI-17b: `AI_EVAL_CHUNK_MAX_ITEMS` as a whole number from 1 to 64 (the relations chunk threshold); unset or empty: production. */
export function evalChunkMaxItems(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('AI_EVAL_CHUNK_MAX_ITEMS must be a whole number from 1 to 64');
  return n;
}

export interface Rig {
  usage: { operationUsage(operationId: string): Promise<AiOperationUsage> };
  /** The live client over this cell's own ledger; null where no provider may be reached. */
  ai: AiPort | null;
  acquire(subject: string): Promise<AiLease>;
}

export interface CellContext {
  mode: EvalMode;
  reuseBrief: boolean;
  model: string;
  configHash: string;
  catalogueHash: string;
  emptyStatic: ReadonlySet<string>;
  rooms: ReadonlyMap<RoomKey, { roomId: string; room: RoomDocument; name: string }>;
  candidates: CandidatesPort;
  products: PipelinePorts['products'];
  catalog: PipelinePorts['catalog'];
  cache: BriefCache;
  /** One recording ledger, one client and one lease source per cell. */
  newRig(): Promise<Rig>;
  /** Render this cell's proposal for the judge (only worth doing for OK validation cells). */
  wantRender?: (spec: CellSpec) => boolean;
  now?: () => number;
  /** Pipeline options (tests shorten the candidate phase); the harness itself always uses the production defaults. */
  options?: PipelineOptions;
  /** AI-15: catalogue categories with a live product, passed to the pipeline like the production service does (absent: none). */
  catalogueCategories?: readonly string[];
  /**
   * AI-20c (`AI_EVAL_FURNISH_FROM=<runId>`): the furnished room a cell starts from (an earlier run's applied proposal of the same
   * brief and room), so the existing-item suggestions stage has something to suggest about; null/absent = the empty room.
   */
  working?: (spec: CellSpec, roomId: string) => SceneDocument | null;
  /** AI-20c (`AI_EVAL_BRIEF_TEXT`): replaces every cell's brief text (a follow-up request on a furnished room). */
  briefText?: string;
  /** AI-07 E9a (`AI_EVAL_CAPTURE_LAYOUT=1`): also return the cell's layout capture for `layout-replay.ts`; never changes the cell. */
  captureLayout?: boolean;
  /**
   * AI-07 E10e-c (`AI_EVAL_CACHE_ONLY=1`): no live client at all. A brief-cache miss (or any call other than a cached brief and
   * the candidates-mode selection stop) throws instead of reaching the provider, so a `$0` run can never spend.
   */
  cacheOnly?: boolean;
}

export interface CellOutput {
  cell: CellResult; render?: string; seen: Record<string, { effort: string; maxTokens: number }>;
  /** AI-07 E8 (review R1): the rebuilt slot plan and the pipeline's core, so a spec can check they agree. Never written to results. */
  plan: SlotPlan; core: ProposalCore | null;
  /** AI-07 E9a: the layout capture when `ctx.captureLayout` is set and the pipeline solved; the harness writes it, never this function. */
  layoutCapture?: LayoutCaptureFile;
}

const EMPTY_PLAN: SlotPlan = { slots: [], dropped: [], share: { ...DEFAULT_BUDGET_SHARE }, omittedOpenings: 0 };

interface Failure { outcome: string; invalid?: string }

/** Maps a thrown error to the cell outcome. Spend stops, `AI_BUDGET_EXCEEDED` (both `isSpendStop`) and the cost cap make the cell invalid, never a failure. */
export function describeError(error: unknown): Failure {
  if (error instanceof EvalStop) return { outcome: STOPPED };
  if (isSpendStop(error)) return { outcome: 'ABORTED', invalid: 'SPEND_CAP' };
  if (error instanceof AiProposalFailedException) {
    const stage = (error.details as { stage?: unknown } | undefined)?.stage;
    if (error.reason === 'COST_CAP') return { outcome: 'COST_CAP', invalid: 'COST_CAP' };
    return { outcome: error.reason === 'SAVE_RULES' && typeof stage === 'string' ? `SAVE_RULES:${stage}` : error.reason };
  }
  if (error instanceof AiError) return { outcome: error.code };
  return { outcome: 'ERROR' };
}

/**
 * Runs ONE cell: the real `ProposalPipeline.run` over the eval database with this cell's own ledger and client, then scores it
 * entirely by code. In candidates mode the replay AI port answers the brief from the cache and stops at selection. Nothing here
 * prints or stores prompt, brief or model text; the only text that leaves is the optional judge rendering.
 */
export async function runCell(ctx: CellContext, spec: CellSpec): Promise<CellOutput> {
  const now = ctx.now ?? (() => Date.now());
  const { brief, templateKey, repeat } = spec;
  const home = ctx.rooms.get(templateKey);
  if (!home) throw new Error(`no room for template ${templateKey}`);
  const { room, roomId } = home;
  const cellKey = cellKeyOf({ briefId: brief.id, templateKey, configHash: ctx.configHash, catalogueHash: ctx.catalogueHash, repeat });
  const userId = `eval-${cellKey.slice(0, 24)}`;
  const rig = await ctx.newRig();
  const styles = [...DEFAULT_STYLE_VOCABULARY];
  const replay = new ReplayAi({
    real: ctx.cacheOnly ? null : rig.ai, cache: ctx.cache, replayBrief: ctx.mode === 'candidates' || ctx.reuseBrief, stopAtSelection: ctx.mode === 'candidates',
    keyParts: { briefId: brief.id, templateKey, repeat, styles, model: ctx.model, priceBand: brief.band, maxNewItems: MAX_NEW_ITEMS },
  });
  const recorder = new CandidateRecorder(ctx.candidates);
  const relationsRecorder = new RelationsRecorder();
  // AI-07 E9a: a detached copy of the chosen solve (review L2: a later in-place change of the pipeline's objects cannot reach the
  // corpus); measured and serialised only after the cell's latency is taken.
  let layoutSeen: LayoutCapture | null = null;
  let densitySeen: DensityStats | null = null;
  let compactSeen: CompactStats | null = null;
  // The observer is the pipeline's optional `observe` port (AI-07 E6b); typed here so the harness does not depend on its declaration.
  const ports: PipelinePorts & { observe?: { relations(stats: RelationStatsView): void; candidates(stats: CandidatePhaseView): void; brief(stats: BriefTrimView): void } } = {
    ai: replay, usage: rig.usage, candidates: recorder, products: ctx.products, layout: inlineLayoutRunner, model: ctx.model, catalog: ctx.catalog,
    observe: {
      relations: relationsRecorder.relations, candidates: relationsRecorder.candidates, brief: relationsRecorder.brief,
      density: (stats: DensityStats) => { densitySeen = { ...stats }; },
      compact: (stats: CompactStats) => { compactSeen = structuredClone(stats); },
      layout: (capture: LayoutCapture) => { layoutSeen = { input: structuredClone(capture.input), result: structuredClone(capture.result), solveMs: capture.solveMs }; },
    },
  };
  const pipeline = new ProposalPipeline(ports, ctx.options);

  const operationId = newOperationId();
  const lease = await rig.acquire(`user:${userId}`);
  const scene = ctx.working?.(spec, roomId) ?? emptyScene(roomId);
  const briefText = ctx.briefText ?? brief.text;
  const started = now();
  let core: ProposalCore | null = null;
  let failure: Failure = { outcome: OK };
  try {
    core = await pipeline.run({
      roomId, userId, designId: `eval-${cellKey.slice(0, 12)}`, baseVersion: 1, operationId, lease, startedAt: started, mode: 'FULL_ROOM',
      brief: briefText, priceBand: brief.band, allowMoveManual: false, pinned: [], room, working: scene, stored: scene, maxNewItems: MAX_NEW_ITEMS, styles: DEFAULT_STYLE_VOCABULARY,
      ...(ctx.catalogueCategories ? { catalogueCategories: ctx.catalogueCategories } : {}),
    });
  } catch (error) {
    failure = describeError(error);
  } finally {
    await lease.release();
  }
  const latencyMs = now() - started;
  const ledger = await rig.usage.operationUsage(operationId);
  const stats = ledgerStats(ledger, ctx.model);

  // The plan is deterministic from the brief the pipeline used, so it is rebuilt here rather than taken on trust. `replay.brief` is
  // the parsed (untrimmed) brief: it goes through the pipeline's own `trimBrief` and `planSlots` (slot cap, AI-07 E8 review R1).
  const plan: SlotPlan = replay.brief
    // AI-14 follow-up 2: the same brief text the pipeline got, so named curtains are planned the same way.
    ? planSlots({ brief: trimBrief(replay.brief).brief, room, pinnedCategories: new Set(), maxNewItems: MAX_NEW_ITEMS, briefText })
    : EMPTY_PLAN;
  const eligible = new Set(plan.slots.filter((s) => (recorder.forSlot(s.slotId).at(-1)?.result.candidates.length ?? 0) > 0).map((s) => s.slotId));
  const rows = ctx.mode === 'candidates' ? rowsFromCandidates(plan, eligible) : rowsFromCore(plan, core);
  const coverage = coverageOf(rows, brief.essentials, ctx.emptyStatic);

  // What did not get a product, and why (core's own list when there is one; otherwise rebuilt from the recording).
  const unplacedView: { slotId: string; category: string; reason: string }[] = core
    ? core.unplaced.map((u) => ({ slotId: u.slotId, category: u.category, reason: u.reason }))
    : [
      ...plan.slots.filter((s) => !eligible.has(s.slotId)).map((s) => ({ slotId: s.slotId, category: s.category, reason: recorder.forSlot(s.slotId).at(-1)?.result.emptyReason ?? 'NO_MATCH' })),
      ...plan.dropped.map((d) => ({ slotId: d.slotId, category: d.category, reason: d.reason })),
    ];
  const causes: { category: string; cause: NoMatchCause }[] = [];
  for (const u of unplacedView.filter((x) => x.reason === 'NO_MATCH')) {
    const slot = plan.slots.find((s) => s.slotId === u.slotId);
    if (!slot) { causes.push({ category: u.category, cause: 'NO_OPENING' }); continue; }
    causes.push({
      category: u.category,
      cause: await classifyNoMatch({ slot, calls: recorder.forSlot(slot.slotId), port: ctx.candidates, room, bandMax: brief.band.max, emptyStatic: ctx.emptyStatic }),
    });
  }
  const stat = unplacedStats(unplacedView);

  let reEval: ReEval | null = null;
  if (core) {
    const evaluated = await ctx.catalog.evaluate(roomId, core.scene, scene);
    reEval = {
      blockIssues: evaluated.validation.issues.filter((i) => i.severity === 'BLOCK').length,
      warnCodes: evaluated.validation.issues.filter((i) => i.severity === 'WARNING').map((i) => i.code),
      unreachable: layoutUnreachableOpenings({ room, products: evaluated.dims }, core.scene).length,
      total: evaluated.cost.total,
      unpriced: [...evaluated.cost.unpriced],
    };
  }

  const propose = ctx.mode === 'propose';
  const gates = propose ? hardGates(failure.outcome, core, reEval, brief.band) : null;
  const fit = propose ? budgetFit(reEval?.total ?? null, brief.band, !!gates?.outcomeOk) : { budgetFit: 0, utilisation: null };
  const timedOut = causes.some((c) => c.cause === 'PHASE_TIMEOUT');
  const invalid = failure.invalid ?? (timedOut ? 'PHASE_TIMEOUT' : undefined);
  const okGate = propose ? !!gates?.all : failure.outcome === STOPPED;
  const score = propose
    ? composite({ essential: coverage.essentialCoverage, slot: coverage.slotCoverage, layer: coverage.layerCoverage, budgetFit: fit.budgetFit }, okGate)
    : compositeCandidates({ essential: coverage.essentialCoverage, slot: coverage.slotCoverage, layer: coverage.layerCoverage }, okGate);
  const scoreAdj = propose
    ? composite({ essential: coverage.essentialCoverageAdj, slot: coverage.slotCoverageAdj, layer: coverage.layerCoverage, budgetFit: fit.budgetFit }, okGate)
    : compositeCandidates({ essential: coverage.essentialCoverageAdj, slot: coverage.slotCoverageAdj, layer: coverage.layerCoverage }, okGate);
  // Hard probes are smoke checks: never scored, so they can never enter the acceptance math.
  const scored = !invalid && entersScore(brief.expect) && brief.split !== 'hard';
  const placedObjects = core?.aiItemIds.length ?? 0;
  const budgets = unitBudgets(plan.slots, plan.share, brief.band.max);

  const warn = [...(reEval?.warnCodes ?? []), ...(core?.warnings.map((w) => w.code) ?? [])];
  const seen = layoutSeen as LayoutCapture | null;
  const layout: CellLayout | undefined = seen ? cellLayout(seen) : undefined;
  const cell: CellResult = {
    cellKey, briefId: brief.id, templateKey, repeat, split: brief.split, tier: brief.bandTier, roomHint: brief.roomHint, expect: brief.expect, mode: ctx.mode,
    outcome: failure.outcome, excluded: !!invalid, ...(invalid ? { excludedReason: invalid } : {}), scored,
    expectMet: expectMet(failure.outcome, brief.expect), failure: !invalid && isFailure(failure.outcome, brief.expect),
    score: scored ? score : null, scoreAdj: scored ? scoreAdj : null, gates, hardGateViolation: propose && failure.outcome === OK && !!gates && !gates.all,
    coverage, budgetFit: fit.budgetFit, utilisation: fit.utilisation, proposalTotal: reEval?.total ?? null,
    unplacedHistogram: stat.unplacedHistogram, unplacedByCategory: stat.unplacedByCategory,
    noMatch: { slots: stat.noMatchSlots, byCategory: stat.noMatchByCategory, causes, causeHistogram: histogram(causes.map((c) => c.cause)) },
    cheap: core ? cheapPicks(core, plan, budgets) : { picks: 0, cheap: 0 },
    finishesOnly: failure.outcome === OK && !!core && placedObjects === 0 && core.slots.some((s) => s.status === 'FINISH'),
    costUsd: stats.costUsd, tokenCostUsd: stats.tokenCostUsd, calls: stats.calls, tokens: stats.tokens, stageCosts: stats.stageCosts, latencyMs,
    downgrades: core?.band?.downgrades.length ?? 0, repairUsed: ledger.rows.some((r) => r.feature === 'layout-repair'), warnCodes: histogram(warn),
    briefSource: replay.briefSource, relations: cellRelations(relationsRecorder.last, stats.stageCosts), ...e6Metrics(core),
    ...(relationsRecorder.candidatePhase ? { candidatePhase: cellCandidatePhase(relationsRecorder.candidatePhase) } : {}),
    ...(relationsRecorder.briefTrim ? { briefTrim: { ...relationsRecorder.briefTrim } } : {}), ...(layout ? { layout } : {}),
    ...(densitySeen ? { density: densitySeen as DensityStats } : {}),
    ...(compactSeen ? { candidateFootprints: candidateFootprints(compactSeen) } : {}),
    ...(core ? { notes: { count: core.notes?.length ?? 0, kinds: histogram((core.notes ?? []).map((n) => n.kind)) } } : {}),
    finishedAt: new Date().toISOString(),
  };

  /** Names of the products a render can show; the capture adds every requested product so a replay arm can be rendered too. */
  const renderNames = async (extra: readonly string[]): Promise<RenderNames> => {
    const scene = core!.scene;
    const ids = [...new Set([
      ...scene.items.map((i) => i.productId), scene.floor.productId, scene.defaultWall.productId, scene.ceiling?.productId,
      ...scene.walls.map((w) => w.material.productId), ...scene.openings.map((o) => o.productId), ...extra,
    ].filter((id): id is string => !!id))];
    const [snapshot, rowsByName] = await Promise.all([ctx.catalog.catalogForProductIds(ids), ctx.products.editorBatch(ids)]);
    const names = new Map(rowsByName.map((r) => [r.id, r.name]));
    const info = new Map<string, RenderProduct>();
    for (const id of ids) {
      const d = snapshot.dims.get(id);
      info.set(id, { name: names.get(id) ?? 'urun', category: d?.categorySlug ?? 'urun', dims: [d?.width ?? 0.5, d?.depth ?? 0.5, d?.height ?? 0.5] });
    }
    return { brief: brief.text, roomName: home.name, products: info };
  };

  let render: string | undefined;
  if (core && failure.outcome === OK && ctx.wantRender?.(spec)) render = renderProposalText(core, room, await renderNames([]));
  let layoutCapture: LayoutCaptureFile | undefined;
  if (ctx.captureLayout && seen) {
    const proposal = core ? capturedProposal(core, await renderNames(seen.input.requests.map((r) => r.productId))) : null;
    layoutCapture = {
      version: LAYOUT_CAPTURE_VERSION, cellKey, configHash: ctx.configHash, briefId: brief.id, templateKey, repeat, split: brief.split,
      solveMs: seen.solveMs, input: serialiseLayoutInput(seen.input), result: JSON.parse(JSON.stringify(seen.result)) as LayoutCaptureFile['result'], proposal,
    };
  }
  return { cell, ...(render ? { render } : {}), seen: replay.seen, plan, core, ...(layoutCapture ? { layoutCapture } : {}) };
}

/** AI-07 E10e-c: `CellResult.candidateFootprints` from the pipeline's compact observer (footprints of a tight room's offers). */
export function candidateFootprints(stats: CompactStats): NonNullable<CellResult['candidateFootprints']> {
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2) : null; };
  const r4 = (n: number | null) => (n === null ? null : Math.round(n * 10_000) / 10_000);
  return {
    tight: stats.tight, applied: stats.applied, usableFloorM2: stats.usableFloorM2, floorItems: stats.floorItems, plannedFloorItems: stats.plannedFloorItems,
    slots: stats.slots.map((sl) => {
      const areas = sl.offered.map((c) => c.dimsM[0] * c.dimsM[1]);
      return {
        slotId: sl.slotId, category: sl.category, count: sl.offered.length, medianM2: r4(median(areas)), minM2: r4(areas.length ? Math.min(...areas) : null),
        offered: sl.offered.map((c) => ({ id: c.id, dimsM: c.dimsM, price: c.price })),
      };
    }),
  };
}

/** AI-07 E9a: the per-cell layout summary (`CellResult.layout`) of the solve the proposal used. */
export function cellLayout(capture: LayoutCapture): CellLayout {
  const unplaced: Record<string, number> = {};
  for (const u of capture.result.unplaced) unplaced[u.reason] = (unplaced[u.reason] ?? 0) + 1;
  return {
    solveMs: capture.solveMs, search: { ...capture.result.search }, requests: capture.input.requests.length, placed: capture.result.placed.length,
    unplaced, quality: layoutQuality(capture.input, capture.result),
  };
}
