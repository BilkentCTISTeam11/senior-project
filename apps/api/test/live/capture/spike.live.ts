import { LIVE_ENABLED, liveAi, liveMaxUsd, printTable, recordLiveSpend } from '../guard';
import Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isSpikeModel, spikeCostMicroUsd, spikeWorstCaseMicroUsd, type SpikeModel } from './pricing';
import { jsonOf } from '../../../src/ai/ai-plain-json';
import { blueprintTask, REFEREE_V2_SCHEMA, REFEREE_V2_VIEWS, refereeTask, refereeV2Of, refereeV2Task, repairTask, reviewOf, reviewTask, SCORE_SCHEMA, SYSTEM, type ProductFacts, type RefereeV2, type RefereeV2Score, type Review } from './prompts';
import { closeupsOfLooks, inputsHash, looksOf, refereeCalls, rescoreCellName, RUN_ID, sceneEngineStale, scoreSpreads, sourceCells, spreadCell, type SourceCell, type Spread } from './rescore';
import { appendLedger, cellTotals, estimatePromptTokens, invocationMicroUsd, ledgerMicroUsd, readLedger, spendRefusal, SpendStop, type LedgerEntry } from './spend';

/**
 * OC-01 spike (opt-in, paid, never in CI): photos + declared size → a model's blueprint → the worker builds and renders
 * it → the same model reviews and revises it → a fixed referee scores it blind. See docs/tasks/capture/OC-01-photo-model-spike.md.
 *
 *   env -u CI RUN_AI_LIVE=1 RUN_CAPTURE_SPIKE=1 AI_LIVE_MAX_USD=3 CAPTURE_SPIKE_DIR=<dir outside the repo> \
 *     pnpm --filter @keyif/api exec vitest run --config vitest.ai-live.config.ts test/live/capture
 *
 * Give the path to vitest itself, as above. `pnpm ... test:ai-live -- test/live/capture` passes the `--` on; vitest
 * then ignores the path and runs EVERY live suite of the repository, paid ones included.
 *
 * CAPTURE_SPIKE_DIR holds one folder per product (`spec.json`, `prepared/` from `photo-model prepare`, optionally a
 * `reference.glb` that faces +Z). Everything the spike writes goes to `<dir>/_spike/`.
 *
 * Money: `calls.jsonl` there is the ledger of every billed call of every run in that directory, and
 * CAPTURE_SPIKE_CAP_USD (default 30) caps its total. AI_LIVE_MAX_USD caps this invocation (the guard's default of
 * 0.10 lets no call through). Both are checked before a call is sent, with the call's worst case added.
 *
 * Resuming: each answer is written to disk as it arrives and read back on the next run, so a cell that was stopped
 * (a limit, a timeout, Ctrl-C) pays for nothing twice. A finished cell writes `done.json` and is skipped; a cell that
 * failed for a reason of its own writes it too, with `failure` — delete the file to try that cell again.
 *
 * Knobs: CAPTURE_SPIKE_RUN (run id, default run-1), CAPTURE_SPIKE_PRODUCTS and CAPTURE_SPIKE_MODELS (comma lists),
 * CAPTURE_SPIKE_REFEREE (a model, or `none`), CAPTURE_SPIKE_ROUNDS (1-4, default 3), CAPTURE_SPIKE_EFFORT,
 * CAPTURE_SPIKE_SURFACE (`on` by default: swatches and the front photo are built and reviewed; `off` builds plain colours).
 * The setting is written to `<run>/run.json` with the first cell; a run is continued only with the same setting.
 *
 * Rescore mode (OC-01c step A): with CAPTURE_SPIKE_RESCORE=<run,run,...> nothing above runs. Instead every cell of
 * those earlier runs that has a `done.json` (narrowed by CAPTURE_SPIKE_PRODUCTS and, when given, CAPTURE_SPIKE_MODELS)
 * has the draft of its best round built again with today's builder, into `<run>/<product>/rescore/<sourceRun>/<model>/`,
 * with one close-up render per look of the product's `looks.json`. The referee then scores it
 * CAPTURE_SPIKE_REFEREE_CALLS times (1-5, default 3), back to back, on the composed looks and one sheet of renders,
 * and answers with `score`, `layout`, `detail` and `materials`. `rescore.json` holds the values, their median and
 * range. A rescore run needs a CAPTURE_SPIKE_RUN of its own: `run.json` records the mode and the two never mix.
 * Each answer is stored as `referee-v2-<n>.json` with a hash of what it was made from, and a cell with a
 * `rescore.json` is skipped: to ask again, delete that file and the answers that should be asked again.
 *
 * Before anything is paid for, in either mode: the scene engine's build must not be older than its blueprint
 * sources (`pnpm --filter @keyif/scene-engine build`), because the worker and the prompt read the built code.
 */
