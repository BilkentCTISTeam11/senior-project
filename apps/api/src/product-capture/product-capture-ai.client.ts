import Anthropic from '@anthropic-ai/sdk';
import { Inject, Injectable } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { CAPTURE_AI_MAX_TOKENS, CAPTURE_AI_MODEL } from '@keyif/photo-model';
import type { AiUsage } from '../ai/ai.types';
import { AppConfigService } from '../config/app-config.service';

/** §20.3: the server's own ceiling for one call (the phone gives up sooner: 5 s recognise, 4 s guide). */
export const CAPTURE_AI_TIMEOUT_MS = 8_000;
export const CAPTURE_AI_TRANSPORT = Symbol('CAPTURE_AI_TRANSPORT');

/** The one SDK boundary of the capture AI route; the route spec gives a fake (no network, no paid call in tests). */
export interface CaptureAiTransport {
  /** False while no API key is configured: the route answers 503 AI_UNAVAILABLE before reserving anything. */
  readonly configured: boolean;
  create(body: Anthropic.MessageCreateParamsNonStreaming, options: { signal: AbortSignal; timeout: number }): Promise<Anthropic.Message>;
}

/**
 * The SDK as `ai.client.ts` builds it: the key and an explicit `baseURL` from AppConfigService (so ANTHROPIC_BASE_URL in the
 * process env cannot redirect the key), no automatic retries (none can hide an extra paid attempt), no SDK logging.
 */
export function sdkCaptureAiTransport(config: AppConfigService): CaptureAiTransport {
  let sdk: { key: string; baseUrl: string; client: Anthropic } | null = null;
  return {
    get configured() { return config.ai.key.trim() !== ''; },
    create(body, options) {
      const { key, baseUrl } = config.ai;
      if (!sdk || sdk.key !== key || sdk.baseUrl !== baseUrl) {
        sdk = { key, baseUrl, client: new Anthropic({ apiKey: key, baseURL: baseUrl, timeout: CAPTURE_AI_TIMEOUT_MS, maxRetries: 0, logLevel: 'off', openTelemetry: false }) };
      }
      return sdk.client.messages.create(body, { signal: options.signal, timeout: options.timeout, maxRetries: 0 });
    },
  };
}

export class CaptureAiCallError extends Error {
  constructor(readonly code: 'AI_TIMEOUT' | 'AI_UNAVAILABLE') {
    super(code);
    this.name = 'CaptureAiCallError';
  }
}

export interface CaptureAiCallResult {
  /** The answer's text blocks joined; null when the model stopped for another reason than the end of its turn. */
  text: string | null;
  stopReason: string | null;
  usage: AiUsage;
  /** The model call's wall time. */
  ms: number;
}

export interface CaptureAiImage { data: string }

/**
 * OC-12 §20.3: one `claude-haiku-5-5` call, `max_tokens` 300, thinking off (Haiku 5.5 thinks by default, and thinking would
 * use the 300 tokens up) at effort low, no sampling parameters and no prefill. The stills come first, then the text. A
 * hard 8 s timer aborts the request (the SDK timeout alone covers only the wait for the response headers).
 */
@Injectable()
export class CaptureAiClient {
  constructor(@Inject(CAPTURE_AI_TRANSPORT) private readonly transport: CaptureAiTransport) {}

  get configured(): boolean {
    return this.transport.configured;
  }

  async call(system: string, text: string, images: readonly CaptureAiImage[], timeoutMs = CAPTURE_AI_TIMEOUT_MS): Promise<CaptureAiCallResult> {
    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model: CAPTURE_AI_MODEL,
      max_tokens: CAPTURE_AI_MAX_TOKENS,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system,
      messages: [{
        role: 'user',
        content: [
          ...images.map((image) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: image.data } })),
          { type: 'text' as const, text },
        ],
      }],
    };
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new CaptureAiCallError('AI_TIMEOUT')); }, timeoutMs);
    });
    const started = performance.now();
    let response: Anthropic.Message;
    try {
      response = await Promise.race([this.transport.create(body, { signal: controller.signal, timeout: timeoutMs }), expired]);
    } catch (error) {
      if (error instanceof CaptureAiCallError) throw error;
      if (controller.signal.aborted || error instanceof Anthropic.APIConnectionTimeoutError) throw new CaptureAiCallError('AI_TIMEOUT');
      throw new CaptureAiCallError('AI_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
    const ms = Math.max(0, Math.round(performance.now() - started));
    const usage: AiUsage = {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
    };
    const texts = response.content.filter((block): block is Anthropic.TextBlock => block.type === 'text').map((block) => block.text);
    return { text: response.stop_reason === 'end_turn' && texts.length > 0 ? texts.join('') : null, stopReason: response.stop_reason, usage, ms };
  }
}
