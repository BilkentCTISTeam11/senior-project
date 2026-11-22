import { cachedChatMessages, cachedChatSystem, sortedChatTools } from './chat-cache';
import Anthropic from '@anthropic-ai/sdk';
import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
import type { MessageStream } from '@anthropic-ai/sdk/lib/MessageStream';
import { Injectable, Logger } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';
import { NO_JSON_OBJECT_ISSUE, parseFailureIssues } from './ai-parse-diagnostics';
import { jsonOf } from './ai-plain-json';
import { AI_EXISTING_FEATURE_MODELS, aiCostMicroUsd, assertAiModelPriced } from './ai-pricing';
import { AiChatCreditsError, AiError, AiInvalidOutputError, AiRefusalError, AiTruncatedError } from './ai.errors';
import {
  AI_CAPTURE_FEATURES, AI_CHAT_FEATURES, AI_ENRICH_FEATURES, AI_TOKEN_CAPS, isCaptureFeature, isEnrichFeature, modelForFeature,
  type AiCaptureFeature, type AiEnrichFeature, type AiChatRequest, type AiChatResult, type AiFeature, type AiOutcome, type AiRequest, type AiResult, type AiUsage,
} from './ai.types';
import { AiLeaseService } from './ai-lease.service';
import { AiUsageService } from './ai-usage.service';

/**
 * The seven features that existed before OC-04, and AI-22's `listing`. Their request schema below is the pre-OC-04 one, unchanged
 * except that its feature list no longer names the capture features (those parse with `captureRequestSchema`) and that AI-24
 * allows server-re-encoded image blocks in `brief` and `listing` (`generate` refuses them for every other feature): a text-only
 * request of theirs that was valid parses to the same value, one that was invalid stays invalid (16 blocks, `schema` required,
 * effort `low`/`medium`).
 */
const EXISTING_FEATURES = ['brief', 'room', 'selection', 'relations', 'layout-repair', 'notes', 'existing', 'listing'] as const;
// Compile-time: EXISTING_FEATURES, AI_CAPTURE_FEATURES, AI_ENRICH_FEATURES and the chat features together are exactly AiFeature, without overlap.
type ExistingFeature = (typeof EXISTING_FEATURES)[number];
/** The chat features run only through `streamChat` (their own tier models), never through `generate`. */
type ChatFeature = AiChatRequest['feature'];
const exhaustive: [Exclude<AiFeature, AiCaptureFeature | AiEnrichFeature | ChatFeature>] extends [ExistingFeature] ? [ExistingFeature] extends [Exclude<AiFeature, AiCaptureFeature | AiEnrichFeature | ChatFeature>] ? true : never : never = true;
void exhaustive;

const requestSchema = z.object({
  feature: z.enum(EXISTING_FEATURES),
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  userId: z.string().min(1).max(128).optional(),
  vendorId: z.string().min(1).max(128).optional(),
  systemPrefix: z.string().min(1).max(128_000),
  schema: z.record(z.string(), z.json()),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    // AI-24: listing and brief accept bounded server-reencoded raster images only.
    content: z.array(z.discriminatedUnion('type', [
      z.object({ type: z.literal('text'), text: z.string().max(100_000) }).strict(),
      z.object({ type: z.literal('image'), source: z.object({
        type: z.literal('base64'), mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
        data: z.string().min(4).max(220_000).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
      }).strict() }).strict(),
    ])).min(1).max(16),
  }).strict()).min(1).max(32).refine(
    // Current models reject assistant prefill with a 400, so refuse it before any (free) count call or billed attempt.
    (messages) => messages.at(0)?.role === 'user' && messages.at(-1)?.role === 'user',
    'conversation must start and end with a user message',
  ),
  effort: z.enum(['low', 'medium']),
  maxTokens: z.number().int().positive(),
});

/** OC-04 04b: the capture features that may run without a schema (plain JSON, read by `jsonOf`) and with effort `high`. */
const PLAIN_JSON_FEATURES: readonly AiCaptureFeature[] = ['capture-build', 'capture-review'];
/** Images in one capture request, blocks in one capture message, cache breakpoints on images in one request. */
const MAX_IMAGES = 20;
const MAX_CAPTURE_BLOCKS = 48;
const MAX_IMAGE_BREAKPOINTS = 2;
/** The request as JSON with every image's `data` emptied (the pre-OC-04 envelope), and the sum of the `data` lengths. */
const MAX_REQUEST_JSON_BYTES = 1_048_576;
/** AI-24/AI-22: images in one `brief` / `listing` request, and the larger JSON envelope a `brief` request with images may have. */
const MAX_BRIEF_IMAGES = 10;
const MAX_LISTING_IMAGES = 4;
const MAX_BRIEF_IMAGE_REQUEST_JSON_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_DATA_CHARS = 12 * 1_048_576;
/** A capture call's deadline must end this long before its lease would expire (the lease is renewed once, before the call). */
const LEASE_MARGIN_MS = 5_000;
/** The count step of a capture call gets at most this much of the call's deadline. */
const CAPTURE_COUNT_MS = 30_000;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Plain base64, not empty, whose first decoded bytes are the declared type's signature. Only the first 12 characters are decoded. */
function imageDataMatches(mediaType: 'image/jpeg' | 'image/png', data: string): boolean {
  if (data.length === 0 || data.length % 4 !== 0 || !BASE64.test(data)) return false;
  const head = Buffer.from(data.slice(0, 12), 'base64');
  const signature = mediaType === 'image/jpeg' ? [0xff, 0xd8, 0xff] : [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return head.length >= signature.length && signature.every((byte, i) => head[i] === byte);
}

const textBlockSchema = z.object({ type: z.literal('text'), text: z.string().max(100_000) }).strict();
const imageBlockSchema = z.object({
  type: z.literal('image'),
  mediaType: z.enum(['image/jpeg', 'image/png']),
  data: z.string(),
  cache: z.literal(true).optional(),
}).strict().refine((image) => imageDataMatches(image.mediaType, image.data));
/** Capture messages: up to 48 blocks; images in user messages only, at most 20 in a request, at most two of them cached. */
const captureMessagesSchema = z.array(z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: z.array(z.union([textBlockSchema, imageBlockSchema])).min(1).max(MAX_CAPTURE_BLOCKS) }).strict(),
  z.object({ role: z.literal('assistant'), content: z.array(textBlockSchema).min(1).max(MAX_CAPTURE_BLOCKS) }).strict(),
])).min(1).max(32)
  .refine((messages) => messages.at(0)?.role === 'user' && messages.at(-1)?.role === 'user', 'conversation must start and end with a user message')
  .refine((messages) => {
    const images = messages.flatMap((message) => message.content.flatMap((block) => (block.type === 'image' ? [block] : [])));
    return images.length <= MAX_IMAGES && images.filter((image) => image.cache).length <= MAX_IMAGE_BREAKPOINTS;
  });
