import { LIVE_ENABLED, liveAi, liveMaxUsd, printTable, recordLiveSpend } from './guard';
import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonOf } from '../../src/ai/ai-plain-json';
import { AI_TOKEN_CAPS } from '../../src/ai/ai.types';
import { JUDGE_VIEWS } from '../../src/capture-ai/codes';
import { judgeAnswerOf, type StoredJudgement } from '../../src/capture-ai/judge-answer';
import { pickJudgeImages, type JudgeImagePlan, type JudgeKind } from '../../src/capture-ai/judge-images';
import { JUDGE_PROMPT_VERSION, JUDGE_SYSTEM, judgeFrameLabel, judgeRenderLabel, judgeTask } from '../../src/capture-ai/judge-prompt';
import { JUDGE_SCHEMA, JUDGE_SCHEMA_VERSION } from '../../src/capture-ai/judge-schema';
import { isSpikeModel, spikeCostMicroUsd, spikeWorstCaseMicroUsd, type SpikeModel } from './capture/pricing';
import { estimatePromptTokens } from '../../src/photo-model/image-budget';
import { appendLedger, invocationMicroUsd, ledgerMicroUsd, readLedger, spendRefusal, SpendStop, type LedgerEntry } from './capture/spend';

/**
 * OC-08 08b-0, the instrument (opt-in, paid, never in CI): the capture judge's prompt, schema and image budget, run on
 * stored scans with their review renders at two sizes, several times each, so that the owner can read real judgements
 * and the render size and the 6000-token cap can be settled. See docs/tasks/capture/OC-08-capture-ai.md, increment 1.
 *
 *   env -u CI RUN_AI_LIVE=1 RUN_CAPTURE_JUDGE=1 AI_LIVE_MAX_USD=3 CAPTURE_JUDGE_DIR=<capture-spike-data>/_judge \
 *     pnpm --filter @keyif/api exec vitest run --config vitest.ai-live.config.ts test/live/capture-judge.live.ts
 *
 * Name this file to vitest, as above: with RUN_AI_LIVE=1 a wider filter also runs the other paid live suites.
 * With CAPTURE_JUDGE_DIR or CAPTURE_SPIKE_DIR inside the repository, nothing in this file runs.
 *
 * Dry mode, free: CAPTURE_JUDGE_DRY=1 with CAPTURE_JUDGE_DIR (and without RUN_AI_LIVE) builds every call's content
 * exactly as a live run would and prints what each call would reserve. It never reads a key or creates a client.
 *
 * CAPTURE_JUDGE_DIR holds one folder per case: `case.json` (name, category, widthMm, depthMm, heightMm, kind ROOT or
 * CHILD, note), `frames/NN.jpg` (the reference photos, as the evidence set would hold them) and the renders
 * `before-<size>/<view>.png` and, for a child, `after-<size>/<view>.png` (apps/worker/src/repair/eval/judge-renders.ts).
 *
 * Money: every call is reserved and booked in the OC-01 spike's ledger, `<CAPTURE_SPIKE_DIR>/_spike/calls.jsonl`
 * (CAPTURE_SPIKE_DIR defaults to the parent of CAPTURE_JUDGE_DIR), under the spike's cap CAPTURE_SPIKE_CAP_USD
 * (default 30), with role `judge`. AI_LIVE_MAX_USD caps this invocation (the guard's default of 0.10 lets no call
 * through). Both are checked before a call is sent, with the call's worst case added.
 *
 * Knobs: CAPTURE_JUDGE_RUN (run id, default judge-1), CAPTURE_JUDGE_CASES (comma list), CAPTURE_JUDGE_SIZES (default
 * 256,512), CAPTURE_JUDGE_CALLS (1 to 5, default 3), CAPTURE_JUDGE_MODEL (default claude-opus-5-5).
 *
 * Resuming: each answer is stored as `<dir>/_runs/<run>/<case>/<size>/answer-<n>.json` as it arrives, with a hash of
 * everything it was made from, and read back on the next run: nothing is paid for twice. A stored answer made from
 * other inputs (another prompt, schema, model, frames or renders) stops the run: give a new CAPTURE_JUDGE_RUN.
 *
 * Like production's AiClient, a call has no thinking setting (the model's adaptive default), no refusal fallback and no
 * SDK retry; a refusal or a cut-off answer is stored as a result.
 */