const env = process.env;
const ENABLED = LIVE_ENABLED && env.RUN_CAPTURE_SPIKE === '1' && Boolean(env.CAPTURE_SPIKE_DIR);
const REPO = resolve(__dirname, '../../../../..');
const ROOT = resolve(env.CAPTURE_SPIKE_DIR ?? '.');
const SPIKE = join(ROOT, '_spike');
const LEDGER = join(SPIKE, 'calls.jsonl');
const RUN = RUN_ID.test(env.CAPTURE_SPIKE_RUN ?? '') ? env.CAPTURE_SPIKE_RUN! : 'run-1';
const RUN_DIR = join(SPIKE, RUN);
const WORKER = join(REPO, 'apps', 'worker');
const list = (value: string | undefined) => (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
const MODELS = list(env.CAPTURE_SPIKE_MODELS ?? 'claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5');
const REFEREE = env.CAPTURE_SPIKE_REFEREE ?? 'claude-opus-5-5';
const ROUNDS = Math.max(1, Math.min(4, Math.round(Number(env.CAPTURE_SPIKE_ROUNDS ?? '3')) || 3));
const EFFORTS = ['low', 'medium', 'high'] as const;
type Effort = (typeof EFFORTS)[number];
const EFFORT = EFFORTS.find((effort) => effort === env.CAPTURE_SPIKE_EFFORT) ?? 'high';
/** The referee is the same for every cell, so its scores compare: one model, one effort. */
const REFEREE_EFFORT: Effort = 'medium';
const capUsd = Number(env.CAPTURE_SPIKE_CAP_USD);
const CAP_MICRO_USD = (env.CAPTURE_SPIKE_CAP_USD && Number.isFinite(capUsd) && capUsd >= 0 ? capUsd : 30) * 1_000_000;
/** With surfaces on, what the model asked for is built and reviewed; a plain variant is built beside it for comparison. */
const SURFACE_SETTING = env.CAPTURE_SPIKE_SURFACE === 'off' ? 'off' : 'on';
const SURFACE = ['--swatch', SURFACE_SETTING, '--front-photo', SURFACE_SETTING];
/** The earlier runs whose stored drafts are scored again; empty in the ordinary mode. */
const RESCORE = list(env.CAPTURE_SPIKE_RESCORE);
const MODE = RESCORE.length > 0 ? 'rescore' : 'build';
const REFEREE_CALLS = refereeCalls(env.CAPTURE_SPIKE_REFEREE_CALLS);
/** Why nothing may run (the scene engine's build is older than its sources), or null. */
const STALE = ENABLED ? sceneEngineStale(REPO) : null;
/** One product × model: a blueprint call, up to four reviews, two referee calls and the builds between them. */
const CELL_MS = 40 * 60_000;
const BUILD_TOKENS = 24_000;
const SCORE_TOKENS = 6_000;
/** A review at or above this needs no further round. */
const GOOD_ENOUGH = 90;
const VIEWS = [
  ['front', 'front'],
  ['front_left', 'front-left'],
  ['front_right', 'front-right'],
  ['left', 'left side'],
  ['top_front', 'from above the front'],
  ['back_left', 'back-left'],
] as const;

const findProducts = (): string[] => {
  const wanted = list(env.CAPTURE_SPIKE_PRODUCTS);
  return readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !/^[._]/.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(ROOT, name, 'spec.json')) && existsSync(join(ROOT, name, 'prepared', 'index.json')))
    .filter((name) => wanted.length === 0 || wanted.includes(name))
    .sort();
};
const products = ENABLED && existsSync(ROOT) ? findProducts() : [];

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const codes = (value: unknown): string[] => (Array.isArray(value) ? value.map((item) => String((item as { code?: unknown }).code ?? '')) : []);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Books a call: the ledger first, then the guard's count of this invocation. The guard's own stop is not thrown here,
 * because the answer that was just paid for is still wanted; the check before the next call refuses instead. */
const charge = (entry: LedgerEntry) => {
  appendLedger(LEDGER, entry);
  try { recordLiveSpend(entry.costMicroUsd); } catch { /* refused before the next call */ }
};

/** The worker CLI in a child process that sees no key: only what a shell tool needs. */
function worker(args: string[], signal: AbortSignal): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/photo-model/cli.ts', ...args], {
      cwd: WORKER,
      signal,
      env: { PATH: env.PATH ?? '', HOME: env.HOME ?? '', TMPDIR: env.TMPDIR ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString(); });
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(`photo-model ${args[0]} failed: ${err.trim().split('\n').pop() ?? code}`));
      try { done(JSON.parse(out.trim().split('\n').pop() ?? '') as Record<string, unknown>); }
      catch { fail(new Error(`photo-model ${args[0]} printed no result`)); }
    });
  });
}