const captureCommon = {
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  userId: z.string().min(1).max(128).optional(),
  vendorId: z.string().min(1).max(128).optional(),
  systemPrefix: z.string().min(1).max(128_000),
  messages: captureMessagesSchema,
  maxTokens: z.number().int().positive(),
};
/** OC-04 04b: `capture-build` and `capture-review`: the schema is optional (plain JSON without it) and effort may be `high`. */
const capturePlainJsonSchema = z.object({
  feature: z.enum(['capture-build', 'capture-review']),
  ...captureCommon,
  schema: z.record(z.string(), z.json()).optional(),
  effort: z.enum(['low', 'medium', 'high']),
});
/** OC-04 04b: `capture-precheck` and `capture-judge`: a schema is required and effort is `low` or `medium`, as for the others. */
const captureStructuredSchema = z.object({
  feature: z.enum(['capture-precheck', 'capture-judge']),
  ...captureCommon,
  schema: z.record(z.string(), z.json()),
  effort: z.enum(['low', 'medium']),
});

/** Catalogue enrichment is subject-free and structured, with the capture image policy. */
const enrichRequestSchema = z.object({
  ...captureCommon,
  feature: z.enum(AI_ENRICH_FEATURES),
  userId: z.never().optional(),
  vendorId: z.never().optional(),
  schema: z.record(z.string(), z.json()),
  effort: z.literal('low'),
});
type EnrichInput = z.infer<typeof enrichRequestSchema>;

type ExistingInput = z.infer<typeof requestSchema>;
type CaptureInput = z.infer<typeof capturePlainJsonSchema> | z.infer<typeof captureStructuredSchema>;
type ParsedInput = ExistingInput | CaptureInput | EnrichInput;

/** Picks the schema by feature group, so nothing about images, `high` or a missing schema can reach an existing feature. */
function parseRequest(request: AiRequest<unknown> | null | undefined): ParsedInput | undefined {
  // A missing request, or a feature that is not a capture feature name, goes to the existing schema, which refuses it.
  const feature = request?.feature as AiFeature;
  const schema = isEnrichFeature(feature) ? enrichRequestSchema : !isCaptureFeature(feature) ? requestSchema
    : PLAIN_JSON_FEATURES.includes(feature) ? capturePlainJsonSchema : captureStructuredSchema;
  const parsed = schema.safeParse(request);
  return parsed.success ? parsed.data : undefined;
}

/**
 * OC-04 04b: the two size figures of a capture request, without building one string of the whole request: the UTF-8 length of
 * its JSON with every image's `data` emptied (exactly `Buffer.byteLength(JSON.stringify(emptied))`, summed block by block and
 * stopped as soon as it passes `limit`), and the sum of the `data` lengths.
 */
export function captureRequestSize(input: { messages: readonly { content: readonly ({ type: 'text' } | { type: 'image'; data: string })[] }[] }, limit: number): { jsonBytes: number; imageDataChars: number } {
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  let imageDataChars = 0;
  for (const message of input.messages) for (const block of message.content) if (block.type === 'image') imageDataChars += block.data.length;
  // Each array adds its items and one comma between two items; the brackets are already in the parent's `[]`.
  let jsonBytes = bytes({ ...input, messages: [] }) + input.messages.length - 1;
  for (const message of input.messages) {
    jsonBytes += bytes({ ...message, content: [] }) + message.content.length - 1;
    for (const block of message.content) {
      jsonBytes += bytes(block.type === 'image' ? { ...block, data: '' } : block);
      if (jsonBytes > limit) return { jsonBytes, imageDataChars };
    }
  }
  return { jsonBytes, imageDataChars };
}

type WireBlock = { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }; cache_control?: { type: 'ephemeral' } };
/** OC-04 04b: a capture message in the SDK's shape; an image's `cache` becomes `cache_control: ephemeral` on that block. */
function captureWireMessages(messages: CaptureInput['messages']): { role: 'user' | 'assistant'; content: WireBlock[] }[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content.map((block): WireBlock => (block.type === 'text' ? block : {
      type: 'image', source: { type: 'base64', media_type: block.mediaType, data: block.data },
      ...(block.cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
    })),
  }));
}

/** AI-22/AI-24: an existing feature's message in the SDK's shape; text blocks pass through unchanged, an image becomes a base64 source. */
function existingWireMessages(messages: ExistingInput['messages']): { role: 'user' | 'assistant'; content: WireBlock[] }[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content.map((block): WireBlock => (block.type === 'text' ? block : {
      type: 'image', source: { type: 'base64', media_type: block.source.mediaType, data: block.source.data },
    })),
  }));
}

/** Largest prompt the preflight admits; the budget guard prices a call at this size plus `maxTokens` of output. */
const MAX_PROMPT_TOKENS = 80_000;
/** Chat history window plus one turn of tool rounds (was 64, which a 20-turn conversation with tool rounds already exceeded). */
const MAX_CHAT_MESSAGES = 128;
/** Images are admitted only to one tool-free photo worker, after chat sanitation; URLs are never accepted. */
function validWorkerImage(block: unknown): boolean {
  const parsed = z.object({ type: z.literal('image'), source: z.object({ type: z.literal('base64'), media_type: z.literal('image/jpeg'), data: z.string().min(1).max(220_000) }).strict() }).strict().safeParse(block);
  if (!parsed.success) return false;
  const { data } = parsed.data.source;
  const bytes = Buffer.from(data, 'base64');
  return bytes.toString('base64') === data && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8
    && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
}
/**
 * SDK request timeout of a call whose caller sets no `timeoutMs`. A non-streaming call answers only when the generation is done, so
 * this is that call's per-request ceiling. AI-17 (rev 2 item 1): a caller that sets `timeoutMs` (the proposal pipeline passes what is
 * left of its deadline) owns the whole budget, so a long A5 relations call inside an 80 s deadline is not cut at 30 s. The SDK's own
 * non-streaming guard (`calculateNonstreamingTimeout`, which throws for very large `max_tokens`) never runs: every request carries an
 * explicit `timeout`, and the per-feature `maxTokens` caps stay far below its limit.
 */