const env = process.env;
const REPO = resolve(__dirname, '../../../..');
const DIR = resolve(env.CAPTURE_JUDGE_DIR ?? '.');
const SPIKE_DIR = resolve(env.CAPTURE_SPIKE_DIR ?? dirname(DIR));
/** Both data directories must be outside the repository; otherwise nothing here runs at all. */
const outsideRepo = () => DIR !== REPO && !DIR.startsWith(REPO + sep) && SPIKE_DIR !== REPO && !SPIKE_DIR.startsWith(REPO + sep);
const DRY = env.CAPTURE_JUDGE_DRY === '1' && !LIVE_ENABLED && Boolean(env.CAPTURE_JUDGE_DIR) && outsideRepo();
const ENABLED = !DRY && LIVE_ENABLED && env.RUN_CAPTURE_JUDGE === '1' && Boolean(env.CAPTURE_JUDGE_DIR) && outsideRepo();
const LEDGER = join(SPIKE_DIR, '_spike', 'calls.jsonl');
/** The spike's run id rule (`rescore.ts`), copied: that file is another increment's and may change under it. */
const RUN_ID = /^[a-z0-9_-]{1,40}$/;
const RUN = RUN_ID.test(env.CAPTURE_JUDGE_RUN ?? '') ? env.CAPTURE_JUDGE_RUN! : 'judge-1';
const RUN_DIR = join(DIR, '_runs', RUN);
const list = (value: string | undefined) => (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
const SIZES = list(env.CAPTURE_JUDGE_SIZES ?? '256,512').map(Number);
const callsRaw = Number(env.CAPTURE_JUDGE_CALLS ?? '3');
const CALLS = Number.isInteger(callsRaw) && callsRaw >= 1 && callsRaw <= 5 ? callsRaw : 3;
const MODEL = env.CAPTURE_JUDGE_MODEL ?? 'claude-opus-5-5';
const EFFORT = 'medium' as const;
/** The production cap of `capture-judge`, read from the client's own table. */
const MAX_TOKENS = AI_TOKEN_CAPS['capture-judge'];
const capUsd = Number(env.CAPTURE_SPIKE_CAP_USD);
const CAP_MICRO_USD = (env.CAPTURE_SPIKE_CAP_USD && Number.isFinite(capUsd) && capUsd >= 0 ? capUsd : 30) * 1_000_000;
/** The client's limit on the base64 of one capture request (`ai.client.ts`). */
const MAX_IMAGE_DATA_CHARS = 12 * 1_048_576;
/** One case: up to 5 calls at each of two sizes, each up to about two minutes. */
const CASE_MS = 30 * 60_000;

const caseSchema = z.strictObject({
  name: z.string().min(1).max(500),
  category: z.string().min(1).max(500),
  widthMm: z.number().positive(),
  depthMm: z.number().positive(),
  heightMm: z.number().positive(),
  kind: z.enum(['ROOT', 'CHILD']),
  note: z.string().max(1000),
});
type JudgeCase = z.infer<typeof caseSchema>;

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

const findCases = (): string[] => {
  if (!existsSync(DIR)) return [];
  const wanted = list(env.CAPTURE_JUDGE_CASES);
  return readdirSync(DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !/^[._]/.test(entry.name) && existsSync(join(DIR, entry.name, 'case.json')))
    .map((entry) => entry.name)
    .filter((name) => wanted.length === 0 || wanted.includes(name))
    .sort();
};
const cases = DRY || ENABLED ? findCases() : [];

/** Width and height from a PNG's IHDR. */
const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

interface BuiltCall {
  facts: JudgeCase;
  plan: JudgeImagePlan;
  content: Anthropic.ContentBlockParam[];
  /** A hash of everything that decides what an answer to this content means. */
  inputs: string;
  promptTokens: number;
  reserveMicroUsd: number;
  frameBytes: number;
  base64Chars: number;
}

/** The content of one call for one case at one render size, built as the production runner will build it. */
function buildCall(name: string, size: number, model: SpikeModel): BuiltCall {
  const dir = join(DIR, name);
  const facts = caseSchema.parse(readJson(join(dir, 'case.json')));
  const frameFiles = readdirSync(join(dir, 'frames')).filter((file) => /^\d{2}\.jpg$/.test(file)).sort();
  const frames = frameFiles.map((file) => ({ index: Number(file.slice(0, 2)), bytes: statSync(join(dir, 'frames', file)).size }));
  const setExists = (phase: 'before' | 'after') => JUDGE_VIEWS.every((view) => existsSync(join(dir, `${phase}-${size}`, `${view}.png`)));
  const plan = pickJudgeImages({ kind: facts.kind as JudgeKind, frames, renders: { before: setExists('before'), after: setExists('after') } });
  if (!plan.renders.some((render) => render.phase === 'before')) throw new Error(`${name}: no before-${size} renders`);
  if (facts.kind === 'CHILD' && !plan.renders.some((render) => render.phase === 'after')) throw new Error(`${name}: a child without after-${size} renders`);

  const text = (value: string): Anthropic.TextBlockParam => ({ type: 'text', text: value });
  const content: Anthropic.ContentBlockParam[] = [];
  const shas: string[] = [];
  let base64Chars = 0;
  plan.frames.forEach((index, i) => {
    const bytes = readFileSync(join(dir, 'frames', `${String(index).padStart(2, '0')}.jpg`));
    const data = bytes.toString('base64');
    base64Chars += data.length;
    shas.push(sha(bytes));
    content.push(text(judgeFrameLabel(i + 1, plan.frames.length)));
    // The one image breakpoint: every call of a case starts with the same frames, at both sizes.
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data }, ...(i === plan.frames.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}) });
  });
  const renderSizes: { width: number; height: number }[] = [];
  for (const render of plan.renders) {
    const bytes = readFileSync(join(dir, `${render.phase}-${size}`, `${render.view}.png`));
    const data = bytes.toString('base64');
    base64Chars += data.length;
    shas.push(sha(bytes));
    renderSizes.push(pngSize(bytes));
    content.push(text(judgeRenderLabel(facts.kind, render.phase, render.view)));
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
  }
  const task = judgeTask({ kind: facts.kind, name: facts.name, category: facts.category, widthMm: facts.widthMm, depthMm: facts.depthMm, heightMm: facts.heightMm });
  content.push(text(task));

  const images = content.filter((block) => block.type === 'image').length;
  if (content.length !== plan.blocks || images !== plan.images) throw new Error(`${name}: built ${content.length} blocks and ${images} images, the plan says ${plan.blocks} and ${plan.images}`);
  if (base64Chars > MAX_IMAGE_DATA_CHARS) throw new Error(`${name} at ${size}: ${base64Chars} base64 characters, above the client's 12 MiB`);

  const textChars = JUDGE_SYSTEM.length + content.reduce((n, block) => n + (block.type === 'text' ? block.text.length : 0), 0);
  // Frames are reserved as photos, renders by their own pixels.
  const promptTokens = estimatePromptTokens({ textChars, photos: plan.frames.length, renders: 0, images: renderSizes });
  const inputs = sha(JSON.stringify({ prompt: JUDGE_PROMPT_VERSION, schema: JUDGE_SCHEMA_VERSION, system: sha(JUDGE_SYSTEM), schemaJson: sha(JSON.stringify(JUDGE_SCHEMA)), model, effort: EFFORT, maxTokens: MAX_TOKENS, task, labels: content.filter((block) => block.type === 'text').map((block) => (block as Anthropic.TextBlockParam).text), images: shas })).slice(0, 24);
  return { facts, plan, content, inputs, promptTokens, reserveMicroUsd: spikeWorstCaseMicroUsd(model, promptTokens, MAX_TOKENS), frameBytes: plan.frameBytes, base64Chars };
}

