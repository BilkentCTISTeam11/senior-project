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
import { AI_EXISTING_FEATURE_MODELS, aiCostMicroUsd, assertAiModelPriced, assertAiModelUsableForCapture } from './ai-pricing';
import { AiChatCreditsError, AiError, AiInvalidOutputError, AiNotSentError, AiPrefixMismatchError, AiRefusalError, AiRequestInvalidError, AiTruncatedError } from './ai.errors';
import {
  AI_CAPTURE_BUILD_FEATURES, AI_CAPTURE_FEATURES, AI_CAPTURE_IMAGE_DATA_CHARS, AI_CHAT_FEATURES, AI_ENRICH_FEATURES, AI_LEASE_SCOPES, AI_TOKEN_CAPS,
  isCaptureBuildFeature, isCaptureFeature, isEnrichFeature, leaseTtlSecondsOf, modelForFeature,
  type AiCaptureFeature, type AiEnrichFeature, type AiChatRequest, type AiChatResult, type AiFeature, type AiOutcome, type AiRequest, type AiResult, type AiUsage,
} from './ai.types';
import { AiBudgetReservations, RESERVE_TTL_MARGIN_MS, type AiBudgetReservation, type AiBudgetScope } from './ai-budget-reservations';
// OC-17: what `converse` (the last method of the class) and its helpers at the end of this file use.
import {
  AI_CONVERSE_CACHE_TTLS, AI_CONVERSE_FEATURES, AI_CONVERSE_LIMITS, AI_CONVERSE_MODELS, AI_CONVERSE_PRICED_CACHE_TTLS,
  type AiConverseCacheTtl, type AiConverseFeature, type AiConverseMessage, type AiConverseRequest, type AiConverseResult, type AiProviderBlock,
} from './ai.types';
import { AiLeaseService, type AiLease } from './ai-lease.service';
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
const MAX_IMAGE_DATA_CHARS = AI_CAPTURE_IMAGE_DATA_CHARS;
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
  feature: z.enum(['capture-precheck', 'capture-judge', 'capture-refine']),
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
export const MAX_PROMPT_TOKENS = 80_000;
export const CHAT_RESPONSE_TOKENS = 4_000;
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
/** OC-10a part 5: the build ceiling as the client and the look-ahead both read it: a missing or unusable value is 0 (off). */
function buildCeilingOf(limits: { buildMonthlyBudgetMicroUsd?: unknown }): bigint {
  return typeof limits.buildMonthlyBudgetMicroUsd === 'bigint' ? limits.buildMonthlyBudgetMicroUsd : 0n;
}
/** OC-10a part 5: the build ceiling's side of a check; given only for `capture-build` and `capture-review`. */
type CaptureBuildCheck = { spent: bigint; othersInFlight: bigint; budgetMicroUsd: bigint };

/**
 * OC-04 (D2): which of the ceilings a capture call of `worstCase` would cross; used by the client's check and by the runners'
 * look-ahead. OC-10a part 5: `build` is the ceiling of the build features inside the capture ceiling; always false for the
 * judge and the pre-check, which it does not bind.
 */
export type CaptureCeilingsCrossed = { app: boolean; capture: boolean; vendor: boolean; build: boolean };

/**
 * The one comparison of a capture budget look-ahead, scope by scope as the shared ledger compares (`AiBudgetReservations`): the
 * month's recorded spend plus the reserves in flight in that scope plus this call's worst case, against the whole-app ceiling,
 * the all-capture ceiling and the vendor's capture ceiling, and for a build feature also the build features' spend and reserves
 * against the build ceiling. `othersInFlight` is the capture scope's; `appOthersInFlight` the whole-app scope's (it also holds
 * chat and existing-feature calls), and is the capture one when not given.
 */
