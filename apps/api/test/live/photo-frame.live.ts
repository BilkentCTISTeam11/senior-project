import { LIVE_ENABLED, liveAi, liveMaxUsd, printTable, recordLiveSpend } from './guard';
import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonOf } from '../../src/ai/ai-plain-json';
import { photoModelCallLimits } from '../../src/photo-model/call-limits';
import { boxMmOf, frameFixInput, withFrameRows } from '../../src/photo-model/frame-layer';
import {
  assemblePhotoFrameSafely, fitPhotoFrame, photoFrameAnswerOf, photoFrameCondition, photoFrameEvidenceOf, photoFrameNoneOf, photoFrameRecordOf, photoFrameSupportsOf, photoFrameViewsOf, type PhotoFrameEvidence,
} from '../../src/photo-model/frame-photos';
import { CALL_PHOTO_EDGES, estimatePromptTokens } from '../../src/photo-model/image-budget';
import { PHOTO_FRAME_SCHEMA, photoFrameFixTask, photoFrameTask, SYSTEM } from '../../src/photo-model/prompts';
import { tableOfRows } from '../../src/photo-model/round-checks';
import { PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS } from '../../src/photo-model/runner-rules';
import { isSpikeModel, spikeCostMicroUsd, spikeWorstCaseMicroUsd, type SpikeModel } from './capture/pricing';
import { appendLedger, invocationMicroUsd, ledgerMicroUsd, readLedger, spendRefusal, SpendStop } from './capture/spend';

/**
 * OC-10a part 8b, the paid trial (opt-in, never in CI; owner's approval: 2 to 3 USD, plan rule 35): ONE frame round of the
 * photo-model job on one product's photos, as the runner makes it: the `frame` call with the product's own prompt, schema and
 * photo labels, the program's fit (`frame-photos.ts`), and at most one `frameFix` when the program finds something. It prints
 * what each call cost and what the fit found, and keeps every answer next to the photos.
 *
 *   env -u CI RUN_AI_LIVE=1 RUN_PHOTO_FRAME=1 AI_LIVE_MAX_USD=3 PHOTO_FRAME_DIR=<case folder outside the repo> \
 *     pnpm --filter @keyif/api exec vitest run --config vitest.ai-live.config.ts test/live/photo-frame.live.ts
 *
 * Name this file to vitest, as above: with RUN_AI_LIVE=1 a wider filter also runs the other paid live suites.
 * Dry, free: PHOTO_FRAME_DRY=1 with PHOTO_FRAME_DIR (and without RUN_AI_LIVE) builds the call exactly as a live run would and
 * prints what it would reserve; it never reads a key or creates a client. It also fits every answer already stored under
 * `_runs/*` again with the current code (cameras and bars, printed only; nothing is written): an answer of an older prompt
 * version is read as the assembly reads it (a pm-5 answer has no box corners, so its cameras come from the outline).
 *
 * PHOTO_FRAME_DIR holds `case.json` ({ name, category, widthMm, depthMm, heightMm, photos: [{ file, slot }], statedLegs? }:
 * the photos in the set's order with their slots FRONT, DIAGONAL_LEFT, DIAGONAL_RIGHT, SIDE, BACK, CLOSEUP) and `draft.json`,
 * the blueprint whose frame the bars replace (a photo-model version's `draft`, as `photo_model_versions.draft` holds it;
 * the slots as the product's photo set has them, `capture_evidence.slots`, in the same order as its frames). Each run writes `_runs/<PHOTO_FRAME_RUN>/` (default `frame-1`): `answer-frame.json`, `answer-fix.json`, `result.json`.
 * An answer already there is reused, never paid for twice.
 *
 * Money: each call's worst case (the prompt as a cache write plus 32 000 output tokens) is reserved against AI_LIVE_MAX_USD
 * (the guard's default of 0.10 lets no call through) and, when CAPTURE_SPIKE_DIR is given, against that ledger's cap
 * CAPTURE_SPIKE_CAP_USD (default 50) with role `frame-photos`. Model: PHOTO_FRAME_MODEL (default claude-opus-5-5), effort
 * PHOTO_FRAME_EFFORT (default medium, as the product runner's frame calls: at high the first trial's 32 000 tokens all went to
 * thinking). The effort is part of an answer's inputs, so an answer of another effort is never reused.
 * Expected: 0.40 to 0.60 USD a call, a round with its fix 0.80 to 1.20 USD; at most 2 × 1.04 USD.
 *
 * Not verified by this script: the product client's structured-output path (`AiClient.generate` with a schema); this calls
 * the SDK directly, as the judge's instrument does. Like that client it sends no thinking setting and retries nothing.
 */