interface StoredAnswer {
  inputs: string;
  model: string;
  effort: string;
  stop: string | null;
  refusal: string | null;
  /** The answer's text as it came; null when there was none. */
  raw: string | null;
  /** What the lenient parser kept of it; null when it is not a usable answer. */
  parsed: StoredJudgement | null;
  usage: { inputTokens: number; outputTokens: number; thinkingTokens: number | null; cacheWriteTokens: number; cacheReadTokens: number };
  costMicroUsd: number;
  ms: number;
}

/** Books a call: the ledger first, then the guard's count of this invocation (its stop is checked before the next call). */
const charge = (entry: LedgerEntry) => {
  appendLedger(LEDGER, entry);
  try { recordLiveSpend(entry.costMicroUsd); } catch { /* refused before the next call */ }
};

const retryable = (error: unknown) =>
  error instanceof Anthropic.APIConnectionError || (error instanceof Anthropic.APIError && (error.status === 429 || (error.status ?? 0) >= 500));

async function ask(client: Anthropic, signal: AbortSignal, name: string, size: number, n: number, model: SpikeModel, call: BuiltCall): Promise<StoredAnswer> {
  const refusal = spendRefusal({
    ledgerMicroUsd: ledgerMicroUsd(readLedger(LEDGER)),
    capMicroUsd: CAP_MICRO_USD,
    invocationMicroUsd: invocationMicroUsd(env.AI_LIVE_SPEND_FILE),
    invocationCapMicroUsd: liveMaxUsd() * 1_000_000,
    reserveMicroUsd: call.reserveMicroUsd,
  });
  if (refusal) throw new SpendStop(refusal);
  signal.throwIfAborted();
  const base = { at: new Date().toISOString(), run: RUN, product: name, cell: `judge/${size}`, model, role: 'judge', round: n };
  const send = () =>
    client.messages
      .stream(
        {
          model,
          max_tokens: MAX_TOKENS,
          system: [{ type: 'text', text: JUDGE_SYSTEM, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: call.content }],
          output_config: { effort: EFFORT, format: { type: 'json_schema', schema: structuredClone(JUDGE_SCHEMA) as Record<string, unknown> } },
        },
        { signal },
      )
      .finalMessage();
  const started = Date.now();
  let answer: Anthropic.Message;
  try {
    try {
      answer = await send();
    } catch (error) {
      if (!retryable(error) || signal.aborted) throw error;
      await new Promise((wait) => setTimeout(wait, 20_000));
      answer = await send();
    }
  } catch (error) {
    const failed = error instanceof Anthropic.APIError ? `${error.status ?? 'connection'}` : error instanceof Error ? error.name : 'error';
    // A request the API refused outright (4xx) was not billed. Anything else may have been: book its worst case.
    const refused = error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 400 && error.status < 500;
    charge({ ...base, servedBy: null, stop: null, refusal: null, inputTokens: 0, outputTokens: 0, thinkingTokens: null, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: refused ? 0 : call.reserveMicroUsd, ms: Date.now() - started, failed });
    throw error;
  }
  const usage = {
    inputTokens: answer.usage.input_tokens,
    outputTokens: answer.usage.output_tokens,
    thinkingTokens: answer.usage.output_tokens_details?.thinking_tokens ?? null,
    cacheWriteTokens: answer.usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: answer.usage.cache_read_input_tokens ?? 0,
  };
  const costMicroUsd = spikeCostMicroUsd(model, usage);
  const stop = answer.stop_reason;
  const refusalCategory = stop === 'refusal' ? answer.stop_details?.category ?? 'uncategorised' : null;
  const ms = Date.now() - started;
  charge({ ...base, servedBy: answer.model, stop, refusal: refusalCategory, ...usage, costMicroUsd, ms });
  const raw = answer.content.filter((block): block is Anthropic.TextBlock => block.type === 'text').map((block) => block.text).join('') || null;
  let json: unknown = null;
  if (raw !== null && stop === 'end_turn') {
    try { json = JSON.parse(raw); } catch { json = jsonOf(raw); }
  }
  return { inputs: call.inputs, model, effort: EFFORT, stop, refusal: refusalCategory, raw, parsed: judgeAnswerOf(json), usage, costMicroUsd, ms };
}

