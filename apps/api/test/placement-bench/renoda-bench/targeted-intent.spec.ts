import { footprintCorners, footprintOf, itemDims, polygonDistance, type PricedProduct } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from '../../../src/ai/propose/__fixtures__/world';
import type { SerialisedLayoutInput } from '../../../src/ai/propose/layout-capture-serialise';
import { inlineLayoutRunner, ProposalPipeline, type LayoutCapture, type PipelineInput } from '../../../src/ai/propose/pipeline';
import type { ProposalTrace } from '../../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../../src/ai/propose/stage-runner';
import { CASES, PRODUCTS, SCENES, type A5Helpers, type BenchCase, type Clause, type Geo, type Measure, type Outcome } from './cases';
import { displacementAlong, footprintGap, poseOfItem, r3, samePoseExactly, type Pose, type Size, type Vec2 } from './geometry';

/*
 * RenodaBench: targeted commands ("TV'ye yaklaştır", "1.5 m uzağa koy", "10 cm kaydır", "arasına koy", ...).
 * Per case two independent verdicts: (a) the destination clauses that reach LayoutInput equal the expected clauses; (b) geometry.ts
 * measures the final scene against the baseline. The reported outcome comes from the response warnings. Scripted FakeAi only.
 */
const OUT_DIR = process.env.RENODA_BENCH_OUT ?? join(tmpdir(), 'renoda-bench');
const CAPTURE_DIR = '/Users/utkukaya/renoda-captures/phase4-calibration/proposal-193068e6de467e60';
const FIXTURE = join(__dirname, '../../../src/ai/propose/__fixtures__/targeted-closer-capture.json');

export interface CaseResult {
  id: string; title: string; lang: string; style: string; brief: string;
  semanticOk: boolean; clausesExpected: unknown; clausesActual: unknown; centeringOk: boolean;
  geometricOk: boolean; geometric: Geo;
  outcomeExpected: Outcome; outcomeActual: string; outcomeOk: boolean; warnings: string[];
  locksOk: boolean; unlockedChanged: string[]; targetKept: boolean; thrown?: string;
  traceUnmet?: string; extra?: Record<string, unknown>;
  intentStatus?: string; intentAchievedM?: number; intentOk?: boolean; intentNote?: string;
}
const results: CaseResult[] = [];
let captureReport: Record<string, unknown> = {};
/** Cases that measurably fail today (it.fails flips red the day they are fixed). Numbers are in README.md. */
const knownFailures = new Map<string, string>([
]);

