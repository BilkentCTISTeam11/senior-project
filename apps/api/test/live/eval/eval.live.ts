import { LIVE_ENABLED, liveAi, liveConfig, liveMaxUsd, printTable } from '../guard';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SceneDocument } from '@keyif/scene-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiClient } from '../../../src/ai/ai.client';
import { AiLeaseService } from '../../../src/ai/ai-lease.service';
import { CandidateQueryService } from '../../../src/ai/candidate-query.service';
import { CATEGORY_SLUGS, SURFACE_CATEGORIES } from '../../../src/ai/propose/vocabulary';
import { ProductsService } from '../../../src/catalog/products.service';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { DesignsService } from '../../../src/rooms/designs.service';
import { MemoryLeaseStore, RecordingUsage, memoryBudgets } from '../live-support';
import { DEFAULT_OPTIONS, type PipelineOptions } from '../../../src/ai/propose/stage-runner';
import { CHUNK_MAX_ITEMS } from '../../../src/ai/propose/relation-chunks';
import { evalChunkMaxItems } from './run-cell';
import { briefsHash, cellSpecs, hardCellSpecs, loadBriefsFile, loadHardBriefs, loadHardSuiteBriefs, MATRICES, SPLITS, type Matrix, type Split } from './briefs';
import { categoryEmptyStatic } from './catalogue';
import type { CellResult, EvalMode } from './cell-types';
import { behaviourEnv, cellKeyOf, configHash, gitState, promptHashes } from './config-hash';
import { parseEvalDatabaseUrl, verifyConnectedDatabase } from './db-guard';
import { outRoot, runDir } from './out-dir';
import { FileBriefCache } from './replay-ai';
import { buildResults, loadBaseline, writeOutputs } from './report';
import { compareLayout, compareRuns, type RunComparison } from './aggregate';
import { loadCorpus, removeCapture, writeCapture, writeManifest } from './layout-capture';
import { RENDER_VERSION } from './render-proposal';
import { runCell, type CellContext } from './run-cell';
import { CATALOGUE_HASH_KEY, evalRooms, hardProbesHash, hardSuiteHash, loadFixture, roomIdOf, roomSeedProblems, verifyFixtureHash } from './seed-catalogue';
import { doneKeys, mayStartCell, readCells, seedSpendFile } from './spend';

/**
 * AI-07 eval harness (opt-in, paid, never in CI):
 *
 *   AI_EVAL_DATABASE_URL=postgresql://localhost:5432/keyif_ai_eval pnpm --filter @keyif/api eval:db
 *   env -u CI RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... AI_LIVE_MAX_USD=0.50 AI_EVAL_MODE=propose AI_EVAL_MATRIX=core \
 *     pnpm --filter @keyif/api test:ai-live -- test/live/eval
 *
 * AI_EVAL_MATRIX=hard runs the E6 hard probes (`hard-briefs.json` on `hard-rooms/`, AI_EVAL_SPLIT ignored; never scored).
 * AI_EVAL_MATRIX=hardsuite runs the E9 hard suite (`hardsuite-briefs.json` on the frozen `hardsuite-rooms/`, 35 cells per repeat,
 * split `hard`, never scored); AI_EVAL_BRIEFS=c01,c16 narrows it. A database seeded before E9 lacks these rooms: run eval:db.
 * AI_EVAL_COMPARE_RUN / AI_EVAL_ANCHOR_RUN name earlier run ids under the same out root; the report prints the paired scoreAdj
 * deltas against them (AI-07 E6 non-inferiority against the previous accepted part and against the E6 anchor).
 * AI_EVAL_CAPTURE_LAYOUT=1 (AI-07 E9a) also writes each cell's chosen solve to `out/<runId>/layout-inputs/<cellKey>.json` (atomic)
 * and a `manifest.json` at the end, the corpus of `layout-replay.ts`. It changes nothing a cell does, so it is not in BEHAVIOUR_ENV.
 * Run the core and the hard capture runs on the same HEAD: the replay refuses to mix manifests of different code states.
 *
 * The mode knob is AI_EVAL_MODE, not MODE: vitest overwrites `process.env.MODE` with `test` before any test file loads.
 * Skipped (never failed) unless RUN_AI_LIVE=1, RUN_AI_EVAL=1 and AI_EVAL_DATABASE_URL are all set; throws at import when CI is set
 * (guard). The database is pinned by mechanism: DATABASE_URL is overwritten with the checked AI_EVAL_DATABASE_URL before any
 * config is read, only a local keyif_ai_eval* name passes, and `current_database()` is checked after connecting. No Nest
 * application context is built; services are constructed by hand. Nothing prints a key, prompt, brief or model output.
 */