export function captureCeilingsCrossed(input: {
  appSpent: bigint; captureSpent: bigint; vendorSpent: bigint; othersInFlight: bigint; vendorOthersInFlight: bigint; appOthersInFlight?: bigint;
  worstCase: bigint; limits: CaptureLimits; appBudget: bigint; build?: CaptureBuildCheck;
}): CaptureCeilingsCrossed {
  return {
    app: input.appSpent + (input.appOthersInFlight ?? input.othersInFlight) + input.worstCase > input.appBudget,
    capture: input.captureSpent + input.othersInFlight + input.worstCase > input.limits.monthlyBudgetMicroUsd,
    vendor: input.vendorSpent + input.vendorOthersInFlight + input.worstCase > input.limits.vendorMonthlyBudgetMicroUsd,
    build: input.build ? input.build.spent + input.build.othersInFlight + input.worstCase > input.build.budgetMicroUsd : false,
  };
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

  constructor(
    private readonly config: AppConfigService,
    private readonly usage: AiUsageService,
    private readonly leases: AiLeaseService,
    /** The shared (Redis) ledger of in-flight worst-case reserves behind every monthly budget check. */
    private readonly budgets: AiBudgetReservations,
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
    // OC-08, OC-10a part 5: a lease scope belongs to its own features (`judge` to the judge, `build` to the build features).
    const scope = request.leaseScope;
    if (scope !== undefined && !(Object.hasOwn(AI_LEASE_SCOPES, scope) && (AI_LEASE_SCOPES[scope].features as readonly AiFeature[]).includes(input.feature))) {
      throw new AiError('AI_REQUEST_INVALID');
    }
    // A build call must run under `build`: on the plain `vendor:<id>` lease it would answer the vendor's pre-check with AI_BUSY
    // for minutes.
    if (isCaptureBuildFeature(input.feature) && scope !== 'build') throw new AiError('AI_REQUEST_INVALID');
    // OC-04 04b: a capture call must set its deadline, and the deadline must end before its lease could expire: the lease is renewed
    // once before the call, and one that expired mid-call would let a second call of the same vendor start. OC-10a part 5: the
    // TTL is the scope's own (400 s for `build`), else the global one; a caller-owned lease is held to the TTL it was taken with.
    const scopeTtlSeconds = leaseTtlSecondsOf(scope, this.config.ai.leaseTtlSeconds);
    const leaseTtlMs = request.lease?.ttlMs ?? scopeTtlSeconds * 1000;
    if (capture && !(typeof request.timeoutMs === 'number' && request.timeoutMs <= leaseTtlMs - LEASE_MARGIN_MS)) {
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
    // OC-10a part 5: the build features are also off while their own ceiling is 0 (the default). Read only for a build feature,
    // so the judge and the pre-check never depend on it; a build feature without a usable value is off (fails closed).
    const buildBudget = isCaptureBuildFeature(input.feature) ? buildCeilingOf(captureLimits!) : undefined;
    if (buildBudget !== undefined && !(buildBudget > 0n)) throw new AiError('AI_BUDGET_EXCEEDED');
    const { key, baseUrl, monthlyBudgetMicroUsd } = this.config.ai;
    if (!key.trim()) throw new AiError('AI_NOT_CONFIGURED');
    // Only the requested feature's model is asserted to be priced: a bad capture model setting never stops an existing feature.
    // The existing features keep their pre-OC-04 model set: pricing Opus does not let AI_MODEL move them onto it.
    const model = modelForFeature(input.feature, this.config);
    if (!capture && !isEnrichFeature(input.feature) && !(AI_EXISTING_FEATURE_MODELS as readonly string[]).includes(model)) throw new AiError('AI_MODEL_UNPRICED');
    assertAiModelPriced(model);
    // OC-12 (P0 merge): Sonnet is priced but not approved for capture in general, and (OC-31) no 5.5 model is; a capture call on it fails closed here.
    if (capture) assertAiModelUsableForCapture(model);
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');
    if (request.timeoutMs !== undefined && !(Number.isFinite(request.timeoutMs) && request.timeoutMs > 0)) throw new AiError('AI_REQUEST_INVALID');
    const endAt = Date.now() + (request.timeoutMs ?? DEFAULT_CALL_MS);

    // S-3: at most one spending request per user (or vendor) at a time. A caller-owned lease spans a whole
    // multi-call proposal; otherwise this call takes (and always releases) its own.
    // OC-08: a capture call's own lease scope (`vendor:<id>:judge`, `vendor:<id>:build`; checked above); the reserve and the
    // ceilings below still use `vendorId`.
    const vendorSubject = scope ? `vendor:${input.vendorId}:${scope}` : `vendor:${input.vendorId}`;
    const subject = input.userId ? `user:${input.userId}` : input.vendorId ? vendorSubject : undefined;
    if (request.lease && request.lease.subject !== subject) throw new AiError('AI_REQUEST_INVALID');
    // A scope with a TTL of its own takes its lease with it; every other lease is taken exactly as before.
    const ownTtlSeconds = scope ? AI_LEASE_SCOPES[scope].ttlSeconds : null;
    const ownLease = !subject || request.lease ? undefined
      : ownTtlSeconds === null ? await this.leases.acquire(subject) : await this.leases.acquire(subject, { ttlSeconds: ownTtlSeconds });
    // This call's budget reserve in the shared ledger; released in `finally`, after the ledger row was written or the call failed.
    let reservation: AiBudgetReservation | undefined;
    try {
      await (request.lease ?? ownLease)?.renew();
      let afterCount: ((countedInputTokens: number) => Promise<void>) | undefined;
      // The reserve lives as long as the call can (its deadline) plus the ledger write; see `RESERVE_TTL_MARGIN_MS`.
      const ttlMs = (request.timeoutMs ?? DEFAULT_CALL_MS) + RESERVE_TTL_MARGIN_MS;
      if (capture) {
        const vendorId = input.vendorId!;
        const limits = captureLimits!;
        // OC-10a part 5: a build feature also reserves in the build scope (`capture:build`), its own ceiling inside the capture one.
        const scopes = [this.appScope(monthlyBudgetMicroUsd), ...this.captureScopes(vendorId, limits, buildBudget)];
        // OC-04 capture step 2: before the count, an output-only worst case (the prompt is not known yet).
        const held = await this.budgets.reserve(scopes, this.worstCaseCost(model, 0, input.maxTokens), ttlMs);
        reservation = held;
        // Step 3: after the count, the counted prompt as a cache write plus `maxTokens` of output replaces the reserve.
        afterCount = (counted) => held.resize(this.worstCaseCost(model, counted, input.maxTokens));
      } else {
        reservation = await this.budgets.reserve([this.appScope(monthlyBudgetMicroUsd)], this.worstCaseCost(model, MAX_PROMPT_TOKENS, input.maxTokens), ttlMs);
      }
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');
      return await this.dispatch(request, input, { key, model, baseUrl }, endAt, request.timeoutMs === undefined ? DEFAULT_SDK_TIMEOUT_MS : Number.POSITIVE_INFINITY, afterCount);
    } finally {
      await reservation?.release();
      await ownLease?.release();
    }
  }

  /** Streams provisional text, while keeping signed thinking/tool blocks in the SDK message for the agent loop. */
  async streamChat(request: AiChatRequest): Promise<AiChatResult> {
    const maxTokens = request.maxTokens ?? CHAT_RESPONSE_TOKENS;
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
    // The reserve is released after the ledger row was written (or the call failed): see the `finally` below.
    let reservation: AiBudgetReservation | undefined;
    try {
      await (request.lease ?? ownLease)?.renew();
      // AI-30: the whole-app ceiling and, when set, the chat ceiling; one atomic reserve of this call's worst case (an 80K-token
      // prompt written to cache plus `maxTokens` of output) in both. It is held for the whole call at that size, not shrunk after
      // the count: a chat call is short, and the larger hold only errs towards refusing.
      reservation = await this.budgets.reserve(
        [this.appScope(monthlyBudgetMicroUsd), ...this.chatScopes()],
        this.worstCaseCost(request.model, MAX_PROMPT_TOKENS, maxTokens), DEFAULT_CALL_MS + RESERVE_TTL_MARGIN_MS);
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
        request.beforeProviderRequest?.('count');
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
      request.beforeProviderRequest?.('generation');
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
    } finally {
      await reservation?.release();
      await ownLease?.release();
    }
  }

  /**
   * The budget scopes (`AiBudgetReservations`): each is a ceiling, the recorded spend it is compared with, and a name that keys
   * its in-flight reserves in the shared ledger. A call is priced at its worst case (the counted or, before the count, the
   * largest admitted prompt as a cache write, plus `maxTokens` of output) and must fit EVERY scope it touches, with the reserves
   * of all other calls in flight in any process added. That closes what the old per-call checks left open: N concurrent calls
   * (or processes) passing on the same headroom. What remains: a call aborted after the provider started it may still be billed
   * before its row is written, parallel chunks of a cold proposal may each write the shared relations prefix to the cache, and
   * an aborted call is booked at its worst case, so near a ceiling the reserve refuses calls that would have fit (for
   * `capture-build` on Opus at the 80K prompt limit one worst case is 1.04 USD: 80 000 tokens written to the cache 0.40, 32 000 of
   * output 0.64; it was 0.88 with the cap of 24 000).
   *
   * `app`: the whole-app ceiling (`AI_MONTHLY_BUDGET_USD`): every row of the month, every feature, capture and chat included
   * (D2: one hard total).
   */
  private appScope(budget: bigint): AiBudgetScope {
    return { name: 'app', ceiling: budget, recorded: () => this.usage.monthlySpendMicroUsd() };
  }

  /**
   * AI-30: the chat features' own ceiling (AI_CHAT_MONTHLY_BUDGET_USD), checked like the whole-app one against the chat rows of
   * the UTC month. No ceiling set = no chat scope.
   */
  private chatScopes(): AiBudgetScope[] {
    const budget = this.config.chat.monthlyBudgetMicroUsd;
    if (budget === null || budget === undefined) return [];
    return [{ name: 'chat', ceiling: budget, recorded: () => this.usage.monthlySpendMicroUsd({ features: AI_CHAT_FEATURES }) }];
  }

  /**
   * OC-04 (D2): a capture call must also fit all capture features together and this vendor's capture features, each for the UTC month.
   * OC-10a part 5: a build feature (`buildBudget` given) must also fit the build ceiling: the build features' recorded spend plus
   * the build reserves in flight (`capture:build`), so builds stop at their own ceiling while a judgement still passes. The order
   * (capture, vendor, build) is what `captureCeilings` reads back.
   */
  private captureScopes(vendorId: string, limits: CaptureLimits, buildBudget?: bigint): AiBudgetScope[] {
    return [
      { name: 'capture', ceiling: limits.monthlyBudgetMicroUsd, recorded: () => this.usage.monthlySpendMicroUsd({ features: AI_CAPTURE_FEATURES }) },
      { name: `capture:vendor:${vendorId}`, ceiling: limits.vendorMonthlyBudgetMicroUsd, recorded: () => this.usage.vendorMonthlySpendMicroUsd(vendorId, AI_CAPTURE_FEATURES) },
      ...(buildBudget === undefined ? [] : [{ name: 'capture:build', ceiling: buildBudget, recorded: () => this.usage.monthlySpendMicroUsd({ features: AI_CAPTURE_BUILD_FEATURES }) }]),
    ];
  }

  /**
   * OC-08: a look-ahead for a caller that must know which ceiling would refuse it before it reads or uploads anything (the
   * capture judge, which treats one vendor at its own ceiling differently from the whole capture budget being spent). It prices
   * one call of `feature` at the largest prompt the client admits (by default `generate`'s 80K tokens written to the cache) plus
   * `maxTokens` of output, which is never less than what the client reserves after its count, and compares it scope by scope as
   * the ledger does
   * (`AiBudgetReservations.inFlight`: the same scopes, the same spend sums, the live reserves of every API process, the same
   * comparison). It reserves nothing and calls no provider.
   * OC-10a part 5: for a build feature it also answers `build`, the build ceiling (the photo-model runner's look-ahead: a run
   * waits for budget when `build`, `capture` or `app` is crossed, and for the vendor's next month when `vendor` is). A missing
   * build ceiling is 0 (the look-ahead then says `build`, as `generate` would refuse).
   * P0 merge: this was the in-process `CaptureReserves` tally; it now reads main's shared ledger, so the whole-app answer also
   * counts chat and existing-feature calls in flight, in every process.
   * P0 merge review B1: a caller whose next call is a `converse` passes what that call is sent with: `model` (the tier's, which
   * may differ from the feature's setting) and `promptTokens` (`AI_CONVERSE_LIMITS.maxPromptTokens`, 100K), so the look-ahead
   * prices the same worst case the converse reserve does and never says "fits" where the reserve then refuses.
   */
  async captureCeilings(
    feature: AiCaptureFeature, vendorId: string, maxTokens: number, call: { model?: string; promptTokens?: number } = {},
  ): Promise<CaptureCeilingsCrossed> {
    const model = call.model ?? modelForFeature(feature, this.config);
    const promptTokens = call.promptTokens ?? MAX_PROMPT_TOKENS;
    if (!Number.isSafeInteger(promptTokens) || promptTokens < 0) throw new AiError('AI_REQUEST_INVALID');
    assertAiModelPriced(model);
    const worstCase = this.worstCaseCost(model, promptTokens, maxTokens);
    const limits = this.config.aiCapture;
    const buildBudget = isCaptureBuildFeature(feature) ? buildCeilingOf(limits) : undefined;
    const appBudget = this.config.ai.monthlyBudgetMicroUsd;
    const [app, capture, vendor, build] = await this.budgets.inFlight([this.appScope(appBudget), ...this.captureScopes(vendorId, limits, buildBudget)]);
    return captureCeilingsCrossed({
      appSpent: app!.recorded, captureSpent: capture!.recorded, vendorSpent: vendor!.recorded,
      appOthersInFlight: app!.held, othersInFlight: capture!.held, vendorOthersInFlight: vendor!.held, worstCase, limits, appBudget,
      build: build && buildBudget !== undefined ? { spent: build.recorded, othersInFlight: build.held, budgetMicroUsd: buildBudget } : undefined,
    });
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
    // OC-04 04b: the capture features are streamed (an answer is up to 32 000 tokens) and may carry images; the existing features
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
    // Opus build's worst case is 1.04 USD). Same test as `bounded`'s own; the existing features keep their pre-OC-04 path.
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
      // OC-31: a structured answer of a capture model is read from its LAST text block (the 5.6 guides: an earlier one can hold
      // unfinished JSON); every other call still needs exactly one.
      else if ((streamed && input.schema ? texts.length < 1 : texts.length !== 1) || response.content.some((block) => !['text', 'thinking', 'redacted_thinking'].includes(block.type))) issues = ['$:content_shape'];
      else {
        try {
          // OC-04 04b: without a schema (capture build/review) the object is read out of the text by `jsonOf`; null = none found.
          const json: unknown = input.schema ? JSON.parse(texts.at(-1)!.text) : jsonOf(texts[0]!.text);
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
      const text = String(error.message ?? '');
      const mismatch = text.includes(PREFIX_MISMATCH_TEXT);
      // OC-31: the prefix check says last what changed, so its text is kept longer.
      new Logger('AiClient').warn({ code: 'AI_PROVIDER_REQUEST', provider: text.slice(0, mismatch ? 1000 : 400) });
      if (mismatch) return new AiPrefixMismatchError();
      return new AiError('AI_PROVIDER_REQUEST');
    }
    if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiError('AI_TIMEOUT');
    if (error instanceof Anthropic.APIConnectionError) return new AiError('AI_UNAVAILABLE');
    if (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500) return new AiError('AI_UNAVAILABLE');
    if (streamed && ((error instanceof Anthropic.APIError && error.status === undefined)
      || (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)))) return new AiError('AI_UNAVAILABLE');
    return new AiError('AI_PROVIDER_ERROR');
  }

  // ------------------------------------------------------------------------------------------- OC-17: the tool-use call

  /**
   * OC-17 (spec §5.2): one call of a tool-use conversation, for the photo model's script agent (`capture-build`) and its
   * reviewer (`capture-review`). A method of its own beside `generate`, which is unchanged: `generate` cannot carry
   * `tool_use` or `tool_result` blocks and refuses an answer that does not end its turn.
   *
   * What it shares with a capture `generate` call, through the same helpers: the vendor id's shape, the `build` lease
   * scope and its 400 s lease, a deadline that ends 5 s before the lease, the capture, vendor, build and app ceilings with
   * the in-process reserves, one ledger row per call, and the worst-case booking of a call that may have been billed
   * without a usage (an abort, a timeout, a lost connection).
   *
   * What is its own:
   *  - the request (`AiConverseRequest`): tools, `tool_result` blocks with images, assistant blocks passed back as the very
   *    objects the provider gave, cache marks on user blocks, and the limits of `AI_CONVERSE_LIMITS` (120 messages, 64
   *    images, two message breakpoints beside the system's, a 2 MiB envelope, a prompt of 100 000 tokens, 16 000 output
   *    tokens: at most 0.82 USD reserved on Opus);
   *  - the model: the feature's setting, or the one the call names (`AI_CONVERSE_MODELS`), which must be approved for the
   *    feature (Sonnet is, for these two features only); priced, reserved and booked as the model that is sent;
   *  - the answer: `end_turn` and `tool_use` are success, and the blocks come back as they are (no JSON is parsed here).
   *    `max_tokens` is AI_MAX_TOKENS and `refusal` AI_REFUSAL, both booked; any other stop reason, an unknown block type or
   *    a tool the request did not offer is AI_INVALID_OUTPUT, booked too.
   * The wire body is F0's: `system` with one cache breakpoint, `tools`, `messages`, `max_tokens` and `output_config.effort`;
   * no `thinking` (but `dropBoundThinking`, OC-31), no fallback model, and `tool_choice` only as `none` when the call asks for it (OC-29 F).
   */
  async converse(request: AiConverseRequest): Promise<AiConverseResult> {
    const parsed = parseConverseRequest(request);
    if ('reason' in parsed) throw new AiRequestInvalidError(parsed.reason);
    const input = parsed.input;
    // The one-hour cache TTL is part of the request's shape but has no price yet: refused before anything is reserved.
    if (!AI_CONVERSE_PRICED_CACHE_TTLS.includes(input.cacheTtl)) throw new AiRequestInvalidError('cacheTtl:unpriced');
    const scopeTtlSeconds = leaseTtlSecondsOf('build', this.config.ai.leaseTtlSeconds);
    const leaseTtlMs = request.lease?.ttlMs ?? scopeTtlSeconds * 1000;
    if (!(input.timeoutMs <= leaseTtlMs - LEASE_MARGIN_MS)) throw new AiRequestInvalidError('timeoutMs:past_lease');
    const size = converseRequestSize(input);
    if (size.jsonBytes > AI_CONVERSE_LIMITS.maxRequestJsonBytes || size.imageDataChars > (input.maxImageDataChars ?? MAX_IMAGE_DATA_CHARS)) throw new AiError('AI_INPUT_TOO_LARGE');
    // As `generate`: off while a capture ceiling or the build ceiling is 0, before the key, the lease or any SDK request.
    const limits = this.config.aiCapture;
    if (!(limits.monthlyBudgetMicroUsd > 0n && limits.vendorMonthlyBudgetMicroUsd > 0n)) throw new AiError('AI_BUDGET_EXCEEDED');
    const buildBudget = buildCeilingOf(limits);
    if (!(buildBudget > 0n)) throw new AiError('AI_BUDGET_EXCEEDED');
    const { key, baseUrl, monthlyBudgetMicroUsd } = this.config.ai;
    if (!key.trim()) throw new AiError('AI_NOT_CONFIGURED');
    const model = input.model ?? modelForFeature(input.feature, this.config);
    assertAiModelPriced(model);
    // OC-12/OC-17: approved for capture, or (Sonnet) for this converse feature only.
    assertAiModelUsableForCapture(model, input.feature);
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');
    const endAt = Date.now() + input.timeoutMs;

    const subject = `vendor:${input.vendorId}:build`;
    if (request.lease && request.lease.subject !== subject) throw new AiRequestInvalidError('lease:subject');
    const ownLease = request.lease ? undefined : await this.leases.acquire(subject, { ttlSeconds: AI_LEASE_SCOPES.build.ttlSeconds });
    // P0 merge (plan 3.2): booked through main's shared ledger like a capture build call of `generate`: the whole-app scope,
    // the capture, vendor and build scopes (`captureScopes` with the build ceiling). Released in `finally`, after the ledger row.
    let reservation: AiBudgetReservation | undefined;
    try {
      await (request.lease ?? ownLease)?.renew();
      const scopes = [this.appScope(monthlyBudgetMicroUsd), ...this.captureScopes(input.vendorId, limits, buildBudget)];
      // Before the count an output-only worst case; after it the counted prompt as a cache write plus `maxTokens` of output.
      // The reserve lives as long as the call can (its deadline) plus the ledger write (`RESERVE_TTL_MARGIN_MS`).
      // P0 merge review B2: a ledger that cannot be checked (both points are before the send) is `AiNotSentError`, never the
      // `AI_ACCOUNTING_FAILED` a sent call with unusable usage is; a refusal of the ledger stays AI_BUDGET_EXCEEDED.
      const held = await this.budgets.reserve(scopes, this.worstCaseCost(model, 0, input.maxTokens), input.timeoutMs + RESERVE_TTL_MARGIN_MS).catch(notSentOnLedgerFailure);
      reservation = held;
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');
      return await this.dispatchConverse(request.signal, input, { key, model, baseUrl }, endAt, (counted) =>
        held.resize(this.worstCaseCost(model, counted, input.maxTokens)).catch(notSentOnLedgerFailure));
    } finally {
      await reservation?.release();
      await ownLease?.release();
    }
  }

  /** The count, the second budget check, the streamed message and the ledger row of one `converse` call. */
  private async dispatchConverse(
    signal: AbortSignal | undefined,
    input: ConverseInput,
    { key, model, baseUrl }: { key: string; model: string; baseUrl: string },
    endAt: number,
    afterCount: (countedInputTokens: number) => Promise<void>,
  ): Promise<AiConverseResult> {
    const sdk = this.client(key, baseUrl);
    const cache_control = converseCacheControl(input.cacheTtl);
    const system = [{ type: 'text' as const, text: input.systemPrefix, cache_control }];
    const tools = input.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema as Anthropic.Tool.InputSchema }));
    const messages = converseWireMessages(input.messages, cache_control) as Anthropic.MessageParam[];
    const output_config = { effort: input.effort };
    // OC-29 F: only a call that asks for it sends `tool_choice` (count and message alike); every other request is as before.
    const tool_choice = input.toolChoice === 'none' ? { tool_choice: { type: 'none' as const } } : {};
    // OC-31: the same for `dropBoundThinking`, on the count and the message alike (the count runs the prefix check too). The SDK
    // types the setting under its beta methods only; the wire is the same endpoint with the beta header.
    const thinking = (input.dropBoundThinking ? { thinking: DROP_BOUND_THINKING } : {}) as { thinking?: Anthropic.ThinkingConfigParam };
    const withBeta = <O extends object>(options: O): O => (input.dropBoundThinking ? { ...options, headers: { 'anthropic-beta': DROP_BOUND_THINKING_BETA } } : options);
    let countedInputTokens: number;
    try {
      const count = await this.bounded(signal, Math.min(endAt, Date.now() + CAPTURE_COUNT_MS), CAPTURE_COUNT_MS,
        (options) => sdk.messages.countTokens({ model, system, tools, messages, output_config, ...tool_choice, ...thinking }, withBeta(options)));
      if (!Number.isSafeInteger(count.input_tokens) || count.input_tokens < 0) throw new AiError('AI_PROVIDER_ERROR');
      // OC-29 A1: the call's own limit when it gives one (at most the ceiling, checked with the request's shape).
      if (count.input_tokens > (input.maxPromptTokens ?? AI_CONVERSE_LIMITS.maxPromptTokens)) throw new AiError('AI_INPUT_TOO_LARGE');
      countedInputTokens = count.input_tokens;
      await afterCount(countedInputTokens);
    } catch (error) {
      throw this.mapError(error, signal);
    }
    if (signal?.aborted) throw new AiError('AI_ABORTED');
    // As a capture `generate` call: a count that answered with no time left books nothing, because nothing was sent.
    if (Math.floor(endAt - Date.now()) <= 0) throw new AiError('AI_TIMEOUT');

    const worstCase = this.worstCaseCost(model, countedInputTokens, input.maxTokens);
    const row = { operationId: input.operationId, vendorId: input.vendorId, feature: input.feature, model };
    const started = performance.now();
    let response: Anthropic.Message;
    try {
      // `.finalMessage()` in the same expression as `.stream()`, and `bounded` owning the deadline: see `dispatch`.
      response = await this.bounded(signal, endAt, Number.POSITIVE_INFINITY, (options) => sdk.messages.stream({
        model, system, tools, messages, max_tokens: input.maxTokens, output_config, ...tool_choice, ...thinking,
      }, withBeta(options)).finalMessage());
    } catch (error) {
      const mapped = this.mapError(error, signal, true);
      try {
        await this.usage.record({
          ...row, usage: null, stopReason: null,
          // An abort, a timeout or a lost stream may have been billed: booked at the worst case, so no cap misses it.
          ...(this.mayHaveBeenBilled(mapped) ? { estimatedCostMicroUsd: worstCase } : {}),
          outcome: mapped.code === 'AI_ABORTED' ? 'aborted' : 'provider_error',
          durationMs: Math.max(0, Math.round(performance.now() - started)),
        });
      } catch {
        this.logger.error({ code: 'AI_ACCOUNTING_FAILED', operationId: input.operationId, providerCode: mapped.code });
      }
      throw mapped;
    }

    const durationMs = Math.max(0, Math.round(performance.now() - started));
    let failure: AiError | undefined;
    let outcome: AiOutcome = 'success';
    let content: AiProviderBlock[] = [];
    // OC-31: on a conversation told to drop them, how much reasoning is lost (a rise means a further change).
    if (input.dropBoundThinking) this.logger.warn({ code: 'AI_THINKING_DROPPED', feature: input.feature, operationId: input.operationId, blocks: droppedByPrefix(response) });
    if (response.stop_reason === 'refusal') {
      failure = new AiRefusalError(); outcome = 'refusal';
    } else if (response.stop_reason === 'max_tokens') {
      failure = new AiTruncatedError(); outcome = 'truncated';
    } else {
      let issues: readonly string[] = [];
      if (response.stop_reason !== 'end_turn' && response.stop_reason !== 'tool_use') issues = ['$:stop_reason'];
      else {
        // Plain JSON values: what the caller stores is what a later call sends (the SDK's stream objects carry hidden fields).
        const blocks = plainBlocksOf(response.content);
        const names = new Set(input.tools.map((tool) => tool.name));
        const uses = blocks?.filter((block) => block.type === 'tool_use') ?? [];
        if (!blocks || blocks.length === 0 || !blocks.every(isProviderBlock) || uses.some((block) => !names.has(block.name as string))
          || (response.stop_reason === 'tool_use') !== (uses.length > 0)) issues = ['$:content_shape'];
        else content = blocks;
      }
      if (issues.length > 0) {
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
      ...row, usage: knownUsage, stopReason: response.stop_reason, outcome, durationMs,
      ...(failure instanceof AiInvalidOutputError ? { issues: failure.issues } : {}),
      ...(!knownUsage ? { estimatedCostMicroUsd: worstCase } : {}),
    });
    if (failure) throw failure;
    if (!knownUsage) throw new AiError('AI_ACCOUNTING_FAILED');
    return { content, stopReason: response.stop_reason as 'end_turn' | 'tool_use', usage: knownUsage, callId, model, durationMs };
  }

  /**
   * OC-17 part A3: the plain vendor lease (`vendor:<id>`, the global TTL), taken by a caller BEFORE it counts a call (the
   * DETAILED round's classifier) and then passed to `generate` as `lease`. Throws AI_BUSY while another capture call of the
   * vendor holds it (nothing is counted then). The caller releases it.
   */
  async acquireVendorLease(vendorId: string): Promise<AiLease> {
    if (typeof vendorId !== 'string' || !VENDOR_PROFILE_ID.test(vendorId)) throw new AiError('AI_REQUEST_INVALID');
    return this.leases.acquire(`vendor:${vendorId}`);
  }
}

