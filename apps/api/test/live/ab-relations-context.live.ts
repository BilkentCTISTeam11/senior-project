import { describeLive, LIVE_ENABLED, liveAi, liveConfig, printTable } from './guard';
import { MemoryBudgetStore } from '../../src/ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../../src/ai/ai-budget-reservations';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateLayoutQuality, footprintCorners, footprintOf, placedItemRotationY, polygonDistance, polygonsOverlapArea, type ProductDims } from '@keyif/scene-engine';
import type { SceneDocument, Vec2 } from '@keyif/scene-schema';
import { AiClient } from '../../src/ai/ai.client';
import { AiLeaseService } from '../../src/ai/ai-lease.service';
import type { AiUsageService } from '../../src/ai/ai-usage.service';
import type { AiRequest, AiResult } from '../../src/ai/ai.types';
import { FakeAi, FakeUsage, uuid } from '../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../src/ai/propose/pipeline';
import { AiProposalFailedException } from '../../src/ai/propose/propose.errors';
import type { ProposalTrace, StageTrace } from '../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS, newOperationId } from '../../src/ai/propose/stage-runner';
import { item, P } from '../placement-bench/checklist-geometry';
import { BAD_START, gateOf, H, metricsOf, ROOM, UNIT_HEIGHT, type Metrics, type Run } from '../placement-bench/exact-scenario-7';
import { measure } from '../placement-bench/metrics';
import { briefAnswer, selectionAnswer, worldFor, type BenchItem, type BenchScene } from '../placement-bench/scenes';
import { MemoryLeaseStore, RecordingUsage } from './live-support';

/*
 * Owner-approved controlled A/B of AI_RELATIONS_CONTEXT (AI-31 D3), hard stop AI_LIVE_MAX_USD (<= 3). Same scenes, request, model and flags in both
 * arms (AI_SEATING_GROUPS=true, AI_DESIGN_RULES=active, gate shadow); only AI_RELATIONS_CONTEXT differs (unset vs 1). The REAL AiClient answers the
 * relations and layout-repair stages; brief / selection / notes stay scripted (FakeAi) so they cannot differ between arms. Every billed call goes
 * through RecordingUsage -> recordLiveSpend. Nothing here prints a key, prompt or brief; the JSONL keeps only the parsed relations JSON.
 *
 *   AB_PHASE=check  (offline, no key, no spend): verifies the good starts pass every floor and bench check.
 *   AB_PHASE=dry    one run per arm on scene 1.      AB_PHASE=full AB_TRIALS=n  n runs per scene per arm (arms interleaved ABBA).
 *   cd apps/api && RUN_AI_LIVE=1 AI_LIVE_MAX_USD=3 AB_PHASE=dry pnpm exec vitest run -c vitest.ai-live.config.ts test/live/ab-relations-context.live.ts
 */
const PHASE = process.env.AB_PHASE ?? 'dry';
const OUT = process.env.AB_OUT_DIR ?? join(tmpdir(), 'renoda-ab-relations-context');
const BRIEF = 'Arrange the furniture in this room logically.';
type Arm = 'off' | 'context';