// ---- the summary ----

interface Spread { median: number | null; min: number | null; max: number | null }
function spread(values: readonly (number | null | undefined)[]): Spread {
  const usable = values.filter((value): value is number => typeof value === 'number').sort((a, b) => a - b);
  if (usable.length === 0) return { median: null, min: null, max: null };
  const middle = usable.length >> 1;
  return { median: usable.length % 2 ? usable[middle]! : (usable[middle - 1]! + usable[middle]!) / 2, min: usable[0]!, max: usable.at(-1)! };
}
const spreadCell = (s: Spread) => (s.median === null ? null : s.min === s.max ? String(s.median) : `${s.median} (${s.min}-${s.max})`);
/** `CODE x2` for a code two of the calls named, most named first. */
function namedBy(answers: readonly StoredAnswer[], pick: (judgement: StoredJudgement) => string[]): string {
  const counts = new Map<string, number>();
  for (const answer of answers) for (const code of new Set(answer.parsed ? pick(answer.parsed) : [])) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code, count]) => `${code} x${count}`).join(', ');
}

function summarise(): void {
  if (!existsSync(RUN_DIR)) return;
  const rows: Record<string, unknown>[] = [];
  const notes: { name: string; size: number; noteTr: string }[] = [];
  for (const name of readdirSync(RUN_DIR).filter((entry) => statSync(join(RUN_DIR, entry)).isDirectory()).sort()) {
    for (const sizeDir of readdirSync(join(RUN_DIR, name)).filter((entry) => /^\d+$/.test(entry)).sort((a, b) => Number(a) - Number(b))) {
      const dir = join(RUN_DIR, name, sizeDir);
      const answers = readdirSync(dir).filter((file) => /^answer-\d+\.json$/.test(file)).sort((a, b) => Number(a.slice(7, -5)) - Number(b.slice(7, -5))).map((file) => readJson(join(dir, file)) as StoredAnswer);
      if (answers.length === 0) continue;
      const parsed = answers.map((answer) => answer.parsed);
      const first = parsed.find((judgement) => judgement !== null);
      if (first) notes.push({ name, size: Number(sizeDir), noteTr: first.noteTr });
      rows.push({
        case: name, size: Number(sizeDir), calls: answers.length, usable: parsed.filter(Boolean).length,
        score: spread(parsed.map((p) => p?.score)), layout: spread(parsed.map((p) => p?.layout)), detail: spread(parsed.map((p) => p?.detail)), materials: spread(parsed.map((p) => p?.materials)),
        flaws: namedBy(answers, (j) => j.flaws.map((flaw) => flaw.code)),
        advice: namedBy(answers, (j) => j.advice.map((advice) => advice.code + (advice.params.part ? `/${advice.params.part}` : ''))),
        stops: [...new Set(answers.map((answer) => answer.stop ?? 'none'))].join(','),
        maxOutput: Math.max(...answers.map((answer) => answer.usage.outputTokens)),
        maxThinking: Math.max(...answers.map((answer) => answer.usage.thinkingTokens ?? 0)),
        maxInput: Math.max(...answers.map((answer) => answer.usage.inputTokens + answer.usage.cacheWriteTokens + answer.usage.cacheReadTokens)),
        usd: answers.reduce((sum, answer) => sum + answer.costMicroUsd, 0) / 1e6,
      });
    }
  }
  const spentUsd = ledgerMicroUsd(readLedger(LEDGER)) / 1e6;
  writeJson(join(RUN_DIR, 'summary.json'), { run: RUN, model: MODEL, effort: EFFORT, maxTokens: MAX_TOKENS, promptVersion: JUDGE_PROMPT_VERSION, schemaVersion: JUDGE_SCHEMA_VERSION, ledgerUsd: spentUsd, capUsd: CAP_MICRO_USD / 1e6, rows, notes });
  printTable(
    `OC-08 judge ${RUN} (${MODEL}, effort ${EFFORT}; scores: median, and the range when the calls differ; codes: how many calls named each)`,
    rows.map((row) => ({
      case: row.case as string, size: row.size as number, calls: `${row.usable as number}/${row.calls as number}`,
      score: spreadCell(row.score as Spread), layout: spreadCell(row.layout as Spread), detail: spreadCell(row.detail as Spread), materials: spreadCell(row.materials as Spread),
      flaws: (row.flaws as string) || '-', advice: (row.advice as string) || '-',
      maxOut: row.maxOutput as number, maxThink: row.maxThinking as number, stops: row.stops as string, usd: (row.usd as number).toFixed(3),
    })),
  );
  // The notes are model output, written for the owner to read; they hold no key and, by the prompt, no personal data.
  process.stdout.write(`\nnoteTr of the first usable call\n${notes.map((note) => `- ${note.name} @ ${note.size}: ${note.noteTr}`).join('\n')}\n`);
  printTable('OC-08 spend', [{ ledgerUsd: spentUsd.toFixed(3), capUsd: (CAP_MICRO_USD / 1e6).toFixed(2), thisRunLimitUsd: liveMaxUsd().toFixed(2) }]);
}