// ------------------------------------------------------------------------------------- OC-17: helpers of `AiClient.converse`

/** P0 merge review B2: the ledger's own failure before a send (`AiBudgetReservations.reserve`/`resize`) is a call not sent. */
function notSentOnLedgerFailure(error: unknown): never {
  throw error instanceof AiError && error.code === 'AI_ACCOUNTING_FAILED' ? new AiNotSentError() : error;
}

/** OC-31: the part of the prefix check's 400 the provider says to match on; the rest of the message may change. */
const PREFIX_MISMATCH_TEXT = 'The block is bound to a different conversation';
const DROP_BOUND_THINKING_BETA = 'thinking-binding-controls-2026-08-01';
const DROP_BOUND_THINKING = { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } } as const;
/** OC-31: how many thinking blocks the provider dropped because an earlier turn changed (the beta's `input_transformations`). */
function droppedByPrefix(response: unknown): number {
  const entries = isPlainObject(response) ? response.input_transformations : undefined;
  return Array.isArray(entries) ? entries.filter((entry) => isPlainObject(entry) && entry.reason === 'prefix_binding_mismatch').length : 0;
}

const CONVERSE_TOOL_NAME = /^[a-z_]{1,32}$/;
/** A tool-use id as the provider writes it; also what the agent's storage keys admit (`photo-model-keys.ts`). */
const CONVERSE_TOOL_USE_ID = /^[0-9A-Za-z_]{1,64}$/;
const CONVERSE_PROVIDER_BLOCK_TYPES: readonly string[] = ['text', 'thinking', 'redacted_thinking', 'tool_use'];
const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** An assistant block as the provider gave it: one of the four types; a `tool_use` has an id, a name and an input object. */
function isProviderBlock(block: unknown): block is AiProviderBlock {
  if (!isPlainObject(block) || typeof block.type !== 'string' || !CONVERSE_PROVIDER_BLOCK_TYPES.includes(block.type)) return false;
  // Assistant blocks are sent as they are, so a `cache_control` on one would be a breakpoint the limit never counted (the
  // provider admits four in all). The provider never returns the key; a stored block that carries it is refused.
  if ('cache_control' in block) return false;
  if (block.type === 'text') return typeof block.text === 'string';
  if (block.type === 'tool_use') {
    return typeof block.id === 'string' && CONVERSE_TOOL_USE_ID.test(block.id) && typeof block.name === 'string' && CONVERSE_TOOL_NAME.test(block.name) && isPlainObject(block.input);
  }
  return true;
}