const DEFAULT_SDK_TIMEOUT_MS = 30_000;
/** Total wall time of one `generate` (count + message) when the caller sets no `timeoutMs`. */
const DEFAULT_CALL_MS = 60_000;
/** How long the SDK gets after the deadline or an abort to surface it by itself before the client cuts the call off. */
const HARD_GRACE_MS = 500;

/**
 * Y4 output floor for a call stopped before the provider reported output usage. Thinking is billed but `thinking_delta` is only a
 * summary (or absent) and `message_delta` normally arrives at the end, so streamed characters under-count a stop during long
 * thinking. The floor books the time the model was generating at a deliberately LOW rate, 0.08 tokens/ms (80 tokens/s, below the
 * usual speed of the chat models), so it errs towards under-charging the user, never over; it is capped by the call's own
 * `maxTokens` (the reservation's output) and applies only when no provider-reported output was seen.
 */
const OUTPUT_TOKENS_PER_MS = 0.08;

interface SdkCallOptions { signal: AbortSignal; timeout: number; maxRetries: 0 }

/** OC-04: a capture call's `vendorId` is a `VendorProfile.id`: Prisma `uuid(7)`, canonical lower-case form only. */
const VENDOR_PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type CaptureLimits = { monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint };

/**
 * OC-04 (D2, one hard total): the worst-case reserves of capture calls in this process that passed a budget check and have not
 * yet written their ledger row (or failed), in total and per vendor. Every capture budget check adds them to the recorded spend,
 * so parallel capture calls (vendors at once, or several calls under one vendor's caller-owned lease) cannot together pass a
 * ceiling that fits only one of them. Not covered: other API processes (each keeps its own tally), and existing-feature calls in
 * flight (their check is unchanged and adds no reserve; neither does a capture check reserve for them).
 */
export class CaptureReserves {
  private total = 0n;
  private readonly byVendor = new Map<string, bigint>();
  get totalMicroUsd(): bigint { return this.total; }
  get vendorCount(): number { return this.byVendor.size; }
  vendorMicroUsd(vendorId: string): bigint { return this.byVendor.get(vendorId) ?? 0n; }
  /** Moves one call's reserve for `vendorId` from `from` to `to` (0n = none). */
  shift(vendorId: string, from: bigint, to: bigint): void {
    this.total += to - from;
    const next = this.vendorMicroUsd(vendorId) + to - from;
    if (next === 0n) this.byVendor.delete(vendorId);
    else this.byVendor.set(vendorId, next);
  }
}

/** Conservative pricing shared with offline per-run admission checks. */
export function worstCaseCost(model: string, inputTokens: number, maxTokens: number): bigint {
  return aiCostMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: inputTokens });
}

@Injectable()
export class AiClient {
  private readonly logger = new Logger(AiClient.name);
  /** One SDK instance (and its connection pool) per credential/host, never rebuilt per call. */
  private sdk?: { key: string; baseUrl: string; client: Anthropic };
  /** Monotonic clock in ms; replaceable so the abort accounting can be tested without waiting. */
  now: () => number = () => performance.now();
  /** OC-04: capture reserves in flight in this process (see `CaptureReserves`). */
  readonly captureReserves = new CaptureReserves();

  constructor(
    private readonly config: AppConfigService,
    private readonly usage: AiUsageService,
    private readonly leases: AiLeaseService,
  ) {}

  async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    const input = parseRequest(request);
    if (!input || typeof request?.parse !== 'function') throw new AiError('AI_REQUEST_INVALID');
    if (input.maxTokens > AI_TOKEN_CAPS[input.feature]) throw new AiError('AI_REQUEST_INVALID');
    // OC-04: a capture call is a vendor's, never a user's: the per-user plan limits sum every feature of a user, so a capture row
    // with a userId would eat that user's proposal allowance. Only the shape is checked here (a canonical uuid v7): the caller must
    // pass a verified VendorProfile.id (a made-up one is recorded detached and escapes the per-vendor ceiling, not the others).
    const capture = isCaptureFeature(input.feature);
    if (capture && (input.userId !== undefined || !VENDOR_PROFILE_ID.test(input.vendorId ?? ''))) throw new AiError('AI_REQUEST_INVALID');
    // OC-04 04b: a capture call must set its deadline, and the deadline must end before its lease could expire: the lease is renewed
    // once before the call, and one that expired mid-call would let a second call of the same vendor start.
    if (capture && !(typeof request.timeoutMs === 'number' && request.timeoutMs <= this.config.ai.leaseTtlSeconds * 1000 - LEASE_MARGIN_MS)) {
      throw new AiError('AI_REQUEST_INVALID');
    }
    if (!capture && !isEnrichFeature(input.feature)) {
      // AI-24: only `brief` (up to 10) and `listing` (up to 4) accept images, as bounded server-re-encoded raster blocks; every
      // other existing feature stays text only. These are not capture images: they never use the capture limits or breakpoints.
      const images = (input as ExistingInput).messages.flatMap((message) => message.content.filter((block) => block.type === 'image'));
      const imageLimit = input.feature === 'brief' ? MAX_BRIEF_IMAGES : input.feature === 'listing' ? MAX_LISTING_IMAGES : 0;
      if (images.length > imageLimit) throw new AiError('AI_REQUEST_INVALID');
      // Ten bounded brief images need a larger in-memory envelope; text-only and listing requests keep the pre-OC-04 cap.
      const byteLimit = input.feature === 'brief' && images.length > 0 ? MAX_BRIEF_IMAGE_REQUEST_JSON_BYTES : MAX_REQUEST_JSON_BYTES;
      if (Buffer.byteLength(JSON.stringify(input), 'utf8') > byteLimit) throw new AiError('AI_INPUT_TOO_LARGE');
    } else {
      const size = captureRequestSize(input as CaptureInput, MAX_REQUEST_JSON_BYTES);
      if (size.jsonBytes > MAX_REQUEST_JSON_BYTES || size.imageDataChars > MAX_IMAGE_DATA_CHARS) throw new AiError('AI_INPUT_TOO_LARGE');
    }
    // OC-04: capture is off while either capture ceiling is 0: refused before the key, the lease or any SDK request (a count
    // would upload the photos). The capture settings are read only for a capture feature.
    const captureLimits = capture ? this.config.aiCapture : undefined;
    if (capture && !(captureLimits!.monthlyBudgetMicroUsd > 0n && captureLimits!.vendorMonthlyBudgetMicroUsd > 0n)) {
      throw new AiError('AI_BUDGET_EXCEEDED');
    }
    const { key, baseUrl, monthlyBudgetMicroUsd } = this.config.ai;
    if (!key.trim()) throw new AiError('AI_NOT_CONFIGURED');
    // Only the requested feature's model is asserted to be priced: a bad capture model setting never stops an existing feature.
    // The existing features keep their pre-OC-04 model set: pricing Opus does not let AI_MODEL move them onto it.
    const model = modelForFeature(input.feature, this.config);
    if (!capture && !isEnrichFeature(input.feature) && !(AI_EXISTING_FEATURE_MODELS as readonly string[]).includes(model)) throw new AiError('AI_MODEL_UNPRICED');
    assertAiModelPriced(model);
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');
    if (request.timeoutMs !== undefined && !(Number.isFinite(request.timeoutMs) && request.timeoutMs > 0)) throw new AiError('AI_REQUEST_INVALID');
    const endAt = Date.now() + (request.timeoutMs ?? DEFAULT_CALL_MS);