// -- scenes ----------------------------------------------------------------------------------------------------------------------------------
const tvOn = (id: string, parent: string, x: number, z: number, r: number): BenchItem => ({ ...item(id, P.tv, x, z, r, parent), position: { x, y: UNIT_HEIGHT, z } });
function dining(tx: number, tz: number): BenchItem[] {
  return [
    item('table', P.table130, tx, tz, H),
    item('chair-1', P.chair062, tx - 0.82, tz + 0.325, H), item('chair-2', P.chair062, tx - 0.82, tz - 0.325, H),
    item('chair-3', P.chair062, tx + 0.82, tz + 0.325, -H), item('chair-4', P.chair062, tx + 0.82, tz - 0.325, -H),
  ];
}
const UNIT_X = 4.7994743655359, LIVING_Z = 4.875;
/** Sofa floating 1.44 m off the west wall (front edge x 2.40) facing the TV unit on the east wall (front x 4.60): 2.20 m front to front (comfort band 1.8-2.6 for this TV). */
const SOFA_X = 1.92;
const GOOD8 = (): BenchItem[] => [...dining(2.5, 1.8), item('sofa', P.sofa, SOFA_X, LIVING_Z, H), item('unit', P.tvUnit176, UNIT_X, LIVING_Z, -H), tvOn('tv', 'unit', UNIT_X, LIVING_Z, -H)];
/** + coffee table 0.40 m in front of the sofa on its axis, rug centred on the axis under the sofa's front legs (back edge 0.2 m in from the front). */
const GOOD10 = (): BenchItem[] => {
  const front = SOFA_X + 0.956 / 2;
  return [...GOOD8(), item('coffee', P.coffee, front + 0.4 + 0.483 / 2, LIVING_Z, H), item('rug', P.rug, front - 0.2 + 1.531 / 2, LIVING_Z, H)];
};
const SCENES = { 's1-good8': GOOD8, 's2-bad8': BAD_START, 's3-good10': GOOD10 } as const;
type SceneId = keyof typeof SCENES;
const benchScene = (id: SceneId): BenchScene => {
  const room = ROOM();
  return { id, flow: 'A', roomType: 'LIVING', room, items: SCENES[id](), fixed: [], pins: [], balconyOpeningIds: [], expectedReference: null, script: 'ab-live', expectedFailure: false };
};

// -- flags (process env is global: runs are sequential) ---------------------------------------------------------------------------------------
const FLAG_KEYS = ['AI_SEATING_GROUPS', 'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES', 'AI_SEATING_GENERATOR', 'AI_PLACE_VIA_GENERATOR', 'AI_PLACE_MIXED_DINING', 'AI_RELATIONS_CONTEXT'] as const;
function setFlags(arm: Arm) {
  for (const k of FLAG_KEYS) delete process.env[k];
  Object.assign(process.env, { AI_SEATING_GROUPS: 'true', AI_DESIGN_RULES: 'active' });
  if (arm === 'context') process.env.AI_RELATIONS_CONTEXT = '1';
}

// -- one run ------------------------------------------------------------------------------------------------------------------------------------
interface Row { alias: string; category: string; now?: unknown }
interface CallLog { feature: string; ms: number; rows: Row[]; fixed: Row[]; hasNow: boolean; error?: string }