// -- harness -----------------------------------------------------------------------------------------------------------------------------
const placed = (spec: { id: string; product: string; x: number; z: number; rotationY?: number }, productIds: Record<string, string>): PlacedItem =>
  ({ id: spec.id, productId: productIds[spec.product]!, variantId: null, assetVersion: 2, position: { x: spec.x, y: 0, z: spec.z }, rotationY: spec.rotationY ?? 0,
    anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;

interface Run {
  out?: Awaited<ReturnType<ProposalPipeline['run']>>; thrown?: string;
  captures: LayoutCapture[]; events: ProposalTrace[]; aiCalls: string[];
}

async function execute(opts: {
  world: World; scene: SceneDocument; brief: string; moveItemIds: string[]; reference?: string; references?: readonly string[]; viewHeadingRad?: number;
  relations: Responder; catalog?: World['catalog']['catalogForProductIds'];
}): Promise<Run> {
  if (opts.catalog) opts.world.catalog.catalogForProductIds = opts.catalog;
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { relations: opts.relations });
  const run: Run = { captures: [], events: [], aiCalls: [] };
  vi.stubEnv('AI_TARGETED_MOVE', '1');
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT', 'experimental');
  vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
  const pipeline = new ProposalPipeline({
    ai, usage, candidates: opts.world.candidates, products: opts.world.productsPort as never, model: usage.model,
    layout: inlineLayoutRunner, catalog: opts.world.catalog,
    observe: { layout: c => run.captures.push(c), proposal: e => run.events.push(e) },
  }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  const input: PipelineInput = {
    roomId: opts.scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-renodabench01', lease: ai.lease, startedAt: Date.now(),
    mode: 'PLACE_ONLY', brief: opts.brief, priceBand: null, allowMoveManual: true, pinned: [], room: opts.world.room, working: opts.scene, stored: opts.scene,
    maxNewItems: 15, styles: [], moveItemIds: opts.moveItemIds, ...(opts.reference ? { moveReferenceItemId: opts.reference } : {}),
    ...(opts.references ? { moveReferenceItemId: opts.references[0]!, moveReferenceItemIds: [...opts.references] } : {}),
    ...(opts.viewHeadingRad !== undefined ? { viewHeadingRad: opts.viewHeadingRad } : {}),
  };
  try { run.out = await pipeline.run(input); } catch (error) {
    run.thrown = `${(error as { code?: string }).code ?? (error as Error).constructor.name}:${JSON.stringify((error as { details?: unknown }).details ?? {}).slice(0, 200)}`;
  }
  run.aiCalls = ai.calls.map(c => c.feature);
  return run;
}

/** Reported outcome from the response: warnings win in the order infeasible > unsupported > partial > unresolved. */
export function outcomeOf(run: Run): string {
  if (!run.out) return `rejected(${run.thrown})`;
  const codes = run.out.warnings.map(w => w.code);
  for (const [code, outcome] of [['LAYOUT_INTENT_RECOVERY_NEEDED', 'recovery_needed'], ['LAYOUT_INTENT_INFEASIBLE', 'infeasible'], ['LAYOUT_INTENT_UNSUPPORTED', 'unsupported'], ['LAYOUT_INTENT_PARTIAL', 'partial'], ['LAYOUT_INTENT_UNRESOLVED', 'unresolved'], ['LAYOUT_INTENT_REDUCED', 'reduced']] as const) {
    if (codes.includes(code)) return outcome;
  }
  return 'satisfied';
}

function helpersFor(request: Parameters<Responder>[0], scene: SceneDocument): A5Helpers {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as {
    items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[]; zones?: { id: string }[];
  };
  return {
    moved: trusted.items[0]!.alias,
    zoneIds: (trusted.zones ?? []).map(z => z.id),
    fixed: id => {
      const item = scene.items.find(i => i.id === id)!;
      const row = trusted.fixed.find(f => Math.abs(f.centreM[0]! - item.position.x) < 0.006 && Math.abs(f.centreM[1]! - item.position.z) < 0.006);
      if (!row) throw new Error(`no fixed alias for ${id}`);
      return row.alias;
    },
  };
}

interface Built { world: World; scene: SceneDocument; sizes: Record<string, Size> }
function build(sceneName: keyof typeof SCENES): Built {
  const spec = SCENES[sceneName];
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [
      { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ],
  });
  const world = new World(room);
  const productIds: Record<string, string> = {};
  Object.entries(PRODUCTS).forEach(([key, p], n) => {
    const product: WorldProduct = {
      id: uuid(900 + n), name: key, category: p.category, kind: 'OBJECT', price: 1000, dims: p.dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2,
      ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}),
    };
    world.products.push(product);
    world.byId.set(product.id, product);
    productIds[key] = product.id;
  });
  const scene: SceneDocument = { ...emptyScene(uuid(1)), items: spec.items.map(i => placed(i, productIds)) };
  const sizes: Record<string, Size> = {};
  for (const i of spec.items) sizes[i.id] = { width: PRODUCTS[i.product]!.dims[0], depth: PRODUCTS[i.product]!.dims[1] };
  return { world, scene, sizes };
}

function measureOf(args: {
  moved: string; reference?: string; scene: SceneDocument; final: SceneDocument; sizes: Record<string, Size>; room: Vec2[];
  zones: { id: string; polygon: Vec2[] }[];
}): Measure {
  const poses = (s: SceneDocument) => Object.fromEntries(s.items.map(i => [i.id, poseOfItem(i)])) as Record<string, Pose>;
  const start = poses(args.scene), final = poses(args.final);
  return {
    moved: args.moved, ...(args.reference ? { reference: args.reference } : {}), start, final, size: args.sizes, room: args.room, zones: args.zones,
    gap: (a, b, when) => { const p = when === 'start' ? start : final; return footprintGap(p[a]!, args.sizes[a]!, p[b]!, args.sizes[b]!); },
  };
}