type Content = Anthropic.ContentBlockParam[];
const text = (value: string): Anthropic.TextBlockParam => ({ type: 'text', text: value });
const image = (bytes: Buffer, type: 'image/jpeg' | 'image/png', cache = false): Anthropic.ImageBlockParam => ({
  type: 'image',
  source: { type: 'base64', media_type: type, data: bytes.toString('base64') },
  ...(cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
});
/** The reference photos, each named by its index; the cache breakpoint sits on the last one. */
const photoBlocks = (photos: Buffer[]): Content => photos.flatMap((photo, i) => [text(`Photo ${i}`), image(photo, 'image/jpeg', i === photos.length - 1)]);
const renderBlocks = (dir: string): Content => [
  text('Renders of the current model:'),
  ...VIEWS.flatMap(([file, label]) => [text(`Render: ${label}`), image(readFileSync(join(dir, `${file}.png`)), 'image/png')]),
];
/** Images whose size is known and is not a photo's: the composed looks and the sheet of renders. */
const SIZES = new WeakMap<Anthropic.ImageBlockParam, { width: number; height: number }>();
const sizedImage = (bytes: Buffer, size: { width: number; height: number }, cache = false): Anthropic.ImageBlockParam => {
  const block = image(bytes, 'image/jpeg', cache);
  SIZES.set(block, size);
  return block;
};
/** What a prompt holds, for the reserve: photos are JPEG, renders PNG, and an image of a known size counts by its pixels. */
const promptTokens = (content: Content): number => {
  const images = content.filter((block): block is Anthropic.ImageBlockParam => block.type === 'image');
  const plain = images.filter((block) => !SIZES.has(block));
  return estimatePromptTokens({
    textChars: SYSTEM.length + content.reduce((n, block) => n + (block.type === 'text' ? block.text.length : 0), 0),
    photos: plain.filter((block) => block.source.type === 'base64' && block.source.media_type === 'image/jpeg').length,
    renders: plain.filter((block) => block.source.type === 'base64' && block.source.media_type === 'image/png').length,
    images: images.flatMap((block) => SIZES.get(block) ?? []),
  });
};

interface Session { client: Anthropic; signal: AbortSignal; product: string; cell: string }

const retryable = (error: unknown) =>
  error instanceof Anthropic.APIConnectionError || (error instanceof Anthropic.APIError && (error.status === 429 || (error.status ?? 0) >= 500));

/**
 * One call. Its worst case is checked against both limits before it is sent, and what it cost is booked after.
 * Returns the parsed answer, or null for a refusal, a cut-off answer or text that is not JSON: those are results.
 */
async function ask(session: Session, role: string, round: number, model: SpikeModel, content: Content, schema: Record<string, unknown> | null, maxTokens: number, effort: Effort): Promise<{ json: unknown; entry: LedgerEntry }> {
  // Checked again before every call: the sources may have been edited while the run was under way. Like a spend
  // limit, it leaves the cell open instead of writing a failure down.
  const stale = sceneEngineStale(REPO);
  if (stale) throw new SpendStop(stale);
  const reserve = spikeWorstCaseMicroUsd(model, promptTokens(content), maxTokens);
  const refusal = spendRefusal({
    ledgerMicroUsd: ledgerMicroUsd(readLedger(LEDGER)),
    capMicroUsd: CAP_MICRO_USD,
    invocationMicroUsd: invocationMicroUsd(env.AI_LIVE_SPEND_FILE),
    invocationCapMicroUsd: liveMaxUsd() * 1_000_000,
    reserveMicroUsd: reserve,
  });
  if (refusal) throw new SpendStop(refusal);
  session.signal.throwIfAborted();
  const base = { at: new Date().toISOString(), run: RUN, product: session.product, cell: session.cell, model, role, round };
  const send = () =>
    session.client.messages
      .stream(
        {
          model,
          max_tokens: maxTokens,
          system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content }],
          // A schema makes the answer a structured output; without one the answer is plain JSON (see SCORE_SCHEMA).
          output_config: { effort, ...(schema ? { format: { type: 'json_schema' as const, schema } } : {}) },
        },
        { signal: session.signal },
      )
      .finalMessage();
  const started = Date.now();
  let answer: Anthropic.Message;
  try {
    try {
      answer = await send();
    } catch (error) {
      if (!retryable(error) || session.signal.aborted) throw error;
      await new Promise((wait) => setTimeout(wait, 20_000));
      answer = await send();
    }
  } catch (error) {
    const failed = error instanceof Anthropic.APIError ? `${error.status ?? 'connection'}` : error instanceof Error ? error.name : 'error';
    // A request the API refused outright (4xx) was not billed. Anything else may have been: book its worst case.
    const refused = error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 400 && error.status < 500;
    charge({ ...base, servedBy: null, stop: null, refusal: null, inputTokens: 0, outputTokens: 0, thinkingTokens: null, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: refused ? 0 : reserve, ms: Date.now() - started, failed });
    throw error;
  }
  const usage = {
    inputTokens: answer.usage.input_tokens,
    outputTokens: answer.usage.output_tokens,
    cacheWriteTokens: answer.usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: answer.usage.cache_read_input_tokens ?? 0,
  };
  const entry: LedgerEntry = {
    ...base,
    servedBy: answer.model,
    stop: answer.stop_reason,
    refusal: answer.stop_reason === 'refusal' ? answer.stop_details?.category ?? 'uncategorised' : null,
    ...usage,
    thinkingTokens: answer.usage.output_tokens_details?.thinking_tokens ?? null,
    costMicroUsd: spikeCostMicroUsd(model, usage),
    ms: Date.now() - started,
  };
  charge(entry);
  let json: unknown = null;
  if (answer.stop_reason === 'end_turn') {
    const texts = answer.content.filter((block): block is Anthropic.TextBlock => block.type === 'text');
    json = jsonOf(texts.map((block) => block.text).join(''));
  }
  return { json, entry };
}

interface RoundResult {
  round: number;
  built: boolean;
  issues: string[];
  validation: string[];
  triangles: number;
  bytes: number;
  buildMs: number;
  renderMs: number;
  /** The builder model's own score of this round; null when it gave no usable review. */
  score: number | null;
  verdict: string | null;
  reviewIssues: number;
  /** Against `reference.glb`, when the product has one; `box*` is a plain box of the declared size. */
  iou: number | null;
  frontDepthCm: number | null;
  boxIou: number | null;
  boxFrontDepthCm: number | null;
}

