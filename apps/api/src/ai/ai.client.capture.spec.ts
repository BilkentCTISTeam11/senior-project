import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type { AppConfigService } from '../config/app-config.service';
import { AiClient, captureRequestSize } from './ai.client';
import type { AiError } from './ai.errors';
import { AI_CAPTURE_FEATURES, isCaptureBuildFeature, type AiFeature, type AiImageBlock, type AiInputMessage, type AiRequest } from './ai.types';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import type { AiLease, AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';
import {
  AGENT_CLASSIFIER_MAX_PHOTOS, AGENT_CLASSIFIER_MAX_TOKENS, AGENT_CLASSIFIER_SCHEMA, AGENT_CLASSIFIER_SYSTEM, classifierAnswerOf, classifierMessage, classifierTimeoutMs,
  type AgentClassifierAnswer,
} from '../photo-model/agent-tier';

/**
 * OC-04 04b: images, plain-JSON answers, effort `high`, streaming, the `timeoutMs` rule and the failure accounting of streamed
 * calls, against a mocked SDK. The real SDK against a local SSE server is `ai.client.stream.spec.ts`; the existing features' wire
 * is pinned by `ai.client.snapshot.spec.ts`.
 */
const mock = vi.hoisted(() => {
  class AnthropicError extends Error {}
  class APIError extends AnthropicError { status?: number; headers?: Headers; constructor(status?: number) { super('api'); this.status = status; } }
  class RateLimitError extends APIError {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class BadRequestError extends APIError {}
  class APIConnectionError extends APIError {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  class APIUserAbortError extends APIError {}
  return { create: vi.fn(), count: vi.fn(), stream: vi.fn(), final: vi.fn(), constructor: vi.fn(), errors: { AnthropicError, APIError, RateLimitError,
    AuthenticationError, PermissionDeniedError, BadRequestError, APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK {
    constructor(options: unknown) { mock.constructor(options); }
    messages = {
      create: mock.create, countTokens: mock.count,
      // `.finalMessage()` is what the client must call on the stream; `final` answers it with the same body and options.
      stream: (body: unknown, options: unknown) => { mock.stream(body, options); return { finalMessage: () => mock.final(body, options) }; },
    };
  }
  Object.assign(SDK, mock.errors);
  return { default: SDK };
});

const V1 = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const KEY = 'test-only-never-network-KEY';
const EXISTING = ['brief', 'room', 'selection', 'relations', 'layout-repair', 'notes', 'existing'] as const;
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
/** Base64 of a file that starts with `head` and is padded to `bytes` bytes (a recognisable marker inside). */
const b64 = (head: number[], bytes = 48) => Buffer.concat([Buffer.from(head), Buffer.from('IMAGE-SECRET-BYTES'.padEnd(bytes, '.'))]).toString('base64');
const jpeg = (over: Partial<AiImageBlock> = {}): AiImageBlock => ({ type: 'image', mediaType: 'image/jpeg', data: b64(JPEG_HEAD), ...over });
const png = (over: Partial<AiImageBlock> = {}): AiImageBlock => ({ type: 'image', mediaType: 'image/png', data: b64(PNG_HEAD), ...over });
const text = (value: string) => ({ type: 'text' as const, text: value });
const SCHEMA = { type: 'object', properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false };
const answer = (over: Record<string, unknown> = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: '{"value":1}' }],
  usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 }, ...over });

/** A plain-JSON `capture-build` call (no schema) with two photos. */
// OC-10a part 5 review 6: a build feature must run under the `build` lease scope; the helper adds it unless a test sets one.
const build = (over: Partial<AiRequest<{ value: number }>> = {}): AiRequest<{ value: number }> => withBuildScope({
  feature: 'capture-build', vendorId: V1, operationId: 'op-1', systemPrefix: 'Stable instructions',
  messages: [{ role: 'user', content: [text('Photo 0'), jpeg(), text('Photo 1'), png({ cache: true }), text('Task')] }],
  effort: 'high', maxTokens: 24_000, timeoutMs: 100_000,
  parse: (value) => z.object({ value: z.number() }).strict().parse(value),
  ...over,
}, over);
function withBuildScope<R extends AiRequest<{ value: number }>>(request: R, over: object): R {
  return !('leaseScope' in over) && isCaptureBuildFeature(request.feature) ? { ...request, leaseScope: 'build' } : request;
}
const existing = (feature: AiFeature, over: Partial<AiRequest<{ value: number }>> = {}): AiRequest<{ value: number }> => ({
  feature, operationId: 'op-1', systemPrefix: 'Stable instructions', schema: SCHEMA,
  messages: [{ role: 'user', content: [text('Private input')] }], effort: 'low', maxTokens: 100,
  parse: (value) => z.object({ value: z.number() }).strict().parse(value), ...over,
});

/** Opus worst case of a counted prompt of 100 tokens and 24 000 output: 100 x 5 + 24 000 x 20 (USD/M) = 480 500 micro-USD. */
const BUILD_WORST_AT_100 = 480_500n;

describe('AiClient OC-04 04b: capture transport', () => {
  let client: AiClient;
  let record: ReturnType<typeof vi.fn>;
  let acquire: ReturnType<typeof vi.fn>;
  let budgetStore: MemoryBudgetStore;
  let lease: { subject: string; renew: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };
  let ai: { key: string; model: string; baseUrl: string; monthlyBudgetMicroUsd: bigint; leaseTtlSeconds: number };
  const settle = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as AiError).code ?? String(e));
  const reserves = () => budgetStore.reserved('capture');
  const nothingSent = () => {
    expect(acquire).not.toHaveBeenCalled(); expect(mock.count).not.toHaveBeenCalled();
    expect(mock.stream).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 100 });
    mock.create.mockResolvedValue(answer());
    mock.final.mockResolvedValue(answer({ content: [{ type: 'text', text: '```json\n{"value":1}\n```' }] }));
    ai = { key: KEY, model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120 };
    const aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-6', judgeModel: 'claude-opus-5-6',
      monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n, buildMonthlyBudgetMicroUsd: 180_000_000n };
    record = vi.fn().mockResolvedValue('call1');
    lease = { subject: `vendor:${V1}`, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    acquire = vi.fn().mockResolvedValue(lease);
    budgetStore = new MemoryBudgetStore();
    client = new AiClient({ ai, aiCapture, aiEnrich: { model: 'claude-haiku-5-5' } } as unknown as AppConfigService,
      { record, monthlySpendMicroUsd: vi.fn().mockResolvedValue(0n), vendorMonthlySpendMicroUsd: vi.fn().mockResolvedValue(0n) } as unknown as AiUsageService,
      { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
  });

  describe('malformed requests', () => {
    it.each([
      ['null', null], ['undefined', undefined],
      ['a numeric feature', { ...build(), feature: 42 }], ['an object feature', { ...build(), feature: {} }],
      ['an array feature', { ...build(), feature: ['capture-build'] }], ['an unknown feature', { ...build(), feature: 'capture-other' }],
    ])('refuses %s as AI_REQUEST_INVALID (never a TypeError) before any lease or SDK call', async (_name, request) => {
      await expect(client.generate(request as unknown as AiRequest<{ value: number }>)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
    });
  });

  describe('streaming only for capture', () => {
    it.each(EXISTING)('%s never calls the SDK stream method: it keeps messages.create', async (feature) => {
      await expect(client.generate(existing(feature))).resolves.toMatchObject({ data: { value: 1 } });
      expect(mock.create).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled(); expect(mock.final).not.toHaveBeenCalled();
    });
    it.each(AI_CAPTURE_FEATURES)('%s is sent with stream(...).finalMessage(), never messages.create', async (feature) => {
      const plain = feature === 'capture-build' || feature === 'capture-review';
      mock.final.mockResolvedValue(answer());
      await expect(client.generate(build({ feature, maxTokens: 2048, effort: 'medium', ...(plain ? {} : { schema: SCHEMA }) })))
        .resolves.toMatchObject({ data: { value: 1 } });
      expect(mock.stream).toHaveBeenCalledOnce(); expect(mock.final).toHaveBeenCalledOnce(); expect(mock.create).not.toHaveBeenCalled();
    });
  });

  describe('images', () => {
    it('sends image blocks in the SDK shape, with cache_control only where cache is set, to the count and the stream alike', async () => {
      const request = build();
      await client.generate(request);
      const body = mock.stream.mock.calls[0]![0];
      const expected = [{ role: 'user', content: [
        { type: 'text', text: 'Photo 0' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg().data } },
        { type: 'text', text: 'Photo 1' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png().data }, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'Task' },
      ] }];
      expect(body).toEqual({ model: 'claude-opus-5-6', max_tokens: 24_000, messages: expected,
        system: [{ type: 'text', text: 'Stable instructions', cache_control: { type: 'ephemeral' } }], output_config: { effort: 'high' } });
      expect(JSON.stringify(body.messages[0].content[1])).toBe(JSON.stringify(expected[0]!.content[1])); // no `cache_control` key at all
      for (const key of ['thinking', 'stream', 'temperature', 'tools']) expect(body).not.toHaveProperty(key);
      expect(mock.count.mock.calls[0]![0]).toEqual({ model: 'claude-opus-5-6', system: body.system, messages: expected, output_config: { effort: 'high' } });
    });
    it.each([
      ['a JPEG declared as PNG', png({ data: b64(JPEG_HEAD) })],
      ['a PNG declared as JPEG', jpeg({ data: b64(PNG_HEAD) })],
      ['a data: URL', jpeg({ data: `data:image/jpeg;base64,${b64(JPEG_HEAD)}` })],
      ['empty data', jpeg({ data: '' })],
      ['a line break in the data', jpeg({ data: `${b64(JPEG_HEAD).slice(0, 8)}\n${b64(JPEG_HEAD).slice(8)}` })],
      ['base64url characters', jpeg({ data: `${b64(JPEG_HEAD).slice(0, -4)}-_AA` })],
      ['a length that is no multiple of 4', jpeg({ data: `${b64(JPEG_HEAD)}A` })],
      ['a PNG cut short of its 8-byte signature', png({ data: Buffer.from(PNG_HEAD.slice(0, 6)).toString('base64') })],
      ['another media type', { ...jpeg(), mediaType: 'image/gif' } as unknown as AiImageBlock],
      ['cache: false', { ...jpeg(), cache: false } as unknown as AiImageBlock],
      ['an unknown key', { ...jpeg(), detail: 'high' } as unknown as AiImageBlock],
    ])('refuses %s as AI_REQUEST_INVALID before any lease or SDK call', async (_name, image) => {
      await expect(client.generate(build({ messages: [{ role: 'user', content: [image, text('Task')] }] }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
    });
    it('accepts 20 images in a request and refuses 21 (spread over messages)', async () => {
      const turns = (images: number): AiInputMessage[] => [
        { role: 'user', content: Array.from({ length: 10 }, () => jpeg()) },
        { role: 'assistant', content: [text('ok')] },
        { role: 'user', content: [...Array.from({ length: images - 10 }, () => png()), text('Task')] },
      ];
      await expect(client.generate(build({ messages: turns(20) }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build({ messages: turns(21) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(mock.stream).toHaveBeenCalledOnce();
    });
    it('accepts 48 blocks in a capture message and refuses 49; the existing features keep 16 and refuse 17', async () => {
      const blocks = (n: number) => [{ role: 'user' as const, content: [...Array.from({ length: n - 1 }, (_, i) => text(`Label ${i}`)), jpeg()] }];
      await expect(client.generate(build({ messages: blocks(48) }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build({ messages: blocks(49) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate(build({ messages: [{ role: 'assistant', content: Array.from({ length: 49 }, () => text('a')) }, ...blocks(2)] })))
        .rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      const texts = (n: number) => [{ role: 'user' as const, content: Array.from({ length: n }, () => text('a')) }];
      for (const feature of EXISTING) {
        await expect(client.generate(existing(feature, { messages: texts(16) }))).resolves.toMatchObject({ data: { value: 1 } });
        await expect(client.generate(existing(feature, { messages: texts(17) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
    });
    it('allows two cache breakpoints on images and refuses a third', async () => {
      const cached = (n: number) => [{ role: 'user' as const, content: [...Array.from({ length: n }, () => jpeg({ cache: true })), jpeg(), text('Task')] }];
      await client.generate(build({ messages: cached(2) }));
      const sent = mock.stream.mock.calls[0]![0].messages[0].content as { cache_control?: unknown }[];
      expect(sent.map((block) => Boolean(block.cache_control))).toEqual([true, true, false, false]);
      await expect(client.generate(build({ messages: cached(3) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(mock.stream).toHaveBeenCalledOnce();
    });
    it('counts the cache breakpoints over the whole request, not per message', async () => {
      // One flag per user message, `n` user messages (with assistant turns between them).
      const spread = (n: number): AiInputMessage[] => Array.from({ length: n }, (_, i): AiInputMessage[] => [
        ...(i > 0 ? [{ role: 'assistant' as const, content: [text('ok')] }] : []),
        { role: 'user', content: [jpeg({ cache: true }), text(`Turn ${i}`)] },
      ]).flat();
      await expect(client.generate(build({ messages: spread(2) }))).resolves.toMatchObject({ data: { value: 1 } });
      const sent = mock.stream.mock.calls[0]![0].messages as { content: { cache_control?: unknown }[] }[];
      expect(sent.filter((m) => m.content.some((b) => b.cache_control)).length).toBe(2);
      await expect(client.generate(build({ messages: spread(3) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(mock.stream).toHaveBeenCalledOnce();
    });
    it('refuses images for every existing feature and in an assistant message', async () => {
      for (const feature of EXISTING) {
        await expect(client.generate(existing(feature, { messages: [{ role: 'user', content: [jpeg(), text('x')] }] }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      await expect(client.generate(build({ messages: [
        { role: 'user', content: [text('a')] }, { role: 'assistant', content: [jpeg()] }, { role: 'user', content: [text('b')] },
      ] }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
    });
    it('the JSON limit counts the request with image data emptied: 1 MiB of text is refused, 12 MiB of image data is not', async () => {
      // About 1.1 MB of text and no image: above the 1 MiB envelope.
      const textHeavy = [{ role: 'user' as const, content: Array.from({ length: 11 }, () => text('a'.repeat(100_000))) }];
      await expect(client.generate(build({ messages: textHeavy }))).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      nothingSent();
      // Exactly 12 MiB of base64 over two images passes; four characters more is refused.
      const big = (chars: number) => `/9j/${'A'.repeat(chars - 4)}`;
      const half = 6 * 1_048_576;
      const images = (extra: number): AiInputMessage[] => [{ role: 'user', content: [jpeg({ data: big(half) }), jpeg({ data: big(half + extra) }), text('Task')] }];
      await expect(client.generate(build({ messages: images(0) }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build({ messages: images(4) }))).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      expect(mock.stream).toHaveBeenCalledOnce();
    });
    it('captureRequestSize is exactly the UTF-8 JSON length with image data emptied, and stops once past the limit', () => {
      const input = { feature: 'capture-build', operationId: 'op', systemPrefix: 'Grüße "quoted" \\ ✓', effort: 'high', maxTokens: 5, messages: [
        { role: 'user', content: [text('ünï\ncode 🙂'), jpeg({ cache: true }), png()] },
        { role: 'assistant', content: [text('ok')] },
        { role: 'user', content: [text('task')] },
      ] };
      const emptied = { ...input, messages: input.messages.map((m) => ({ ...m, content: m.content.map((b) => (b.type === 'image' ? { ...b, data: '' } : b)) })) };
      const size = captureRequestSize(input, 1_048_576);
      expect(size.jsonBytes).toBe(Buffer.byteLength(JSON.stringify(emptied), 'utf8'));
      expect(size.imageDataChars).toBe(jpeg().data.length + png().data.length);
      expect(captureRequestSize(input, 10).jsonBytes).toBeGreaterThan(10);
    });
    it('puts nothing of the image data (or the key) into a ledger row or a log line, on success, invalid output and failure', async () => {
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) => vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
      try {
        await client.generate(build());
        mock.final.mockResolvedValueOnce(answer({ content: [{ type: 'text', text: 'no object at all' }] }));
        await settle(client.generate(build()));
        mock.final.mockRejectedValueOnce(new mock.errors.APIError(undefined));
        record.mockRejectedValueOnce(new Error('db down')); // the accounting failure path logs
        await settle(client.generate(build()));
        expect(record).toHaveBeenCalledTimes(3);
        const seen = JSON.stringify([record.mock.calls, ...spies.map((spy) => spy.mock.calls)], (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
        expect(spies.some((spy) => spy.mock.calls.length > 0)).toBe(true);
        for (const secret of [jpeg().data, png().data, jpeg().data.slice(8, 40), 'IMAGE-SECRET', KEY, 'Photo 0']) expect(seen).not.toContain(secret);
      } finally { for (const spy of spies) spy.mockRestore(); }
    });
  });

  describe('plain-JSON answers', () => {
    it.each([
      ['fenced', '```json\n{"value":1}\n```'],
      ['with leading and trailing prose', 'Here is the blueprint:\n{"value":1}\nI hope it helps.'],
      ['bare', '{"value":1}'],
    ])('reads a %s answer of a schema-less build', async (_name, answerText) => {
      mock.final.mockResolvedValue(answer({ content: [{ type: 'text', text: answerText }] }));
      await expect(client.generate(build())).resolves.toMatchObject({ data: { value: 1 } });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'success' });
    });
    it('an answer without a JSON object is AI_INVALID_OUTPUT with the value-free $:no_json_object, recorded with its real usage', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      mock.final.mockResolvedValue(answer({ content: [{ type: 'text', text: 'Sorry, SECRET prose only' }] }));
      const parse = vi.fn();
      const error = await client.generate(build({ parse })).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'AI_INVALID_OUTPUT', issues: ['$:no_json_object'] });
      expect(parse).not.toHaveBeenCalled();
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid_output', issues: ['$:no_json_object'],
        usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 30 } });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
      warn.mockRestore();
    });
    it('a capture-build with a schema sends the format and reads the answer strictly (prose around it is $:json_syntax)', async () => {
      mock.final.mockResolvedValue(answer({ content: [{ type: 'text', text: 'x {"value":1}' }] }));
      await expect(client.generate(build({ schema: SCHEMA }))).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT', issues: ['$:json_syntax'] });
      expect(mock.stream.mock.calls[0]![0].output_config).toEqual({ format: { type: 'json_schema', schema: SCHEMA }, effort: 'high' });
    });
    it('OC-31: a structured answer is read from its last text block (an earlier one can hold unfinished JSON); without a schema two are refused; schema_enforcement_failed is an unusable answer, booked', async () => {
      mock.final.mockResolvedValue(answer({ content: [{ type: 'text', text: '{"val' }, { type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: '{"value":1}' }] }));
      await expect(client.generate(build({ schema: SCHEMA }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build())).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT', issues: ['$:content_shape'] });
      record.mockClear();
      mock.final.mockResolvedValue(answer({ stop_reason: 'schema_enforcement_failed', content: [{ type: 'text', text: '{"value":1}' }] }));
      await expect(client.generate(build({ schema: SCHEMA }))).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT', issues: ['$:stop_reason'] });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid_output', stopReason: 'schema_enforcement_failed' });
    });
    it('refuses a missing schema for capture-precheck, capture-judge and every existing feature', async () => {
      for (const feature of ['capture-precheck', 'capture-judge'] as const) {
        await expect(client.generate(build({ feature, effort: 'medium', maxTokens: 100 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      for (const feature of EXISTING) {
        await expect(client.generate(existing(feature, { schema: undefined }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      nothingSent();
      await expect(client.generate(build({ feature: 'capture-review' }))).resolves.toMatchObject({ data: { value: 1 } });
    });
  });

  describe('effort and timeoutMs', () => {
    it('allows high for capture-build and capture-review only', async () => {
      for (const feature of ['capture-build', 'capture-review'] as const) {
        await client.generate(build({ feature }));
        expect(mock.stream.mock.lastCall![0].output_config.effort).toBe('high');
      }
      for (const feature of ['capture-precheck', 'capture-judge'] as const) {
        await expect(client.generate(build({ feature, schema: SCHEMA, maxTokens: 100 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      for (const feature of EXISTING) {
        await expect(client.generate(existing(feature, { effort: 'high' }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      expect(mock.stream).toHaveBeenCalledTimes(2); expect(mock.create).not.toHaveBeenCalled();
    });
    it('requires timeoutMs for capture, at most the lease TTL minus 5 s, before any lease or SDK call', async () => {
      // OC-10a part 5: the TTL is the global one (120 s here) for the pre-check and the judge, and the build scope's 400 s for
      // the build features, whatever the global one is.
      for (const feature of AI_CAPTURE_FEATURES) {
        const over = isCaptureBuildFeature(feature) ? 395_001 : 115_001;
        for (const timeoutMs of [undefined, over, Number.POSITIVE_INFINITY, Number.NaN]) {
          await expect(client.generate(build({ feature, schema: SCHEMA, effort: 'low', maxTokens: 100, timeoutMs }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
        }
      }
      nothingSent();
      const judge = { feature: 'capture-judge', schema: SCHEMA, effort: 'low', maxTokens: 100 } as const;
      mock.final.mockResolvedValue(answer()); // a bare object: a call with a schema is read strictly
      await expect(client.generate(build({ ...judge, timeoutMs: 115_000 }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build({ timeoutMs: 395_000 }))).resolves.toMatchObject({ data: { value: 1 } });
      ai.leaseTtlSeconds = 900;
      await expect(client.generate(build({ ...judge, timeoutMs: 895_000 }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build({ ...judge, timeoutMs: 895_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate(build({ timeoutMs: 395_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      // The existing features keep their optional timeoutMs, unbounded by the lease.
      await expect(client.generate(existing('brief', { timeoutMs: 200_000 }))).resolves.toMatchObject({ data: { value: 1 } });
    });
    it('uses a caller-owned vendor lease: renewed once, never released, no own lease taken; another subject is refused', async () => {
      const own: AiLease = { subject: `vendor:${V1}:build`, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
      await expect(client.generate(build({ lease: own }))).resolves.toMatchObject({ data: { value: 1 } });
      expect(own.renew).toHaveBeenCalledOnce(); expect(own.release).not.toHaveBeenCalled(); expect(acquire).not.toHaveBeenCalled();
      await expect(client.generate(build({ lease: { ...own, subject: 'vendor:someone-else' } }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(mock.stream).toHaveBeenCalledOnce();
    });
  });

  describe('streamed calls: usage, stops and failures', () => {
    it('records the usage of the final message', async () => {
      mock.final.mockResolvedValue(answer({ usage: { input_tokens: 11, output_tokens: 7_000, cache_read_input_tokens: 2_000, cache_creation_input_tokens: 300 } }));
      await client.generate(build());
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'capture-build', model: 'claude-opus-5-6', vendorId: V1, outcome: 'success', stopReason: 'end_turn',
        usage: { inputTokens: 11, outputTokens: 7_000, cacheReadTokens: 2_000, cacheWriteTokens: 300 } });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
      expect(reserves()).toBe(0n);
    });
    it.each([['refusal', 'AI_REFUSAL', 'refusal'], ['max_tokens', 'AI_MAX_TOKENS', 'truncated']])('a %s stop is recorded with its real usage', async (stop, code, outcome) => {
      mock.final.mockResolvedValue(answer({ stop_reason: stop, content: [{ type: 'text', text: '{"val' }] }));
      await expect(client.generate(build())).rejects.toMatchObject({ code });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome, stopReason: stop, usage: { inputTokens: 10, outputTokens: 3 } });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
      expect(reserves()).toBe(0n);
    });
    it.each([
      ['an error event inside the stream (APIError without a status)', () => new mock.errors.APIError(undefined)],
      ['a broken stream (a non-API AnthropicError)', () => new mock.errors.AnthropicError('stream ended without producing a Message')],
    ])('%s is AI_UNAVAILABLE and booked at the worst case', async (_name, error) => {
      mock.final.mockRejectedValue(error());
      await expect(client.generate(build())).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', usage: null, stopReason: null, estimatedCostMicroUsd: BUILD_WORST_AT_100 });
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });
    it.each([
      ['429', () => new mock.errors.RateLimitError(429), 'AI_RATE_LIMITED'],
      ['401', () => new mock.errors.AuthenticationError(401), 'AI_PROVIDER_AUTH'],
      ['403', () => new mock.errors.PermissionDeniedError(403), 'AI_PROVIDER_AUTH'],
      ['400', () => new mock.errors.BadRequestError(400), 'AI_PROVIDER_REQUEST'],
    ])('a streamed %s stays unbilled with a null cost', async (_name, error, code) => {
      mock.final.mockRejectedValue(error());
      await expect(client.generate(build())).rejects.toMatchObject({ code });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', usage: null });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
      expect(reserves()).toBe(0n);
    });
    it('a status-less APIError of an existing feature keeps its pre-OC-04 mapping (AI_PROVIDER_ERROR)', async () => {
      mock.create.mockRejectedValue(new mock.errors.APIError(undefined));
      await expect(client.generate(existing('brief'))).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    });
  });

  describe('streamed calls under the deadline', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const waitForStream = () => new Promise<(reason: unknown) => void>((ready) => {
      mock.final.mockImplementation((_body: unknown, options: { signal: AbortSignal }) => new Promise((_, reject) => {
        // Like the SDK: the stream rejects with an abort error once its signal fires.
        options.signal.addEventListener('abort', () => reject(new mock.errors.APIUserAbortError()));
        ready(reject);
      }));
    });

    it('the caller\'s abort reaches the stream: its signal fires, the call is AI_ABORTED and booked at the worst case', async () => {
      const ready = waitForStream();
      const controller = new AbortController();
      const outcome = settle(client.generate(build({ signal: controller.signal })));
      await ready;
      const signal = (mock.stream.mock.calls[0]![1] as { signal: AbortSignal }).signal;
      expect(signal.aborted).toBe(false);
      controller.abort();
      expect(signal.aborted).toBe(true);
      await expect(outcome).resolves.toBe('AI_ABORTED');
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'aborted', estimatedCostMicroUsd: BUILD_WORST_AT_100 });
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });
    it('the count gets at most 30 s; the stream gets what is left of the deadline as its SDK timeout', async () => {
      await client.generate(build({ timeoutMs: 100_000 }));
      expect(mock.count.mock.calls[0]![1]).toMatchObject({ timeout: 30_000, maxRetries: 0 });
      expect(mock.stream.mock.calls[0]![1]).toMatchObject({ timeout: 100_000, maxRetries: 0 });
      await client.generate(build({ timeoutMs: 10_000 }));
      expect(mock.count.mock.calls[1]![1]).toMatchObject({ timeout: 10_000 });
    });
    it('a hanging count is cut off at 30 s (plus the grace) with no stream and no row', async () => {
      mock.count.mockImplementation(() => new Promise(() => undefined));
      const outcome = settle(client.generate(build({ timeoutMs: 100_000 })));
      await vi.advanceTimersByTimeAsync(30_499);
      expect(mock.stream).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });
    it('a stalled stream that ignores its signal is cut off at the deadline plus the grace, booked at the worst case, reserve released', async () => {
      mock.final.mockImplementation(() => new Promise(() => undefined));
      const outcome = settle(client.generate(build({ timeoutMs: 100_000 })));
      await vi.advanceTimersByTimeAsync(99_000);
      expect(reserves()).toBe(BUILD_WORST_AT_100);
      await vi.advanceTimersByTimeAsync(1_501);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', estimatedCostMicroUsd: BUILD_WORST_AT_100 });
      expect((mock.stream.mock.calls[0]![1] as { signal: AbortSignal }).signal.aborted).toBe(true);
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });
    it.each([0, 200])('a capture count that answers %i ms past the deadline: AI_TIMEOUT, no stream, no ledger row, reserve released', async (late) => {
      mock.count.mockImplementation(() => new Promise((done) => setTimeout(() => done({ input_tokens: 100 }), 10_000 + late)));
      const outcome = settle(client.generate(build({ timeoutMs: 10_000 })));
      await vi.advanceTimersByTimeAsync(10_000 + late);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(mock.count).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled(); expect(mock.final).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });
    it('pins the existing features unchanged in the same situation: no message request, but the worst-case row is still written', async () => {
      // Haiku worst case of 100 counted tokens + 100 output: ceil(100 x 0.125 + 100 x 0.5) = 63 micro-USD.
      mock.count.mockImplementation(() => new Promise((done) => setTimeout(() => done({ input_tokens: 100 }), 10_000)));
      const outcome = settle(client.generate(existing('brief', { timeoutMs: 10_000 })));
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(mock.create).not.toHaveBeenCalled();
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'brief', outcome: 'provider_error', usage: null, estimatedCostMicroUsd: 63n });
    });
    describe('a request that throws synchronously inside bounded', () => {
      const boom = () => { throw new mock.errors.APIError(503); };
      it.each([
        ['the count (existing feature)', () => { mock.count.mockImplementation(boom); }, () => existing('brief', { timeoutMs: 5_000 }), 'AI_UNAVAILABLE', 0],
        ['the message (existing feature)', () => { mock.create.mockImplementation(boom); }, () => existing('brief', { timeoutMs: 5_000 }), 'AI_UNAVAILABLE', 1],
        ['the stream (capture)', () => { mock.stream.mockImplementation(boom); }, () => build({ timeoutMs: 5_000 }), 'AI_UNAVAILABLE', 1],
      ] as const)('%s leaves no timer armed and nothing rejects later', async (_name, arrange, make, code, rows) => {
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        try {
          arrange();
          await expect(settle(client.generate(make()))).resolves.toBe(code);
          expect(vi.getTimerCount()).toBe(0);
          expect(record).toHaveBeenCalledTimes(rows);
          await vi.advanceTimersByTimeAsync(60_000);
          vi.useRealTimers();
          await new Promise((resolve) => setImmediate(resolve));
          expect(unhandled).not.toHaveBeenCalled();
          expect(reserves()).toBe(0n);
        } finally { process.off('unhandledRejection', unhandled); }
      });
    });
  });

  describe('OC-17 part A3: the DETAILED round\'s classifier', () => {
    it('its exact request (12 photos, the closed schema, effort low, 2 048 tokens, 60 s, no lease scope) is accepted on Haiku and booked as one capture-precheck row of the run\'s operation', async () => {
      const operationId = 'pm-0192f3a4-5b6c-7d8e-9f01-23456789abcd';
      const photos = Array.from({ length: AGENT_CLASSIFIER_MAX_PHOTOS }, (_v, index) => ({ index, jpegOrPng: Buffer.from(b64(JPEG_HEAD), 'base64') }));
      // Earlier tests leave implementations behind (a throwing stream, a late count): start from clean mocks.
      for (const fn of [mock.final, mock.count, mock.stream, mock.create]) fn.mockReset();
      mock.count.mockResolvedValue({ input_tokens: 100 });
      mock.final.mockResolvedValue(answer({ content: [{ type: 'text', text: '{"tier":"COMPLEX","features":["upholstery","curved_profile"],"reason":"an armchair"}' }] }));
      // The loop takes the plain vendor lease first (nothing is counted while it is busy) and passes it to the call.
      const held = await client.acquireVendorLease(V1);
      const result = await client.generate({
        feature: 'capture-precheck', vendorId: V1, operationId, lease: held, systemPrefix: AGENT_CLASSIFIER_SYSTEM, schema: AGENT_CLASSIFIER_SCHEMA as Record<string, unknown>,
        messages: [classifierMessage(photos, { name: 'Berjer "x"', category: 'Koltuk', width: 0.8, depth: 0.85, height: 0.95 })],
        effort: 'low', maxTokens: AGENT_CLASSIFIER_MAX_TOKENS, timeoutMs: classifierTimeoutMs(ai.leaseTtlSeconds),
        parse: (json) => classifierAnswerOf(json) ?? (undefined as unknown as AgentClassifierAnswer),
      });
      expect(result.data).toEqual({ tier: 'COMPLEX', features: ['upholstery', 'curved_profile'], reason: 'an armchair' });
      const body = mock.stream.mock.calls[0]![0];
      expect(body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 2048, output_config: { format: { type: 'json_schema', schema: AGENT_CLASSIFIER_SCHEMA }, effort: 'low' } });
      expect(body.messages[0].content.filter((block: { type: string }) => block.type === 'image')).toHaveLength(12);
      // The plain vendor lease (no scope: the global TTL), taken once (the call used the caller's), and one ledger row under
      // the run's operation id.
      expect(acquire).toHaveBeenCalledOnce();
      expect(acquire).toHaveBeenCalledWith(`vendor:${V1}`);
      expect(lease.renew).toHaveBeenCalled();
      await expect(client.acquireVendorLease('not-a-vendor')).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'capture-precheck', model: 'claude-haiku-5-5', vendorId: V1, operationId, outcome: 'success' });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
    });
  });
});