const norm = <T extends object>(o: T) => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)))));

function clausesOf(capture: LayoutCapture | undefined, id: string) {
  const relation = ((capture?.input.relations as { items?: { item: string }[] } | undefined)?.items ?? []).find(r => r.item === id) as
    { destination?: object[]; centeredOn?: unknown; zone?: string } | undefined;
  return { clauses: (relation?.destination ?? []).map(d => norm(d as object)), centeredOn: relation?.centeredOn, zone: relation?.zone };
}

function traceUnmet(run: Run): string | undefined {
  const hc = run.events.find(e => e.phase === 'hard-check') as { layoutScore?: { hierarchical?: { winnerId?: string }; candidates?: { id: string; key?: { requestUnmet?: number } }[] } } | undefined;
  const winner = hc?.layoutScore?.candidates?.find(c => c.id === hc.layoutScore?.hierarchical?.winnerId);
  return winner?.key ? `requestUnmet=${winner.key.requestUnmet}` : undefined;
}

function judge(c: BenchCase, built: Built, run: Run, brief: string, zones: { id: string; polygon: Vec2[] }[], reference: string | undefined): CaseResult {
  const moved = c.moveItemIds[0]!;
  const finalScene = run.out?.scene ?? built.scene;
  const lastCapture = run.captures[run.captures.length - 1];
  const actual = clausesOf(lastCapture, moved);
  const expected = c.expectedClauses.map(x => norm(x));
  const semanticClauses = JSON.stringify(actual.clauses) === JSON.stringify(expected);
  const centeringOk = c.expectedCentering === 'none'
    ? actual.centeredOn === undefined && actual.zone === undefined
    : JSON.stringify(actual.centeredOn) === JSON.stringify({ type: 'zone', zoneId: c.expectedCentering.zoneId }) && actual.zone === c.expectedCentering.zoneId;
  const measure = measureOf({ moved, ...(reference ? { reference } : {}), scene: built.scene, final: finalScene, sizes: built.sizes,
    room: [[0, 0], [SCENES[c.scene].room.w, 0], [SCENES[c.scene].room.w, SCENES[c.scene].room.d], [0, SCENES[c.scene].room.d]], zones });
  const geometric = run.out ? c.geometric(measure) : { ok: false, metrics: {}, summary: `pipeline rejected the request: ${run.thrown}` };
  const startPoses = new Map(built.scene.items.map(i => [i.id, i]));
  const unlockedChanged = built.scene.items.filter(i => !c.moveItemIds.includes(i.id))
    .filter(i => { const now = finalScene.items.find(f => f.id === i.id); return !now || JSON.stringify(now) !== JSON.stringify(i); }).map(i => i.id);
  const actualOutcome = outcomeOf(run);
  const intent = run.out?.intentOutcome;
  const wantMetric = c.achievedMetric ? Number(geometric.metrics[c.achievedMetric]) : undefined;
  const item = intent?.items[0];
  const intentChecks: string[] = [];
  if (c.intentStatus && intent?.status !== c.intentStatus) intentChecks.push(`intentOutcome.status expected ${c.intentStatus} got ${intent?.status ?? 'absent'}`);
  if (c.intentStatus === 'unsupported' && c.viewHeadingRad === undefined && !intent?.items.some(i => i.frame === 'view')) intentChecks.push('unsupported view clause needs an item with frame view');
  if (wantMetric !== undefined && !Number.isNaN(wantMetric) && item && Math.abs(item.achievedM - wantMetric) > 0.011) intentChecks.push(`achievedM ${item.achievedM} vs independent ${wantMetric}`);
  if (item && !built.scene.items.some(i => i.id === item.itemId)) intentChecks.push(`itemId ${item.itemId} is not a scene item`);
  if (c.expectRecovery && intent?.recovery?.reason !== c.expectRecovery) intentChecks.push(`recovery.reason expected ${c.expectRecovery} got ${intent?.recovery?.reason ?? 'absent'}`);
  for (const code of c.expectWarnings ?? []) if (!(run.out?.warnings ?? []).some(w => w.code === code)) intentChecks.push(`missing warning ${code}`);
  return {
    intentStatus: intent?.status ?? 'absent', ...(item ? { intentAchievedM: item.achievedM } : {}), intentOk: intentChecks.length === 0, ...(intentChecks.length ? { intentNote: intentChecks.join('; ') } : {}),
    id: c.id, title: c.title, lang: c.lang, style: c.style, brief,
    semanticOk: semanticClauses && centeringOk, clausesExpected: expected, clausesActual: actual.clauses, centeringOk,
    geometricOk: geometric.ok, geometric, outcomeExpected: c.expectedOutcome, outcomeActual: actualOutcome, outcomeOk: actualOutcome === c.expectedOutcome,
    warnings: (run.out?.warnings ?? []).map(w => w.code), locksOk: unlockedChanged.length === 0 && finalScene.items.length === built.scene.items.length,
    unlockedChanged,
    targetKept: samePoseExactly(startPoses.get(moved)!, finalScene.items.find(i => i.id === moved) ?? startPoses.get(moved)!),
    ...(run.thrown ? { thrown: run.thrown } : {}), ...(traceUnmet(run) ? { traceUnmet: traceUnmet(run)! } : {}),
  };
}