interface CellResult {
  run: string;
  product: string;
  model: string;
  effort: string;
  rounds: RoundResult[];
  /** The round with the best own score (the later one on a tie). */
  best: number;
  /** The fixed referee's blind scores of the first and of the best round. */
  referee: { model: string; first: number | null; best: number | null } | null;
  noteTr: string;
  uncertain: unknown;
  /** Zero-token steps that did not work (scoring against the reference, the variants); the cell is still valid. */
  notes: string[];
  calls: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  /** Time spent waiting for the model, from the ledger. */
  seconds: number;
  failure?: string;
}

function loadProduct(product: string): { dir: string; facts: ProductFacts; photos: Buffer[]; reference: string | null } {
  const dir = join(ROOT, product);
  const facts = readJson(join(dir, 'spec.json')) as ProductFacts;
  const index = readJson(join(dir, 'prepared', 'index.json')) as { file: string }[];
  const reference = join(dir, 'reference.glb');
  return { dir, facts, photos: index.map((entry) => readFileSync(join(dir, 'prepared', entry.file))), reference: existsSync(reference) ? reference : null };
}

const sizeArgs = (facts: ProductFacts) => [String(facts.width), String(facts.depth), String(facts.height)];

/** A stored answer of an earlier run, or a new one that is stored before it is used. */
async function remembered<T>(path: string, make: () => Promise<T>): Promise<T> {
  if (existsSync(path)) return readJson(path) as T;
  const value = await make();
  writeJson(path, value);
  return value;
}

/**
 * A run has one mode and one surface setting. A resumed cell is built again but keeps its stored reviews and scores,
 * and those describe the builds of the setting they were made with. A rescore run and a build run lay their results
 * out differently and are summed up differently, so they never share a run id. Runs made before the rescore mode
 * existed have no mode in their `run.json`: they are build runs.
 */
function claimRun(): void {
  const path = join(RUN_DIR, 'run.json');
  if (existsSync(path)) {
    const stored = readJson(path) as { surface?: unknown; mode?: unknown };
    const mode = stored.mode ?? 'build';
    if (mode !== MODE)
      throw new Error(`run ${RUN} is a ${String(mode)} run and this is a ${MODE} run: give a new CAPTURE_SPIKE_RUN`);
    if (stored.surface !== SURFACE_SETTING)
      throw new Error(`run ${RUN} was made with CAPTURE_SPIKE_SURFACE=${String(stored.surface)}: continue it with that setting, or give a new CAPTURE_SPIKE_RUN`);
    return;
  }
  if (existsSync(RUN_DIR) && readdirSync(RUN_DIR).length > 0)
    throw new Error(`run ${RUN} has results but no run.json (its surface setting is unknown): give a new CAPTURE_SPIKE_RUN`);
  mkdirSync(RUN_DIR, { recursive: true });
  writeJson(path, { surface: SURFACE_SETTING, mode: MODE, ...(MODE === 'rescore' ? { sources: RESCORE, referee: REFEREE, refereeEffort: REFEREE_EFFORT } : {}) });
}