/** The answer's blocks as plain JSON values (a JSON round trip), or null when they are not an array or cannot be written as JSON. */
function plainBlocksOf(content: unknown): AiProviderBlock[] | null {
  if (!Array.isArray(content)) return null;
  try {
    return JSON.parse(JSON.stringify(content)) as AiProviderBlock[];
  } catch {
    return null;
  }
}

const converseTextSchema = z.object({ type: z.literal('text'), text: z.string().min(1).max(100_000), cache: z.literal(true).optional() }).strict();
const converseToolResultSchema = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string().regex(CONVERSE_TOOL_USE_ID),
  content: z.array(z.union([
    z.object({ type: z.literal('text'), text: z.string().min(1).max(100_000) }).strict(),
    z.object({ type: z.literal('image'), mediaType: z.enum(['image/jpeg', 'image/png']), data: z.string() }).strict().refine((image) => imageDataMatches(image.mediaType, image.data)),
  ])).min(1).max(AI_CONVERSE_LIMITS.maxToolResultBlocks),
  is_error: z.boolean().optional(),
  cache: z.literal(true).optional(),
}).strict();
const converseUserBlocksSchema = z.array(z.union([converseTextSchema, imageBlockSchema, converseToolResultSchema])).min(1).max(AI_CONVERSE_LIMITS.maxBlocks);
/** Everything of the request except its messages, which are checked by hand so that assistant blocks are never rebuilt. */
const converseEnvelopeSchema = z.object({
  feature: z.enum(AI_CONVERSE_FEATURES),
  vendorId: z.string().regex(VENDOR_PROFILE_ID),
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  systemPrefix: z.string().min(1).max(128_000),
  tools: z.array(z.object({
    name: z.string().regex(CONVERSE_TOOL_NAME),
    description: z.string().min(1).max(AI_CONVERSE_LIMITS.maxToolDescriptionChars),
    input_schema: z.record(z.string(), z.json()).refine((schema) => schema.type === 'object'),
  }).strict()).min(1).max(AI_CONVERSE_LIMITS.maxTools)
    .refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length)
    .refine((tools) => Buffer.byteLength(JSON.stringify(tools), 'utf8') <= AI_CONVERSE_LIMITS.maxToolsJsonBytes),
  effort: z.enum(['low', 'medium', 'high']),
  maxTokens: z.number().int().positive().max(AI_CONVERSE_LIMITS.maxTokens),
  timeoutMs: z.number().finite().positive(),
  leaseScope: z.literal('build'),
  model: z.enum(AI_CONVERSE_MODELS).optional(),
  cacheTtl: z.enum(AI_CONVERSE_CACHE_TTLS).optional(),
  maxPromptTokens: z.number().int().positive().max(AI_CONVERSE_LIMITS.maxPromptTokensCeiling).optional(),
  maxImages: z.number().int().positive().max(AI_CONVERSE_LIMITS.maxImagesCeiling).optional(),
  maxImageDataChars: z.number().int().positive().max(AI_CONVERSE_LIMITS.maxImageDataCharsCeiling).optional(),
  toolChoice: z.literal('none').optional(),
  dropBoundThinking: z.literal(true).optional(),
});