async function runOnce(sceneId: SceneId, arm: Arm, real: boolean) {
  setFlags(arm);
  const config = liveConfig();
  const scene = benchScene(sceneId);
  const { world, working } = worldFor(scene);
  const usage = new RecordingUsage();
  const leases = new AiLeaseService(config, new MemoryLeaseStore());
  const client = real ? new AiClient(config, usage as unknown as AiUsageService, leases, new AiBudgetReservations(new MemoryBudgetStore())) : null;
  const fake = new FakeAi(new FakeUsage(), { brief: () => briefAnswer(scene), selection: selectionAnswer, 'layout-repair': () => ({ relations: [] }), relations: () => { throw new Error('offline: no relations script'); } });
  const calls: CallLog[] = [];
  const ai = {
    generate: async <T>(request: AiRequest<T>): Promise<AiResult<T>> => {
      if (!client || (request.feature !== 'relations' && request.feature !== 'layout-repair')) return fake.generate(request);
      let rows: Row[] = [], fixed: Row[] = [];
      try {
        const block = request.messages[0]?.content[0];
        const data = block && block.type === 'text' ? JSON.parse(block.text) as { items?: Row[]; fixed?: Row[] } : {};
        rows = (data.items ?? []).map((r) => ({ alias: r.alias, category: r.category, ...(r.now ? { now: r.now } : {}) }));
        fixed = (data.fixed ?? []).map((r) => ({ alias: r.alias, category: r.category }));
      } catch { /* repair message: no items rows */ }
      const t0 = performance.now();
      try {
        const out = await client.generate(request);
        calls.push({ feature: request.feature, ms: Math.round(performance.now() - t0), rows, fixed, hasNow: rows.some((r) => r.now) });
        return out;
      } catch (error) {
        calls.push({ feature: request.feature, ms: Math.round(performance.now() - t0), rows, fixed, hasNow: rows.some((r) => r.now), error: (error as { code?: string }).code ?? (error as Error).name });
        throw error;
      }
    },
  };
  const stages: StageTrace[] = [], events: ProposalTrace[] = [], relStats: unknown[] = [];
  const pipeline = new ProposalPipeline({
    ai, usage, model: config.ai.model, products: world.productsPort as never, candidates: world.candidates, catalog: world.catalog, layout: inlineLayoutRunner,
    observe: { proposal: (e) => events.push(e), stage: (e) => stages.push(e), relations: (s) => relStats.push(s) },
  }, { ...DEFAULT_OPTIONS, existingSuggestions: false });
  const operationId = newOperationId();
  const lease = await leases.acquire('user:ab-live');
  const room = scene.room;
  const input: PipelineInput = {
    roomId: uuid(1), designId: uuid(2), userId: 'ab-live', baseVersion: 1, operationId, mode: 'PLACE_ONLY', allowMoveManual: true, room, working, stored: working,
    priceBand: null, brief: BRIEF, startedAt: Date.now(), pinned: [], lease, maxNewItems: null, styles: ['modern'], existingSuggestions: false,
    roomContext: { roomType: 'LIVING', openings: room.openings.map(({ id }) => ({ id, leadsTo: 'unknown' as const })), servingSources: [] },
  };
  let core: Awaited<ReturnType<ProposalPipeline['run']>> | undefined, failure: string | null = null;
  const t0 = performance.now();
  try { core = await pipeline.run(input); } catch (error) {
    if (!(error instanceof AiProposalFailedException)) throw error;
    failure = error.reason;
  } finally { await lease.release(); }
  const totalMs = Math.round(performance.now() - t0);
  const final = core?.scene ?? working;
  const catalog = await world.catalog.catalogForProductIds([...working.items, ...final.items].map((i) => i.productId));
  const unplaced = core?.unplaced ?? [];
  const m = measure(scene, working, final, catalog.dims, { items: [] }, unplaced, !!core, new Set(core?.aiItemIds ?? []));
  const run: Run = { scene, start: working, final, dims: catalog.dims, room: room as Run['room'], unplaced, completed: !!core, failure, mandatory: m.mandatory,
    inaccessibleOpeningIds: m.inaccessibleOpeningIds, events, sent: [], stages, solveMs: totalMs, requests: [], warnings: core?.warnings.map((w) => w.code) ?? [] };
  return { run, calls, stages, relStats, usage, operationId, totalMs, events };
}

// -- scoring -----------------------------------------------------------------------------------------------------------------------------------
type Rel = { item: string; against?: { wallIndex: number }; centeredOn?: { type: string; itemId?: string; zoneId?: string; wallIndex?: number }; facing?: string;
  beside?: { itemId: string }; under?: string[]; onSurface?: string; zone?: string };
/**
 * Relationship accuracy of ONE relations answer (raw JSON, objects for the same item merged first-wins per field like the parser), scored over
 * the request's own items whose category has an expectation. Rule (1 point each, score = points / applicable items):
 *   kanepe: facing = the TV unit or the TV.     televizyon: onSurface = the TV unit.     tv-unitesi: against { wallIndex } present.
 *   sandalye: beside/centeredOn/facing names the table or another chair, OR its zone equals the table's zone (table zoned).
 *   sehpa: facing = sofa, or centeredOn { item: sofa }, or beside sofa.     hali: under includes the sofa.
 *   yemek-masasi: not scored.  A reference to an alias not in the request counts as a miss.
 */