async function runCell(session: Session, model: SpikeModel): Promise<CellResult> {
  const { dir, facts, photos, reference } = loadProduct(session.product);
  const out = join(RUN_DIR, session.product, model);
  mkdirSync(join(out, 'round-0'), { recursive: true });
  const prefix = photoBlocks(photos);
  const result: CellResult = {
    run: RUN, product: session.product, model, effort: EFFORT, rounds: [], best: 0, referee: null, noteTr: '', uncertain: null, notes: [],
    calls: 0, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, cacheReadTokens: 0, costUsd: 0, seconds: 0,
  };
  const finish = (failure?: string): CellResult => {
    Object.assign(result, cellTotals(readLedger(LEDGER), RUN, session.product, model));
    if (failure) result.failure = failure;
    writeJson(join(out, 'done.json'), result);
    return result;
  };
  /** A zero-token step that may fail without costing the cell its paid answers. */
  const optional = async <T>(label: string, step: () => Promise<T>): Promise<T | null> => {
    try { return await step(); } catch (error) {
      if (session.signal.aborted) throw error;
      result.notes.push(`${label}: ${message(error)}`);
      return null;
    }
  };

  // The first draft: null means the model refused or was cut off, which ends the cell as a result.
  const first = await remembered<{ draft: unknown; why: string | null }>(join(out, 'round-0', 'answer.json'), async () => {
    const answer = await ask(session, 'blueprint', 0, model, [...prefix, text(blueprintTask(facts))], null, BUILD_TOKENS, EFFORT);
    return { draft: answer.json, why: answer.json === null ? (answer.entry.refusal ? `refusal (${answer.entry.refusal})` : answer.entry.stop) : null };
  });
  if (first.draft === null) return finish(`blueprint: ${first.why}`);
  let draft: unknown = first.draft;
  result.uncertain = (draft as { uncertain?: unknown }).uncertain ?? null;

  const reviews: (Review | null)[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const roundDir = join(out, `round-${round}`);
    mkdirSync(roundDir, { recursive: true });
    writeJson(join(roundDir, 'draft.json'), draft);
    const build = await worker(['build', dir, join(roundDir, 'draft.json'), roundDir, ...SURFACE], session.signal);
    const built = build.ok === true;
    const ms = (build.ms ?? {}) as { build?: unknown; render?: unknown };
    const row: RoundResult = {
      round, built, issues: codes(build.issues), validation: codes(build.validation), triangles: number(build.triangles) ?? 0,
      bytes: number(build.bytes) ?? 0, buildMs: number(ms.build) ?? 0, renderMs: number(ms.render) ?? 0,
      score: null, verdict: null, reviewIssues: 0, iou: null, frontDepthCm: null, boxIou: null, boxFrontDepthCm: null,
    };
    if (built && reference) {
      const score = await optional(`round ${round} score`, () => worker(['score', join(roundDir, 'model.glb'), reference, ...sizeArgs(facts)], session.signal));
      const box = (score?.box ?? {}) as { iou?: unknown; frontDepthCm?: unknown };
      row.iou = number(score?.iou);
      row.frontDepthCm = number(score?.frontDepthCm);
      row.boxIou = number(box.iou);
      row.boxFrontDepthCm = number(box.frontDepthCm);
    }
    const last = round === ROUNDS - 1;
    const report = { notes: build.notes, issues: build.issues, validation: build.validation, bounds: build.bounds, swatches: build.swatches, frontPhoto: build.frontPhoto };
    // Every review is asked the same way, so the rounds share a cache; the last round is told there is nothing to revise.
    const review = built || !last
      ? await remembered<Review | null>(join(roundDir, 'review.json'), async () => {
          const content = built ? [...prefix, ...renderBlocks(roundDir), text(reviewTask(facts, draft, report, !last))] : [...prefix, text(repairTask(facts, draft, report))];
          const answer = await ask(session, built ? 'review' : 'repair', round, model, content, null, BUILD_TOKENS, EFFORT);
          return reviewOf(answer.json);
        })
      : null;
    reviews.push(review);
    if (review) {
      row.score = built ? review.score : 0;
      row.verdict = review.verdict;
      row.reviewIssues = review.issues.length;
    }
    result.rounds.push(row);
    // Stop when the model is satisfied, has nothing to change, or its last change made things worse.
    const previous = result.rounds[round - 1]?.score ?? null;
    if (last || !review || review.revised === null || (built && (review.verdict === 'accept' || review.score >= GOOD_ENOUGH))) break;
    if (built && previous !== null && review.score < previous - 5) break;
    draft = review.revised;
  }

  const scored = result.rounds.filter((row) => row.built && row.score !== null);
  if (scored.length === 0) return finish('no round was both built and reviewed');
  result.best = scored.reduce((best, row) => (row.score! >= best.score! ? row : best)).round;
  result.noteTr = reviews[result.best]?.noteTr ?? '';
  const bestDir = join(out, `round-${result.best}`);

  // The same blueprint with measured colours, and without any photo on it: no tokens, for a person to compare.
  await optional('variant-sampled', () => worker(['build', dir, join(bestDir, 'draft.json'), join(out, 'variant-sampled'), ...SURFACE, '--colour', 'sampled'], session.signal));
  await optional('variant-plain', () => worker(['build', dir, join(bestDir, 'draft.json'), join(out, 'variant-plain'), '--swatch', 'off', '--front-photo', 'off'], session.signal));

  if (isSpikeModel(REFEREE)) {
    const referee = REFEREE;
    const judge = (round: number): Promise<number | null> =>
      remembered<{ score: number | null }>(join(out, `round-${round}`, 'referee.json'), async () => {
        const answer = await ask(session, 'referee', round, referee, [...prefix, ...renderBlocks(join(out, `round-${round}`)), text(refereeTask(facts))], SCORE_SCHEMA, SCORE_TOKENS, REFEREE_EFFORT);
        return { score: reviewOf(answer.json)?.score ?? null };
      }).then((stored) => stored.score);
    const firstScore = result.rounds[0]?.built ? await judge(0) : null;
    result.referee = { model: referee, first: firstScore, best: result.best === 0 ? firstScore : await judge(result.best) };
  }
  return finish();
}

interface Anchors { product: string; referee: string; box: number | null; reference: number | null; costUsd: number }

/** What the referee gives a plain box of the declared size, and the reference model when there is one. */
async function runAnchors(session: Session, referee: SpikeModel): Promise<Anchors> {
  const { facts, photos, reference } = loadProduct(session.product);
  const out = join(RUN_DIR, session.product, '_anchors');
  const prefix = photoBlocks(photos);
  const judge = async (name: string, source: string): Promise<number | null> => {
    const dir = join(out, name);
    await worker(['render', source, dir, ...sizeArgs(facts)], session.signal);
    const stored = await remembered<{ score: number | null }>(join(dir, 'referee.json'), async () => {
      const answer = await ask(session, `anchor-${name}`, 0, referee, [...prefix, ...renderBlocks(dir), text(refereeTask(facts))], SCORE_SCHEMA, SCORE_TOKENS, REFEREE_EFFORT);
      return { score: reviewOf(answer.json)?.score ?? null };
    });
    return stored.score;
  };
  const anchors: Anchors = { product: session.product, referee, box: await judge('box', 'box'), reference: reference ? await judge('reference', reference) : null, costUsd: 0 };
  anchors.costUsd = cellTotals(readLedger(LEDGER), RUN, session.product, 'anchors').costUsd;
  writeJson(join(out, 'done.json'), anchors);
  return anchors;
}

