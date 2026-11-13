import { cachedChatMessages, cachedChatSystem, sortedChatTools } from './chat-cache';
import Anthropic from '@anthropic-ai/sdk';
import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
import type { MessageStream } from '@anthropic-ai/sdk/lib/MessageStream';
import { Injectable, Logger } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';
import { parseFailureIssues } from './ai-parse-diagnostics';
import { aiCostMicroUsd, assertAiModelPriced } from './ai-pricing';
import { AiChatCreditsError, AiError, AiInvalidOutputError, AiRefusalError, AiTruncatedError } from './ai.errors';
import { AI_TOKEN_CAPS, type AiChatRequest, type AiChatResult, type AiOutcome, type AiRequest, type AiResult, type AiUsage } from './ai.types';
import { AiLeaseService } from './ai-lease.service';
import { AiUsageService } from './ai-usage.service';

const requestSchema = z.object({
  feature: z.enum(['brief', 'room', 'selection', 'relations', 'layout-repair', 'capture-judge', 'notes', 'existing']),
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  userId: z.string().min(1).max(128).optional(),
  vendorId: z.string().min(1).max(128).optional(),
  systemPrefix: z.string().min(1).max(128_000),
  schema: z.record(z.string(), z.json()),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    // Images stay disabled until AI-09 defines their access and size policy.
    content: z.array(z.object({ type: z.literal('text'), text: z.string().max(100_000) }).strict()).min(1).max(16),
  }).strict()).min(1).max(32).refine(
    // Current models reject assistant prefill with a 400, so refuse it before any (free) count call or billed attempt.
    (messages) => messages.at(0)?.role === 'user' && messages.at(-1)?.role === 'user',
    'conversation must start and end with a user message',
  ),
  effort: z.enum(['low', 'medium']),
  maxTokens: z.number().int().positive(),
});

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
  ) {}

  async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    const parsed = requestSchema.safeParse(request);
    if (!parsed.success || typeof request.parse !== 'function') throw new AiError('AI_REQUEST_INVALID');
    const input = parsed.data;
    if (input.maxTokens > AI_TOKEN_CAPS[input.feature]) throw new AiError('AI_REQUEST_INVALID');
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 1_048_576) throw new AiError('AI_INPUT_TOO_LARGE');
    const { key, model, baseUrl, monthlyBudgetMicroUsd } = this.config.ai;
    if (!key.trim()) throw new AiError('AI_NOT_CONFIGURED');
    assertAiModelPriced(model);
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');
    if (request.timeoutMs !== undefined && !(Number.isFinite(request.timeoutMs) && request.timeoutMs > 0)) throw new AiError('AI_REQUEST_INVALID');
    const endAt = Date.now() + (request.timeoutMs ?? DEFAULT_CALL_MS);

    // S-3: at most one spending request per user (or vendor) at a time. A caller-owned lease spans a whole
    // multi-call proposal; otherwise this call takes (and always releases) its own.
    const subject = input.userId ? `user:${input.userId}` : input.vendorId ? `vendor:${input.vendorId}` : undefined;
    if (request.lease && request.lease.subject !== subject) throw new AiError('AI_REQUEST_INVALID');
    const ownLease = subject && !request.lease ? await this.leases.acquire(subject) : undefined;
    try {
      await (request.lease ?? ownLease)?.renew();
      await this.assertWithinMonthlyBudget(model, input.maxTokens, monthlyBudgetMicroUsd);
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');
      return await this.dispatch(request, input, { key, model, baseUrl }, endAt, request.timeoutMs === undefined ? DEFAULT_SDK_TIMEOUT_MS : Number.POSITIVE_INFINITY);
    } finally {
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
   */
  private async assertWithinMonthlyBudget(model: string, maxTokens: number, budget: bigint): Promise<void> {
    const worstCase = aiCostMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: MAX_PROMPT_TOKENS });
    const spent = await this.usage.monthlySpendMicroUsd();
    if (spent + worstCase > budget) throw new AiError('AI_BUDGET_EXCEEDED');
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
    input: z.infer<typeof requestSchema>,
    { key, model, baseUrl }: { key: string; model: string; baseUrl: string },
    endAt: number,
    sdkCapMs: number,
  ): Promise<AiResult<T>> {
    const sdk = this.client(key, baseUrl);
    const system = [{ type: 'text' as const, text: input.systemPrefix, cache_control: { type: 'ephemeral' as const } }];
    const output_config = { format: { type: 'json_schema' as const, schema: input.schema }, effort: input.effort };
    let countedInputTokens: number;
    try {
      const count = await this.bounded(request.signal, endAt, sdkCapMs, (options) => sdk.messages.countTokens({ model, system, messages: input.messages, output_config }, options));
      if (!Number.isSafeInteger(count.input_tokens) || count.input_tokens < 0) throw new AiError('AI_PROVIDER_ERROR');
      if (count.input_tokens > MAX_PROMPT_TOKENS) throw new AiError('AI_INPUT_TOO_LARGE');
      countedInputTokens = count.input_tokens;
    } catch (error) {
      throw this.mapError(error, request.signal);
    }
    if (request.signal?.aborted) throw new AiError('AI_ABORTED');

    const started = performance.now();
    let response;
    try {
      response = await this.bounded(request.signal, endAt, sdkCapMs, (options) => sdk.messages.create({
        model, system, messages: input.messages, max_tokens: input.maxTokens,
        output_config,
      }, options));
    } catch (error) {
      const mapped = this.mapError(error, request.signal);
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
          data = request.parse(JSON.parse(texts[0]!.text));
          if (data === undefined) issues = ['$:undefined'];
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
    const pending = run({ signal, timeout: Math.min(sdkCapMs, remaining), maxRetries: 0 });
    // If the race is lost the request still settles later; that must not surface as an unhandled rejection.
    pending.catch(() => undefined);
    try {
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
    return aiCostMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: inputTokens });
  }

  private mapError(error: unknown, signal?: AbortSignal): AiError {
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
    return new AiError('AI_PROVIDER_ERROR');
  }
}