function scoreAnswer(json: unknown, rows: Row[], fixed: Row[]) {
  const all = [...rows, ...fixed];
  const of = (c: string) => all.filter((r) => r.category === c).map((r) => r.alias);
  const units = of('tv-unitesi'), tvs = of('televizyon'), sofas = of('kanepe'), tables = of('yemek-masasi'), chairs = of('sandalye');
  const raw = ((json as { relations?: Rel[] })?.relations ?? []) as Rel[];
  const merged = new Map<string, Rel>();
  let duplicates = 0;
  for (const r of raw) {
    if (!r || typeof r.item !== 'string') continue;
    const prev = merged.get(r.item);
    if (prev) { duplicates++; merged.set(r.item, { ...r, ...prev }); } else merged.set(r.item, { ...r });
  }
  const tableZone = tables.map((t) => merged.get(t)?.zone).find((z) => z);
  const checks: Record<string, boolean> = {};
  for (const row of rows) {
    const r = merged.get(row.alias) ?? { item: row.alias };
    const refs = [r.facing, r.beside?.itemId, r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined];
    switch (row.category) {
      case 'kanepe': checks[`${row.alias}:sofa-facing-tv`] = !!r.facing && [...units, ...tvs].includes(r.facing); break;
      case 'televizyon': checks[`${row.alias}:tv-on-unit`] = !!r.onSurface && units.includes(r.onSurface); break;
      case 'tv-unitesi': checks[`${row.alias}:unit-against-wall`] = typeof r.against?.wallIndex === 'number'; break;
      case 'sandalye': checks[`${row.alias}:chair-with-table`] = refs.some((x) => !!x && [...tables, ...chairs].includes(x) && x !== row.alias) || (!!tableZone && r.zone === tableZone); break;
      case 'sehpa': checks[`${row.alias}:coffee-to-sofa`] = refs.some((x) => !!x && sofas.includes(x)); break;
      case 'hali': checks[`${row.alias}:rug-under-sofa`] = (r.under ?? []).some((x) => sofas.includes(x)); break;
      default: break;
    }
  }
  const values = Object.values(checks);
  return { score: values.length ? values.filter(Boolean).length / values.length : null, applicable: values.length, misses: Object.entries(checks).filter(([, v]) => !v).map(([k]) => k), duplicates, objects: raw.length };
}

const wrap = (a: number) => { let d = ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; if (Math.abs(d) < 1e-9) d = 0; return d; };
function movement(start: SceneDocument, final: SceneDocument) {
  const per: Record<string, { dM: number; dRotDeg: number }> = {};
  for (const s of start.items) {
    if (s.anchor === 'CEILING') continue;
    const f = final.items.find((i) => i.id === s.id);
    if (!f) continue;
    per[s.id] = { dM: Math.round(Math.hypot(f.position.x - s.position.x, f.position.z - s.position.z) * 1000) / 1000, dRotDeg: Math.round(Math.abs(wrap(f.rotationY - s.rotationY)) * 180 / Math.PI) };
  }
  const v = Object.values(per);
  return { per, totalM: Math.round(v.reduce((n, x) => n + x.dM, 0) * 1000) / 1000, movedOver03: v.filter((x) => x.dM > 0.3).length, rotated: v.filter((x) => x.dRotDeg > 5).length };
}

const BENCH_CHECKS: { name: string; ok: (m: Metrics) => boolean }[] = [
  { name: 'sofaFacesTv30', ok: (m) => m.sofaFacingErrorToTvDeg !== null && m.sofaFacingErrorToTvDeg <= 30 },
  { name: 'sofaTv1.5-3.5', ok: (m) => m.sofaFrontToTvM !== null && m.sofaFrontToTvM >= 1.5 - 1e-6 && m.sofaFrontToTvM <= 3.5 + 1e-6 },
  { name: 'sightClear', ok: (m) => m.sightLineClear === true },
  { name: 'tvOnUnit', ok: (m) => m.tvParentIsUnit === true && m.tvAnchor === 'SURFACE' && m.tvY !== null && Math.abs(m.tvY - 0.58) <= 0.02 && (m.tvCentreOffsetM ?? 9) <= 0.35 },
  { name: 'chairsFace30', ok: (m) => m.chairs.length === 4 && m.chairs.every((c) => c.facingErrorToTableDeg <= 30) },
  { name: 'chairsNear0.35', ok: (m) => m.chairs.length === 4 && m.chairs.every((c) => c.gapToTableEdgeM <= 0.35 + 1e-6) },
  { name: 'pullOut0.6', ok: (m) => m.chairs.length === 4 && m.chairs.every((c) => c.pullOutBehindM >= 0.6 - 1e-6) },
  { name: 'livingDining0.9', ok: (m) => m.minLivingDiningGapM !== null && m.minLivingDiningGapM >= 0.9 - 1e-6 },
];