interface RescoreResult {
  run: string;
  sourceRun: string;
  product: string;
  model: string;
  /** The round of the source cell whose draft was built again. */
  sourceRound: number;
  /** What the first referee gave that round in the source run (six renders, one score), for comparison. */
  sourceReferee: number | null;
  referee: string;
  refereeEffort: string;
  /** The hash every stored answer of this cell carries (looks, draft, photos, task, schema, referee). */
  inputs: string;
  looks: string[];
  /** What today's builder said of the stored draft. */
  build: { issues: string[]; validation: string[]; triangles: number };
  scores: Record<RefereeV2Score, Spread>;
  answers: (RefereeV2 | null)[];
  calls: number;
  cacheReadTokens: number;
  costUsd: number;
  seconds: number;
}

interface StoredRefereeV2 { inputs: string; answer: RefereeV2 | null; stop: string | null; refusal: string | null }
interface LooksOutput { looks?: { id?: unknown; file?: unknown; width?: unknown; height?: unknown }[]; sheet?: { file?: unknown; width?: unknown; height?: unknown } }

/**
 * One stored draft, built again and scored by the referee with sub-scores. No builder call: the only paid calls are
 * the referee's, each stored as it arrives.
 */
async function runRescore(session: Session, cell: SourceCell, referee: SpikeModel): Promise<RescoreResult> {
  const { dir, facts, photos } = loadProduct(cell.product);
  const looksPath = join(dir, 'looks.json');
  if (!existsSync(looksPath)) throw new Error(`${cell.product} has no looks.json: write the product's looks before it can be rescored (see photo-model/looks.ts)`);
  const looksText = readFileSync(looksPath, 'utf8');
  const looks = looksOf(JSON.parse(looksText));
  const source = join(SPIKE, cell.sourceRun, cell.product, cell.model);
  const sourceDone = readJson(join(source, 'done.json')) as { best?: unknown; referee?: { best?: unknown } | null };
  const sourceRound = number(sourceDone.best);
  const draftPath = sourceRound === null ? null : join(source, `round-${sourceRound}`, 'draft.json');
  if (sourceRound === null || !draftPath || !existsSync(draftPath)) throw new Error(`${cell.sourceRun}/${cell.product}/${cell.model} has no draft of a best round to build again`);
  const draftText = readFileSync(draftPath, 'utf8');

  // a. Today's builder on the stored draft, with one close-up per look.
  const out = join(RUN_DIR, cell.product, 'rescore', cell.sourceRun, cell.model);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'draft.json'), draftText);
  writeJson(join(out, 'closeups.json'), closeupsOfLooks(looks));
  const build = await worker(['build', dir, join(out, 'draft.json'), out, ...SURFACE, '--closeups', join(out, 'closeups.json')], session.signal);
  if (build.ok !== true) throw new Error(`the stored draft does not build today: ${JSON.stringify(build.notes ?? build.issues ?? null).slice(0, 300)}`);

  // b. Photo crop beside render close-up per look, and the six overall renders as one sheet.
  const composed = (await worker(['looks', dir, out, out], session.signal)) as LooksOutput;
  const size = (item: { width?: unknown; height?: unknown } | undefined) => ({ width: number(item?.width) ?? Number.NaN, height: number(item?.height) ?? Number.NaN });
  const lookBlocks = looks.flatMap((look) => {
    const made = composed.looks?.find((item) => item.id === look.id);
    if (!made || made.file !== `look-${look.id}.jpg`) throw new Error(`photo-model looks did not make the look "${look.id}"`);
    return [text(`Look ${look.id}: ${look.what}`), sizedImage(readFileSync(join(out, made.file)), size(made))];
  });
  if (composed.sheet?.file !== 'sheet-renders.jpg') throw new Error('photo-model looks did not make the sheet of renders');
  const half = REFEREE_V2_VIEWS.length / 2;
  const content: Content = [
    ...photoBlocks(photos),
    ...lookBlocks,
    text(`Overall renders of the model on one sheet, three by two. Top row, left to right: ${REFEREE_V2_VIEWS.slice(0, half).join(', ')}. Bottom row, left to right: ${REFEREE_V2_VIEWS.slice(half).join(', ')}.`),
    // The second breakpoint: the calls of one model follow each other at once and differ in nothing, so the later
    // ones read the looks and the sheet from the cache as well as the photos.
    sizedImage(readFileSync(join(out, 'sheet-renders.jpg')), size(composed.sheet), true),
    text(refereeV2Task(facts)),
  ];

  // c. The referee, several times back to back. An answer made from other inputs is never taken for this cell's.
  const inputs = inputsHash({ referee, effort: REFEREE_EFFORT, task: refereeV2Task(facts), schema: REFEREE_V2_SCHEMA, looks: looksText, draft: draftText, surface: SURFACE_SETTING, photos });
  const answers: (RefereeV2 | null)[] = [];
  for (let n = 1; n <= REFEREE_CALLS; n++) {
    const path = join(out, `referee-v2-${n}.json`);
    const stored = await remembered<StoredRefereeV2>(path, async () => {
      const answer = await ask(session, 'referee-v2', n, referee, content, REFEREE_V2_SCHEMA, SCORE_TOKENS, REFEREE_EFFORT);
      return { inputs, answer: refereeV2Of(answer.json), stop: answer.entry.stop, refusal: answer.entry.refusal };
    });
    if (stored.inputs !== inputs)
      throw new Error(`${path} was made from other inputs (the looks, the draft, the photos, the task or the referee changed since): give a new CAPTURE_SPIKE_RUN`);
    answers.push(stored.answer);
  }

  // d. The values, their median and their range.
  const result: RescoreResult = {
    run: RUN, sourceRun: cell.sourceRun, product: cell.product, model: cell.model, sourceRound, sourceReferee: number(sourceDone.referee?.best), referee, refereeEffort: REFEREE_EFFORT, inputs,
    looks: looks.map((look) => look.id),
    build: { issues: codes(build.issues), validation: codes(build.validation), triangles: number(build.triangles) ?? 0 },
    scores: scoreSpreads(answers),
    answers,
    ...(({ calls, cacheReadTokens, costUsd, seconds }) => ({ calls, cacheReadTokens, costUsd, seconds }))(cellTotals(readLedger(LEDGER), RUN, cell.product, rescoreCellName(cell))),
  };
  writeJson(join(out, 'rescore.json'), result);
  return result;
}