const ENABLED = LIVE_ENABLED && process.env.RUN_AI_EVAL === '1' && !!process.env.AI_EVAL_DATABASE_URL;

const oneOf = <T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T => {
  if (value === undefined || value === '') return fallback;
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`eval: unexpected value for an AI_EVAL knob (${allowed.join('|')})`);
  return value as T;
};

interface Plan {
  mode: EvalMode; matrix: Matrix; split: Split | 'all'; repeat: number; reuseBrief: boolean; captureLayout: boolean; label: string; runId: string; cap: number;
  config: ReturnType<typeof buildConfig>; specs: ReturnType<typeof cellSpecs>; dir: string; catalogueHash: string;
}

function buildConfig(model: string, matrix: Matrix) {
  const git = gitState();
  const briefs = briefsHash(loadBriefsFile());
  const env = behaviourEnv(process.env);
  const parts = {
    headSha: git.headSha, diffHash: git.diffHash, env, promptHashes: promptHashes(), model, briefsHash: briefs, chunkMaxItems: CHUNK_MAX_ITEMS,
    ...(matrix === 'hard' ? { hardProbesHash: hardProbesHash() } : {}),
    ...(matrix === 'hardsuite' ? { hardSuiteHash: hardSuiteHash() } : {}),
  };
  return { hash: configHash(parts), diffStat: git.diffStat, ...parts };
}

const briefFilter = (): Set<string> | undefined => {
  const raw = process.env.AI_EVAL_BRIEFS?.trim();
  return raw ? new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)) : undefined;
};

function makePlan(): Plan {
  const db = parseEvalDatabaseUrl(process.env.AI_EVAL_DATABASE_URL);
  // Before anything reads config: dotenv never overrides a variable that is already set, so the dev .env cannot win.
  process.env.DATABASE_URL = db.url;
  const mode = oneOf<EvalMode>(process.env.AI_EVAL_MODE, ['candidates', 'propose'], 'propose');
  // AI-07 E10e-c: unset (or empty) means compact-first A3 is ON (production default); only `off` is accepted otherwise.
  oneOf<'off' | ''>(process.env.AI_EVAL_COMPACT, ['off', ''], '');
  if (process.env.AI_EVAL_CACHE_ONLY === '1' && mode !== 'candidates') throw new Error('eval: AI_EVAL_CACHE_ONLY=1 is for AI_EVAL_MODE=candidates only');
  const matrix = oneOf<Matrix>(process.env.AI_EVAL_MATRIX, MATRICES, 'core');
  const split = oneOf<Split | 'all'>(process.env.AI_EVAL_SPLIT, [...SPLITS, 'all'], 'all');
  const repeat = Math.max(1, Math.floor(Number(process.env.AI_EVAL_REPEAT ?? '1')) || 1);
  const model = process.env.AI_MODEL || 'claude-haiku-5-5';
  const config = buildConfig(model, matrix);
  const fixture = loadFixture();
  const catalogueHash = verifyFixtureHash(fixture);
  const runId = process.env.AI_EVAL_RUN_ID || `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${config.hash.slice(0, 7)}`;
  return {
    mode, matrix, split, repeat, reuseBrief: process.env.AI_EVAL_REUSE_BRIEF === '1', captureLayout: process.env.AI_EVAL_CAPTURE_LAYOUT === '1', label: process.env.AI_EVAL_LABEL ?? '', runId, cap: liveMaxUsd(), config,
    // AI_EVAL_BRIEFS=b01,b02 narrows a run to a few briefs (spot re-checks); unset runs the whole split.
    specs: (matrix === 'hard' ? hardCellSpecs(loadHardBriefs(), repeat)
      : matrix === 'hardsuite' ? hardCellSpecs(loadHardSuiteBriefs(), repeat)
        : cellSpecs(loadBriefsFile(), matrix, split, repeat))
      .filter((s) => !briefFilter() || briefFilter()!.has(s.brief.id)), dir: runDir(runId), catalogueHash,
  };
}