describe.skipIf(!DRY)('OC-08 judge instrument, dry (no network, no key)', () => {
  it('builds every call and prints what it would reserve', () => {
    expect(outsideRepo(), `CAPTURE_JUDGE_DIR and CAPTURE_SPIKE_DIR must be outside the repository (${REPO})`).toBe(true);
    expect(cases.length, `no case folders with case.json under ${DIR}`).toBeGreaterThan(0);
    if (!isSpikeModel(MODEL)) throw new Error(`no price for ${MODEL}`);
    const rows = [];
    let total = 0;
    for (const name of cases) {
      for (const size of SIZES) {
        const call = buildCall(name, size, MODEL);
        total += call.reserveMicroUsd * CALLS;
        rows.push({
          case: name, kind: call.facts.kind, size, frames: call.plan.frames.length, images: call.plan.images, blocks: call.plan.blocks,
          frameMB: (call.frameBytes / 1e6).toFixed(2), base64MB: (call.base64Chars / 1_048_576).toFixed(2), estTokens: call.promptTokens,
          reserveUsd: (call.reserveMicroUsd / 1e6).toFixed(3),
        });
      }
    }
    printTable(`OC-08 judge dry run: ${MODEL}, ${CALLS} calls per case and size, max ${MAX_TOKENS} output tokens`, rows);
    printTable('OC-08 judge dry run: worst case of all calls', [{ calls: rows.length * CALLS, reserveUsd: (total / 1e6).toFixed(2), ledger: LEDGER, ledgerExists: existsSync(LEDGER) }]);
  });
});