const open = (product: string, cell: string): { session: Session; stop: () => void } => {
  const ai = liveAi();
  const controller = new AbortController();
  // The cell ends itself before vitest would: an abandoned test would go on spending.
  const timer = setTimeout(() => controller.abort(new Error('cell time limit')), CELL_MS - 60_000);
  // No silent retries: each attempt is one booked call.
  const client = new Anthropic({ apiKey: ai.key, baseURL: ai.baseUrl, maxRetries: 0, timeout: 15 * 60_000 });
  return { session: { client, signal: controller.signal, product, cell }, stop: () => clearTimeout(timer) };
};

// With a stale build nothing else is even listed: the one test below fails and says what to do.
describe.skipIf(!ENABLED || STALE === null)('OC-01 spike preflight', () => {
  it('has a scene-engine build that is not older than its blueprint sources', () => {
    throw new Error(STALE ?? 'preflight');
  });
});

describe.skipIf(!ENABLED || STALE !== null || MODE !== 'build')('OC-01 photo-model spike', () => {
  it('keeps its data outside the repository, finds products and prices every model before spending anything', () => {
    expect(ROOT === REPO || ROOT.startsWith(REPO + sep), `CAPTURE_SPIKE_DIR must not be inside the repository (${REPO})`).toBe(false);
    expect(products.length, `no product folders with spec.json and prepared/ under ${ROOT}`).toBeGreaterThan(0);
    for (const model of [...MODELS, ...(REFEREE === 'none' ? [] : [REFEREE])]) expect(isSpikeModel(model), `no price for ${model}`).toBe(true);
  });

  for (const product of products) {
    for (const model of MODELS) {
      it(`${product} × ${model}`, async () => {
        if (!isSpikeModel(model)) throw new Error(`no price for ${model}`);
        const done = join(RUN_DIR, product, model, 'done.json');
        if (existsSync(done)) return;
        // Before the try: a wrong setting is not this cell's failure and is not written down as one.
        claimRun();
        const { session, stop } = open(product, model);
        try {
          const result = await runCell(session, model);
          expect(result.failure, result.failure).toBeUndefined();
        } catch (error) {
          // A limit or a stop leaves the cell open, with its paid answers on disk, to be continued. Anything else is
          // the cell's own failure: it is written down so that the next run does not pay for the same failure again.
          if (!(error instanceof SpendStop) && !session.signal.aborted && !existsSync(done)) {
            writeJson(done, { run: RUN, product, model, effort: EFFORT, rounds: [], failure: message(error), ...cellTotals(readLedger(LEDGER), RUN, product, model) });
          }
          throw error;
        } finally {
          stop();
        }
      }, CELL_MS);
    }
    it.skipIf(!isSpikeModel(REFEREE))(`${product} × anchors`, async () => {
      if (!isSpikeModel(REFEREE) || existsSync(join(RUN_DIR, product, '_anchors', 'done.json'))) return;
      claimRun();
      const { session, stop } = open(product, 'anchors');
      try {
        await runAnchors(session, REFEREE);
      } finally {
        stop();
      }
    }, CELL_MS);
  }

  afterAll(() => {
    if (!existsSync(RUN_DIR)) return;
    const cells: CellResult[] = [];
    const anchors: Anchors[] = [];
    for (const product of readdirSync(RUN_DIR, { withFileTypes: true })) {
      if (!product.isDirectory()) continue;
      for (const name of readdirSync(join(RUN_DIR, product.name))) {
        const done = join(RUN_DIR, product.name, name, 'done.json');
        if (!existsSync(done)) continue;
        if (name === '_anchors') anchors.push(readJson(done) as Anchors);
        else cells.push(readJson(done) as CellResult);
      }
    }
    const spentUsd = ledgerMicroUsd(readLedger(LEDGER)) / 1e6;
    writeJson(join(RUN_DIR, 'summary.json'), { run: RUN, spentUsd, capUsd: CAP_MICRO_USD / 1e6, cells, anchors });
    const fixed = (value: number | null | undefined, digits: number) => (value === null || value === undefined ? null : value.toFixed(digits));
    printTable(
      `OC-01 spike ${RUN}`,
      cells.map((cell) => {
        const best = cell.rounds.find((row) => row.round === cell.best);
        const anchor = anchors.find((a) => a.product === cell.product);
        return {
          product: cell.product,
          model: cell.model.replace('claude-', ''),
          rounds: cell.rounds.length,
          own: best?.score ?? null,
          refFirst: cell.referee?.first ?? null,
          refBest: cell.referee?.best ?? null,
          refBox: anchor?.box ?? null,
          refReal: anchor?.reference ?? null,
          iou: fixed(best?.iou, 3),
          boxIou: fixed(best?.boxIou, 3),
          depthCm: fixed(best?.frontDepthCm, 1),
          boxDepthCm: fixed(best?.boxFrontDepthCm, 1),
          cacheRead: cell.cacheReadTokens ?? null,
          usd: fixed(cell.costUsd, 3),
          sec: cell.seconds ?? null,
          fail: cell.failure ?? null,
        };
      }),
    );
    printTable('OC-01 spend', [{ ledgerUsd: spentUsd.toFixed(3), capUsd: (CAP_MICRO_USD / 1e6).toFixed(2), thisRunLimitUsd: liveMaxUsd().toFixed(2) }]);
  });
});