describe.skipIf(!ENABLED)('AI-07 eval: proposal pipeline over the fixture catalogue', () => {
  const plan = ENABLED ? makePlan() : (undefined as never as Plan);
  const fixture = ENABLED ? loadFixture() : undefined;
  const state: {
    ctx?: CellContext; prisma?: PrismaService; spent: number; done: Set<string>; aborted?: string; seen: Record<string, { effort: string; maxTokens: number }>;
    baselines: { label: string; runId: string; cells: CellResult[] }[];
    /** AI-07 E9c: `AI_EVAL_NOISE_RUNS` (comma-separated run ids): train runs of the same batch giving σ to a run without repeats. */
    noiseRuns: CellResult[][];
  } = { spent: 0, done: new Set(), seen: {}, baselines: [], noiseRuns: [] };
  const cellsFile = ENABLED ? join(plan.dir, 'cells.jsonl') : '';

  beforeAll(async () => {
    liveAi();
    // Compared runs are checked before any paid cell: a mistyped id or a mismatched baseline is an error, never an n=0 delta.
    const key = { mode: plan.mode, catalogueHash: plan.catalogueHash, briefsHash: plan.config.briefsHash, model: plan.config.model };
    for (const [label, runId] of [['previous', process.env.AI_EVAL_COMPARE_RUN], ['anchor', process.env.AI_EVAL_ANCHOR_RUN]] as const) {
      if (runId) state.baselines.push({ label, runId, cells: loadBaseline(runDir(runId), runId, key) });
    }
    for (const runId of (process.env.AI_EVAL_NOISE_RUNS ?? '').split(',').map((v) => v.trim()).filter(Boolean))
      state.noiseRuns.push(loadBaseline(runDir(runId), runId, key));
    const config = liveConfig();
    mkdirSync(join(plan.dir, 'renders'), { recursive: true });
    const prior = readCells(cellsFile);
    state.done = doneKeys(prior);
    state.spent = seedSpendFile(process.env.AI_LIVE_SPEND_FILE, prior);

    const prisma = new PrismaService(config);
    await prisma.$connect();
    const name = await verifyConnectedDatabase(async () => (await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database() AS current_database`)[0]?.current_database);
    expect(name.startsWith('keyif_ai_eval')).toBe(true);
    const stored = await prisma.systemSetting.findUnique({ where: { key: CATALOGUE_HASH_KEY } });
    if ((stored?.value as { hash?: string } | null)?.hash !== plan.catalogueHash) throw new Error('eval database does not match the committed catalogue fixture: run eval:db');
    const needed = evalRooms().filter((r) => plan.specs.some((s) => s.templateKey === r.key));
    const seeded = await prisma.room.findMany({ where: { id: { in: needed.map((r) => roomIdOf(r.key)) } }, select: { id: true, document: true } });
    const problems = roomSeedProblems(needed, new Map(seeded.map((r) => [r.id, r.document])));
    if (problems.length > 0) throw new Error(`eval database rooms do not match the committed rooms (${problems.join(', ')}): run eval:db`);
    state.prisma = prisma;

    const products = new ProductsService(prisma, config);
    const candidates = new CandidateQueryService(products);
    const designs = new DesignsService(prisma, {} as never, config, { forScene: async () => new Map() } as never, {} as never);
    const leases = new AiLeaseService(config, new MemoryLeaseStore());
    const rooms = new Map(evalRooms().map((r) => [r.key, { roomId: roomIdOf(r.key), room: r.document, name: r.name }]));

    // Warm-up: one cheap query per category so the first cells do not pay for cold connections inside the 5 s candidate phase.
    const anyRoom = rooms.get('living-room')!.room;
    for (const slug of CATEGORY_SLUGS) {
      const surface = SURFACE_CATEGORIES[slug];
      try {
        await candidates.candidatesFor({
          slotId: 'warm', category: slug, kind: surface ? 'SURFACE' : 'OBJECT', ...(surface ? { surfaceTarget: surface[0] } : {}), style: [], colour: [], material: [], priceMax: 1e9,
        }, { room: anyRoom, limit: 1, ...(slug === 'kapi' || slug === 'pencere' ? { openingId: anyRoom.openings.find((o) => o.type === (slug === 'kapi' ? 'DOOR' : 'WINDOW'))?.id, openingKind: slug === 'kapi' ? ('DOOR' as const) : ('WINDOW' as const) } : {}) });
      } catch { /* warm-up only */ }
    }

    const emptyStatic = new Set(categoryEmptyStatic(fixture!));
    state.ctx = {
      mode: plan.mode, reuseBrief: plan.reuseBrief, model: plan.config.model, configHash: plan.config.hash, catalogueHash: plan.catalogueHash, emptyStatic,
      rooms, candidates, products, catalog: designs as never, cache: new FileBriefCache(join(outRoot(), 'brief-cache')),
      wantRender: (spec) => plan.mode === 'propose' && (spec.brief.split === 'validation' || spec.brief.split === 'hard'),
      captureLayout: plan.captureLayout,
      // AI-20c: furnished-room cells start from an earlier run's applied proposal of the same brief and room (items + finishes).
      ...(() => {
        const from = process.env.AI_EVAL_FURNISH_FROM?.trim();
        const text = process.env.AI_EVAL_BRIEF_TEXT?.trim();
        if (!from) return text ? { briefText: text } : {};
        const scenes = new Map<string, SceneDocument>();
        for (const entry of loadCorpus([{ runId: from, dir: runDir(from) }]).entries) {
          const key = `${entry.cell.briefId}|${entry.cell.templateKey}`;
          const core = entry.capture.proposal?.core;
          if (!core || scenes.has(key)) continue;
          const { curtainRails: _rails, ...rest } = core.scene;
          scenes.set(key, { ...rest, items: entry.capture.result.scene.items, ...(entry.capture.result.scene.curtainRails ? { curtainRails: entry.capture.result.scene.curtainRails } : {}) });
        }
        if (scenes.size === 0) throw new Error(`eval: AI_EVAL_FURNISH_FROM=${from} has no captured proposal`);
        return {
          ...(text ? { briefText: text } : {}),
          working: (spec: { brief: { id: string }; templateKey: string }, roomId: string) => {
            const scene = scenes.get(`${spec.brief.id}|${spec.templateKey}`);
            return scene ? structuredClone({ ...scene, roomId }) : null;
          },
        };
      })(),
      // AI-15: the categories a designer note's IDEA may name, as the production service derives them (live products only).
      catalogueCategories: [...new Set(fixture!.products.filter((p) => p.status === 'ACTIVE').map((p) => p.category))].sort(),
      // AI-07 E10e-c: `AI_EVAL_CACHE_ONLY=1` never builds a path to the provider (a $0 run); `AI_EVAL_COMPACT=off` is the off arm.
      cacheOnly: process.env.AI_EVAL_CACHE_ONLY === '1',
      // AI-17b: `AI_EVAL_CHUNK_MAX_ITEMS` lowers (or raises) the relations chunk threshold for an A/B at n ~ 21-30.
      ...(() => {
        const chunk = evalChunkMaxItems(process.env.AI_EVAL_CHUNK_MAX_ITEMS);
        const options: PipelineOptions = {
          ...DEFAULT_OPTIONS, ...(process.env.AI_EVAL_COMPACT === 'off' ? { compactSelection: false } : {}), ...(chunk !== undefined ? { relationsChunkMaxItems: chunk } : {}),
        };
        return process.env.AI_EVAL_COMPACT === 'off' || chunk !== undefined ? { options } : {};
      })(),
      newRig: async () => {
        const usage = new RecordingUsage();
        return { usage, ai: new AiClient(config, usage as never, leases, memoryBudgets()), acquire: (subject) => leases.acquire(subject) };
      },
    };
  }, 120_000);

  afterAll(async () => { await state.prisma?.$disconnect(); });

  for (const spec of ENABLED ? plan.specs : []) {
    const key = cellKeyOf({ briefId: spec.brief.id, templateKey: spec.templateKey, configHash: plan.config.hash, catalogueHash: plan.catalogueHash, repeat: spec.repeat });
    // AI-17: deadline 80 s + grace + solve + scoring; the cell must not be cut by vitest first.
    it(`${spec.brief.id} x ${spec.templateKey} #${spec.repeat}`, { timeout: 150_000 }, async () => {
      if (state.done.has(key) || state.aborted) return;
      // The cap is never exceeded: a cell starts only when the pipeline's hard per-proposal ceiling still fits under it.
      if (!mayStartCell(state.spent, plan.cap)) { state.aborted = 'SPEND_CAP'; return; }
      // A re-run cell (after a resume) must never inherit an earlier capture of its key (review M2).
      removeCapture(plan.dir, key);
      const out = await runCell(state.ctx!, spec);
      // The capture goes first: a crash before the cell line leaves an orphan the replay ignores, never a cell without its input.
      if (out.layoutCapture) writeCapture(plan.dir, out.layoutCapture);
      appendFileSync(cellsFile, `${JSON.stringify(out.cell)}\n`);
      if (out.render) writeFileSync(join(plan.dir, 'renders', `${out.cell.cellKey}.txt`), out.render);
      // AI-15: the designer notes' text, for hand judging only (never in cells.jsonl, never scored).
      if (out.core?.notes?.length) {
        mkdirSync(join(plan.dir, 'notes'), { recursive: true });
        writeFileSync(join(plan.dir, 'notes', `${out.cell.cellKey}.json`), `${JSON.stringify({ briefId: out.cell.briefId, templateKey: out.cell.templateKey, notes: out.core.notes }, null, 2)}\n`);
      }
      // AI-20c: the existing-item suggestions (ids, actions, deltas and the display note), for hand judging only.
      if (out.core?.existingSuggestions?.length) {
        mkdirSync(join(plan.dir, 'existing'), { recursive: true });
        writeFileSync(join(plan.dir, 'existing', `${out.cell.cellKey}.json`), `${JSON.stringify({ briefId: out.cell.briefId, templateKey: out.cell.templateKey, suggestions: out.core.existingSuggestions }, null, 2)}\n`);
      }
      state.spent += out.cell.costUsd;
      state.done.add(key);
      Object.assign(state.seen, out.seen);
      if (out.cell.excludedReason === 'SPEND_CAP') state.aborted = 'SPEND_CAP';
    });
  }

  it('writes results.json and report.md and finds no hard-gate violation', { timeout: 60_000 }, async () => {
    const cells: CellResult[] = readCells(cellsFile);
    const emptyStatic = [...state.ctx!.emptyStatic].sort();
    const comparisons: RunComparison[] = state.baselines.flatMap((b) => compareRuns(b.label, b.runId, b.cells, cells, state.noiseRuns));
    const layoutComparisons = state.baselines.flatMap((b) => compareLayout(b.label, b.runId, b.cells, cells));
    if (plan.captureLayout) {
      const manifest = writeManifest(plan.dir, {
        runId: plan.runId, configHash: plan.config.hash, headSha: plan.config.headSha, diffHash: plan.config.diffHash, renderVersion: RENDER_VERSION,
        catalogueHash: plan.catalogueHash,
      });
      printTable('layout capture', [{ captures: manifest.count, bytes: manifest.bytes, orphans: manifest.orphans }]);
    }
    const results = buildResults({
      runId: plan.runId, label: plan.label, mode: plan.mode, matrix: plan.matrix, split: plan.split, repeat: plan.repeat,
      catalogue: { hash: plan.catalogueHash, products: fixture!.products.length, emptyCategories: fixture!.emptyCategories, categoryEmptyStatic: emptyStatic },
      config: {
        hash: plan.config.hash, diffHash: plan.config.diffHash, diffStat: plan.config.diffStat, headSha: plan.config.headSha, model: plan.config.model,
        effort: Object.fromEntries(Object.entries(state.seen).map(([k, v]) => [k, v.effort])), maxTokens: Object.fromEntries(Object.entries(state.seen).map(([k, v]) => [k, v.maxTokens])),
        env: { ...plan.config.env, AI_EVAL_MATRIX: plan.matrix, AI_EVAL_SPLIT: plan.split, AI_EVAL_REPEAT: String(plan.repeat) }, promptHashes: plan.config.promptHashes, briefsHash: plan.config.briefsHash,
        ...(plan.config.hardProbesHash ? { hardProbesHash: plan.config.hardProbesHash } : {}),
        ...(plan.config.hardSuiteHash ? { hardSuiteHash: plan.config.hardSuiteHash } : {}),
      },
      cells, cap: plan.cap, ...(state.aborted ? { aborted: state.aborted } : {}), ...(comparisons.length ? { comparisons } : {}),
      ...(layoutComparisons.length ? { layoutComparisons } : {}),
    });
    writeOutputs(plan.dir, results, plan.specs.length);
    const a = results.aggregates;
    printTable('eval run', [{ runId: plan.runId, mode: plan.mode, cells: a.cells.total - a.cells.excluded, expected: plan.specs.length, excluded: a.cells.excluded, spendUsd: Number(results.spend.usd.toFixed(4)), cap: plan.cap, comparable: results.comparable, aborted: state.aborted ?? '-' }]);
    printTable('scores', [{ score: Number(a.overall.score.toFixed(3)), scoreAdj: Number(a.overall.scoreAdj.toFixed(3)), essentialAdj: Number(a.overall.essentialCoverageAdj.toFixed(3)), slotAdj: Number(a.overall.slotCoverageAdj.toFixed(3)), layer: Number(a.overall.layerCoverage.toFixed(3)), budgetFit: Number(a.overall.budgetFit.toFixed(3)), failureRate: Number(a.failureRate.toFixed(3)), expectMetRate: a.expectMetRate ?? '-', hardGateViolations: a.hardGateViolations }]);
    printTable('NO_MATCH causes', Object.entries(a.noMatchByCause).map(([cause, count]) => ({ cause, count })));
    printTable('cost and latency', [{ costMeanUsd: Number(a.cost.mean.toFixed(5)), costP95Usd: Number(a.cost.p95.toFixed(5)), tokenCostMeanUsd: Number(a.cost.tokenCostMean.toFixed(5)), latencyP50Ms: Math.round(a.latency.p50), latencyP95Ms: Math.round(a.latency.p95), sigmaC: Number(results.noise.sigmaC.toFixed(4)) }]);
    expect(existsSync(join(plan.dir, 'results.json'))).toBe(true);
    expect(a.hardGateViolations).toBe(0);
  });
});