type ConverseInput = Omit<z.infer<typeof converseEnvelopeSchema>, 'cacheTtl'> & {
  feature: AiConverseFeature; cacheTtl: AiConverseCacheTtl; messages: readonly AiConverseMessage[];
};

/** One path segment of a refusal reason: an index, or a key of the request's own shape; anything else (a caller's key) is `?`. */
const reasonSegment = (segment: PropertyKey): string => (typeof segment === 'number' ? String(segment) : typeof segment === 'string' && /^[A-Za-z_]{1,32}$/.test(segment) ? segment : '?');
/** `field.path:code` of a zod failure's first issue: the path and zod's issue code only, never a value or a message. */
function zodReason(prefix: string, error: z.ZodError): string {
  const issue = error.issues[0];
  const path = [prefix, ...(issue?.path ?? []).map(reasonSegment)].filter((part) => part !== '').join('.');
  return `${path || 'request'}:${issue?.code ?? 'invalid'}`;
}

/**
 * Reads a `converse` request: its input, or the reason it is not one (`field.path:code`, no value, no text, no image: what a
 * log may carry, OC-21b). The envelope and every user block go through zod (strict: an unknown key refuses the request).
 * Assistant blocks are only LOOKED at (`isProviderBlock`), and the request's own objects are kept, so they reach the
 * provider exactly as the caller stored them. Also here: the conversation starts and ends with a user message, at most 64
 * images (`maxImages` when the request names it; those inside tool results included) and at most two cache marks. A user id is refused: a converse call is a vendor's.
 */