/** Coffee table / rug geometry (scene 3 only). */
function extras(run: Run, scene: SceneDocument) {
  const poly = run.room.floorPolygon as Vec2[];
  const piece = (slug: string) => {
    const it = scene.items.find((i) => run.dims.get(i.productId)?.categorySlug === slug);
    if (!it) return null;
    const dims = run.dims.get(it.productId)! as ProductDims, rot = placedItemRotationY(it, poly);
    return { it, dims, poly: footprintCorners(footprintOf(it, dims, poly)), face: [Math.sin(rot), Math.cos(rot)] as Vec2 };
  };
  const sofa = piece('kanepe'), coffee = piece('sehpa'), rug = piece('hali');
  if (!sofa || (!coffee && !rug)) return null;
  const rel = (p: { it: { position: { x: number; z: number } } }) => [p.it.position.x - sofa.it.position.x, p.it.position.z - sofa.it.position.z] as const;
  return {
    coffeeGapM: coffee ? Math.round(polygonDistance(sofa.poly, coffee.poly) * 1000) / 1000 : null,
    coffeeInFront: coffee ? rel(coffee)[0] * sofa.face[0] + rel(coffee)[1] * sofa.face[1] > 0 : null,
    coffeeLateralM: coffee ? Math.round(Math.abs(rel(coffee)[0] * sofa.face[1] - rel(coffee)[1] * sofa.face[0]) * 1000) / 1000 : null,
    rugUnderSofa: rug ? polygonsOverlapArea(sofa.poly, rug.poly) > 0.01 : null,
  };
}

