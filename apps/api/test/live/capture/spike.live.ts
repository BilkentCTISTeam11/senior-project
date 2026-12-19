import { LIVE_ENABLED, liveAi, liveMaxUsd, printTable, recordLiveSpend } from '../guard';
import Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isSpikeModel, spikeCostMicroUsd, spikeWorstCaseMicroUsd, type SpikeModel } from './pricing';
import { jsonOf } from '../../../src/ai/ai-plain-json';
import { armDraftOf, draftDiff, type DraftLayer } from '../../../src/photo-model/draft-diff';
import { armOutcome, builderCallOf, builderInputsHash, experimentArms, experimentCellName, layerCell, layerCounts, medianDeltas, runSettingsMismatch, textHash, type ArmOutcome, type BuilderArm, type BuilderCall, type ExperimentArm } from './experiment';
import sharp from 'sharp';
import { barsToCylinders, checkConnections, countProblems, draftGeometry, frameAnswerOf, frameLandmarks, frameLayerCondition, frameStyle, landmarkMapSvg, metalMaterials, replaceFrame, scanLandmarks, statedCountsOf, type EndCheck, type EqualLegs, type FrameAnswer, type FrameLayerSkip, type FramePolyline, type Landmark, type ScanLandmarks, type ScanMeasureJson, type StatedCounts } from '../../../src/photo-model/frame';
import { estimatePromptTokens } from '../../../src/photo-model/image-budget';
import { blueprintTask, FRAME_SCHEMA, frameFixTask, frameTask, modelQuestionsOf, ownerReviseTask, type OwnerPoint, repairTask, SYSTEM, type ProductFacts } from '../../../src/photo-model/prompts';
import { detailTask, FRAME_CHECK_SCHEMA, frameCheckTask, LOOKS_EVIDENCE_NOTE, ownerFeedbackOf, ownerReviewTask, REFEREE_V2_SCHEMA, REFEREE_V2_VIEWS, refereeTask, refereeV2Of, refereeV2Task, reviewOf, reviewTask, SCORE_SCHEMA, type RefereeV2, type RefereeV2Score, type Review } from './spike-prompts';
import { closeupsOfLooks, hashInputs, inputsHash, looksOf, refereeCalls, rescoreCellName, RUN_ID, sceneEngineStale, scoreSpreads, sourceCells, spreadCell, type LookRef, type SourceCell, type Spread } from './rescore';
import { appendLedger, cellTotals, invocationMicroUsd, ledgerMicroUsd, readLedger, spendRefusal, SpendStop, type LedgerEntry } from './spend';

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
 * CAPTURE_SPIKE_REVIEW=off (OC-10a part 4: the job runs no review) asks for no review of a round that was built: the
 * cell is the first draft and its build, and a draft that does not build is still sent back once (CAPTURE_SPIKE_ROUNDS
 * of at least 2). CAPTURE_SPIKE_QUESTIONS=on asks for the `questions` list beside the draft (spec D7); what the lenient
 * reader keeps of it is written to `round-0/questions.json`. Both are recorded in `run.json` when set.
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
 * Experiment mode (OC-01c step B): with CAPTURE_SPIKE_EXPERIMENT=<run,run,...> neither of the above runs. Every cell
 * of those earlier runs that has a `done.json` (narrowed as in the rescore mode) starts from the draft of its ROUND 0
 * and is taken through these arms, each in `<run>/<product>/experiment/<sourceRun>/<model>/<arm>/`:
 *   stored  the draft as it is, built with today's builder and one close-up per look (no builder call);
 *   review  one call of the cell's model: today's review with a revision, shown the composed looks and the sheet of
 *           renders of the stored build instead of six separate renders;
 *   detail  one call of the cell's model with the same evidence and the detail-only task;
 *   cheap   only with CAPTURE_SPIKE_EXPERIMENT_CHEAP_MODEL=<model>: that model's own first blueprint from the photos.
 * An arm's answer is taken whole and built. When a review or a detail step gives no draft, one that does not build,
 * or one that differs in nothing, the arm is `changed: false` and its scores are those of the stored build. The second
 * referee scores every build as in the rescore mode, and `diff.json` lists every field in which an arm's draft differs
 * from the stored one, by layer. `experiment.json` (per cell) and `experiment-summary.json` hold the result. Builder
 * answers are stored as `answer.json` with a hash of what they were made from; a cell with an `experiment.json` is
 * skipped. An experiment run needs a CAPTURE_SPIKE_RUN of its own, and it is continued only with the settings in its
 * `run.json` (sources, cheap model, effort, referee, referee calls, the system prompt).
 *
 * Revise mode (the owner's feedback): with CAPTURE_SPIKE_REVISE=<run> and CAPTURE_SPIKE_FEEDBACK_FILE=<path> none of the
 * above runs. Every cell of that run (narrowed as in the rescore mode) has the draft of its best round built again with
 * today's builder and its looks composed, into `<run>/<product>/<model>/source/`. Then one call of the cell's model gets
 * the photos, the looks, the sheet of renders, that draft and the owner's numbered corrections (the feedback file:
 * `{"points": [{"tr": ..., "en"?: ...}]}`), and answers with what it saw and measured for each correction, the corrected
 * draft and its questions (`round-0/answer.json`, built into `round-0/`). One review by the same model with the same kind of evidence of
 * that build follows (`round-0/review.json`; not with CAPTURE_SPIKE_REVIEW=off); when it revises, its draft is built into `round-1/` and the cell stops.
 * `done.json` names the last built round as `best`, so a rescore run can score it. Answers are stored with a hash of
 * what they were made from; a revise run is continued only with its source, feedback, effort and system prompt.
 *
 * Frame mode (OC-11, the hybrid route's frame layer; any product since OC-10a part 4): with CAPTURE_SPIKE_FRAME=<run>
 * none of the above runs. Every cell of that run (narrowed as in the rescore mode) has the draft of its best round built
 * again, with its looks when the product has a `looks.json`, into `<run>/<product>/<model>/source/`. The product's phone
 * scan (`<product>/scan/model.glb`; with CAPTURE_SPIKE_SCAN=reference a product without one is measured on its
 * `reference.glb` instead, which `done.json` records) is measured by the worker (`photo-model scan`, into `scan/`): its
 * feet, its wide floor contacts and the pieces its slices trace become named landmarks, with points on the draft's
 * rings and solid parts where the engine builds them (`landmarks.json`, drawn in `landmark-map.png`). A draft needs no
 * ring. Where the frame layer's condition does not hold (spec D4: no frame of thin bars, no scan, a scan whose
 * landmarks may not be used or that shows fewer than three feet) no call is made: the draft is built as it is into
 * `round-0/` and `done.json` says why and whether the frame is unmeasured. Otherwise one call of the cell's model gets
 * the photos, the map and the landmarks (and, only with CAPTURE_SPIKE_FRAME_EVIDENCE=looks, the frame looks before the
 * map, as the spike first did; the job sends the photos and the map), with the corrections and stated counts of
 * CAPTURE_SPIKE_FEEDBACK_FILE when it names one (`{"points": [{"tr": ..., "en"?: ...}], "counts"?: {"legs": n,
 * "ringBars": {"<ring name as in the landmarks>": n}, "straightBars": ["<bar id>"]}}`; a file may hold counts alone),
 * and answers with the frame as bars between landmarks, rounded where they bend, and its questions
 * (`round-0/answer.json`, `round-0/questions.json`). `frame.ts` turns the bars into cylinders and part rings in place
 * of the draft's frame (everything else stays) and checks in code that every end of every bar touches the floor, a
 * ring, a solid part or another bar, and that the stated counts hold; what fails is sent back once with the measured
 * gaps (`round-0/fix.json`), and a frame that still fails is built to look at and fails the cell. The frame is built
 * into `round-0/`. Only with CAPTURE_SPIKE_FRAME_CHECK=on, one check by the same model, asked only about the frame,
 * with the frame looks and the map with the bars on it (`round-0/check.json`; it needs a `looks.json`); a correction
 * that passes the connection check is built into `round-1/` and the cell stops. `done.json` names the last built round
 * as `best`, so a rescore run can score it. Answers are stored with a hash of what they were made from.
 *
 * Before anything is paid for, in every mode: the scene engine's build must not be older than its blueprint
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
/** The earlier runs whose first answers the experiment starts from; empty in the other modes. */
const EXPERIMENT = list(env.CAPTURE_SPIKE_EXPERIMENT);
/** The earlier run whose best drafts the owner's feedback revises, and the feedback file; null in the other modes. */
const REVISE = env.CAPTURE_SPIKE_REVISE?.trim() || null;
const FEEDBACK_FILE = env.CAPTURE_SPIKE_FEEDBACK_FILE?.trim() || null;
/** The earlier run whose best drafts get a new frame from landmarks; null in the other modes. */
const FRAME = env.CAPTURE_SPIKE_FRAME?.trim() || null;
/** Frame mode: whether the same model checks the built frame against the photos (`on`) or not (`off`, the default since OC-10a part 4: the job has no such step). */
const FRAME_CHECK = env.CAPTURE_SPIKE_FRAME_CHECK === 'on' ? 'on' : 'off';
/** Frame mode: what the frame call sees after the photos: the landmark map alone (`map`, as the job) or the frame looks before it (`looks`). */
const FRAME_EVIDENCE = env.CAPTURE_SPIKE_FRAME_EVIDENCE === 'looks' ? 'looks' : 'map';
/** Frame mode: `reference` measures a product that has no phone scan on its `reference.glb` (a clean model standing in for a scan). */
const SCAN_FALLBACK = env.CAPTURE_SPIKE_SCAN === 'reference' ? 'reference' : 'none';
/** Build mode: `off` asks for no review of a built round (the job runs none). */
const REVIEW = env.CAPTURE_SPIKE_REVIEW === 'off' ? 'off' : 'on';
/** Build mode: `on` asks for the questions list beside the draft (spec D7). */
const QUESTIONS = env.CAPTURE_SPIKE_QUESTIONS === 'on' ? 'on' : 'off';
/** A run has one mode. Asking for two is refused before anything else runs. */
const MODE =
  [RESCORE.length > 0, EXPERIMENT.length > 0, REVISE !== null, FRAME !== null].filter(Boolean).length > 1
    ? 'conflict'
    : FRAME !== null
      ? 'frame'
      : REVISE !== null
      ? 'revise'
      : EXPERIMENT.length > 0
        ? 'experiment'
        : RESCORE.length > 0
          ? 'rescore'
          : 'build';