describe.skipIf(!ENABLED)('OC-08 judge instrument (paid)', () => {
  it('keeps its data outside the repository, finds cases, prices the model and has the spike ledger before spending anything', () => {
    expect(outsideRepo(), `CAPTURE_JUDGE_DIR and CAPTURE_SPIKE_DIR must be outside the repository (${REPO})`).toBe(true);
    expect(cases.length, `no case folders with case.json under ${DIR}`).toBeGreaterThan(0);
    expect(isSpikeModel(MODEL), `no price for ${MODEL}`).toBe(true);
    // A new, empty ledger would start at zero and let the cap pass anything: the spike's own ledger must be there.
    expect(existsSync(LEDGER), `the spike ledger ${LEDGER} does not exist: point CAPTURE_SPIKE_DIR at the spike's data directory`).toBe(true);
    expect(SIZES.length > 0 && SIZES.every((size) => Number.isInteger(size) && size > 0), 'CAPTURE_JUDGE_SIZES must be a list of pixel sizes').toBe(true);
  });

  for (const name of cases) {
    it(`${name}`, async () => {
      if (!isSpikeModel(MODEL)) throw new Error(`no price for ${MODEL}`);
      if (!existsSync(LEDGER)) throw new Error(`the spike ledger ${LEDGER} does not exist`);
      // Every call of the case is built (and checked) before the first one is paid for.
      const built = SIZES.map((size) => ({ size, call: buildCall(name, size, MODEL) }));
      const ai = liveAi();
      const controller = new AbortController();
      // The case ends itself before vitest would: an abandoned test would go on spending.
      const timer = setTimeout(() => controller.abort(new Error('case time limit')), CASE_MS - 60_000);
      // No silent retries: each attempt is one booked call.
      const client = new Anthropic({ apiKey: ai.key, baseURL: ai.baseUrl, maxRetries: 0, timeout: 10 * 60_000 });
      try {
        // Sizes inside the case, calls inside the size: every call of a case reuses the cached frames.
        for (const { size, call } of built) {
          const out = join(RUN_DIR, name, String(size));
          mkdirSync(out, { recursive: true });
          for (let n = 1; n <= CALLS; n++) {
            const path = join(out, `answer-${n}.json`);
            if (existsSync(path)) {
              const stored = readJson(path) as StoredAnswer;
              if (stored.inputs !== call.inputs) throw new Error(`${path} was made from other inputs (prompt, schema, model, frames or renders changed): give a new CAPTURE_JUDGE_RUN`);
              continue;
            }
            const answer = await ask(client, controller.signal, name, size, n, MODEL, call);
            writeJson(path, answer);
          }
        }
      } finally {
        clearTimeout(timer);
      }
    }, CASE_MS);
  }

  afterAll(() => summarise());
});