function evaluate(r: Awaited<ReturnType<typeof runOnce>>, sceneId: SceneId, arm: Arm, trial: number, model: string) {
  const { run } = r;
  const gate = gateOf(run), gateStart = gateOf(run, 'start');
  const m = metricsOf(run), mStart = metricsOf(run, 'start');
  const ledger = r.usage.rows.filter((x) => x.operationId === r.operationId);
  const relStages = r.stages.filter((s) => s.feature === 'relations' || s.feature === 'layout-repair');
  let relIndex = 0;
  const answers = relStages.map((s) => {
    const logs = r.calls.filter((c) => c.feature === s.feature && !c.error);
    const call = s.feature === 'relations' ? logs[relIndex++] : logs.at(-1);
    const score = s.feature === 'relations' && call ? scoreAnswer(s.json, call.rows, call.fixed) : null;
    return {
      feature: s.feature, relations: (s.json as { relations?: unknown })?.relations ?? null,
      items: call?.rows.map((x) => `${x.alias}:${x.category}`) ?? [], sentNow: call?.hasNow ?? false,
      diagnostics: s.diagnostics ? { dropped: s.diagnostics.dropped?.length ?? 0, trimmed: s.diagnostics.trimmed?.length ?? 0, repaired: s.diagnostics.repaired?.length ?? 0,
        droppedDetail: s.diagnostics.dropped, trimmedDetail: s.diagnostics.trimmed, repairedDetail: s.diagnostics.repaired, warnings: s.diagnostics.warnings } : null,
      score,
    };
  });
  const relScores = answers.filter((a) => a.score && a.score.score !== null).map((a) => a.score!.score!);
  const seating = r.events.find((e) => e.phase === 'seating')?.seating as { outcome?: string; group?: string; notes?: string[]; jointZoning?: unknown } | undefined;
  const isGood = sceneId !== 's2-bad8';
  const mv = movement(run.start, run.final);
  const sum = (k: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens') => ledger.reduce((n, x) => n + (x.usage?.[k] ?? 0), 0);
  return {
    model, arm, scene: sceneId, trial, at: new Date().toISOString(),
    outcome: run.completed ? 'completed' : `failed:${run.failure}`, unplaced: run.unplaced.map((u) => u.reason), warnings: run.warnings,
    seating: seating ? { outcome: seating.outcome, group: seating.group, notes: seating.notes, jointZoning: !!seating.jointZoning } : null,
    calls: r.calls.map((c) => ({ feature: c.feature, ms: c.ms, sentNow: c.hasNow, rows: c.rows.length, ...(c.error ? { error: c.error } : {}) })),
    relationsCalls: r.calls.filter((c) => c.feature === 'relations').length, repairCalls: r.calls.filter((c) => c.feature === 'layout-repair').length,
    relationsMs: r.calls.filter((c) => c.feature === 'relations').reduce((n, c) => n + c.ms, 0), totalMs: r.totalMs,
    ledger: ledger.map((x) => ({ feature: x.feature, outcome: x.outcome, durationMs: x.durationMs, input: x.usage?.inputTokens ?? null, output: x.usage?.outputTokens ?? null,
      cacheRead: x.usage?.cacheReadTokens ?? null, cacheWrite: x.usage?.cacheWriteTokens ?? null, costMicroUsd: Number(x.costMicroUsd ?? 0n) })),
    tokens: { input: sum('inputTokens'), output: sum('outputTokens'), cacheRead: sum('cacheReadTokens'), cacheWrite: sum('cacheWriteTokens') },
    costUsd: ledger.reduce((n, x) => n + Number(x.costMicroUsd ?? 0n), 0) / 1e6,
    answers, relAccuracyFirst: answers.find((a) => a.feature === 'relations')?.score?.score ?? null,
    relAccuracyMean: relScores.length ? relScores.reduce((a, b) => a + b, 0) / relScores.length : null,
    relationLog: r.relStats,
    gate: { startOk: gateStart.ok, startFloor: gateStart.floor, finalOk: gate.ok, floor: gate.floor, comfort: gate.comfort, floorCount: gate.floor.length, comfortCount: gate.comfort.length,
      floorRules: [...new Set(gate.floor.map((f) => f.split(':')[0]))], comfortRules: [...new Set(gate.comfort.map((f) => f.split(':')[0]))] },
    bench: Object.fromEntries(BENCH_CHECKS.map((c) => [c.name, c.ok(m)])), benchPass: BENCH_CHECKS.filter((c) => c.ok(m)).length, benchStartPass: BENCH_CHECKS.filter((c) => c.ok(mStart)).length,
    geometry: { sofaFrontToTvM: m.sofaFrontToTvM, sofaFacingErrDeg: m.sofaFacingErrorToTvDeg, sightLineClear: m.sightLineClear, sightBlockers: m.sightBlockers, livingDiningGapM: m.minLivingDiningGapM,
      chairs: m.chairs, blockIssues: m.blockIssues, overlapIssues: m.overlapIssues, lost: m.lost, inaccessibleOpeningIds: m.inaccessibleOpeningIds, extras: extras(run, run.final) },
    movement: mv, unchanged: mv.totalM < 1e-3 && mv.rotated === 0,
    fixedFloor: isGood ? null : !gateStart.ok && gate.ok,
    finalPoses: m.poses,
  };
}

// -- offline fixture check ---------------------------------------------------------------------------------------------------------------------
describe.skipIf(PHASE !== 'check')('A/B fixture check (offline, no spend)', () => {
  it.each(['s1-good8', 's2-bad8', 's3-good10'] as const)('%s: start gate and bench checks', async (sceneId) => {
    const scene = benchScene(sceneId);
    const { world, working } = worldFor(scene);
    const catalog = await world.catalog.catalogForProductIds(working.items.map((i) => i.productId));
    const m0 = measure(scene, working, working, catalog.dims, { items: [] }, [], true, new Set());
    const run: Run = { scene, start: working, final: working, dims: catalog.dims, room: scene.room as Run['room'], unplaced: [], completed: true, failure: null, mandatory: m0.mandatory,
      inaccessibleOpeningIds: m0.inaccessibleOpeningIds, events: [], sent: [], stages: [], solveMs: 0, requests: [], warnings: [] };
    const m = metricsOf(run, 'start');
    const gate = evaluateLayoutQuality(working, { room: scene.room, products: catalog.dims, mode: 'full', scope: new Set(working.items.map((i) => i.id)) });
    const bench = Object.fromEntries(BENCH_CHECKS.map((c) => [c.name, c.ok(m)]));
    const out = { sceneId, functionalOk: gate.functional.ok, geometricOk: gate.geometric.ok, violations: gate.functional.violations.map((v) => `${v.severity}:${v.ruleId}:${v.itemIds.join(',')}(${Math.round(v.evidence.measured * 1000) / 1000})`),
      bench, sofaTv: m.sofaFrontToTvM, gap: m.minLivingDiningGapM, chairs: m.chairs, blocks: m.blockIssues, issues: m.issues, extras: extras(run, working) };
    mkdirSync(OUT, { recursive: true });
    appendFileSync(join(OUT, 'fixture-check.jsonl'), `${JSON.stringify(out)}\n`);
    if (sceneId !== 's2-bad8') {
      expect(gate.functional.violations.filter((v) => v.severity === 'floor'), JSON.stringify(out)).toEqual([]);
      expect(Object.values(bench).every(Boolean), JSON.stringify(out)).toBe(true);
      expect(m.blockIssues).toEqual([]);
    } else expect(gate.functional.ok).toBe(false);
  });
});

// -- live ------------------------------------------------------------------------------------------------------------------------------------
(PHASE === 'check' ? describe.skip : describeLive)('A/B AI_RELATIONS_CONTEXT (live, relations + repair on the real model)', () => {
  it('runs the planned trials and writes JSONL', async () => {
    const ai = liveAi();
    mkdirSync(OUT, { recursive: true });
    const file = join(OUT, `runs-${PHASE}.jsonl`);
    const plan: { scene: SceneId; arm: Arm; trial: number }[] = [];
    if (PHASE === 'dry') plan.push({ scene: 's1-good8', arm: 'off', trial: 0 }, { scene: 's1-good8', arm: 'context', trial: 0 });
    else {
      const trials = Math.min(8, Math.max(1, Number(process.env.AB_TRIALS ?? '5')));
      const scenes = (process.env.AB_SCENES?.split(',') ?? Object.keys(SCENES)) as SceneId[];
      for (let t = 1; t <= trials; t++) for (const scene of scenes) {
        const order: Arm[] = t % 2 ? ['off', 'context'] : ['context', 'off'];
        for (const arm of order) plan.push({ scene, arm, trial: t });
      }
    }
    const summary: Record<string, string | number | null>[] = [];
    let spent = 0;
    for (const p of plan) {
      const r = await runOnce(p.scene, p.arm, true);
      const rec = evaluate(r, p.scene, p.arm, p.trial, ai.model);
      spent += rec.costUsd;
      appendFileSync(file, `${JSON.stringify(rec)}\n`);
      summary.push({ scene: p.scene, arm: p.arm, trial: p.trial, outcome: rec.outcome, rel: rec.relAccuracyFirst, floor: rec.gate.floorCount, bench: rec.benchPass,
        moved: rec.movement.movedOver03, relMs: rec.relationsMs, totalMs: rec.totalMs, calls: rec.relationsCalls + rec.repairCalls, usd: Math.round(rec.costUsd * 1e5) / 1e5, spent: Math.round(spent * 1e4) / 1e4 });
    }
    printTable(`A/B ${PHASE} (model ${ai.model})`, summary);
    writeFileSync(join(OUT, `spent-${PHASE}.txt`), String(spent));
    expect(summary.length).toBe(plan.length);
  }, 3_600_000);
});
void LIVE_ENABLED;