/** The text of the feedback file, read once; null when there is none (the revise suite then says so). */
const FEEDBACK_TEXT = (MODE === 'revise' || MODE === 'frame') && FEEDBACK_FILE && existsSync(FEEDBACK_FILE) ? readFileSync(FEEDBACK_FILE, 'utf8') : null;
/** The experiment's fourth arm: a cheaper model's own first blueprint. Null: the arm is left out. */
const CHEAP_MODEL = env.CAPTURE_SPIKE_EXPERIMENT_CHEAP_MODEL?.trim() || null;
const REFEREE_CALLS = refereeCalls(env.CAPTURE_SPIKE_REFEREE_CALLS);
/** Why nothing may run (the scene engine's build is older than its sources), or null. */
const STALE = ENABLED ? sceneEngineStale(REPO) : null;
/** One product × model: a blueprint call, up to four reviews, two referee calls and the builds between them. */
const CELL_MS = 40 * 60_000;
const BUILD_TOKENS = 24_000;
/** A step after the first answer: a review or a detail step of the experiment (OC-01c, "Cost and time"). */
const STEP_TOKENS = 12_000;
/** The review after the owner's revision: a review and a complete blueprint, with room for thinking at high effort. */
const REVIEW_TOKENS = 32_000;
/** The frame layer's answer and its check: bars in the landmark language, with room for thinking at high effort. */
const FRAME_TOKENS = 32_000;
/** The revision after corrections: the plan and a complete blueprint (spec part 0: 1.25 × the most tokens seen). */
const REVISE_TOKENS = 32_000;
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
/** What a reviewer is told of a build: what the program adjusted, dropped or doubted, and how much of the box is filled. */
const reportOf = (build: Record<string, unknown>) => ({ notes: build.notes, issues: build.issues, validation: build.validation, bounds: build.bounds, swatches: build.swatches, frontPhoto: build.frontPhoto });

/** A stored answer of an earlier run, or a new one that is stored before it is used. */
async function remembered<T>(path: string, make: () => Promise<T>): Promise<T> {
  if (existsSync(path)) return readJson(path) as T;
  const value = await make();
  writeJson(path, value);
  return value;
}

/** What `run.json` holds beside the surface and the mode: the settings that decide what the run's stored answers mean. */
const runSettings = (): Record<string, unknown> =>
  MODE === 'experiment'
    ? { sources: EXPERIMENT, cheapModel: CHEAP_MODEL, effort: EFFORT, referee: REFEREE, refereeEffort: REFEREE_EFFORT, refereeCalls: REFEREE_CALLS, prompts: textHash(SYSTEM) }
    : MODE === 'rescore'
      ? { sources: RESCORE, referee: REFEREE, refereeEffort: REFEREE_EFFORT }
      : MODE === 'revise'
        ? { source: REVISE, feedback: textHash(FEEDBACK_TEXT ?? ''), effort: EFFORT, prompts: textHash(SYSTEM), ...(REVIEW === 'off' ? { review: 'off' } : {}) }
        : MODE === 'frame'
          ? { source: FRAME, effort: EFFORT, prompts: textHash(SYSTEM), feedback: FEEDBACK_TEXT === null ? null : textHash(FEEDBACK_TEXT), check: FRAME_CHECK, evidence: FRAME_EVIDENCE, scan: SCAN_FALLBACK }
          : { ...(REVIEW === 'off' ? { review: 'off' } : {}), ...(QUESTIONS === 'on' ? { questions: 'on' } : {}) };

/**
 * A run has one mode and one surface setting. A resumed cell is built again but keeps its stored reviews and scores,
 * and those describe the builds of the setting they were made with. A build run, a rescore run and an experiment run
 * lay their results out differently and are summed up differently, so they never share a run id. Runs made before the
 * rescore mode existed have no mode in their `run.json`: they are build runs. An experiment run is also continued only
 * with the settings it was started with: its cells are compared with each other, and a finished cell is not asked again.
 */
function claimRun(): void {
  const path = join(RUN_DIR, 'run.json');
  if (existsSync(path)) {
    const stored = readJson(path) as Record<string, unknown>;
    const mode = stored.mode ?? 'build';
    if (mode !== MODE)
      throw new Error(`run ${RUN} is a ${String(mode)} run and this is a ${MODE} run: give a new CAPTURE_SPIKE_RUN`);
    if (stored.surface !== SURFACE_SETTING)
      throw new Error(`run ${RUN} was made with CAPTURE_SPIKE_SURFACE=${String(stored.surface)}: continue it with that setting, or give a new CAPTURE_SPIKE_RUN`);
    const mismatch = MODE === 'experiment' || MODE === 'revise' || MODE === 'frame' || (MODE === 'build' && (REVIEW === 'off' || QUESTIONS === 'on' || 'review' in stored || 'questions' in stored)) ? runSettingsMismatch(stored, runSettings()) : null;
    if (mismatch) throw new Error(`run ${RUN} ${mismatch}: continue it with its own settings, or give a new CAPTURE_SPIKE_RUN`);
    return;
  }
  if (existsSync(RUN_DIR) && readdirSync(RUN_DIR).length > 0)
    throw new Error(`run ${RUN} has results but no run.json (its surface setting is unknown): give a new CAPTURE_SPIKE_RUN`);
  mkdirSync(RUN_DIR, { recursive: true });
  writeJson(path, { surface: SURFACE_SETTING, mode: MODE, ...runSettings() });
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
    const answer = await ask(session, 'blueprint', 0, model, [...prefix, text(blueprintTask(facts, { questions: QUESTIONS === 'on' }))], null, BUILD_TOKENS, EFFORT);
    return { draft: answer.json, why: answer.json === null ? (answer.entry.refusal ? `refusal (${answer.entry.refusal})` : answer.entry.stop) : null };
  });
  if (first.draft === null) return finish(`blueprint: ${first.why}`);
  let draft: unknown = first.draft;
  result.uncertain = (draft as { uncertain?: unknown }).uncertain ?? null;
  if (QUESTIONS === 'on') {
    // The questions are beside the draft, not part of it: what the lenient reader keeps is stored, and the draft goes on without them.
    const { questions: asked, ...rest } = draft as Record<string, unknown>;
    writeJson(join(out, 'round-0', 'questions.json'), { asked: asked ?? null, kept: modelQuestionsOf(draft) });
    draft = rest;
  }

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
    const report = reportOf(build);
    // Every review is asked the same way, so the rounds share a cache; the last round is told there is nothing to revise.
    // Without the review (the job's way) a built round is the cell's result; a draft that does not build is still sent back.
    if (REVIEW === 'off' && built) {
      result.rounds.push(row);
      break;
    }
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

  const scored = result.rounds.filter((row) => row.built && (row.score !== null || REVIEW === 'off'));
  if (scored.length === 0) return finish(REVIEW === 'off' ? 'no round was built' : 'no round was both built and reviewed');
  result.best = REVIEW === 'off' ? scored[scored.length - 1]!.round : scored.reduce((best, row) => (row.score! >= best.score! ? row : best)).round;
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

/** The fixed looks of a product: the text of its `looks.json`, which goes into every hash, and what it says. */
function productLooks(dir: string, product: string): { looksText: string; looks: LookRef[] } {
  const looksPath = join(dir, 'looks.json');
  if (!existsSync(looksPath)) throw new Error(`${product} has no looks.json: write the product's looks before it can be rescored (see photo-model/looks.ts)`);
  const looksText = readFileSync(looksPath, 'utf8');
  return { looksText, looks: looksOf(JSON.parse(looksText)) };
}

/**
 * Today's builder on a draft, with one close-up render per look, into `out`. The worker's report is returned as it
 * is: `ok` says whether there is a model.
 */
async function buildWithCloseups(signal: AbortSignal, productDir: string, draftText: string, out: string, looks: readonly LookRef[]): Promise<Record<string, unknown>> {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'draft.json'), draftText);
  writeJson(join(out, 'closeups.json'), closeupsOfLooks(looks));
  return worker(['build', productDir, join(out, 'draft.json'), out, ...SURFACE, '--closeups', join(out, 'closeups.json')], signal);
}