function verdict(r: CaseResult): string[] {
  const bad: string[] = [];
  if (!r.semanticOk) bad.push(`semantic: expected ${JSON.stringify(r.clausesExpected)} centering=${r.centeringOk} got ${JSON.stringify(r.clausesActual)}`);
  if (!r.geometricOk) bad.push(`geometric: ${r.geometric.summary}`);
  if (!r.outcomeOk) bad.push(`outcome: expected ${r.outcomeExpected} got ${r.outcomeActual} (warnings ${r.warnings.join(',') || 'none'})`);
  if (r.intentOk === false) bad.push(`intent: ${r.intentNote}`);
  if (!r.locksOk) bad.push(`locks: changed ${r.unlockedChanged.join(',')}`);
  return bad;
}

// -- the cases ---------------------------------------------------------------------------------------------------------------------------
describe('RenodaBench targeted intent', () => {
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(join(OUT_DIR, 'bench-results.json'), JSON.stringify({ capture: captureReport, cases: results }, null, 2));
    const yes = (b: boolean) => (b ? 'ok' : 'FAIL');
    const lines = [
      '# RenodaBench targeted intent', '',
      '| case | style | semantic | geometric | key number | outcome expected / actual | locks |', '|---|---|---|---|---|---|---|',
      ...results.map(r => `| ${r.id} | ${r.style} | ${yes(r.semanticOk)} | ${yes(r.geometricOk)} | ${r.geometric.summary} | ${r.outcomeExpected} / ${r.outcomeActual}${r.outcomeOk ? '' : ' (MISMATCH)'} | ${yes(r.locksOk)} |`),
      '', '## Archived capture proposal-193068e6de467e60', '```json', JSON.stringify(captureReport, null, 2), '```',
    ];
    fs.writeFileSync(join(OUT_DIR, 'bench-results.md'), lines.join('\n') + '\n');
  });

  for (const c of CASES.filter(x => x.id !== 'capture-replay')) {
    const body = async () => {
      const built = build(c.scene);
      const brief = (c.lang === 'tr' ? c.briefTr : c.briefEn)!;
      let zones: { id: string; polygon: Vec2[] }[] = [];
      const relations: Responder = request => {
        const h = helpersFor(request, built.scene);
        const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { zones?: { id: string; rect: Vec2[] }[] };
        zones = (trusted.zones ?? []).map(z => ({ id: z.id, polygon: z.rect }));
        return { relations: [c.a5(h)] };
      };
      const run = await execute({ world: built.world, scene: built.scene, brief, moveItemIds: c.moveItemIds, ...(c.reference ? { reference: c.reference } : {}), ...(c.references ? { references: c.references } : {}), ...(c.viewHeadingRad !== undefined ? { viewHeadingRad: c.viewHeadingRad } : {}), relations });
      const result = judge(c, built, run, brief, zones, c.reference ?? c.references?.[0]);
      const baseline = await built.world.catalog.evaluate('r', built.scene, built.scene);
      result.extra = { hier: (run.events.find(e => e.phase === 'hard-check') as { layoutScore?: { hierarchical?: unknown } } | undefined)?.layoutScore?.hierarchical, baselineIssues: baseline.validation.issues.map(i => `${i.code}:${(i as { itemIds?: string[] }).itemIds?.join('/') ?? ''}`),
        movedStart: [r3(built.scene.items.find(i => i.id === c.moveItemIds[0])!.position.x), r3(built.scene.items.find(i => i.id === c.moveItemIds[0])!.position.z)],
        candidates: ((run.events.find(e => e.phase === 'hard-check') as { layoutScore?: { candidates?: unknown[]; hierarchical?: unknown } } | undefined)?.layoutScore?.candidates ?? []).slice(0, 12)
          .map(k => { const c = k as { id: string; origins: string[]; status: string; key: Record<string, number>; coverage?: unknown }; return { id: c.id, origins: c.origins, status: c.status, requestUnmet: c.key.requestUnmet, floorCells: c.key.floorCells, floorExcessQ: c.key.floorExcessQ, intentPreferenceQ: c.key.intentPreferenceQ, comfort: c.key.comfort, displacement: c.key.displacement }; }),
        movedFinal: run.out ? [r3(run.out.scene.items.find(i => i.id === c.moveItemIds[0])!.position.x), r3(run.out.scene.items.find(i => i.id === c.moveItemIds[0])!.position.z)] : null };
      results.push(result);
      const bad = verdict(result);
      expect(bad, `${c.id}: ${bad.join(' | ')}`).toEqual([]);
    };
    if (knownFailures.has(c.id)) it.fails(`${c.id} [known bug: ${knownFailures.get(c.id)}]`, body); else it(c.id, body);
  }

  it('capture-replay: archived failing capture (24 locks, original A5 answer), before vs after', async () => {
    const archive = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Pick<SerialisedLayoutInput, 'room' | 'products' | 'fixtures'> & {
      initialScene: SceneDocument; a5: unknown; movedId: string; referenceId: string;
    };
    const scene = SceneDocumentSchema.parse(archive.initialScene);
    const room = RoomDocumentSchema.parse(archive.room);
    const dims = new Map(archive.products);
    const world = new World(room);
    const priced = new Map<string, PricedProduct>(archive.products.map(([id, product]) => [id, {
      productId: id, name: product.categorySlug ?? id, price: 1, currency: 'TRY', variants: [], vendor: { id: 'fixture-vendor', slug: 'fixture-vendor', companyName: 'Fixture vendor' },
    }]));
    const catalog = async () => ({ dims, fixtures: new Map(archive.fixtures), priced, recess: new Map() });
    const brief = 'Sehpayı koltukla TV ünitesinin arasında tut ve TV ünitesine biraz daha yaklaştır.';
    const run = await execute({ world, scene, brief, moveItemIds: [archive.movedId], reference: archive.referenceId, relations: () => archive.a5, catalog: catalog as never });
    const size = (item: PlacedItem): Size => { const d = itemDims(item, dims)!; return { width: d.width, depth: d.depth }; };
    const byId = new Map(scene.items.map(i => [i.id, i]));
    const ref = byId.get(archive.referenceId)!, mv = byId.get(archive.movedId)!;
    const gapOf = (a: PlacedItem, b: PlacedItem) => footprintGap(poseOfItem(a), size(a), poseOfItem(b), size(b));
    // The engine's own polygonDistance on the same footprints, only as a cross-check of geometry.ts (not used for a verdict).
    const engineGap = (a: PlacedItem, b: PlacedItem) => polygonDistance(
      footprintCorners(footprintOf(a, itemDims(a, dims)!, room.floorPolygon)), footprintCorners(footprintOf(b, itemDims(b, dims)!, room.floorPolygon)));
    const stat = (movedItem: PlacedItem, refItem: PlacedItem) => {
      const d = displacementAlong(poseOfItem(mv), poseOfItem(movedItem), poseOfItem(ref));
      return { gapToTvUnitM: r3(gapOf(movedItem, refItem)), engineGapCheckM: r3(engineGap(movedItem, refItem)), displacementTotalM: r3(d.total), alongTowardTvM: r3(d.along), lateralM: r3(d.lateral), position: [r3(movedItem.position.x), r3(movedItem.position.z)] };
    };
    let beforeRun: Record<string, unknown> = { note: 'capture directory not readable' };
    try {
      const finish = JSON.parse(fs.readFileSync(join(CAPTURE_DIR, 'finish.json'), 'utf8')) as { data: { finalScene: SceneDocument } };
      const finalItems = new Map(finish.data.finalScene.items.map(i => [i.id, i]));
      beforeRun = { outcome: 'NO_ACCEPTABLE_BEST (owner capture: A5 zone centeredOn z-right, no destination)', ...stat(finalItems.get(archive.movedId)!, finalItems.get(archive.referenceId)!) };
    } catch { /* capture directory is optional */ }
    const out = run.out;
    const after = out ? stat(out.scene.items.find(i => i.id === archive.movedId)!, out.scene.items.find(i => i.id === archive.referenceId)!) : { thrown: run.thrown };
    captureReport = {
      start: stat(mv, ref), before: beforeRun,
      after: { outcome: outcomeOf(run), warnings: (out?.warnings ?? []).map(w => w.code), ...after },
      clausesReachingLayout: clausesOf(run.captures[run.captures.length - 1], archive.movedId),
      intentOutcome: out?.intentOutcome,
    };

    const clauses = clausesOf(run.captures[run.captures.length - 1], archive.movedId);
    const lockedIds = scene.items.filter(i => i.id !== archive.movedId).map(i => i.id);
    const changed = lockedIds.filter(id => JSON.stringify(out?.scene.items.find(i => i.id === id)) !== JSON.stringify(byId.get(id)));
    const startGap = gapOf(mv, ref), endGap = out ? gapOf(out.scene.items.find(i => i.id === archive.movedId)!, out.scene.items.find(i => i.id === archive.referenceId)!) : NaN;
    const result: CaseResult = {
      id: 'capture-replay', title: CASES[0]!.title, lang: 'tr', style: 'zone', brief,
      // S1.3: the archived A5 answer is zone / centeredOn only (no destination clause). The deterministic fallback used to read "closer" out of
      // the brief and move the table; now that is a MISSING_DESTINATION recovery: no clause is invented, the zone hint is not obeyed, the
      // table stays and the user is asked.
      semanticOk: clauses.clauses.length === 0 && clauses.centeredOn === undefined && clauses.zone === undefined,
      clausesExpected: [], clausesActual: clauses.clauses, centeringOk: clauses.centeredOn === undefined,
      geometricOk: Math.abs(endGap - startGap) < 1e-6, geometric: { ok: Math.abs(endGap - startGap) < 1e-6, metrics: { gapBefore: r3(startGap), gapAfter: r3(endGap) }, summary: `gap ${r3(startGap)} -> ${r3(endGap)} m (kept)` },
      outcomeExpected: 'recovery_needed', outcomeActual: outcomeOf(run), outcomeOk: outcomeOf(run) === 'recovery_needed' && out?.intentOutcome?.status === 'recovery_needed'
        && (out.intentOutcome as { recovery?: { reason?: string } }).recovery?.reason === 'MISSING_DESTINATION',
      warnings: (out?.warnings ?? []).map(w => w.code), locksOk: changed.length === 0 && out?.scene.items.length === scene.items.length, unlockedChanged: changed,
      targetKept: true, ...(run.thrown ? { thrown: run.thrown } : {}),
    };
    expect(lockedIds).toHaveLength(24);
    results.unshift(result);
    const bad = verdict(result);
    expect(bad, bad.join(' | ')).toEqual([]);
  });
});
