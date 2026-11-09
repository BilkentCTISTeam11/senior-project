import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';
import { parseFailureIssues } from './ai-parse-diagnostics';
import { aiCostMicroUsd, assertAiModelPriced } from './ai-pricing';
import { AiError, AiInvalidOutputError, AiRefusalError, AiTruncatedError } from './ai.errors';
import { AI_TOKEN_CAPS, type AiOutcome, type AiRequest, type AiResult, type AiUsage } from './ai.types';
import { AiLeaseService } from './ai-lease.service';
import { AiUsageService } from './ai-usage.service';

const requestSchema = z.object({
  feature: z.enum(['brief', 'room', 'selection', 'relations', 'layout-repair', 'capture-judge', 'notes', 'existing', 'listing']),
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

/** Largest prompt the preflight admits; the budget guard prices a call at this size plus `maxTokens` of output. */
const MAX_PROMPT_TOKENS = 80_000;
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

interface SdkCallOptions { signal: AbortSignal; timeout: number; maxRetries: 0 }

@Injectable()
export class AiClient {
  private readonly logger = new Logger(AiClient.name);
  /** One SDK instance (and its connection pool) per credential/host, never rebuilt per call. */
  private sdk?: { key: string; baseUrl: string; client: Anthropic };

  constructor(
    private readonly config: AppConfigService,
    private readonly usage: AiUsageService,
    private readonly leases: AiLeaseService,
  ) {}

  async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    const parsed = requestSchema.safeParse(request);
    if (!parsed.success || typeof request.parse !== 'function') throw new AiError('AI_REQUEST_INVALID');
    const input = parsed.data;
    const images = input.messages.flatMap((message) => message.content.filter((block) => block.type === 'image'));
    const imageLimit = input.feature === 'brief' ? 10 : input.feature === 'listing' ? 4 : 0;
    if (images.length > imageLimit) throw new AiError('AI_REQUEST_INVALID');
    if (input.maxTokens > AI_TOKEN_CAPS[input.feature]) throw new AiError('AI_REQUEST_INVALID');
    // Ten bounded brief images need a larger in-memory envelope; text-only and listing requests keep their old cap.
    const byteLimit = input.feature === 'brief' && images.length > 0 ? 3 * 1024 * 1024 : 1_048_576;
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > byteLimit) throw new AiError('AI_INPUT_TOO_LARGE');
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

  /**
   * Whole-feature ceiling for the UTC month, summed from ai_calls. The call is priced at its worst case (a full
   * 80K-token prompt written to cache plus `maxTokens` of output) so a call that would cross the ceiling is refused up
   * front. Calls already in flight in other leases are not yet recorded, so the ceiling can be exceeded by at most
   * (concurrent users x one worst-case call), about $0.012 each for Haiku 5.5. AI-17b: a proposal with relations chunks runs up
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
    const messages = input.messages.map((message) => ({
      role: message.role,
      content: message.content.map((block) => block.type === 'image'
        ? { type: 'image' as const, source: { type: 'base64' as const, media_type: block.source.mediaType, data: block.source.data } }
        : block),
    }));
    let countedInputTokens: number;
    try {
      const count = await this.bounded(request.signal, endAt, sdkCapMs, (options) => sdk.messages.countTokens({ model, system, messages, output_config }, options));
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
        model, system, messages, max_tokens: input.maxTokens,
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
    if (error instanceof Anthropic.BadRequestError) return new AiError('AI_PROVIDER_REQUEST');
    if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiError('AI_TIMEOUT');
    if (error instanceof Anthropic.APIConnectionError) return new AiError('AI_UNAVAILABLE');
    if (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500) return new AiError('AI_UNAVAILABLE');
    return new AiError('AI_PROVIDER_ERROR');
  }
}