/**
 * The images that follow the photos when a build is looked at closely: per look the photo crop beside the render
 * close-up of the build in `out`, and the six overall renders as one sheet. Each image is counted by its pixels.
 */
async function lookEvidence(signal: AbortSignal, productDir: string, out: string, looks: readonly LookRef[]): Promise<Content> {
  const composed = (await worker(['looks', productDir, out, out], signal)) as LooksOutput;
  const size = (item: { width?: unknown; height?: unknown } | undefined) => ({ width: number(item?.width) ?? Number.NaN, height: number(item?.height) ?? Number.NaN });
  const lookBlocks = looks.flatMap((look) => {
    const made = composed.looks?.find((item) => item.id === look.id);
    if (!made || made.file !== `look-${look.id}.jpg`) throw new Error(`photo-model looks did not make the look "${look.id}"`);
    return [text(`Look ${look.id}: ${look.what}`), sizedImage(readFileSync(join(out, made.file)), size(made))];
  });
  if (composed.sheet?.file !== 'sheet-renders.jpg') throw new Error('photo-model looks did not make the sheet of renders');
  const half = REFEREE_V2_VIEWS.length / 2;
  return [
    ...lookBlocks,
    text(`Overall renders of the model on one sheet, three by two. Top row, left to right: ${REFEREE_V2_VIEWS.slice(0, half).join(', ')}. Bottom row, left to right: ${REFEREE_V2_VIEWS.slice(half).join(', ')}.`),
    // The second breakpoint: the calls of one model follow each other at once and differ in nothing before it, so
    // the later ones read the looks and the sheet from the cache as well as the photos.
    sizedImage(readFileSync(join(out, 'sheet-renders.jpg')), size(composed.sheet), true),
  ];
}

interface Scored { inputs: string; answers: (RefereeV2 | null)[] }

/**
 * The second referee on one build, several times back to back; each answer is stored in `out` as it arrives, with a
 * hash of what it was made from. An answer made from other inputs is never taken for this build's.
 */
async function refereeV2Calls(session: Session, referee: SpikeModel, product: { facts: ProductFacts; photos: Buffer[] }, evidence: Content, out: string, made: { looksText: string; draftText: string }): Promise<Scored> {
  const task = refereeV2Task(product.facts);
  const content: Content = [...photoBlocks(product.photos), ...evidence, text(task)];
  const inputs = inputsHash({ referee, effort: REFEREE_EFFORT, task, schema: REFEREE_V2_SCHEMA, looks: made.looksText, draft: made.draftText, surface: SURFACE_SETTING, photos: product.photos });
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
  return { inputs, answers };
}

/**
 * One stored draft, built again and scored by the referee with sub-scores. No builder call: the only paid calls are
 * the referee's, each stored as it arrives.
 */