const rescoreCells = ENABLED && MODE === 'rescore' && existsSync(SPIKE) ? sourceCells(SPIKE, RESCORE, products, env.CAPTURE_SPIKE_MODELS ? MODELS : null) : [];

describe.skipIf(!ENABLED || STALE !== null || MODE !== 'rescore')('OC-01c rescore of stored drafts', () => {
  const outOf = (cell: SourceCell) => join(RUN_DIR, cell.product, 'rescore', cell.sourceRun, cell.model);

  it('keeps its data outside the repository, names runs that exist, finds cells to score and has a price for the referee', () => {
    expect(ROOT === REPO || ROOT.startsWith(REPO + sep), `CAPTURE_SPIKE_DIR must not be inside the repository (${REPO})`).toBe(false);
    for (const source of RESCORE) {
      expect(RUN_ID.test(source) && existsSync(join(SPIKE, source, 'run.json')), `CAPTURE_SPIKE_RESCORE names ${source}, which is not a run under ${SPIKE}`).toBe(true);
      expect(source, 'a rescore run needs a CAPTURE_SPIKE_RUN of its own, not that of a run it scores').not.toBe(RUN);
    }
    expect(rescoreCells.length, `no cell with a done.json in ${RESCORE.join(', ')} for the chosen products and models`).toBeGreaterThan(0);
    expect(isSpikeModel(REFEREE), `no price for the referee ${REFEREE}`).toBe(true);
  });

  for (const cell of rescoreCells) {
    it(`${cell.sourceRun} › ${cell.product} × ${cell.model}`, async () => {
      if (!isSpikeModel(REFEREE)) throw new Error(`no price for the referee ${REFEREE}`);
      if (cell.sourceRun === RUN) throw new Error('a rescore run needs a CAPTURE_SPIKE_RUN of its own');
      if (existsSync(join(outOf(cell), 'rescore.json'))) return;
      claimRun();
      const { session, stop } = open(cell.product, rescoreCellName(cell));
      try {
        const result = await runRescore(session, cell, REFEREE);
        const unusable = result.answers.filter((answer) => answer === null).length;
        expect(unusable, `${unusable} of ${result.answers.length} referee calls gave no usable answer`).toBe(0);
      } finally {
        stop();
      }
    }, CELL_MS);
  }

  afterAll(() => {
    if (!existsSync(RUN_DIR)) return;
    // Every rescored cell of this run, also those of an earlier invocation with other sources.
    const folders = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name)) : []);
    const results = folders(RUN_DIR)
      .flatMap((product) => folders(join(product, 'rescore')))
      .flatMap(folders)
      .map((cell) => join(cell, 'rescore.json'))
      .filter((path) => existsSync(path))
      .sort()
      .map((path) => readJson(path) as RescoreResult);
    const spentUsd = ledgerMicroUsd(readLedger(LEDGER)) / 1e6;
    writeJson(join(RUN_DIR, 'rescore-summary.json'), { run: RUN, sources: RESCORE, spentUsd, capUsd: CAP_MICRO_USD / 1e6, cells: results });
    printTable(
      `OC-01c rescore ${RUN} (median, and the range when the calls differ)`,
      results.map((result) => ({
        source: result.sourceRun,
        product: result.product,
        model: result.model.replace('claude-', ''),
        round: result.sourceRound,
        calls: result.answers.length,
        refereeV1: result.sourceReferee,
        score: spreadCell(result.scores.score),
        layout: spreadCell(result.scores.layout),
        detail: spreadCell(result.scores.detail),
        materials: spreadCell(result.scores.materials),
        cacheRead: result.cacheReadTokens,
        usd: result.costUsd.toFixed(3),
        sec: result.seconds,
      })),
    );
    printTable('OC-01 spend', [{ ledgerUsd: spentUsd.toFixed(3), capUsd: (CAP_MICRO_USD / 1e6).toFixed(2), thisRunLimitUsd: liveMaxUsd().toFixed(2) }]);
  });
});