const env = process.env;
const REPO = resolve(__dirname, '../../../..');
const DIR = resolve(env.PHOTO_FRAME_DIR ?? '.');
const SPIKE_DIR = env.CAPTURE_SPIKE_DIR ? resolve(env.CAPTURE_SPIKE_DIR) : null;
const outsideRepo = (path: string) => path !== REPO && !path.startsWith(REPO + sep);
const DRY = env.PHOTO_FRAME_DRY === '1' && !LIVE_ENABLED && Boolean(env.PHOTO_FRAME_DIR) && outsideRepo(DIR);
const ENABLED = !DRY && LIVE_ENABLED && env.RUN_PHOTO_FRAME === '1' && Boolean(env.PHOTO_FRAME_DIR) && outsideRepo(DIR) && (!SPIKE_DIR || outsideRepo(SPIKE_DIR));
const RUN = /^[a-z0-9_-]{1,40}$/.test(env.PHOTO_FRAME_RUN ?? '') ? env.PHOTO_FRAME_RUN! : 'frame-1';
const RUN_DIR = join(DIR, '_runs', RUN);
const MODEL = env.PHOTO_FRAME_MODEL ?? 'claude-opus-5-5';
/** Trial knob: the effort of the frame call (default medium, as the product runner's frame calls; part 8b's first trial). */
const EFFORT = (['low', 'medium', 'high'] as const).find((value) => value === env.PHOTO_FRAME_EFFORT) ?? 'medium';
const LIMITS = photoModelCallLimits('FIRST', 'frame');
const LEDGER = SPIKE_DIR ? join(SPIKE_DIR, '_spike', 'calls.jsonl') : null;
const capUsd = Number(env.CAPTURE_SPIKE_CAP_USD);
const CAP_MICRO_USD = (env.CAPTURE_SPIKE_CAP_USD && Number.isFinite(capUsd) && capUsd >= 0 ? capUsd : 50) * 1_000_000;

const caseSchema = z.strictObject({
  name: z.string().min(1).max(500),
  category: z.string().min(1).max(500),
  widthMm: z.number().positive(),
  depthMm: z.number().positive(),
  heightMm: z.number().positive(),
  photos: z.array(z.strictObject({ file: z.string().min(1).max(200).regex(/^[^/\\]+$/), slot: z.enum(['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE', 'BACK', 'CLOSEUP']) })).min(2).max(12),
  statedLegs: z.number().int().min(0).max(64).optional(),
});

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

interface Built {
  facts: z.infer<typeof caseSchema>;
  draft: Record<string, unknown>;
  evidence: PhotoFrameEvidence;
  /** The photos as the runner sends them: "Photo n", then the image (the last one cached). */
  photoBlocks: Anthropic.ContentBlockParam[];
  text: string;
}

/** The case as the runner would make its first-round frame call: photos at 1280 px, their labels, the task. */
async function build(): Promise<Built> {
  const facts = caseSchema.parse(readJson(join(DIR, 'case.json')));
  const draft = readJson(join(DIR, 'draft.json'));
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('draft.json is not a blueprint object');
  const size = { width: facts.widthMm / 1000, depth: facts.depthMm / 1000, height: facts.heightMm / 1000 };
  const box = boxMmOf(size);
  const photoBlocks: Anthropic.ContentBlockParam[] = [];
  const frames: { width: number; height: number }[] = [];
  for (const [index, photo] of facts.photos.entries()) {
    const stored = readFileSync(join(DIR, photo.file));
    const meta = await sharp(stored).metadata();
    frames.push({ width: meta.width ?? 0, height: meta.height ?? 0 });
    const edge = CALL_PHOTO_EDGES[0];
    const sent = Math.max(meta.width ?? 0, meta.height ?? 0) <= edge ? stored : await sharp(stored).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    photoBlocks.push({ type: 'text', text: `Photo ${index}` });
    photoBlocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: sent.toString('base64') }, ...(index === facts.photos.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}) });
  }
  const views = photoFrameViewsOf({ slots: facts.photos.map((photo) => photo.slot), frames }, facts.photos.map((_photo, index) => index));
  const condition = photoFrameCondition(draft, views);
  if (!condition.run) throw new Error(`the frame layer would not run on this case: ${condition.skip}`);
  const evidence = photoFrameEvidenceOf(draft, box, views)!;
  const text = photoFrameTask({
    product: { name: facts.name, category: facts.category, ...size },
    views: evidence.views.map(({ photo, slot }) => ({ photo, slot })), supports: photoFrameSupportsOf(evidence.geometry),
    currentFrame: evidence.currentFrame, toleranceMm: evidence.toleranceMm,
    points: [], earlier: [], answers: [], counts: facts.statedLegs === undefined ? [] : [{ key: 'LEGS', count: facts.statedLegs }],
  });
  return { facts, draft: draft as Record<string, unknown>, evidence, photoBlocks, text };
}