async function runRescore(session: Session, cell: SourceCell, referee: SpikeModel): Promise<RescoreResult> {
  const { dir, facts, photos } = loadProduct(cell.product);
  const { looksText, looks } = productLooks(dir, cell.product);
  const source = join(SPIKE, cell.sourceRun, cell.product, cell.model);
  const sourceDone = readJson(join(source, 'done.json')) as { best?: unknown; referee?: { best?: unknown } | null };
  const sourceRound = number(sourceDone.best);
  const draftPath = sourceRound === null ? null : join(source, `round-${sourceRound}`, 'draft.json');
  if (sourceRound === null || !draftPath || !existsSync(draftPath)) throw new Error(`${cell.sourceRun}/${cell.product}/${cell.model} has no draft of a best round to build again`);
  const draftText = readFileSync(draftPath, 'utf8');

  // a. Today's builder on the stored draft, with one close-up per look.
  const out = join(RUN_DIR, cell.product, 'rescore', cell.sourceRun, cell.model);
  const build = await buildWithCloseups(session.signal, dir, draftText, out, looks);
  if (build.ok !== true) throw new Error(`the stored draft does not build today: ${JSON.stringify(build.notes ?? build.issues ?? null).slice(0, 300)}`);

  // b. Photo crop beside render close-up per look, and the six overall renders as one sheet.
  const evidence = await lookEvidence(session.signal, dir, out, looks);

  // c. The referee, several times back to back.
  const { inputs, answers } = await refereeV2Calls(session, referee, { facts, photos }, evidence, out, { looksText, draftText });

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

interface StoredBuilderAnswer { inputs: string; json: unknown; call: BuilderCall }

interface ArmResult extends ArmOutcome {
  arm: ExperimentArm;
  /** The model that wrote this arm's draft. */
  model: string;
  /** The second referee's scores of `scoredBuild`; null when there is no build to score. */
  scores: Record<RefereeV2Score, Spread> | null;
  /** Each median minus the stored arm's: the paired difference inside this cell. */
  vsStored: Record<RefereeV2Score, number | null>;
  answers: (RefereeV2 | null)[];
  /** The hash the referee's stored answers carry; null when the arm has none of its own. */
  inputs: string | null;
  /** How many fields differ from the stored draft, by layer (the list is in the arm's `diff.json`); null without a draft. */
  diff: Record<DraftLayer, number> | null;
  /** The arm's one builder call; null for the stored arm. */
  call: BuilderCall | null;
  /** What the review arm's answer said of the stored build. */
  review: { score: number; verdict: string; issues: number } | null;
  /** What today's builder said of this arm's own draft; null when no draft was built. */
  build: { ok: boolean; issues: string[]; validation: string[]; triangles: number } | null;
}

interface ExperimentResult {
  run: string;
  sourceRun: string;
  product: string;
  model: string;
  cheapModel: string | null;
  effort: string;
  referee: string;
  refereeEffort: string;
  refereeCalls: number;
  looks: string[];
  arms: ArmResult[];
  calls: number;
  costUsd: number;
  seconds: number;
}

const experimentRoot = (cell: SourceCell) => join(RUN_DIR, cell.product, 'experiment', cell.sourceRun, cell.model);

/**
 * OC-01c step B. One stored cell's first answer through the arms: as stored, an unrestricted review with close looks,
 * a detail-only step, and (when asked for) a cheaper model's own first answer. Each arm costs at most one builder
 * call; every build is then scored by the second referee. Every paid answer is stored as it arrives.
 */
async function runExperiment(session: Session, cell: SourceCell, model: SpikeModel, referee: SpikeModel, cheap: SpikeModel | null): Promise<ExperimentResult> {
  const { dir, facts, photos } = loadProduct(cell.product);
  const { looksText, looks } = productLooks(dir, cell.product);
  // The experiment starts from the first answer, not from the best round: the arms are what could have come next.
  const draftPath = join(SPIKE, cell.sourceRun, cell.product, cell.model, 'round-0', 'draft.json');
  if (!existsSync(draftPath)) throw new Error(`${cell.sourceRun}/${cell.product}/${cell.model} has no round-0 draft to start from`);
  const storedText = readFileSync(draftPath, 'utf8');
  const storedDraft: unknown = JSON.parse(storedText);
  const arms = experimentArms(cheap !== null);
  const builderArms = arms.filter((arm): arm is BuilderArm => arm !== 'stored');
  const dirOf = (arm: ExperimentArm) => join(experimentRoot(cell), arm);
  const sessionOf = (arm: ExperimentArm): Session => ({ ...session, cell: experimentCellName(cell, arm) });
  const by = (arm: ExperimentArm): SpikeModel => (arm === 'cheap' && cheap ? cheap : model);

  // 1. The stored draft with today's builder, and its looks. Without this build there is nothing to compare with.
  const storedBuild = await buildWithCloseups(session.signal, dir, storedText, dirOf('stored'), looks);
  if (storedBuild.ok !== true) throw new Error(`the stored draft does not build today: ${JSON.stringify(storedBuild.notes ?? storedBuild.issues ?? null).slice(0, 300)}`);
  const builds: Partial<Record<ExperimentArm, Record<string, unknown>>> = { stored: storedBuild };
  const evidence: Partial<Record<ExperimentArm, Content>> = { stored: await lookEvidence(session.signal, dir, dirOf('stored'), looks) };
  const draftTexts: Partial<Record<ExperimentArm, string>> = { stored: storedText };
  const report = reportOf(storedBuild);

  // 2. The builder calls, back to back: the review and the detail step differ only in the task, so the second reads
  // the photos, the looks and the sheet from the cache the first one wrote.
  const prefix = photoBlocks(photos);
  const closeLook: Content = [...prefix, ...evidence.stored!];
  const requests: Record<BuilderArm, { content: Content; task: string; maxTokens: number; looks: string | null; draft: string | null }> = {
    review: { content: closeLook, task: `${LOOKS_EVIDENCE_NOTE}\n\n${reviewTask(facts, storedDraft, report, true)}`, maxTokens: STEP_TOKENS, looks: looksText, draft: storedText },
    detail: { content: closeLook, task: `${LOOKS_EVIDENCE_NOTE}\n\n${detailTask(facts, storedDraft, report)}`, maxTokens: STEP_TOKENS, looks: looksText, draft: storedText },
    // Exactly the first call of the ordinary flow, by another model.
    cheap: { content: prefix, task: blueprintTask(facts), maxTokens: BUILD_TOKENS, looks: null, draft: null },
  };
  const answered: Partial<Record<BuilderArm, StoredBuilderAnswer>> = {};
  for (const arm of builderArms) {
    const { content, task, maxTokens, looks: seenLooks, draft: seenDraft } = requests[arm];
    const inputs = builderInputsHash({ arm, model: by(arm), effort: EFFORT, maxTokens, task, looks: seenLooks, draft: seenDraft, surface: SURFACE_SETTING, photos });
    mkdirSync(dirOf(arm), { recursive: true });
    const path = join(dirOf(arm), 'answer.json');
    const stored = await remembered<StoredBuilderAnswer>(path, async () => {
      const answer = await ask(sessionOf(arm), `experiment-${arm}`, 0, by(arm), [...content, text(task)], null, maxTokens, EFFORT);
      return { inputs, json: answer.json, call: builderCallOf(answer.entry) };
    });
    if (stored.inputs !== inputs)
      throw new Error(`${path} was made from other inputs (the looks, the stored draft, its build report, the photos, the task, the model or the effort changed since): give a new CAPTURE_SPIKE_RUN`);
    answered[arm] = stored;
  }

  // 3. Each answer's draft, taken whole: what differs from the stored draft, and its own build and looks. No tokens.
  const outcomes: Partial<Record<ExperimentArm, ArmOutcome>> = { stored: armOutcome('stored', { hasDraft: true, built: true, differences: 0 }) };
  const diffs: Partial<Record<ExperimentArm, Record<DraftLayer, number>>> = {};
  for (const arm of builderArms) {
    const draft = armDraftOf(arm, answered[arm]!.json);
    const differences = draft ? draftDiff(storedDraft, draft) : [];
    if (draft) {
      diffs[arm] = layerCounts(differences);
      writeJson(join(dirOf(arm), 'diff.json'), { against: 'stored', counts: diffs[arm], differences });
    }
    // A draft that differs in nothing is the stored model: it is not built a second time.
    if (draft && (arm === 'cheap' || differences.length > 0)) {
      draftTexts[arm] = `${JSON.stringify(draft, null, 2)}\n`;
      builds[arm] = await buildWithCloseups(session.signal, dir, draftTexts[arm], dirOf(arm), looks);
      if (builds[arm].ok === true) evidence[arm] = await lookEvidence(session.signal, dir, dirOf(arm), looks);
    }
    outcomes[arm] = armOutcome(arm, { hasDraft: draft !== null, built: builds[arm]?.ok === true, differences: differences.length });
  }

  // 4. The referee on every build there is, the stored one first, all back to back: its calls share the photos' cache.
  const scored: Partial<Record<ExperimentArm, Scored>> = {};
  for (const arm of arms) {
    if (outcomes[arm]!.scoredBuild !== arm) continue;
    scored[arm] = await refereeV2Calls(sessionOf(arm), referee, { facts, photos }, evidence[arm]!, dirOf(arm), { looksText, draftText: draftTexts[arm]! });
  }

  // 5. Per arm: the spreads, what changed, what the call cost and what the builder said of the draft.
  const spreads = (arm: ExperimentArm | null) => (arm && scored[arm] ? scoreSpreads(scored[arm].answers) : null);
  const ledger = readLedger(LEDGER);
  const totals = arms.map((arm) => cellTotals(ledger, RUN, cell.product, experimentCellName(cell, arm)));
  const result: ExperimentResult = {
    run: RUN, sourceRun: cell.sourceRun, product: cell.product, model: cell.model, cheapModel: cheap, effort: EFFORT, referee, refereeEffort: REFEREE_EFFORT, refereeCalls: REFEREE_CALLS,
    looks: looks.map((look) => look.id),
    arms: arms.map((arm): ArmResult => {
      const outcome = outcomes[arm]!;
      const scores = spreads(outcome.scoredBuild);
      const answer = arm === 'stored' ? null : answered[arm]!;
      const review = arm === 'review' ? reviewOf(answer?.json) : null;
      const build = arm === 'stored' ? storedBuild : builds[arm];
      return {
        arm, model: by(arm), ...outcome, scores, vsStored: medianDeltas(scores, spreads('stored')),
        answers: scored[arm]?.answers ?? [], inputs: scored[arm]?.inputs ?? null,
        diff: diffs[arm] ?? null,
        call: answer?.call ?? null,
        review: review ? { score: review.score, verdict: review.verdict, issues: review.issues.length } : null,
        build: build ? { ok: build.ok === true, issues: codes(build.issues), validation: codes(build.validation), triangles: number(build.triangles) ?? 0 } : null,
      };
    }),
    calls: totals.reduce((sum, total) => sum + total.calls, 0),
    costUsd: totals.reduce((sum, total) => sum + total.costUsd, 0),
    seconds: totals.reduce((sum, total) => sum + total.seconds, 0),
  };
  writeJson(join(experimentRoot(cell), 'experiment.json'), result);
  return result;
}

interface StoredOwnerAnswer { inputs: string; json: unknown; call: BuilderCall }

interface ReviseRound { round: number; built: boolean; issues: string[]; validation: string[]; triangles: number; notes: unknown }

interface ReviseResult {
  run: string;
  sourceRun: string;
  sourceRound: number;
  product: string;
  model: string;
  effort: string;
  feedback: OwnerPoint[];
  /** What the revision saw and measured for each correction before it changed anything; null when its answer had none. */
  plan: unknown;
  rounds: ReviseRound[];
  /** The last round that was built: the model this revision ends with. */
  best: number;
  review: { score: number; verdict: string; issues: Review['issues']; noteTr: string } | null;
  calls: { revise: BuilderCall | null; review: BuilderCall | null };
  callCount: number;
  costUsd: number;
  seconds: number;
  failure?: string;
}

/** The draft an answer of the owner's revision or of its review carries in `revised`, or null. */
const revisedDraftOf = (json: unknown): Record<string, unknown> | null => armDraftOf('review', json);

/**
 * The owner's revision of one stored cell: its best draft built again with today's looks, one builder call with the
 * owner's corrections, the build of its draft, one review of that build by the same model and, when the review
 * revises, the build of that draft. Every paid answer is stored as it arrives, with a hash of what it was made from.
 */
async function runRevise(session: Session, cell: SourceCell, model: SpikeModel, points: readonly OwnerPoint[]): Promise<ReviseResult> {
  const { dir, facts, photos } = loadProduct(cell.product);
  const { looksText, looks } = productLooks(dir, cell.product);
  const source = join(SPIKE, cell.sourceRun, cell.product, cell.model);
  const sourceRound = number((readJson(join(source, 'done.json')) as { best?: unknown }).best);
  const draftPath = sourceRound === null ? null : join(source, `round-${sourceRound}`, 'draft.json');
  if (sourceRound === null || !draftPath || !existsSync(draftPath)) throw new Error(`${cell.sourceRun}/${cell.product}/${cell.model} has no draft of a best round to revise`);
  const sourceText = readFileSync(draftPath, 'utf8');
  const out = join(RUN_DIR, cell.product, model);

  // 1. The current model with today's builder, its looks and its sheet of renders: what the owner looked at.
  const sourceBuild = await buildWithCloseups(session.signal, dir, sourceText, join(out, 'source'), looks);
  if (sourceBuild.ok !== true) throw new Error(`the stored draft does not build today: ${JSON.stringify(sourceBuild.notes ?? sourceBuild.issues ?? null).slice(0, 300)}`);
  const sourceEvidence = await lookEvidence(session.signal, dir, join(out, 'source'), looks);
  const prefix = photoBlocks(photos);

  /** One stored builder answer: asked once, read back on a resumed run, refused when its inputs changed. */
  const answer = async (round: number, role: string, path: string, evidence: Content, task: string, draft: string, maxTokens: number): Promise<StoredOwnerAnswer> => {
    const inputs = hashInputs({ role, model, effort: EFFORT, maxTokens, task, looks: looksText, draft, surface: SURFACE_SETTING, system: textHash(SYSTEM) }, photos);
    const stored = await remembered<StoredOwnerAnswer>(path, async () => {
      const asked = await ask(session, role, round, model, [...prefix, ...evidence, text(`${LOOKS_EVIDENCE_NOTE}\n\n${task}`)], null, maxTokens, EFFORT);
      return { inputs, json: asked.json, call: builderCallOf(asked.entry) };
    });
    if (stored.inputs !== inputs) throw new Error(`${path} was made from other inputs (the looks, the draft, the feedback, the photos, the task, the model or the effort changed since): give a new CAPTURE_SPIKE_RUN`);
    return stored;
  };
  const rounds: ReviseRound[] = [];
  const buildRound = async (round: number, draft: Record<string, unknown>): Promise<{ text: string; build: Record<string, unknown> }> => {
    const draftText = `${JSON.stringify(draft, null, 2)}\n`;
    const build = await buildWithCloseups(session.signal, dir, draftText, join(out, `round-${round}`), looks);
    rounds.push({ round, built: build.ok === true, issues: codes(build.issues), validation: codes(build.validation), triangles: number(build.triangles) ?? 0, notes: build.notes ?? null });
    return { text: draftText, build };
  };

  // 2. The revision with the owner's corrections, and its build.
  mkdirSync(join(out, 'round-0'), { recursive: true });
  const sourceDraft: unknown = JSON.parse(sourceText);
  const revised = await answer(0, 'owner-revise', join(out, 'round-0', 'answer.json'), sourceEvidence, ownerReviseTask(facts, photos.length, sourceDraft, reportOf(sourceBuild), points, { photosCountedFromOne: true }), sourceText, REVISE_TOKENS);
  const firstDraft = revisedDraftOf(revised.json);
  if (!firstDraft) throw new Error('the revision carried no draft in revised');
  const first = await buildRound(0, firstDraft);
  if (first.build.ok !== true) throw new Error(`the revised draft does not build: ${JSON.stringify(first.build.notes ?? first.build.issues ?? null).slice(0, 300)}`);
  const firstEvidence = await lookEvidence(session.signal, dir, join(out, 'round-0'), looks);

  // 3. One review of that build with the same kind of evidence; a revision is built and the cell stops. Not with
  // CAPTURE_SPIKE_REVIEW=off: the job runs no review after a round (spec D6).
  const reviewed = REVIEW === 'off' ? null : await answer(0, 'owner-review', join(out, 'round-0', 'review.json'), firstEvidence, ownerReviewTask(facts, photos.length, firstDraft, reportOf(first.build), points), first.text, REVIEW_TOKENS);
  const review = reviewed ? reviewOf(reviewed.json) : null;
  let best = 0;
  const secondDraft = reviewed && review?.verdict === 'revise' ? revisedDraftOf(reviewed.json) : null;
  if (secondDraft) {
    mkdirSync(join(out, 'round-1'), { recursive: true });
    const second = await buildRound(1, secondDraft);
    if (second.build.ok === true) {
      await lookEvidence(session.signal, dir, join(out, 'round-1'), looks);
      best = 1;
    }
  }

  const answerJson = (revised.json ?? {}) as { plan?: unknown };
  writeJson(join(out, 'round-0', 'questions.json'), { asked: (revised.json as { questions?: unknown } | null)?.questions ?? null, kept: modelQuestionsOf(revised.json) });
  const totals = cellTotals(readLedger(LEDGER), RUN, cell.product, session.cell);
  const result: ReviseResult = {
    run: RUN, sourceRun: cell.sourceRun, sourceRound, product: cell.product, model, effort: EFFORT, feedback: [...points],
    plan: answerJson.plan ?? null,
    rounds, best,
    review: review ? { score: review.score, verdict: review.verdict, issues: review.issues, noteTr: review.noteTr } : null,
    calls: { revise: revised.call, review: reviewed?.call ?? null },
    callCount: totals.calls, costUsd: totals.costUsd, seconds: totals.seconds,
  };
  writeJson(join(out, 'done.json'), result);
  return result;
}


/** The looks that show the frame, in the order they are given; the others are not about the frame. */
const FRAME_LOOKS = ['frame-side', 'frame-back', 'bend', 'legs'] as const;

interface FrameRound { round: number; built: boolean; issues: string[]; validation: string[]; triangles: number; bars: number; cylinders: number; bends: number; refused: { id: string; why: string }[]; notes: string[]; dangling: EndCheck[]; legs: EqualLegs[] }

interface FrameResult {
  run: string;
  sourceRun: string;
  sourceRound: number;
  product: string;
  model: string;
  effort: string;
  /** What was measured: the product's phone scan, its `reference.glb` standing in for one (CAPTURE_SPIKE_SCAN=reference), or nothing. */
  scanSource: 'scan' | 'reference' | 'none';
  /** Spec D4: whether the frame call was made (`measured`), and when not, why, and whether the frame therefore stays as drafted, unmeasured. */
  frameLayer: { measured: boolean; skip: FrameLayerSkip | null; unmeasured: boolean };
  scan: { alignment: ScanMeasureJson['alignment']; scanSize: ScanMeasureJson['scanSize']; feet: Landmark[]; bases: number; chains: { name: string; points: number }[]; notes: string[] } | null;
  /** The frame in the model's own words, and its bars as it wrote them. */
  topology: string;
  answer: FrameAnswer;
  check: { verdict: string; photoBars: unknown; notes: string; corrected: FrameAnswer | null; correctionDangling: EndCheck[] } | null;
  /** The program's connection check of the bars that were built: every end and what it touches. */
  connections: { first: EndCheck[]; fixed: EndCheck[] | null };
  /** What the program counted on the built frame (bars that reach the floor, bars on each ring; each side of a mirrored bar counted) against the stated counts. */
  counts: { legs: string[]; ringBars: Record<string, string[]>; stated: StatedCounts; problems: string[] };
  /** The model's questions as the lenient reader kept them (codes, kinds, texts), and its `uncertain` sentences. */
  questions: { code: string; kind: string; text: string | null; options: string[] }[];
  /** Where the model's hub is, and where the scan's back leg turns (its knee), mm. */
  hub: { model: { x: number; y: number; z: number } | null; scanKnee: { x: number; y: number; z: number } | null };
  removed: string[];
  rounds: FrameRound[];
  best: number;
  calls: { frame: BuilderCall | null; fix: BuilderCall | null; check: BuilderCall | null };
  callCount: number;
  costUsd: number;
  seconds: number;
  failure?: string;
}

/**
 * The frame looks of a build in `out` (photo crop beside render, composed by the worker), for a product that has looks;
 * the two frame looks are also put one above the other into `frame-compare.jpg` for a person to look at. The blocks are
 * what a call may be shown; a product without looks has none.
 */
async function frameLooks(signal: AbortSignal, productDir: string, out: string, looks: readonly LookRef[]): Promise<Content> {
  if (looks.length === 0) return [];
  const composed = (await worker(['looks', productDir, out, out], signal)) as LooksOutput;
  const blocks: Content = [];
  for (const id of FRAME_LOOKS) {
    const look = looks.find((item) => item.id === id);
    const made = composed.looks?.find((item) => item.id === id);
    if (!look || !made || made.file !== `look-${id}.jpg`) continue;
    blocks.push(text(`Look ${look.id}: ${look.what}`), sizedImage(readFileSync(join(out, made.file)), { width: number(made.width) ?? 1024, height: number(made.height) ?? 512 }));
  }
  const pair = ['frame-side', 'frame-back'].map((id) => join(out, `look-${id}.jpg`)).filter((path) => existsSync(path));
  if (pair.length > 0) {
    const images = await Promise.all(pair.map((path) => sharp(readFileSync(path)).resize({ width: 1024 }).toBuffer({ resolveWithObject: true })));
    const height = images.reduce((sum, image) => sum + image.info.height, 0);
    let top = 0;
    const layers = images.map((image) => {
      const layer = { input: image.data, left: 0, top };
      top += image.info.height;
      return layer;
    });
    await sharp({ create: { width: 1024, height, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 88 }).toFile(join(out, 'frame-compare.jpg'));
  }
  return blocks;
}

/** The landmark map as the last image of a call's evidence (it carries the cache breakpoint), after `before`. */
function withMap(before: Content, map: { png: Buffer; width: number; height: number; label: string }): Content {
  const mapImage: Anthropic.ImageBlockParam = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: map.png.toString('base64') }, cache_control: { type: 'ephemeral' } };
  SIZES.set(mapImage, { width: map.width, height: map.height });
  return [...before, text(map.label), mapImage];
}