function parseConverseRequest(request: AiConverseRequest | null | undefined): { input: ConverseInput } | { reason: string } {
  if (!isPlainObject(request)) return { reason: 'request:not_object' };
  for (const name of ['userId', 'schema', 'parse'] as const) if (name in request) return { reason: `${name}:not_converse` };
  const { messages, lease: _lease, signal: _signal, ...rest } = request as unknown as Record<string, unknown>;
  const envelope = converseEnvelopeSchema.strict().safeParse(rest);
  if (!envelope.success) return { reason: zodReason('', envelope.error) };
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > AI_CONVERSE_LIMITS.maxMessages) return { reason: 'messages:count' };
  let images = 0;
  let breakpoints = 0;
  for (const [index, message] of (messages as unknown[]).entries()) {
    if (!isPlainObject(message) || Object.keys(message).some((name) => name !== 'role' && name !== 'content')) return { reason: `messages.${index}:shape` };
    if (message.role === 'assistant') {
      const blocks = message.content;
      if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > AI_CONVERSE_LIMITS.maxBlocks) return { reason: `messages.${index}.content:count` };
      const bad = blocks.findIndex((block) => !isProviderBlock(block));
      if (bad >= 0) return { reason: `messages.${index}.content.${bad}:provider_block` };
    } else if (message.role === 'user') {
      const blocks = converseUserBlocksSchema.safeParse(message.content);
      if (!blocks.success) return { reason: zodReason(`messages.${index}.content`, blocks.error) };
      for (const block of blocks.data) {
        if (block.cache) breakpoints += 1;
        if (block.type === 'image') images += 1;
        else if (block.type === 'tool_result') images += block.content.filter((inner) => inner.type === 'image').length;
      }
    } else return { reason: `messages.${index}.role:invalid` };
  }
  const typed = messages as AiConverseMessage[];
  if (typed.at(0)?.role !== 'user' || typed.at(-1)?.role !== 'user') return { reason: 'messages:ends' };
  if (images > (envelope.data.maxImages ?? AI_CONVERSE_LIMITS.maxImages)) return { reason: 'messages.images:too_big' };
  if (breakpoints > AI_CONVERSE_LIMITS.maxMessageBreakpoints) return { reason: 'messages.breakpoints:too_big' };
  return { input: { ...envelope.data, cacheTtl: envelope.data.cacheTtl ?? '5m', messages: typed } };
}