const reserveOf = (model: SpikeModel, built: Built, text: string) =>
  spikeWorstCaseMicroUsd(model, estimatePromptTokens({ textChars: SYSTEM.length + text.length, photos: built.facts.photos.length, renders: 0 }), LIMITS.maxTokens);

interface Answer { inputs?: string; json: Record<string, unknown> | null; stop: string | null; usage: Record<string, number | null>; costMicroUsd: number; ms: number }

/** A hash of everything an answer is made from: the model, the system prompt, the schema, the photos as sent and the task. */
const inputsOf = (model: string, built: Built, text: string): string =>
  createHash('sha256').update(JSON.stringify({
    prompt: PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS, model, effort: EFFORT, system: SYSTEM, schema: PHOTO_FRAME_SCHEMA, maxTokens: LIMITS.maxTokens, text,
    photos: built.photoBlocks.map((block) => (block.type === 'image' && block.source.type === 'base64' ? createHash('sha256').update(block.source.data).digest('hex') : block.type === 'text' ? block.text : '')),
  })).digest('hex').slice(0, 24);

async function ask(client: Anthropic, model: SpikeModel, built: Built, text: string, role: 'frame' | 'frameFix'): Promise<Answer> {
  const reserve = reserveOf(model, built, text);
  const refusal = spendRefusal({
    ledgerMicroUsd: LEDGER ? ledgerMicroUsd(readLedger(LEDGER)) : 0, capMicroUsd: LEDGER ? CAP_MICRO_USD : Number.MAX_SAFE_INTEGER,
    invocationMicroUsd: invocationMicroUsd(env.AI_LIVE_SPEND_FILE), invocationCapMicroUsd: liveMaxUsd() * 1_000_000, reserveMicroUsd: reserve,
  });
  if (refusal) throw new SpendStop(refusal);
  const started = Date.now();
  const base = { at: new Date().toISOString(), run: RUN, product: built.facts.name.slice(0, 80), cell: 'frame-photos', model, role: 'frame-photos', round: role === 'frame' ? 1 : 2 };
  let message: Anthropic.Message;
  try {
    message = await client.messages.stream({
      model, max_tokens: LIMITS.maxTokens,
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [...built.photoBlocks, { type: 'text', text }] }],
      output_config: { effort: EFFORT, format: { type: 'json_schema', schema: structuredClone(PHOTO_FRAME_SCHEMA) as Record<string, unknown> } },
    }).finalMessage();
  } catch (error) {
    // A request refused outright (4xx) was not billed; anything else may have been: its worst case is booked.
    const refused = error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 400 && error.status < 500;
    const cost = refused ? 0 : reserve;
    if (LEDGER) appendLedger(LEDGER, { ...base, servedBy: null, stop: null, refusal: null, inputTokens: 0, outputTokens: 0, thinkingTokens: null, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: cost, ms: Date.now() - started, failed: error instanceof Error ? error.name : 'error' });
    recordLiveSpend(cost);
    throw error;
  }
  const usage = {
    inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens,
    thinkingTokens: message.usage.output_tokens_details?.thinking_tokens ?? null,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0, cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
  };
  const costMicroUsd = spikeCostMicroUsd(model, usage);
  if (LEDGER) appendLedger(LEDGER, { ...base, servedBy: message.model, stop: message.stop_reason, refusal: null, ...usage, costMicroUsd, ms: Date.now() - started });
  try { recordLiveSpend(costMicroUsd); } catch { /* the stop is checked before the next call */ }
  const raw = message.content.filter((block): block is Anthropic.TextBlock => block.type === 'text').map((block) => block.text).join('');
  let json: unknown = null;
  if (raw && message.stop_reason === 'end_turn') {
    try { json = JSON.parse(raw); } catch { json = jsonOf(raw); }
  }
  return { json: json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null, stop: message.stop_reason, usage, costMicroUsd, ms: Date.now() - started };
}