/** The fixed looks of a product when it has a `looks.json`; none otherwise (the frame layer needs none). */
function productLooksIfAny(dir: string, product: string): { looksText: string; looks: LookRef[] } {
  return existsSync(join(dir, 'looks.json')) ? productLooks(dir, product) : { looksText: '', looks: [] };
}

/**
 * OC-11's frame layer on one stored cell, for any product: its best draft built again, the scan measured, landmarks
 * named from the scan and from the draft's rings and solid parts as built, one call for the frame as bars between them,
 * its build, and (only when asked for) one check of that build. Where spec D4's condition does not hold no call is made
 * and the draft is built as it is. Every paid answer is stored as it arrives, with a hash of what it was made from.
 */
async function runFrame(session: Session, cell: SourceCell, model: SpikeModel): Promise<FrameResult> {
  const { dir, facts, photos, reference } = loadProduct(cell.product);
  const { looksText, looks } = productLooksIfAny(dir, cell.product);
  const source = join(SPIKE, cell.sourceRun, cell.product, cell.model);
  const sourceRound = number((readJson(join(source, 'done.json')) as { best?: unknown }).best);
  const draftPath = sourceRound === null ? null : join(source, `round-${sourceRound}`, 'draft.json');
  if (sourceRound === null || !draftPath || !existsSync(draftPath)) throw new Error(`${cell.sourceRun}/${cell.product}/${cell.model} has no draft of a best round`);
  const sourceText = readFileSync(draftPath, 'utf8');
  const sourceDraft: unknown = JSON.parse(sourceText);
  const ownScan = join(dir, 'scan', 'model.glb');
  const scanGlb = existsSync(ownScan) ? ownScan : SCAN_FALLBACK === 'reference' ? reference : null;
  const scanSource: FrameResult['scanSource'] = scanGlb === null ? 'none' : scanGlb === ownScan ? 'scan' : 'reference';
  const out = join(RUN_DIR, cell.product, model);
  const box = { width: Math.round(facts.width * 1000), depth: Math.round(facts.depth * 1000), height: Math.round(facts.height * 1000) };

  // 1. The current model with today's builder, and its looks when the product has them.
  const sourceBuild = await buildWithCloseups(session.signal, dir, sourceText, join(out, 'source'), looks);
  if (sourceBuild.ok !== true) throw new Error(`the stored draft does not build today: ${JSON.stringify(sourceBuild.notes ?? sourceBuild.issues ?? null).slice(0, 300)}`);
  const sourceLooks = await frameLooks(session.signal, dir, join(out, 'source'), looks);

  // 2. The scan as a measurement, and the landmarks: the draft's rings and solid parts as built, the frame's from the scan.
  let measure: ScanMeasureJson | null = null;
  if (scanGlb) {
    await worker(['scan', scanGlb, ...sizeArgs(facts), join(out, 'scan')], session.signal);
    measure = readJson(join(out, 'scan', 'scan-measure.json')) as ScanMeasureJson;
  }
  const geometry = draftGeometry(sourceDraft, box);
  const scan: ScanLandmarks | null = measure ? scanLandmarks(measure, box) : null;
  const condition = frameLayerCondition(sourceDraft, scan);
  const scanResult: FrameResult['scan'] = measure && scan ? { alignment: measure.alignment, scanSize: measure.scanSize, feet: scan.feet, bases: scan.baseCount, chains: scan.chains.map((chain) => ({ name: chain.name, points: chain.points.length })), notes: scan.notes } : null;
  const totalsNow = () => cellTotals(readLedger(LEDGER), RUN, cell.product, session.cell);
  const rounds: FrameRound[] = [];
  mkdirSync(join(out, 'round-0'), { recursive: true });

  // Spec D4: without a frame of thin bars or a usable measurement of at least three feet no call is made. The draft is
  // built as it is, and the result says whether its frame is unmeasured.
  if (!condition.run || !scan || !measure) {
    const build = await buildWithCloseups(session.signal, dir, sourceText, join(out, 'round-0'), looks);
    await frameLooks(session.signal, dir, join(out, 'round-0'), looks);
    rounds.push({ round: 0, built: build.ok === true, issues: codes(build.issues), validation: codes(build.validation), triangles: number(build.triangles) ?? 0, bars: 0, cylinders: 0, bends: 0, refused: [], notes: [`the frame layer did not run: ${condition.skip ?? 'no scan'}`], dangling: [], legs: [] });
    const totals = totalsNow();
    const skipped: FrameResult = {
      run: RUN, sourceRun: cell.sourceRun, sourceRound, product: cell.product, model, effort: EFFORT, scanSource,
      frameLayer: { measured: false, skip: condition.skip, unmeasured: condition.unmeasured }, scan: scanResult,
      topology: '', answer: { topology: '', joints: [], bars: [], uncertain: [], questions: [] }, check: null,
      connections: { first: [], fixed: null }, counts: { legs: [], ringBars: {}, stated: {}, problems: [] }, questions: [],
      hub: { model: null, scanKnee: null }, removed: [], rounds, best: 0,
      calls: { frame: null, fix: null, check: null }, callCount: totals.calls, costUsd: totals.costUsd, seconds: totals.seconds,
    };
    writeJson(join(out, 'done.json'), skipped);
    return skipped;
  }

  const landmarks: Landmark[] = frameLandmarks(geometry, scan);
  const scanFacts = { feet: scan.feet.length, scanSize: measure.scanSize, notes: scan.notes, dropped: scan.dropped, bases: scan.baseCount };
  // Where the piece traced from a foot on the centre plane is furthest forward (its turn), and the first hub ring: kept for the chair's older results.
  const backChain = scan.chains.find((chain) => chain.points.length > 0 && Math.abs(chain.points[0]!.x - box.width / 2) < 30);
  const scanKnee = backChain ? backChain.points.reduce((best, p) => (p.z > best.z ? p : best)) : null;
  const hubAt = geometry.hub ? { x: Math.round(geometry.hub.centre.x), y: Math.round(geometry.hub.centre.y), z: Math.round(geometry.hub.centre.z) } : null;
  writeJson(join(out, 'landmarks.json'), { box, rings: geometry.rings, solids: geometry.solids, geometryNotes: geometry.notes, scanKnee, landmarks, chains: scan.chains, bases: scan.bases, notes: scan.notes, dropped: scan.dropped });
  const mapOf = async (bars: FramePolyline[] | undefined, title: string, file: string) => {
    const png = await sharp(Buffer.from(landmarkMapSvg({ box, rings: geometry.rings, solids: geometry.solids, bases: scan.bases, landmarks, chains: scan.chains, bars, title }))).png().toBuffer();
    writeFileSync(file, png);
    const meta = await sharp(png).metadata();
    return { png, width: meta.width ?? 1680, height: meta.height ?? 590 };
  };
  const sourceMap = await mapOf(undefined, 'Landmarks: the model\'s rings and solid parts as built (grey; a small ring where cords meet in gold), the scan\'s feet (red) and the pieces it traces (blue).', join(out, 'landmark-map.png'));
  const mapLabel = 'The map of the landmarks, three straight views of the measured box: from the left side (front on the right), from behind, from above (front at the bottom). Grey: the rings and the outlines of the solid parts of the model as built. Gold: a small ring where cords meet. Red: the scan\'s feet, and the outline of a wide floor contact. Blue: the pieces the scan traces up through its slices. Black, when there: the bars of the model being checked.';
  const sourceEvidence = withMap(FRAME_EVIDENCE === 'looks' ? sourceLooks : [], { ...sourceMap, label: mapLabel });

  const style = frameStyle(sourceDraft);
  const metals = metalMaterials(sourceDraft);
  const currentFrame = [...((sourceDraft as { cylinders?: unknown[] }).cylinders ?? []), ...((sourceDraft as { rings?: unknown[] }).rings ?? [])].filter((part) => {
    const p = part as { role?: unknown; material?: unknown };
    return (p.role === 'leg' || p.role === 'frame') && metals.has(String(p.material));
  });
  const feedback: unknown = FEEDBACK_TEXT === null ? null : JSON.parse(FEEDBACK_TEXT);
  const points = feedback !== null && Array.isArray((feedback as { points?: unknown }).points) ? ownerFeedbackOf(feedback) : [];
  const stated = feedback === null ? {} : statedCountsOf(feedback);
  // The spike's first form of a ring count names no ring: it meant the one small ring where the chair's cords meet.
  const hubName = geometry.rings.find((ring) => ring.kind === 'hub')?.name;
  const statedFacts = { legs: stated.legs, ringBars: { ...(stated.hubRingBars !== undefined && hubName ? { [hubName]: stated.hubRingBars } : {}), ...stated.ringBars }, straightBars: stated.straightBars };
  const prefix = photoBlocks(photos);
  const ask1 = async (round: number, role: string, path: string, evidence: Content, task: string, schema: Record<string, unknown>, draft: string): Promise<StoredOwnerAnswer> => {
    const inputs = hashInputs({ role, model, effort: EFFORT, maxTokens: FRAME_TOKENS, task, looks: FRAME_EVIDENCE === 'looks' || role === 'frame-check' ? looksText : '', draft, schema, system: textHash(SYSTEM) }, photos);
    const stored = await remembered<StoredOwnerAnswer>(path, async () => {
      const asked = await ask(session, role, round, model, [...prefix, ...evidence, text(task)], schema, FRAME_TOKENS, EFFORT);
      return { inputs, json: asked.json, call: builderCallOf(asked.entry) };
    });
    if (stored.inputs !== inputs) throw new Error(`${path} was made from other inputs (the scan, the landmarks, the draft, the photos, the task, the model or the effort changed since): give a new CAPTURE_SPIKE_RUN`);
    return stored;
  };
  /** The bars as parts in the draft, and the program's own check that every end touches something. No build yet. */
  const assemble = (bars: FrameAnswer) => {
    const built = barsToCylinders(bars, landmarks, box, { material: style.material!, radius: style.radius, rings: geometry.rings });
    const replaced = replaceFrame(sourceDraft, built.cylinders, built.rings);
    const connections = checkConnections(built.polylines, { rings: geometry.rings, solids: geometry.solids }, box);
    const counts = countProblems(connections.hubBars, { ...stated, hubRingBars: undefined, ringBars: statedFacts.ringBars }, built.polylines, connections);
    return { bars, built, replaced, connections, counts, ok: connections.dangling.length === 0 && counts.length === 0 && built.refused.length === 0 };
  };

  // 3. The frame as bars between landmarks; sent back once when the program finds ends in the air or other counts.
  const task = frameTask(facts, photos.length, landmarks, scanFacts, currentFrame, points, { stated: statedFacts, photosCountedFromOne: true });
  writeFileSync(join(out, 'round-0', 'task.txt'), task);
  const asked = await ask1(0, 'frame', join(out, 'round-0', 'answer.json'), sourceEvidence, task, FRAME_SCHEMA, sourceText);
  const answer = frameAnswerOf(asked.json);
  if (!answer) throw new Error('the frame answer has no bars');
  const firstTry = assemble(answer);
  writeJson(join(out, 'round-0', 'connections-first.json'), { ...firstTry.connections, counts: firstTry.counts, refused: firstTry.built.refused, stated });
  let current = firstTry;
  let fixCall: BuilderCall | null = null;
  let finalJson: unknown = asked.json;
  if (!firstTry.ok) {
    const refusedLines = firstTry.built.refused.map((r) => `bar ${r.id || '(no id)'} could not be built: ${r.why}`);
    const fixed = await ask1(0, 'frame-fix', join(out, 'round-0', 'fix.json'), sourceEvidence, frameFixTask(task, asked.json, firstTry.connections.dangling, [...firstTry.counts, ...refusedLines]), FRAME_SCHEMA, sourceText);
    fixCall = fixed.call;
    const fixedAnswer = frameAnswerOf(fixed.json);
    if (!fixedAnswer) throw new Error('the frame sent back for its loose ends came back with no bars');
    current = assemble(fixedAnswer);
    finalJson = fixed.json;
  }
  const kept = modelQuestionsOf(finalJson);
  writeJson(join(out, 'round-0', 'questions.json'), { asked: (finalJson as { questions?: unknown } | null)?.questions ?? null, uncertain: current.bars.uncertain, kept });

  const buildRound = async (round: number, made: ReturnType<typeof assemble>): Promise<{ ok: boolean; draftText: string }> => {
    const draftText = `${JSON.stringify(made.replaced.draft, null, 2)}\n`;
    const roundDir = join(out, `round-${round}`);
    mkdirSync(roundDir, { recursive: true });
    writeJson(join(roundDir, 'frame-build.json'), { bars: made.bars, legs: made.built.legs, straightness: made.built.straightness, polylines: made.built.polylines, notes: made.built.notes, refused: made.built.refused, removed: made.replaced.removed, connections: made.connections, counts: made.counts, stated });
    const build = made.built.cylinders.length > 0 ? await buildWithCloseups(session.signal, dir, draftText, roundDir, looks) : { ok: false, issues: [], validation: [] };
    rounds.push({
      round, built: build.ok === true, issues: codes(build.issues), validation: codes(build.validation), triangles: number(build.triangles) ?? 0,
      bars: made.bars.bars.length, cylinders: made.built.cylinders.length, bends: made.built.rings.length, refused: made.built.refused, notes: made.built.notes, dangling: made.connections.dangling, legs: made.built.legs,
    });
    return { ok: build.ok === true, draftText };
  };
  const first = await buildRound(0, current);
  if (!first.ok) throw new Error(`the frame's draft does not build: ${JSON.stringify(rounds[0])}`.slice(0, 400));
  const firstMap = await mapOf(current.built.polylines, 'The model\'s bars (black) over the landmarks.', join(out, 'round-0', 'frame-map.png'));
  const firstLooks = await frameLooks(session.signal, dir, join(out, 'round-0'), looks);
  const baseResult = () => ({
    run: RUN, sourceRun: cell.sourceRun, sourceRound, product: cell.product, model, effort: EFFORT, scanSource,
    frameLayer: { measured: true, skip: null, unmeasured: false },
    scan: scanResult,
    topology: current.bars.topology || answer.topology,
    answer: current.bars,
    removed: current.replaced.removed,
    connections: { first: firstTry.connections.ends, fixed: current === firstTry ? null : current.connections.ends },
    counts: { legs: current.connections.legs, ringBars: current.connections.ringBars, stated, problems: current.counts },
    questions: kept.map((q) => ({ code: q.code, kind: q.kind, text: q.text, options: q.options })),
    hub: { model: hubAt, scanKnee: scanKnee ? { x: scanKnee.x, y: scanKnee.y, z: scanKnee.z } : null },
    rounds,
  });
  // A frame that still fails after it was sent back fails the run (the build is kept to look at).
  if (!current.ok) {
    const failed: FrameResult = { ...baseResult(), check: null, best: 0, calls: { frame: asked.call, fix: fixCall, check: null }, callCount: totalsNow().calls, costUsd: totalsNow().costUsd, seconds: totalsNow().seconds, failure: `after one fix: ${[...current.connections.dangling.map((d) => `${d.bar}.${d.end} ${d.problem ?? `${d.gap} mm from ${d.nearest}`}`), ...current.counts, ...current.built.refused.map((r) => `bar ${r.id} refused: ${r.why}`)].join('; ')}` };
    writeJson(join(out, 'done.json'), failed);
    return failed;
  }

  // 4. Only when asked for: one check, about the frame alone, of that build; a correction that passes the connection check is built.
  let best = 0;
  let check: FrameResult['check'] = null;
  let checkCall: BuilderCall | null = null;
  if (FRAME_CHECK === 'on') {
    const checked = await ask1(0, 'frame-check', join(out, 'round-0', 'check.json'), withMap(firstLooks, { ...firstMap, label: mapLabel }), frameCheckTask(facts, photos.length, landmarks, scanFacts, current.bars, points), FRAME_CHECK_SCHEMA, first.draftText);
    checkCall = checked.call;
    const checkJson = (checked.json ?? {}) as { verdict?: unknown; photoBars?: unknown; notes?: unknown };
    const corrected = checkJson.verdict === 'correct' ? frameAnswerOf(checked.json) : null;
    let correctionDangling: EndCheck[] = [];
    if (corrected && corrected.bars.length > 0) {
      const second = assemble({ ...corrected, topology: current.bars.topology, uncertain: [] });
      correctionDangling = second.connections.dangling;
      if (second.ok && (await buildRound(1, second)).ok) {
        await mapOf(second.built.polylines, 'The corrected bars (black) over the landmarks.', join(out, 'round-1', 'frame-map.png'));
        await frameLooks(session.signal, dir, join(out, 'round-1'), looks);
        best = 1;
      }
    }
    check = checked.json ? { verdict: String(checkJson.verdict ?? ''), photoBars: checkJson.photoBars ?? null, notes: String(checkJson.notes ?? ''), corrected, correctionDangling } : null;
  }

  const totals = totalsNow();
  const result: FrameResult = {
    ...baseResult(),
    check,
    best,
    calls: { frame: asked.call, fix: fixCall, check: checkCall },
    callCount: totals.calls, costUsd: totals.costUsd, seconds: totals.seconds,
  };
  writeJson(join(out, 'done.json'), result);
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

describe.skipIf(!ENABLED || MODE !== 'conflict')('OC-01 spike mode', () => {
  it('is given one mode', () => {
    throw new Error('more than one of CAPTURE_SPIKE_RESCORE, CAPTURE_SPIKE_EXPERIMENT, CAPTURE_SPIKE_REVISE and CAPTURE_SPIKE_FRAME is set: a run has one mode');
  });
});

const reviseCells = ENABLED && MODE === 'revise' && REVISE && existsSync(SPIKE) ? sourceCells(SPIKE, [REVISE], products, env.CAPTURE_SPIKE_MODELS ? MODELS : null) : [];

describe.skipIf(!ENABLED || STALE !== null || MODE !== 'revise')('OC-01 revision after the owner\'s feedback', () => {
  it('keeps its data outside the repository, names a run that exists, reads the feedback and has a price for every model', () => {
    expect(ROOT === REPO || ROOT.startsWith(REPO + sep), `CAPTURE_SPIKE_DIR must not be inside the repository (${REPO})`).toBe(false);
    expect(RUN_ID.test(REVISE ?? '') && existsSync(join(SPIKE, REVISE ?? '', 'run.json')), `CAPTURE_SPIKE_REVISE names ${REVISE}, which is not a run under ${SPIKE}`).toBe(true);
    expect(REVISE, 'a revise run needs a CAPTURE_SPIKE_RUN of its own, not that of the run it revises').not.toBe(RUN);
    expect(FEEDBACK_TEXT, `CAPTURE_SPIKE_FEEDBACK_FILE must name a readable file (${FEEDBACK_FILE})`).not.toBeNull();
    expect(ownerFeedbackOf(JSON.parse(FEEDBACK_TEXT ?? 'null')).length).toBeGreaterThan(0);
    expect(reviseCells.length, `no cell with a done.json in ${REVISE} for the chosen products and models`).toBeGreaterThan(0);
    for (const cell of reviseCells) expect(isSpikeModel(cell.model), `no price for ${cell.model}`).toBe(true);
  });

  for (const cell of reviseCells) {
    it(`${cell.sourceRun} › ${cell.product} × ${cell.model}`, async () => {
      if (!isSpikeModel(cell.model)) throw new Error(`no price for ${cell.model}`);
      if (cell.sourceRun === RUN) throw new Error('a revise run needs a CAPTURE_SPIKE_RUN of its own');
      const points = ownerFeedbackOf(JSON.parse(FEEDBACK_TEXT ?? 'null'));
      if (existsSync(join(RUN_DIR, cell.product, cell.model, 'done.json'))) return;
      claimRun();
      const { session, stop } = open(cell.product, `revise/${cell.sourceRun}/${cell.model}`);
      try {
        const result = await runRevise(session, cell, cell.model, points);
        printTable(`OC-01 revise ${RUN}`, [{
          source: `${result.sourceRun} r${result.sourceRound}`,
          product: result.product,
          model: result.model.replace('claude-', ''),
          rounds: result.rounds.map((round) => `${round.round}:${round.built ? 'built' : 'not built'}${round.issues.length ? ` ${round.issues.join('+')}` : ''}`).join(' '),
          best: result.best,
          review: result.review ? `${result.review.score} ${result.review.verdict}` : null,
          calls: result.callCount,
          usd: result.costUsd.toFixed(3),
          sec: result.seconds,
        }]);
        expect(result.rounds[0]?.built, 'the revised draft was built').toBe(true);
      } finally {
        stop();
      }
      printTable('OC-01 spend', [{ ledgerUsd: (ledgerMicroUsd(readLedger(LEDGER)) / 1e6).toFixed(3), capUsd: (CAP_MICRO_USD / 1e6).toFixed(2), thisRunLimitUsd: liveMaxUsd().toFixed(2) }]);
    }, CELL_MS);
  }
});


const frameCells = ENABLED && MODE === 'frame' && FRAME && existsSync(SPIKE) ? sourceCells(SPIKE, [FRAME], products, env.CAPTURE_SPIKE_MODELS ? MODELS : null) : [];

describe.skipIf(!ENABLED || STALE !== null || MODE !== 'frame')('OC-11 frame layer from landmarks', () => {
  it('keeps its data outside the repository, names a run that exists and has a price for every model', () => {
    expect(ROOT === REPO || ROOT.startsWith(REPO + sep), `CAPTURE_SPIKE_DIR must not be inside the repository (${REPO})`).toBe(false);
    expect(RUN_ID.test(FRAME ?? '') && existsSync(join(SPIKE, FRAME ?? '', 'run.json')), `CAPTURE_SPIKE_FRAME names ${FRAME}, which is not a run under ${SPIKE}`).toBe(true);
    expect(FRAME, 'a frame run needs a CAPTURE_SPIKE_RUN of its own, not that of the run it starts from').not.toBe(RUN);
    if (FEEDBACK_FILE) expect(FEEDBACK_TEXT !== null && typeof JSON.parse(FEEDBACK_TEXT) === 'object', `CAPTURE_SPIKE_FEEDBACK_FILE must name a readable feedback file (${FEEDBACK_FILE})`).toBe(true);
    expect(frameCells.length, `no cell with a done.json in ${FRAME} for the chosen products and models`).toBeGreaterThan(0);
    for (const cell of frameCells) expect(isSpikeModel(cell.model), `no price for ${cell.model}`).toBe(true);
  });

  for (const cell of frameCells) {
    it(`${cell.sourceRun} › ${cell.product} × ${cell.model}`, async () => {
      if (!isSpikeModel(cell.model)) throw new Error(`no price for ${cell.model}`);
      if (cell.sourceRun === RUN) throw new Error('a frame run needs a CAPTURE_SPIKE_RUN of its own');
      if (existsSync(join(RUN_DIR, cell.product, cell.model, 'done.json'))) return;
      claimRun();
      const { session, stop } = open(cell.product, `frame/${cell.sourceRun}/${cell.model}`);
      try {
        const result = await runFrame(session, cell, cell.model);
        printTable(`OC-11 frame ${RUN}`, [{
          source: `${result.sourceRun} r${result.sourceRound}`,
          product: result.product,
          scan: result.scanSource,
          frame: result.frameLayer.measured ? 'measured' : result.frameLayer.unmeasured ? `unmeasured (${result.frameLayer.skip})` : `none (${result.frameLayer.skip})`,
          feet: result.scan?.feet.length ?? null,
          bars: result.answer.bars.length,
          rounds: result.rounds.map((round) => `${round.round}:${round.built ? 'built' : 'not built'} ${round.cylinders} cyl ${round.bends} bends${round.refused.length ? ` ${round.refused.length} refused` : ''} ${round.dangling.length} loose`).join(' '),
          legs: `${result.counts.legs.length}${result.counts.stated.legs === undefined ? '' : `/${result.counts.stated.legs}`}`,
          questions: result.questions.length,
          fix: result.calls.fix ? 'yes' : 'no',
          check: result.check?.verdict ?? null,
          best: result.best,
          calls: result.callCount,
          usd: result.costUsd.toFixed(3),
          sec: result.seconds,
        }]);
        expect(result.rounds[0]?.built, 'the frame\'s draft was built').toBe(true);
        expect(result.failure, result.failure).toBeUndefined();
      } finally {
        stop();
      }
      printTable('OC-01 spend', [{ ledgerUsd: (ledgerMicroUsd(readLedger(LEDGER)) / 1e6).toFixed(3), capUsd: (CAP_MICRO_USD / 1e6).toFixed(2), thisRunLimitUsd: liveMaxUsd().toFixed(2) }]);
    }, CELL_MS);
  }
});

const experimentCells = ENABLED && MODE === 'experiment' && existsSync(SPIKE) ? sourceCells(SPIKE, EXPERIMENT, products, env.CAPTURE_SPIKE_MODELS ? MODELS : null) : [];

describe.skipIf(!ENABLED || STALE !== null || MODE !== 'experiment')('OC-01c experiment on stored first answers', () => {
  it('keeps its data outside the repository, names runs that exist, finds cells and has a price for every model it calls', () => {
    expect(ROOT === REPO || ROOT.startsWith(REPO + sep), `CAPTURE_SPIKE_DIR must not be inside the repository (${REPO})`).toBe(false);
    for (const source of EXPERIMENT) {
      expect(RUN_ID.test(source) && existsSync(join(SPIKE, source, 'run.json')), `CAPTURE_SPIKE_EXPERIMENT names ${source}, which is not a run under ${SPIKE}`).toBe(true);
      expect(source, 'an experiment run needs a CAPTURE_SPIKE_RUN of its own, not that of a run it starts from').not.toBe(RUN);
    }
    expect(experimentCells.length, `no cell with a done.json in ${EXPERIMENT.join(', ')} for the chosen products and models`).toBeGreaterThan(0);
    for (const cell of experimentCells) expect(isSpikeModel(cell.model), `no price for ${cell.model}`).toBe(true);
    expect(isSpikeModel(REFEREE), `no price for the referee ${REFEREE}`).toBe(true);
    if (CHEAP_MODEL !== null) expect(isSpikeModel(CHEAP_MODEL), `no price for the cheap model ${CHEAP_MODEL}`).toBe(true);
  });

  for (const cell of experimentCells) {
    it(`${cell.sourceRun} › ${cell.product} × ${cell.model}`, async () => {
      if (!isSpikeModel(REFEREE)) throw new Error(`no price for the referee ${REFEREE}`);
      if (!isSpikeModel(cell.model)) throw new Error(`no price for ${cell.model}`);
      if (CHEAP_MODEL !== null && !isSpikeModel(CHEAP_MODEL)) throw new Error(`no price for the cheap model ${CHEAP_MODEL}`);
      if (cell.sourceRun === RUN) throw new Error('an experiment run needs a CAPTURE_SPIKE_RUN of its own');
      if (existsSync(join(experimentRoot(cell), 'experiment.json'))) return;
      claimRun();
      // The session's cell name is replaced per arm; a thrown error leaves the cell open, with its paid answers on disk.
      const { session, stop } = open(cell.product, `experiment/${cell.sourceRun}/${cell.model}`);
      try {
        const result = await runExperiment(session, cell, cell.model, REFEREE, CHEAP_MODEL);
        const asked = result.arms.flatMap((arm) => arm.answers);
        const unusable = asked.filter((answer) => answer === null).length;
        expect(unusable, `${unusable} of ${asked.length} referee calls gave no usable answer`).toBe(0);
      } finally {
        stop();
      }
    }, CELL_MS);
  }

  afterAll(() => {
    if (!existsSync(RUN_DIR)) return;
    const folders = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name)) : []);
    const results = folders(RUN_DIR)
      .flatMap((product) => folders(join(product, 'experiment')))
      .flatMap(folders)
      .map((cell) => join(cell, 'experiment.json'))
      .filter((path) => existsSync(path))
      .sort()
      .map((path) => readJson(path) as ExperimentResult);
    const spentUsd = ledgerMicroUsd(readLedger(LEDGER)) / 1e6;
    writeJson(join(RUN_DIR, 'experiment-summary.json'), { run: RUN, sources: EXPERIMENT, cheapModel: CHEAP_MODEL, referee: REFEREE, refereeEffort: REFEREE_EFFORT, refereeCalls: REFEREE_CALLS, spentUsd, capUsd: CAP_MICRO_USD / 1e6, cells: results });
    const signed = (value: number | null) => (value === null ? null : value > 0 ? `+${value}` : String(value));
    printTable(
      `OC-01c experiment ${RUN} (median, and the range when the calls differ; diff is structure/detail/materials/other against the stored draft)`,
      results.flatMap((result) =>
        result.arms.map((arm) => ({
          source: result.sourceRun,
          product: result.product,
          arm: arm.arm,
          by: arm.model.replace('claude-', ''),
          outcome: arm.outcome,
          changed: arm.changed,
          scored: arm.scoredBuild,
          score: arm.scores ? spreadCell(arm.scores.score) : null,
          layout: arm.scores ? spreadCell(arm.scores.layout) : null,
          detail: arm.scores ? spreadCell(arm.scores.detail) : null,
          materials: arm.scores ? spreadCell(arm.scores.materials) : null,
          detailVsStored: arm.arm === 'stored' ? null : signed(arm.vsStored.detail),
          diff: layerCell(arm.diff),
          issues: arm.build ? arm.build.issues.length + arm.build.validation.length : null,
          outTokens: arm.call?.outputTokens ?? null,
          callUsd: arm.call ? arm.call.costUsd.toFixed(3) : null,
        })),
      ),
    );
    printTable('OC-01 spend', [{ ledgerUsd: spentUsd.toFixed(3), capUsd: (CAP_MICRO_USD / 1e6).toFixed(2), thisRunLimitUsd: liveMaxUsd().toFixed(2) }]);
  });
});