    // S-3: at most one spending request per user (or vendor) at a time. A caller-owned lease spans a whole
    // multi-call proposal; otherwise this call takes (and always releases) its own.
    const subject = input.userId ? `user:${input.userId}` : input.vendorId ? `vendor:${input.vendorId}` : undefined;
    if (request.lease && request.lease.subject !== subject) throw new AiError('AI_REQUEST_INVALID');
    const ownLease = subject && !request.lease ? await this.leases.acquire(subject) : undefined;
    // This call's capture reserve (micro-USD); released in `finally`, after the ledger row was written or the call failed.
    const reserve = { amount: 0n };
    try {
      await (request.lease ?? ownLease)?.renew();
      let afterCount: ((countedInputTokens: number) => Promise<void>) | undefined;
      if (capture) {
        const vendorId = input.vendorId!;
        const limits = captureLimits!;
        // OC-04 capture step 2: before the count, an output-only worst case (the prompt is not known yet).
        await this.reserveWithinCaptureBudgets(vendorId, reserve, this.worstCaseCost(model, 0, input.maxTokens), limits, monthlyBudgetMicroUsd);
        // Step 3: after the count, the counted prompt as a cache write plus `maxTokens` of output replaces the reserve.
        afterCount = (counted) => this.reserveWithinCaptureBudgets(vendorId, reserve, this.worstCaseCost(model, counted, input.maxTokens), limits, monthlyBudgetMicroUsd);
      } else {
        await this.assertWithinMonthlyBudget(model, input.maxTokens, monthlyBudgetMicroUsd);
      }
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');
      return await this.dispatch(request, input, { key, model, baseUrl }, endAt, request.timeoutMs === undefined ? DEFAULT_SDK_TIMEOUT_MS : Number.POSITIVE_INFINITY, afterCount);
    } finally {
      if (reserve.amount > 0n) this.captureReserves.shift(input.vendorId!, reserve.amount, 0n);
      await ownLease?.release();
    }
  }

  /** Streams provisional text, while keeping signed thinking/tool blocks in the SDK message for the agent loop. */
  async streamChat(request: AiChatRequest): Promise<AiChatResult> {
    const maxTokens = request.maxTokens ?? 4000;
    if (!['chat', 'chat-router', 'chat-worker'].includes(request.feature)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(request.operationId)
      || (request.userId !== undefined && (request.userId.length < 1 || request.userId.length > 128))
      || !['low', 'medium'].includes(request.effort)
      || !Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > AI_TOKEN_CAPS[request.feature]
      || !Array.isArray(request.system) || request.system.length < 1
      || request.system.some((block) => block.type !== 'text' || !block.text.trim())
      || (request.stableSystemBlocks !== undefined && (!Number.isInteger(request.stableSystemBlocks) || request.stableSystemBlocks < 1 || request.stableSystemBlocks > request.system.length))
      || !Array.isArray(request.messages) || request.messages.length < 1 || request.messages.length > MAX_CHAT_MESSAGES
      || request.messages.some((message) => !['user', 'assistant'].includes(message.role)
        || (typeof message.content !== 'string' && (!Array.isArray(message.content) || message.content.length === 0
          || message.content.some((block) => block.type === 'image'
            ? request.feature !== 'chat-worker' || !request.userId || message.role !== 'user' || request.tools?.length !== 0 || !validWorkerImage(block)
            : !['text', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking'].includes(block.type)))))
      || (Array.isArray(request.messages) && request.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []).filter((block) => block.type === 'image').length > 1)
      || request.messages[0]?.role !== 'user' || request.messages.at(-1)?.role !== 'user'
      || !Array.isArray(request.tools)
      || (request.maxCostMicroUsd !== undefined && (typeof request.maxCostMicroUsd !== 'bigint' || request.maxCostMicroUsd < 0n))) {
      throw new AiError('AI_REQUEST_INVALID');
    }
    // Do not serialise signals, callbacks or the lease; only provider-bound data belongs in the byte envelope.
    const payload = { system: request.system, messages: request.messages, tools: request.tools, outputSchema: request.outputSchema };
    let bytes: number;
    try { bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8'); } catch { throw new AiError('AI_REQUEST_INVALID'); }
    if (bytes > 1_048_576) throw new AiError('AI_INPUT_TOO_LARGE');
    const { key, baseUrl, monthlyBudgetMicroUsd } = this.config.ai;
    if (!key.trim()) throw new AiError('AI_NOT_CONFIGURED');
    // Like capture, chat has its own model settings: a configured chat tier model may run if it is priced. AI_EXISTING_FEATURE_MODELS
    // gates only the existing `generate` features (AI_MODEL), never chat.
    if (![this.config.chat.fast, this.config.chat.balanced, this.config.chat.strong].includes(request.model)) throw new AiError('AI_REQUEST_INVALID');
    assertAiModelPriced(request.model);
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');
    const subject = request.userId ? `user:${request.userId}` : undefined;
    if (request.lease && request.lease.subject !== subject) throw new AiError('AI_REQUEST_INVALID');
    const ownLease = subject && !request.lease ? await this.leases.acquire(subject) : undefined;
    const endAt = Date.now() + DEFAULT_CALL_MS;
    try {
      await (request.lease ?? ownLease)?.renew();
      await this.assertWithinMonthlyBudget(request.model, maxTokens, monthlyBudgetMicroUsd);
      await this.assertWithinChatBudget(request.model, maxTokens);
      const system = cachedChatSystem(request.system, request.stableSystemBlocks);
      const messages = cachedChatMessages(request.messages);
      const tools = sortedChatTools(request.tools);
      const body: MessageCreateParamsNonStreaming = {
        model: request.model, system, messages, max_tokens: maxTokens,
        thinking: { type: 'adaptive' }, output_config: {
          effort: request.effort,
          ...(request.outputSchema ? { format: { type: 'json_schema', schema: request.outputSchema } } : {}),
        },
        ...(tools.length ? { tools, tool_choice: { type: request.toolChoice === 'none' ? 'none' : 'auto' } } : {}),
      };
      const sdk = this.client(key, baseUrl);
      let counted: number;
      try {
        const { max_tokens: _maxTokens, ...countBody } = body;
        const count = await this.bounded(request.signal, endAt, DEFAULT_SDK_TIMEOUT_MS,
          (options) => sdk.messages.countTokens(countBody, options));
        counted = count.input_tokens;
        if (!Number.isSafeInteger(counted) || counted < 0) throw new AiError('AI_PROVIDER_ERROR');
        if (counted > MAX_PROMPT_TOKENS) throw new AiError('AI_INPUT_TOO_LARGE');
      } catch (error) { throw this.mapError(error, request.signal); }
      const estimate = this.worstCaseCost(request.model, counted, maxTokens);
      if (request.maxCostMicroUsd !== undefined && estimate > request.maxCostMicroUsd) throw new AiChatCreditsError();
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');
      const started = this.now();
      let stream: MessageStream | undefined;
      let response: Message;
      // What the stream has shown so far, so an abort can be booked at what was really used (Y4), not at the reservation.
      const seen: { input?: AiUsage; outputTokens?: number; streamedChars: number; firstEventAt?: number } = { streamedChars: 0 };
      try {
        response = await this.bounded(request.signal, endAt, DEFAULT_SDK_TIMEOUT_MS, async (options) => {
          stream = sdk.messages.stream(body, options);
          // Registered before the text listener: the text listener is the one fakes keep when they track only one listener.
          stream.on('streamEvent', (event) => {
            seen.firstEventAt ??= this.now();
            if (event.type === 'message_start') {
              const u = event.message.usage;
              seen.input = { inputTokens: u.input_tokens ?? 0, outputTokens: 0, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0 };
            } else if (event.type === 'message_delta') {
              const u = event.usage;
              if (typeof u.output_tokens === 'number') seen.outputTokens = u.output_tokens;
              if (seen.input) {
                if (typeof u.input_tokens === 'number') seen.input.inputTokens = u.input_tokens;
                if (typeof u.cache_read_input_tokens === 'number') seen.input.cacheReadTokens = u.cache_read_input_tokens;
                if (typeof u.cache_creation_input_tokens === 'number') seen.input.cacheWriteTokens = u.cache_creation_input_tokens;
              }
            } else if (event.type === 'content_block_start') {
              if (event.content_block.type === 'tool_use') request.onToolUse?.();
            } else if (event.type === 'content_block_delta') {
              // Visible text is counted by the text listener; thinking and tool-input output is billed too.
              if (event.delta.type === 'thinking_delta') seen.streamedChars += event.delta.thinking.length;
              else if (event.delta.type === 'input_json_delta') seen.streamedChars += event.delta.partial_json.length;
            }
          });
          stream.on('text', (text) => { seen.streamedChars += text.length; request.onText?.(text); });
          return stream.finalMessage();
        });
      } catch (error) {
        stream?.abort();
        const mapped = this.mapError(error, request.signal);
        // A user stop or disconnect is booked at the usage actually seen: input from message_start (cache included) plus the
        // output (provider-reported if message_delta arrived; else the larger of the character estimate and the time floor,
        // capped at this call's `maxTokens`). Never zero, never above the reservation. Other failures keep the conservative
        // full estimate: their usage is unknown.
        const generatingMs = seen.firstEventAt === undefined ? 0 : Math.max(0, this.now() - seen.firstEventAt);
        const timeFloor = Math.round(generatingMs * OUTPUT_TOKENS_PER_MS);
        const partial: AiUsage | undefined = mapped.code === 'AI_ABORTED' ? {
          // No message_start seen (the stop came before the first event): the counted prompt is booked as `inputTokens` at the
          // plain input rate, not as a cache write. A cache write costs 1.25x or more, and with no event there is no evidence
          // the prompt was cached at all, so the plain rate does not over-charge the user.
          ...(seen.input ?? { inputTokens: counted, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
          outputTokens: seen.outputTokens ?? Math.max(1, Math.min(maxTokens, Math.max(Math.ceil(seen.streamedChars / 3.5), timeFloor))),
        } : undefined;
        try {
          await this.usage.record({ operationId: request.operationId, userId: request.userId,
            feature: request.feature, model: request.model, usage: partial ?? null, stopReason: null,
            ...(!partial && this.mayHaveBeenBilled(mapped) ? { estimatedCostMicroUsd: estimate } : {}),
            outcome: mapped.code === 'AI_ABORTED' ? 'aborted' : 'provider_error',
            durationMs: Math.max(0, Math.round(this.now() - started)) });
        } catch { this.logger.error({ code: 'AI_ACCOUNTING_FAILED', operationId: request.operationId, providerCode: mapped.code }); }
        throw mapped;
      }
      const durationMs = Math.max(0, Math.round(this.now() - started));
      const raw = response.usage;
      const tokens = [raw?.input_tokens, raw?.output_tokens, raw?.cache_read_input_tokens ?? 0, raw?.cache_creation_input_tokens ?? 0];
      const usage: AiUsage | null = tokens.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
        ? { inputTokens: tokens[0]!, outputTokens: tokens[1]!, cacheReadTokens: tokens[2]!, cacheWriteTokens: tokens[3]! } : null;
      const outcome: AiOutcome = response.stop_reason === 'refusal' ? 'refusal'
        : response.stop_reason === 'max_tokens' ? 'truncated'
        : ['end_turn', 'tool_use'].includes(response.stop_reason ?? '') ? 'success' : 'invalid_output';
      const callId = await this.usage.record({ operationId: request.operationId, userId: request.userId,
        feature: request.feature, model: request.model, usage, stopReason: response.stop_reason, outcome, durationMs,
        ...(!usage ? { estimatedCostMicroUsd: estimate } : {}) });
      if (!usage) throw new AiError('AI_ACCOUNTING_FAILED');
      if (outcome === 'refusal') throw new AiRefusalError();
      if (outcome === 'invalid_output') throw new AiInvalidOutputError(['$:stop_reason']);
      return { message: response, callId, costMicroUsd: aiCostMicroUsd(request.model, usage), usage, durationMs };
    } finally { await ownLease?.release(); }
  }

  /**
   * Whole-feature ceiling for the UTC month, summed from ai_calls. The call is priced at its worst case (a full
   * 80K-token prompt written to cache plus `maxTokens` of output) so a call that would cross the ceiling is refused up
   * front. Calls already in flight in other leases are not yet recorded, so the ceiling can be exceeded by at most
   * (concurrent users x one worst-case call). That call depends on the model: about $0.012 for Haiku 5.5, but an 80K-token
   * cache write plus a few thousand output tokens on Opus reaches about $0.5. AI-17b: a proposal with relations chunks runs up
   * to 3 (50 items) or 4 (the 64-item ceiling) calls at once under its one lease, so the bound becomes concurrent users x 3 (x 4)
   * worst-case calls. Two further gaps: a call aborted after the provider started it may still be billed before its row is
   * written, and parallel chunks of a cold proposal may each write the shared relations prefix to the cache.
   * OC-04 (D2, one hard total): unchanged; capture rows count here like every other row. Capture reserves in flight are not
   * added (this check is exactly the pre-OC-04 one).
   */
  private async assertWithinMonthlyBudget(model: string, maxTokens: number, budget: bigint): Promise<void> {
    const worstCase = aiCostMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: MAX_PROMPT_TOKENS });
    const spent = await this.usage.monthlySpendMicroUsd();
    if (spent + worstCase > budget) throw new AiError('AI_BUDGET_EXCEEDED');
  }

  /**
   * AI-30: the chat features' own ceiling (AI_CHAT_MONTHLY_BUDGET_USD), checked like the whole-app one: this call's worst case
   * plus the chat rows of the UTC month. No ceiling set = nothing to check. Same bound as the whole-app check: chat calls in flight
   * in other leases are not yet recorded.
   */
  private async assertWithinChatBudget(model: string, maxTokens: number): Promise<void> {
    const budget = this.config.chat.monthlyBudgetMicroUsd;
    if (budget === null || budget === undefined) return;
    const worstCase = aiCostMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: MAX_PROMPT_TOKENS });
    const spent = await this.usage.monthlySpendMicroUsd({ features: AI_CHAT_FEATURES });
    if (spent + worstCase > budget) throw new AiError('AI_BUDGET_EXCEEDED');
  }

  /**
   * OC-04 (D2, one hard total): a capture call must fit three ceilings at once: the whole-app ceiling (all rows), all capture
   * features together, and this vendor's capture features, each for this UTC month, with the other capture reserves in flight
   * added (`CaptureReserves`). On success this call's reserve becomes `worstCase`, in the same synchronous step as the comparison,
   * so two calls whose reads overlap cannot both pass on the same headroom. What remains possible: other API processes and
   * existing-feature calls in flight (one worst case each), and a call aborted after the provider started it being billed before
   * its row is written. An aborted call is booked at its worst case, so near a ceiling the reserve refuses calls that would have
   * fit; for `capture-build` on Opus at the 80K prompt limit one worst case is 0.88 USD.
   */
  private async reserveWithinCaptureBudgets(
    vendorId: string, reserve: { amount: bigint }, worstCase: bigint, limits: CaptureLimits, appBudget: bigint,
  ): Promise<void> {
    const appSpent = await this.usage.monthlySpendMicroUsd();
    const captureSpent = await this.usage.monthlySpendMicroUsd({ features: AI_CAPTURE_FEATURES });
    const vendorSpent = await this.usage.vendorMonthlySpendMicroUsd(vendorId, AI_CAPTURE_FEATURES);
    // From here to the shift nothing awaits: the comparison and the reserve are one step for the event loop.
    const othersInFlight = this.captureReserves.totalMicroUsd - reserve.amount;
    const vendorOthersInFlight = this.captureReserves.vendorMicroUsd(vendorId) - reserve.amount;
    if (appSpent + othersInFlight + worstCase > appBudget
      || captureSpent + othersInFlight + worstCase > limits.monthlyBudgetMicroUsd
      || vendorSpent + vendorOthersInFlight + worstCase > limits.vendorMonthlyBudgetMicroUsd) {
      throw new AiError('AI_BUDGET_EXCEEDED');
    }
    this.captureReserves.shift(vendorId, reserve.amount, worstCase);
    reserve.amount = worstCase;
  }

  private client(key: string, baseUrl: string): Anthropic {
    if (!this.sdk || this.sdk.key !== key || this.sdk.baseUrl !== baseUrl) {
      // This is the only SDK boundary. No automatic retries can hide extra attempts/cost. `baseURL` is always explicit so
      // ANTHROPIC_BASE_URL in the process env cannot redirect the key; an explicit `apiKey` makes the SDK ignore
      // ANTHROPIC_AUTH_TOKEN.
      this.sdk = {
        key, baseUrl,
        client: new Anthropic({ apiKey: key, baseURL: baseUrl, timeout: DEFAULT_SDK_TIMEOUT_MS, maxRetries: 0, logLevel: 'off', openTelemetry: false }),
      };
    }
    return this.sdk.client;
  }

  private async dispatch<T>(
    request: AiRequest<T>,
    input: ParsedInput,
    { key, model, baseUrl }: { key: string; model: string; baseUrl: string },
    endAt: number,
    sdkCapMs: number,
    /** OC-04: a capture call's second budget check, run between the count and the message; never set for existing features. */
    afterCount?: (countedInputTokens: number) => Promise<void>,
  ): Promise<AiResult<T>> {
    const sdk = this.client(key, baseUrl);
    const system = [{ type: 'text' as const, text: input.systemPrefix, cache_control: { type: 'ephemeral' as const } }];
    // The existing features always carry a schema, so their output_config is the pre-OC-04 object. OC-04 04b: a schema-less capture
    // call (build, review) sends only the effort and its answer is plain JSON.
    const output_config = input.schema
      ? { format: { type: 'json_schema' as const, schema: input.schema }, effort: input.effort }
      : { effort: input.effort };
    // OC-04 04b: the capture features are streamed (an answer is up to 24 000 tokens) and may carry images; the existing features
    // keep `messages.create` and their messages exactly as parsed.
    const streamed = isCaptureFeature(input.feature);
    const messages = streamed || isEnrichFeature(input.feature) ? captureWireMessages((input as CaptureInput | EnrichInput).messages) : existingWireMessages((input as ExistingInput).messages);
    // A capture call's count gets at most 30 s of its deadline; the existing features' count shares the call's deadline as before.
    const countEndAt = streamed ? Math.min(endAt, Date.now() + CAPTURE_COUNT_MS) : endAt;
    const countCapMs = streamed ? CAPTURE_COUNT_MS : sdkCapMs;
    let countedInputTokens: number;
    try {
      const count = await this.bounded(request.signal, countEndAt, countCapMs, (options) => sdk.messages.countTokens({ model, system, messages, output_config }, options));
      if (!Number.isSafeInteger(count.input_tokens) || count.input_tokens < 0) throw new AiError('AI_PROVIDER_ERROR');
      if (count.input_tokens > MAX_PROMPT_TOKENS) throw new AiError('AI_INPUT_TOO_LARGE');
      countedInputTokens = count.input_tokens;
      if (afterCount) await afterCount(countedInputTokens);
    } catch (error) {
      throw this.mapError(error, request.signal);
    }
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');
    // OC-04 04b review item 1: a capture count that answered with no time left must not book a message that was never sent (an
    // Opus build's worst case is 0.88 USD). Same test as `bounded`'s own; the existing features keep their pre-OC-04 path.
    if (streamed && Math.floor(endAt - Date.now()) <= 0) throw new AiError('AI_TIMEOUT');

    const started = performance.now();
    let response;
    try {
      response = streamed
        // `.finalMessage()` in the same expression as `.stream()`: it marks the stream's errors as handled before any event can
        // arrive (SDK 1.3.0 re-throws an early stream error as an unhandled rejection otherwise). `bounded` still owns the deadline:
        // the SDK timeout ends at the response headers, so a stalled stream is cut off by its timer and booked like a timeout.
        ? await this.bounded(request.signal, endAt, sdkCapMs, (options) => sdk.messages.stream({
          model, system, messages, max_tokens: input.maxTokens,
          output_config,
        }, options).finalMessage())
        : await this.bounded(request.signal, endAt, sdkCapMs, (options) => sdk.messages.create({
          model, system, messages, max_tokens: input.maxTokens,
          output_config: output_config as { format: { type: 'json_schema'; schema: Record<string, unknown> }; effort: 'low' | 'medium' },
        }, options));
    } catch (error) {
      const mapped = this.mapError(error, request.signal, streamed);
      // S-5: the provider error is what the caller must see. A failing accounting write must not replace it
      // (that would hide an auth failure or a retry-after behind AI_ACCOUNTING_FAILED).
      try {
        await this.usage.record({
          operationId: input.operationId, userId: input.userId, vendorId: input.vendorId,
          feature: input.feature, model, usage: null, stopReason: null,
          // The provider may have billed what it generated before the abort/timeout, so book the worst case from the
          // counted input and `max_tokens` (S1); otherwise these rows would escape every spend cap.
          ...(this.mayHaveBeenBilled(mapped) ? { estimatedCostMicroUsd: this.worstCaseCost(model, countedInputTokens, input.maxTokens) } : {}),
          // N-4: a client cancellation may still be billed, but is not a provider fault.
          outcome: mapped.code === 'AI_ABORTED' ? 'aborted' : 'provider_error',
          durationMs: Math.max(0, Math.round(performance.now() - started)),
        });
      } catch {
        this.logger.error({ code: 'AI_ACCOUNTING_FAILED', operationId: input.operationId, providerCode: mapped.code });
      }
      throw mapped;
    }

    const durationMs = Math.max(0, Math.round(performance.now() - started));
    let data: T | undefined;
    let failure: AiError | undefined;
    let outcome: AiOutcome = 'success';
    if (response.stop_reason === 'refusal') {
      failure = new AiRefusalError(); outcome = 'refusal';
    } else if (response.stop_reason === 'max_tokens') {
      failure = new AiTruncatedError(); outcome = 'truncated';
    } else {
      // Each failure keeps a fixed, value-free reason (see ai-parse-diagnostics.ts) so a bad answer is diagnosable from the logs.
      let issues: readonly string[] = [];
      const texts = response.content.filter((block) => block.type === 'text');
      if (response.stop_reason !== 'end_turn') issues = ['$:stop_reason'];
      else if (texts.length !== 1 || response.content.some((block) => !['text', 'thinking', 'redacted_thinking'].includes(block.type))) issues = ['$:content_shape'];
      else {
        try {
          // OC-04 04b: without a schema (capture build/review) the object is read out of the text by `jsonOf`; null = none found.
          const json: unknown = input.schema ? JSON.parse(texts[0]!.text) : jsonOf(texts[0]!.text);
          if (!input.schema && json === null) issues = [NO_JSON_OBJECT_ISSUE];
          else {
            data = request.parse(json);
            if (data === undefined) issues = ['$:undefined'];
          }
        } catch (error) {
          issues = parseFailureIssues(error);
        }
      }
      if (issues.length > 0) {
        data = undefined;
        failure = new AiInvalidOutputError(issues); outcome = 'invalid_output';
        this.logger.warn({ code: 'AI_INVALID_OUTPUT', feature: input.feature, operationId: input.operationId, issues });
      }
    }
    const raw = response.usage;
    const tokens = [raw?.input_tokens, raw?.output_tokens, raw?.cache_read_input_tokens ?? 0, raw?.cache_creation_input_tokens ?? 0];
    const knownUsage: AiUsage | null = tokens.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
      ? { inputTokens: tokens[0]!, outputTokens: tokens[1]!, cacheReadTokens: tokens[2]!, cacheWriteTokens: tokens[3]! }
      : null;
    const callId = await this.usage.record({
      operationId: input.operationId, userId: input.userId, vendorId: input.vendorId,
      feature: input.feature, model, usage: knownUsage, stopReason: response.stop_reason, outcome, durationMs,
      ...(failure instanceof AiInvalidOutputError ? { issues: failure.issues } : {}),
      // OC-04: a billed capture answer whose usage is unusable is booked at the worst case, as a failed call is, so it cannot escape
      // the ceilings. Existing features keep the null cost they had.
      ...(!knownUsage && (isCaptureFeature(input.feature) || isEnrichFeature(input.feature)) ? { estimatedCostMicroUsd: this.worstCaseCost(model, countedInputTokens, input.maxTokens) } : {}),
    });
    if (failure) throw failure;
    if (!knownUsage) throw new AiError('AI_ACCOUNTING_FAILED');
    return { data: data as T, callId, model, durationMs };
  }

  /**
   * Runs one SDK request under the call's hard deadline. The SDK gets an explicit timeout (what is left, never more than `sdkCapMs`), the
   * caller's abort signal joined with our own, and no automatic retries (a retry would multiply the wall time and the bill). The
   * SDK timeout only covers the wait for the response headers and an abort can be missed by a stalled socket, so a plain timer
   * races the request: once the deadline (or the caller's abort) has passed by `HARD_GRACE_MS` the request is aborted and the call
   * fails by itself, whatever the SDK or the network is doing.
   */
  private async bounded<R>(callerSignal: AbortSignal | undefined, endAt: number, sdkCapMs: number, run: (options: SdkCallOptions) => Promise<R>): Promise<R> {
    const remaining = Math.floor(endAt - Date.now());
    if (remaining <= 0) throw new AiError('AI_TIMEOUT');
    const own = new AbortController();
    const signal = callerSignal ? AbortSignal.any([callerSignal, own.signal]) : own.signal;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let onCallerAbort: (() => void) | undefined;
    const cutoff = new Promise<never>((_, reject) => {
      const giveUp = (error: AiError) => () => { own.abort(); reject(error); };
      timers.push(setTimeout(giveUp(new AiError('AI_TIMEOUT')), remaining + HARD_GRACE_MS));
      if (callerSignal) {
        onCallerAbort = () => { timers.push(setTimeout(giveUp(new AiError('AI_ABORTED')), HARD_GRACE_MS)); };
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    });
    try {
      // Started inside the `try`, so a request that throws synchronously still clears the timers (OC-04 04b review item 5).
      const pending = run({ signal, timeout: Math.min(sdkCapMs, remaining), maxRetries: 0 });
      // If the race is lost the request still settles later; that must not surface as an unhandled rejection.
      pending.catch(() => undefined);
      return await Promise.race([pending, cutoff]);
    } finally {
      for (const timer of timers) clearTimeout(timer);
      if (onCallerAbort) callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /** Rejections the provider answers before doing any work are never billed; everything else (abort, timeout, loss) may be. */
  private mayHaveBeenBilled(error: AiError): boolean {
    return !['AI_RATE_LIMITED', 'AI_PROVIDER_AUTH', 'AI_PROVIDER_REQUEST'].includes(error.code);
  }

  /** The counted prompt priced as a cache write (the dearest input rate) plus the whole `maxTokens` as output. */
  private worstCaseCost(model: string, inputTokens: number, maxTokens: number): bigint {
    return worstCaseCost(model, inputTokens, maxTokens);
  }

  /**
   * OC-04 04b (`streamed`, capture only): an error event inside the stream surfaces as an `APIError` without a status, a broken
   * stream as a plain `AnthropicError`; both are `AI_UNAVAILABLE` and, like every error not answered before any work, booked at
   * the worst case. The existing features' mapping is unchanged (the `streamed` branch is never evaluated for them).
   */
  private mapError(error: unknown, signal?: AbortSignal, streamed = false): AiError {
    if (error instanceof AiError) return error;
    if (signal?.aborted || error instanceof Anthropic.APIUserAbortError) return new AiError('AI_ABORTED');
    if (error instanceof Anthropic.RateLimitError) {
      const value = Number(error.headers?.get('retry-after'));
      return new AiError('AI_RATE_LIMITED', Number.isFinite(value) && value > 0 ? Math.min(Math.ceil(value), 3600) : undefined);
    }
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new AiError('AI_PROVIDER_AUTH');
    if (error instanceof Anthropic.BadRequestError) {
      // The provider's 400 text names the rejected field (schema/parameter), never the user's content: log it so a failure is traceable.
      new Logger('AiClient').warn({ code: 'AI_PROVIDER_REQUEST', provider: String(error.message ?? '').slice(0, 400) });
      return new AiError('AI_PROVIDER_REQUEST');
    }
    if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiError('AI_TIMEOUT');
    if (error instanceof Anthropic.APIConnectionError) return new AiError('AI_UNAVAILABLE');
    if (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500) return new AiError('AI_UNAVAILABLE');
    if (streamed && ((error instanceof Anthropic.APIError && error.status === undefined)
      || (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)))) return new AiError('AI_UNAVAILABLE');
    return new AiError('AI_PROVIDER_ERROR');
  }
}