/** One stored answer, or the call that makes it. An answer made from other inputs is never reused: the run stops instead. */
async function answerOf(file: string, inputs: string, call: () => Promise<Answer>): Promise<Answer> {
  if (existsSync(file)) {
    const stored = readJson(file) as Answer;
    if (stored.inputs !== inputs) throw new Error(`${file} was made from other inputs (prompt, schema, model, photos, draft or task changed): give a new PHOTO_FRAME_RUN`);
    return stored;
  }
  const answer = { inputs, ...(await call()) };
  writeJson(file, answer);
  return answer;
}

describe.skipIf(!DRY)('OC-10a part 8b: frame against the photos, dry (no network, no key)', () => {
  it('builds the frame call and prints what it would reserve', async () => {
    if (!isSpikeModel(MODEL)) throw new Error(`no price for ${MODEL}`);
    const built = await build();
    printTable(`OC-10a 8b dry: ${MODEL}, prompt ${PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS}`, [{
      photos: built.facts.photos.length, frameViews: built.evidence.views.map((view) => `${view.photo}:${view.slot}`).join(' '), toleranceMm: built.evidence.toleranceMm,
      taskChars: built.text.length, effort: EFFORT, reserveUsdPerCall: (reserveOf(MODEL, built, built.text) / 1e6).toFixed(3), maxUsdRound: ((2 * reserveOf(MODEL, built, built.text)) / 1e6).toFixed(3),
    }]);
    // The answers already paid for, fitted again with the current code: read only, nothing is written.
    const runs = existsSync(join(DIR, '_runs')) ? readdirSync(join(DIR, '_runs')).filter((name) => /^[a-z0-9_-]{1,40}$/.test(name)).sort() : [];
    const stated = built.facts.statedLegs === undefined ? {} : { legs: built.facts.statedLegs };
    for (const run of runs) {
      for (const file of ['answer-frame.json', 'answer-fix.json']) {
        const path = join(DIR, '_runs', run, file);
        if (!existsSync(path)) continue;
        const stored = readJson(path) as Partial<Answer>;
        if (!stored.json) continue;
        const assembly = assemblePhotoFrameSafely(stored.json, built.evidence, built.draft, stated);
        const title = `OC-10a 8b dry re-fit: ${run}/${file}`;
        printTable(`${title}: cameras`, assembly.fit.cameras.map((cam) => ({
          photo: cam.photo, slot: cam.slot, side: cam.side, fit: cam.fit, yaw: cam.yawDeg.toFixed(1), pitch: cam.pitchDeg.toFixed(1), roll: cam.rollDeg.toFixed(1),
          focalMm: cam.focalMm, distanceMm: Math.round(Math.hypot(cam.at.x - built.evidence.box.width / 2, cam.at.y - built.evidence.box.height / 2, cam.at.z - built.evidence.box.depth / 2)), cornerRmsMm: cam.cornerRmsMm === null ? '-' : cam.cornerRmsMm.toFixed(1),
        })));
        printTable(`${title}: bars`, assembly.fit.bars.map((bar) => {
          const why = assembly.answer.refused?.find((r) => r.id === bar.bar)?.why ?? '-';
          return { bar: bar.bar, photos: bar.photos.join(' '), maxErrorMm: bar.maxErrorMm, refused: bar.refused ?? '-', why: why.slice(0, 160) };
        }));
        printTable(`${title}: outcome`, [{ ok: assembly.ok, buildable: assembly.buildable, none: photoFrameNoneOf(assembly) ?? '-', unfit: assembly.fit.unfit.join(' ') || '-', loose: assembly.connections.dangling.length, problems: assembly.problems.length }]);
        if (assembly.fit.lines.length) printTable(`${title}: lines`, assembly.fit.lines.map((line) => ({ line: line.slice(0, 400) })));
        // Diagnostic only: how far the photos agree when every outline camera is taken, however badly its outline fits.
        const read = photoFrameAnswerOf(stored.json);
        const loose = read ? fitPhotoFrame(read, built.evidence, { outlineRmsMax: Infinity }) : null;
        if (loose && loose.cameras.length > assembly.fit.cameras.length) {
          printTable(`${title}: diagnostic, every outline camera taken`, loose.bars.map((bar) => ({
            bar: bar.bar, photos: bar.photos.join(' '), maxErrorMm: bar.maxErrorMm, refused: bar.refused ?? '-',
            why: (loose.answer.refused?.find((r) => r.id === bar.bar)?.why ?? '-').slice(0, 160),
          })));
        }
      }
    }
  });
});