/**
 * The two size figures of a `converse` request: the UTF-8 length of its JSON with every image's `data` emptied (the system
 * prompt, the tools and the assistant blocks included, so a script inside a `tool_use` input counts), and the sum of the
 * `data` lengths, those of images inside tool results included.
 */
export function converseRequestSize(input: { systemPrefix: string; tools: readonly unknown[]; messages: readonly AiConverseMessage[] }): { jsonBytes: number; imageDataChars: number } {
  let imageDataChars = 0;
  const emptied = (key: string, value: unknown): unknown => {
    if (key === 'data' && typeof value === 'string') {
      imageDataChars += value.length;
      return '';
    }
    return value;
  };
  let jsonBytes = Buffer.byteLength(JSON.stringify({ systemPrefix: input.systemPrefix, tools: input.tools }), 'utf8');
  for (const message of input.messages) {
    if (message.role === 'assistant') jsonBytes += Buffer.byteLength(JSON.stringify(message), 'utf8');
    else jsonBytes += Buffer.byteLength(JSON.stringify(message, emptied), 'utf8');
    if (jsonBytes > AI_CONVERSE_LIMITS.maxRequestJsonBytes) break;
  }
  return { jsonBytes, imageDataChars };
}

type ConverseCacheControl = { type: 'ephemeral'; ttl?: '1h' };
/** A breakpoint of the call's TTL: the provider's default (five minutes) is sent without a `ttl`, exactly as F0 sent it. */
function converseCacheControl(ttl: AiConverseCacheTtl): ConverseCacheControl {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

/**
 * A `converse` conversation in the SDK's shape. User blocks are rebuilt (an image's `mediaType` and `data` become its
 * `source`, a `cache` mark becomes `cache_control`); an assistant message's blocks are the caller's own objects, untouched.
 */
function converseWireMessages(messages: readonly AiConverseMessage[], cache_control: ConverseCacheControl): { role: 'user' | 'assistant'; content: unknown[] }[] {
  const image = (block: { mediaType: 'image/jpeg' | 'image/png'; data: string }) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: block.mediaType, data: block.data } });
  return messages.map((message) => {
    if (message.role === 'assistant') return { role: 'assistant' as const, content: [...message.content] };
    return {
      role: 'user' as const,
      content: message.content.map((block) => {
        const mark = block.cache ? { cache_control } : {};
        if (block.type === 'text') return { type: 'text' as const, text: block.text, ...mark };
        if (block.type === 'image') return { ...image(block), ...mark };
        return {
          type: 'tool_result' as const, tool_use_id: block.tool_use_id,
          content: block.content.map((inner) => (inner.type === 'text' ? { type: 'text' as const, text: inner.text } : image(inner))),
          ...(block.is_error === undefined ? {} : { is_error: block.is_error }), ...mark,
        };
      }),
    };
  });
}