describe.skipIf(!ENABLED)('OC-10a part 8b: frame against the photos (paid)', () => {
  it('one frame round on the case\'s photos', async () => {
    expect(outsideRepo(DIR), `PHOTO_FRAME_DIR must be outside the repository (${REPO})`).toBe(true);
    if (!isSpikeModel(MODEL)) throw new Error(`no price for ${MODEL}`);
    if (LEDGER && !existsSync(LEDGER)) throw new Error(`the spike ledger ${LEDGER} does not exist`);
    const built = await build();
    const ai = liveAi();
    const client = new Anthropic({ apiKey: ai.key, baseURL: ai.baseUrl, maxRetries: 0, timeout: 10 * 60_000 });
    mkdirSync(RUN_DIR, { recursive: true });
    const stated = built.facts.statedLegs === undefined ? {} : { legs: built.facts.statedLegs };

    const first = await answerOf(join(RUN_DIR, 'answer-frame.json'), inputsOf(MODEL, built, built.text), () => ask(client, MODEL, built, built.text, 'frame'));
    let assembly = assemblePhotoFrameSafely(first.json, built.evidence, built.draft, stated);
    const calls = [{ task: 'frame', ...first }];
    let fixed = false;
    if (!assembly.ok && first.json) {
      const found = frameFixInput(assembly);
      const fixText = photoFrameFixTask(built.text, first.json, found.dangling, found.lines);
      const fix = await answerOf(join(RUN_DIR, 'answer-fix.json'), inputsOf(MODEL, built, fixText), () => ask(client, MODEL, built, fixText, 'frameFix'));
      calls.push({ task: 'frameFix', ...fix });
      const second = assemblePhotoFrameSafely(fix.json, built.evidence, built.draft, stated);
      if (second.buildable) { assembly = second; fixed = true; }
    }
    const none = photoFrameNoneOf(assembly);
    const record = none === null ? photoFrameRecordOf(assembly, built.evidence, fixed) : { applied: false, why: none };
    const rows = record.applied ? withFrameRows(tableOfRows([]), { record: record as never, framePresent: true, ...(stated.legs === undefined ? {} : { statedLegs: stated.legs }) }).rows : [];
    writeJson(join(RUN_DIR, 'result.json'), { prompt: PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS, model: MODEL, record, rows, problems: assembly.problems, dangling: assembly.connections.dangling, fit: assembly.fit });

    printTable(`OC-10a 8b: ${built.facts.name} (${MODEL}, effort ${EFFORT})`, calls.map((call) => ({
      task: call.task, stop: call.stop, input: call.usage.inputTokens, cacheWrite: call.usage.cacheWriteTokens, cacheRead: call.usage.cacheReadTokens,
      output: call.usage.outputTokens, thinking: call.usage.thinkingTokens, seconds: Math.round(call.ms / 1000), usd: (call.costMicroUsd / 1e6).toFixed(3),
    })));
    printTable('OC-10a 8b: cameras', assembly.fit.cameras.map((cam) => ({ photo: cam.photo, slot: cam.slot, side: cam.side, yaw: cam.yawDeg.toFixed(1), pitch: cam.pitchDeg.toFixed(1), roll: cam.rollDeg.toFixed(1), focalMm: cam.focalMm, cornerRmsMm: cam.cornerRmsMm?.toFixed(1) ?? '-', fit: cam.fit })));
    printTable('OC-10a 8b: bars', assembly.fit.bars.map((bar) => ({ bar: bar.bar, photos: bar.photos.join(' '), maxErrorMm: bar.maxErrorMm, refused: bar.refused ?? '-', snapped: bar.snapped.map((s) => `${s.end}->${s.onto} ${s.mm}`).join('; ') || '-' })));
    printTable('OC-10a 8b: outcome', [{
      applied: record.applied, why: record.applied ? '-' : String((record as { why: string }).why), fixed, loose: assembly.connections.dangling.length, problems: assembly.problems.length,
      frameUnmeasured: rows.find((row) => row.code === 'FRAME_UNMEASURED')?.level ?? '-', countDiffers: rows.find((row) => row.code === 'COUNT_DIFFERS')?.level ?? '-',
      roundUsd: (calls.reduce((sum, call) => sum + call.costMicroUsd, 0) / 1e6).toFixed(3), thisRunLimitUsd: liveMaxUsd().toFixed(2),
    }]);
  }, 30 * 60_000);
});
