import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type { AppConfigService } from '../config/app-config.service';
import { deprecatedAiEnvWarning, envSchema, validateEnv } from '../config/env.schema';
import { AppConfigService as Config } from '../config/app-config.service';
import { AiClient } from './ai.client';
import { AiError } from './ai.errors';
import { AI_CAPTURE_BUILD_FEATURES, AI_CAPTURE_FEATURES, AI_CAPTURE_MODEL_SETTING, AI_CHAT_FEATURES, AI_ENRICH_FEATURES, AI_TOKEN_CAPS, isCaptureBuildFeature, isCaptureFeature, isEnrichFeature, modelForFeature, type AiFeature, type AiRequest } from './ai.types';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import type { AiLease, AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';

const mock = vi.hoisted(() => {
  class APIError extends Error { status?: number; headers?: Headers }
  class RateLimitError extends APIError {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class BadRequestError extends APIError {}
  class APIConnectionError extends APIError {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  class APIUserAbortError extends APIError {}
  class AnthropicError extends Error {}
  // OC-04 04b: `stream` records the body and options; `final` is what its `.finalMessage()` resolves to.
  return { create: vi.fn(), count: vi.fn(), stream: vi.fn(), final: vi.fn(), constructor: vi.fn(), errors: { APIError, RateLimitError,
    AuthenticationError, PermissionDeniedError, BadRequestError, APIConnectionError, APIConnectionTimeoutError, APIUserAbortError, AnthropicError } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK {
    constructor(options: unknown) { mock.constructor(options); }
    messages = {
      create: mock.create, countTokens: mock.count,
      stream: (body: unknown, options: unknown) => { mock.stream(body, options); return { finalMessage: () => mock.final(body, options) }; },
    };
  }
  Object.assign(SDK, mock.errors);
  return { default: SDK };
});

const request = (): AiRequest<{ value: number }> => ({
  feature: 'brief', operationId: 'operation-1', systemPrefix: 'Stable instructions',
  schema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false },
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Private input' }] }],
  effort: 'low', maxTokens: 100,
  parse: (value) => z.object({ value: z.number() }).strict().parse(value),
});

describe('AiClient SDK boundary', () => {
  let client: AiClient;
  let record: ReturnType<typeof vi.fn>;
  let spend: ReturnType<typeof vi.fn>;
  let lease: { subject: string; renew: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };
  let acquire: ReturnType<typeof vi.fn>;
  let budgetStore: MemoryBudgetStore;
  let config: { ai: { key: string; model: string; baseUrl: string; monthlyBudgetMicroUsd: bigint }; aiEnrich: { model: string } };
  beforeEach(() => {
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 100 });
    mock.create.mockResolvedValue({ stop_reason: 'end_turn', content: [
      { type: 'thinking', thinking: 'ignored' }, { type: 'text', text: '{"value":1}' }],
      usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 } });
    config = { aiEnrich: { model: 'claude-haiku-5-5' }, ai: { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n } };
    record = vi.fn().mockResolvedValue('call1');
    spend = vi.fn().mockResolvedValue(0n);
    lease = { subject: 'user:u1', renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    acquire = vi.fn().mockResolvedValue(lease);
    budgetStore = new MemoryBudgetStore();
    client = new AiClient(config as AppConfigService, { record, monthlySpendMicroUsd: spend } as unknown as AiUsageService,
      { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
  });

  it('sends the structured schema, cache prefix, caps and explicit SDK retry policy', async () => {
    await expect(client.generate(request())).resolves.toMatchObject({ data: { value: 1 }, callId: 'call1', model: 'claude-haiku-5-5' });
    expect(mock.constructor).toHaveBeenCalledWith({
      apiKey: config.ai.key, baseURL: 'https://api.anthropic.com', timeout: 30_000, maxRetries: 0, logLevel: 'off', openTelemetry: false });
    const body = mock.create.mock.calls[0]![0];
    expect(body).toEqual({ model: config.ai.model, max_tokens: 100, messages: request().messages,
      system: [{ type: 'text', text: request().systemPrefix, cache_control: { type: 'ephemeral' } }],
      output_config: { format: { type: 'json_schema', schema: request().schema }, effort: 'low' } });
    expect(mock.count.mock.calls[0]![0].output_config).toEqual(body.output_config);
    for (const key of ['temperature', 'top_p', 'top_k', 'thinking', 'budget_tokens', 'tools']) expect(body).not.toHaveProperty(key);
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'success', usage: {
      inputTokens: 10, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 30 } });
    expect(JSON.stringify(record.mock.calls)).not.toContain('Private input');
  });
  it.each(Object.entries(AI_TOKEN_CAPS))('enforces %s feature cap', async (feature, cap) => {
    await expect(client.generate({ ...request(), feature: feature as AiRequest<unknown>['feature'], maxTokens: cap + 1 })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(mock.create).not.toHaveBeenCalled();
  });
  describe('SQ-02a catalogue enrichment', () => {
    const enrich = (): AiRequest<{ value: number }> => ({ ...request(), feature: 'catalog-enrich', maxTokens: 768,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Product' }, { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' }] }] });
    it('uses its priced model with images, required schema and low effort without acquiring a lease', async () => {
      config.aiEnrich.model = 'claude-opus-5-5';
      await expect(client.generate(enrich())).resolves.toMatchObject({ model: 'claude-opus-5-5' });
      expect(AI_ENRICH_FEATURES).toEqual(['catalog-enrich']);
      expect(acquire).not.toHaveBeenCalled();
      const body = mock.create.mock.calls[0]![0];
      expect(body.messages[0].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' } });
      expect(mock.count.mock.calls[0]![0].messages).toEqual(body.messages);
      expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'catalog-enrich', model: 'claude-opus-5-5' });
    });
    it.each([{ userId: 'u1' }, { vendorId: 'v1' }, { schema: undefined }, { effort: 'medium' }, { effort: 'high' }])('rejects invalid enrichment request %j', async (over) => {
      await expect(client.generate({ ...enrich(), ...over } as AiRequest<unknown>)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(mock.count).not.toHaveBeenCalled(); expect(acquire).not.toHaveBeenCalled();
    });
    it('enforces capture image caps and accounts for real truncated usage', async () => {
      const image = enrich().messages[0]!.content[1]!;
      await expect(client.generate({ ...enrich(), messages: [{ role: 'user', content: Array.from({ length: 21 }, () => image) }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      mock.create.mockResolvedValue({ stop_reason: 'max_tokens', content: [], usage: { input_tokens: 50, output_tokens: 768 } });
      await expect(client.generate(enrich())).rejects.toMatchObject({ code: 'AI_MAX_TOKENS' });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'truncated', usage: { inputTokens: 50, outputTokens: 768 } });
    });
    it('conservatively books missing usage instead of allowing unaccounted enrichment', async () => {
      mock.create.mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }], usage: null });
      await expect(client.generate(enrich())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(record.mock.calls[0]![0].estimatedCostMicroUsd).toBeGreaterThan(0n);
    });
  });
  it('supports medium effort and refuses missing keys/unpriced models without dispatch', async () => {
    await client.generate({ ...request(), effort: 'medium' });
    expect(mock.create.mock.calls[0]![0].output_config.effort).toBe('medium');
    config.ai.key = '';
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
    config.ai.key = 'test'; config.ai.model = 'unpriced';
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
    expect(mock.create).toHaveBeenCalledTimes(1);
  });
  it('counts schema and aborts oversized input before messages.create', async () => {
    mock.count.mockResolvedValue({ input_tokens: 80_001 });
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
    expect(mock.create).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
  });
  it('rejects images, malformed input, and the byte envelope', async () => {
    await expect(client.generate({ ...request(), maxTokens: 0 })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    // OC-04 04b: a valid PNG image block (the capture shape) is still refused for an existing feature, as is the old shape.
    await expect(client.generate({ ...request(), messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' }] }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    await expect(client.generate({ ...request(), messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'abc' } }] }] } as unknown as AiRequest<{ value: number }>)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    await expect(client.generate({ ...request(), messages: [{ role: 'user', content: Array.from({ length: 16 }, () => ({ type: 'text' as const, text: 'a'.repeat(100_000) })) }] })).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
    expect(mock.constructor).not.toHaveBeenCalled();
  });
  it('maps listing base64 images to the SDK format for count and generation, without logging payloads', async () => {
    const image = { type: 'image' as const, source: { type: 'base64' as const, mediaType: 'image/jpeg', data: 'YQ==' } };
    await client.generate({ ...request(), feature: 'listing', vendorId: 'v1', messages: [{ role: 'user', content: [image] }] });
    const expected = [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'YQ==' } }] }];
    expect(mock.count.mock.calls[0]![0].messages).toEqual(expected);
    expect(mock.create.mock.calls[0]![0].messages).toEqual(expected);
    expect(record.mock.calls[0]![0]).toMatchObject({ vendorId: 'v1', feature: 'listing', outcome: 'success' });
    expect(JSON.stringify(record.mock.calls)).not.toContain('YQ==');
    expect(mock.create.mock.calls[0]![0]).not.toHaveProperty('tools');
  });
  it('keeps images disabled for other features and limits listing image count, format and size', async () => {
    const image = { type: 'image' as const, source: { type: 'base64' as const, mediaType: 'image/png', data: 'YQ==' } };
    const messages = [{ role: 'user' as const, content: [image] }];
    await expect(client.generate({ ...request(), feature: 'selection', messages })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    await expect(client.generate({ ...request(), feature: 'listing', messages: [{ role: 'user', content: Array(5).fill(image) }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    for (const source of [{ ...image.source, mediaType: 'image/svg+xml' }, { ...image.source, data: 'a'.repeat(220_004) }, { ...image.source, data: 'not-base64' }]) {
      await expect(client.generate({ ...request(), feature: 'listing', messages: [{ role: 'user', content: [{ type: 'image', source }] }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    }
    expect(mock.count).not.toHaveBeenCalled();
    expect(mock.create).not.toHaveBeenCalled();
  });
  it('accepts ten brief photos, maps SDK sources and keeps image bytes out of accounting', async () => {
    const image = { type: 'image' as const, source: { type: 'base64' as const, mediaType: 'image/jpeg', data: 'YQ==' } };
    const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Private photo request' }, ...Array.from({ length: 10 }, () => image)] }];
    await client.generate({ ...request(), userId: 'u1', messages });
    expect(mock.count.mock.calls[0]![0].messages[0].content).toHaveLength(11);
    expect(mock.create.mock.calls[0]![0].messages[0].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'YQ==' } });
    expect(record).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(record.mock.calls)).not.toContain('YQ==');
    expect(JSON.stringify(record.mock.calls)).not.toContain('Private photo request');
    expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'brief', userId: 'u1' });
    await expect(client.generate({ ...request(), messages: [{ role: 'user', content: Array.from({ length: 11 }, () => image) }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
  });

  it('enlarges only the photo-bearing brief envelope while preserving each image limit', async () => {
    const image = { type: 'image' as const, source: { type: 'base64' as const, mediaType: 'image/jpeg', data: 'YQAA'.repeat(55_000) } };
    await client.generate({ ...request(), messages: [{ role: 'user', content: Array.from({ length: 10 }, () => image) }] });
    expect(mock.create).toHaveBeenCalledTimes(1);
    await expect(client.generate({ ...request(), feature: 'listing', systemPrefix: 'x'.repeat(128_000), messages: [{ role: 'user', content: [...Array.from({ length: 4 }, () => image), { type: 'text', text: 'x'.repeat(100_000) }] }] })).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
    await expect(client.generate({ ...request(), messages: [{ role: 'user', content: [{ ...image, source: { ...image.source, data: image.source.data + 'YQAA' } }] }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(mock.create).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['refusal', 'AI_REFUSAL', 'refusal'], ['max_tokens', 'AI_MAX_TOKENS', 'truncated'],
    ['pause_turn', 'AI_INVALID_OUTPUT', 'invalid_output'],
  ])('handles %s before attempting JSON parse and records billed usage', async (stop_reason, code, outcome) => {
    const response = await mock.create(); mock.create.mockClear();
    mock.create.mockResolvedValue({ ...response, stop_reason, content: [] });
    const parse = vi.fn();
    await expect(client.generate({ ...request(), parse })).rejects.toMatchObject({ code });
    expect(parse).not.toHaveBeenCalled(); expect(record.mock.calls[0]![0].outcome).toBe(outcome);
    expect(record.mock.calls[0]![0].issues).toEqual(outcome === 'invalid_output' ? ['$:stop_reason'] : undefined);
  });
  it.each(['not-json', '{"value":"wrong"}'])('rejects invalid final output %s', async (text) => {
    const response = await mock.create(); mock.create.mockClear();
    mock.create.mockResolvedValue({ ...response, content: [{ type: 'text', text }] });
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
    expect(record.mock.calls[0]![0].outcome).toBe('invalid_output');
  });
  it.each([
    ['SECRET_MODEL_TEXT', ['$:json_syntax']],
    ['{"value":"SECRET_VALUE","extra":"SECRET_EXTRA"}', ['$:unrecognized_keys', 'value:invalid_type']],
  ])('logs value-free parse diagnostics for %s and exposes them on the error', async (text, issues) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const response = await mock.create(); mock.create.mockClear();
    mock.create.mockResolvedValue({ ...response, content: [{ type: 'text', text }] });
    const error = await client.generate({ ...request(), userId: 'u1' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AI_INVALID_OUTPUT' });
    expect([...(error as { issues: string[] }).issues].sort()).toEqual([...issues].sort());
    // AI-07 E10c: the same value-free list reaches the usage record (the eval ledger); AiUsageService never stores it.
    expect([...(record.mock.calls[0]![0].issues ?? [])].sort()).toEqual([...issues].sort());
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toEqual({ code: 'AI_INVALID_OUTPUT', feature: 'brief', operationId: 'operation-1', issues: expect.any(Array) });
    const logged = JSON.stringify(warn.mock.calls);
    for (const secret of ['SECRET', 'Private input', 'Stable instructions', 'u1']) expect(logged).not.toContain(secret);
    warn.mockRestore();
  });
  it.each([
    ['RateLimitError', 'AI_RATE_LIMITED'], ['AuthenticationError', 'AI_PROVIDER_AUTH'],
    ['PermissionDeniedError', 'AI_PROVIDER_AUTH'], ['BadRequestError', 'AI_PROVIDER_REQUEST'],
    ['APIConnectionTimeoutError', 'AI_TIMEOUT'], ['APIConnectionError', 'AI_UNAVAILABLE'],
    ['APIUserAbortError', 'AI_ABORTED'], ['APIError', 'AI_UNAVAILABLE'],
  ] as const)('maps SDK %s without leaking payloads or retrying', async (name, code) => {
    const error = new mock.errors[name]('secret provider payload');
    error.status = 503; error.headers = new Headers({ 'retry-after': '2' });
    mock.create.mockRejectedValue(error);
    await expect(client.generate(request())).rejects.toMatchObject({ code, message: code });
    expect(mock.create).toHaveBeenCalledOnce();
    expect(record.mock.calls[0]![0]).toMatchObject({ usage: null, stopReason: null,
      outcome: name === 'APIUserAbortError' ? 'aborted' : 'provider_error' });
  });
  it.each([
    ['APIUserAbortError', 'aborted', true], ['APIConnectionTimeoutError', 'provider_error', true],
    ['APIConnectionError', 'provider_error', true], ['APIError', 'provider_error', true],
    ['RateLimitError', 'provider_error', false], ['AuthenticationError', 'provider_error', false],
    ['BadRequestError', 'provider_error', false],
  ] as const)('S1: %s books a worst-case cost only when the provider may have billed it', async (name, outcome, billed) => {
    const error = new mock.errors[name]('x'); error.status = name === 'APIError' ? 503 : 400;
    mock.create.mockRejectedValue(error);
    await expect(client.generate(request())).rejects.toBeInstanceOf(AiError);
    const row = record.mock.calls[0]![0];
    expect(row).toMatchObject({ usage: null, outcome });
    // 100 counted input tokens as cache write (125) + 100 max output tokens (500), rounded up: ceil(62_500 / 1000).
    if (billed) expect(row.estimatedCostMicroUsd).toBe(63n);
    else expect(row.estimatedCostMicroUsd).toBeUndefined();
  });
  it('keeps the provider error when the accounting write fails on the provider-error path (S-5)', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const error = new mock.errors.RateLimitError('secret provider payload');
      error.headers = new Headers({ 'retry-after': '7' });
      mock.create.mockRejectedValue(error);
      record.mockRejectedValue(new AiError('AI_ACCOUNTING_FAILED'));
      await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_RATE_LIMITED', retryAfterSeconds: 7 });
      mock.create.mockRejectedValue(new mock.errors.AuthenticationError('secret'));
      await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_PROVIDER_AUTH' });
      expect(log).toHaveBeenCalledWith({ code: 'AI_ACCOUNTING_FAILED', operationId: 'operation-1', providerCode: 'AI_RATE_LIMITED' });
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    } finally { log.mockRestore(); }
  });
  it.each([['5', 5], ['0', undefined], ['abc', undefined], ['99999', 3600]])('sanitises retry-after %s', async (header, expected) => {
    const error = new mock.errors.RateLimitError('x'); error.headers = new Headers({ 'retry-after': header });
    mock.create.mockRejectedValue(error);
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_RATE_LIMITED', retryAfterSeconds: expected });
  });
  it('does not treat count failures as message attempts', async () => {
    mock.count.mockRejectedValue(new mock.errors.APIConnectionError());
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(record).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
  });
  it('passes cancellation to both SDK requests and does not dispatch if already aborted', async () => {
    const controller = new AbortController();
    await client.generate({ ...request(), signal: controller.signal });
    // The SDK gets the caller's cancellation joined with the client's own cutoff signal, never the bare caller signal.
    for (const call of [mock.count.mock.calls[0]!, mock.create.mock.calls[0]!]) {
      const sent = call[1] as { signal: AbortSignal };
      expect(sent.signal.aborted).toBe(false);
      expect(sent).toMatchObject({ maxRetries: 0, timeout: 30_000 });
    }
    const sentSignal = (mock.create.mock.calls[0]![1] as { signal: AbortSignal }).signal;
    controller.abort();
    expect(sentSignal.aborted).toBe(true);
    await expect(client.generate({ ...request(), signal: controller.signal })).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it('does not return a proposal or retry when usage persistence fails', async () => {
    record.mockRejectedValue(Object.assign(new Error('AI_ACCOUNTING_FAILED'), { code: 'AI_ACCOUNTING_FAILED' }));
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
    expect(record).toHaveBeenCalledOnce(); expect(mock.create).toHaveBeenCalledOnce();
  });
  it('reuses one SDK instance across calls and rebuilds it only when the credential or host changes', async () => {
    await client.generate(request()); await client.generate(request());
    expect(mock.constructor).toHaveBeenCalledOnce();
    config.ai.key = 'rotated-key';
    await client.generate(request());
    expect(mock.constructor).toHaveBeenCalledTimes(2);
    config.ai.baseUrl = 'https://gateway.example.test';
    await client.generate(request());
    expect(mock.constructor).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: 'rotated-key', baseURL: 'https://gateway.example.test' }));
  });
  it('ignores ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN in the process env: the host and key are always explicit', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://evil.example.test'); vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'stray-token');
    try {
      await client.generate(request());
      expect(mock.constructor.mock.calls[0]![0]).toMatchObject({ apiKey: config.ai.key, baseURL: 'https://api.anthropic.com' });
      expect(mock.constructor.mock.calls[0]![0]).not.toHaveProperty('authToken');
    } finally { vi.unstubAllEnvs(); }
  });
  it.each([
    ['assistant last (prefill)', ['user', 'assistant']],
    ['assistant first', ['assistant', 'user']],
  ] as const)('rejects %s before any SDK call or lease', async (_name, roles) => {
    const messages = roles.map((role) => ({ role, content: [{ type: 'text' as const, text: 'x' }] }));
    await expect(client.generate({ ...request(), feature: 'selection', messages })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(acquire).not.toHaveBeenCalled();
  });
  it('accepts a user, assistant, user conversation', async () => {
    const text = [{ type: 'text' as const, text: 'x' }];
    await expect(client.generate({ ...request(), messages: [{ role: 'user', content: text }, { role: 'assistant', content: text }, { role: 'user', content: text }] }))
      .resolves.toMatchObject({ callId: 'call1' });
  });
  it('fails an unusable usage block after recording null usage, and never invents zero (N-6)', async () => {
    const response = await mock.create(); mock.create.mockClear();
    for (const usage of [undefined, { input_tokens: -1, output_tokens: 3 }, { input_tokens: 1.5, output_tokens: 3 }]) {
      mock.create.mockResolvedValue({ ...response, usage });
      await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(record.mock.lastCall![0]).toMatchObject({ usage: null, outcome: 'success' });
    }
  });
  it.each([
    ['two text blocks', [{ type: 'text', text: '{"value":1}' }, { type: 'text', text: '{"value":2}' }]],
    ['an unknown block type', [{ type: 'text', text: '{"value":1}' }, { type: 'tool_use', id: 't', name: 'n', input: {} }]],
    ['no text block', [{ type: 'thinking', thinking: 'only' }]],
  ])('rejects %s as invalid output but still records the billed usage', async (_name, content) => {
    const response = await mock.create(); mock.create.mockClear();
    mock.create.mockResolvedValue({ ...response, content });
    await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid_output', usage: { inputTokens: 10 } });
  });

  describe('per-user lease and monthly ceiling (S-3)', () => {
    const forUser = (over: Partial<AiRequest<{ value: number }>> = {}) => ({ ...request(), userId: 'u1', ...over });
    it('takes a short lease for a user call, renews it, and always releases it', async () => {
      await client.generate(forUser());
      expect(acquire).toHaveBeenCalledWith('user:u1');
      expect(lease.renew).toHaveBeenCalledOnce(); expect(lease.release).toHaveBeenCalledOnce();
      mock.create.mockRejectedValue(new mock.errors.APIConnectionError('x'));
      await expect(client.generate(forUser())).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
      expect(lease.release).toHaveBeenCalledTimes(2);
    });
    it('keys vendor-only calls by vendor and takes no lease for calls without a subject', async () => {
      await client.generate({ ...request(), vendorId: 'v1' });
      expect(acquire).toHaveBeenCalledWith('vendor:v1');
      acquire.mockClear();
      await client.generate(request());
      expect(acquire).not.toHaveBeenCalled();
    });
    it('refuses a busy user before any count or message call', async () => {
      acquire.mockRejectedValue(new AiError('AI_BUSY'));
      await expect(client.generate(forUser())).rejects.toMatchObject({ code: 'AI_BUSY' });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(spend).not.toHaveBeenCalled();
    });
    it('uses a caller-owned lease for its own subject only, renews it, and never releases it', async () => {
      const own: AiLease = { subject: 'user:u1', renew: vi.fn().mockResolvedValue(undefined), release: vi.fn() };
      await client.generate(forUser({ lease: own }));
      expect(acquire).not.toHaveBeenCalled(); expect(own.renew).toHaveBeenCalledOnce(); expect(own.release).not.toHaveBeenCalled();
      await expect(client.generate(forUser({ userId: 'u2', lease: own }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate({ ...request(), lease: own })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    });
    it('stops spending when a caller-owned lease was lost', async () => {
      const lost: AiLease = { subject: 'user:u1', renew: vi.fn().mockRejectedValue(new AiError('AI_BUSY')), release: vi.fn() };
      await expect(client.generate(forUser({ lease: lost }))).rejects.toMatchObject({ code: 'AI_BUSY' });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
    });
    it('does not take a lease for requests that fail validation, configuration or pricing', async () => {
      await expect(client.generate(forUser({ maxTokens: 0 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      config.ai.key = '';
      await expect(client.generate(forUser())).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
      expect(acquire).not.toHaveBeenCalled();
    });
    it('refuses to start a call that could cross the monthly ceiling, and releases the lease', async () => {
      // Worst case for maxTokens 100: 80K cache-write tokens + 100 output = 10,050 micro-USD.
      config.ai.monthlyBudgetMicroUsd = 10_050n; spend.mockResolvedValue(1n);
      await expect(client.generate(forUser())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(lease.release).toHaveBeenCalledOnce();
      spend.mockResolvedValue(0n);
      await expect(client.generate(forUser())).resolves.toMatchObject({ callId: 'call1' });
    });
    it('blocks everything with a zero ceiling and fails closed when spend cannot be read', async () => {
      config.ai.monthlyBudgetMicroUsd = 0n;
      await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      config.ai.monthlyBudgetMicroUsd = 20_000_000n; spend.mockRejectedValue(new AiError('AI_ACCOUNTING_FAILED'));
      await expect(client.generate(request())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(mock.create).not.toHaveBeenCalled();
    });
    /** A `messages.create` that answers only when `open()` is called, so a call stays in flight holding its reserve. */
    const holdCall = async () => {
      const answer = await mock.create(); mock.create.mockClear();
      let open!: () => void;
      const gate = new Promise<void>((resolve) => { open = resolve; });
      mock.create.mockImplementation(async () => { await gate; return answer; });
      return open;
    };
    const settled = (call: Promise<unknown>) => call.then(() => 'ok', (e: AiError) => e.code);
    it('two concurrent calls whose worst cases fit the ceiling only once: exactly one passes (the reserve is taken in the same step as the check)', async () => {
      config.ai.monthlyBudgetMicroUsd = 10_050n; // one worst case for maxTokens 100
      const open = await holdCall();
      const calls = [settled(client.generate(forUser())), settled(client.generate(forUser({ operationId: 'operation-2' })))];
      await vi.waitFor(() => expect(mock.create).toHaveBeenCalledOnce());
      expect(budgetStore.reserved('app')).toBe(10_050n);
      open();
      expect((await Promise.all(calls)).sort()).toEqual(['AI_BUDGET_EXCEEDED', 'ok']);
      expect(mock.create).toHaveBeenCalledOnce(); expect(mock.count).toHaveBeenCalledOnce();
      expect(budgetStore.reserved('app')).toBe(0n);
      // Once the first call is done its reserve is gone: a later call fits again.
      await expect(client.generate(forUser({ operationId: 'operation-3' }))).resolves.toMatchObject({ callId: 'call1' });
    });
    it('a second API process (a second client on the same ledger) sees the first one\'s in-flight reserve', async () => {
      config.ai.monthlyBudgetMicroUsd = 10_050n;
      const other = new AiClient(config as AppConfigService, { record, monthlySpendMicroUsd: spend } as unknown as AiUsageService,
        { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
      const open = await holdCall();
      const first = settled(client.generate(forUser()));
      await vi.waitFor(() => expect(mock.create).toHaveBeenCalledOnce());
      await expect(other.generate(forUser({ operationId: 'operation-2' }))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      open();
      await expect(first).resolves.toBe('ok');
    });
    it('holds the reserve until the ledger row is written, and releases it after a failed call too', async () => {
      const seen: bigint[] = [];
      record.mockImplementation(async () => { seen.push(budgetStore.reserved('app')); return 'call1'; });
      await client.generate(forUser());
      mock.create.mockRejectedValue(new mock.errors.APIConnectionError('x'));
      await expect(client.generate(forUser())).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
      expect(seen).toEqual([10_050n, 10_050n]);
      expect(budgetStore.reserved('app')).toBe(0n);
    });
    it('fails closed when the shared ledger (Redis) is down: AI_ACCOUNTING_FAILED, no count, no message, the lease released', async () => {
      const quiet = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      vi.spyOn(budgetStore, 'reserve').mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
      const error: unknown = await client.generate(forUser()).catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(JSON.stringify(error)).not.toContain('ECONNREFUSED');
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(lease.release).toHaveBeenCalledOnce();
      quiet.mockRestore();
    });
    it('a failing release never masks the call\'s result (the TTL frees the reserve)', async () => {
      const quiet = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      vi.spyOn(budgetStore, 'release').mockRejectedValue(new Error('connection lost'));
      await expect(client.generate(forUser())).resolves.toMatchObject({ callId: 'call1' });
      expect(lease.release).toHaveBeenCalledOnce();
      quiet.mockRestore();
    });
  });

  describe('hard deadline (AI-04 wall time)', () => {
    const SDK_NEVER = () => new Promise<never>(() => undefined);
    const settle = async (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as AiError).code ?? String(e));
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('derives the SDK timeout from the remaining deadline, with an explicit maxRetries of 0 on every request', async () => {
      await client.generate({ ...request(), timeoutMs: 12_000 });
      await client.generate(request());
      expect(mock.count.mock.calls[0]![1]).toMatchObject({ timeout: 12_000, maxRetries: 0 });
      expect(mock.create.mock.calls[0]![1]).toMatchObject({ timeout: 12_000, maxRetries: 0 });
      expect(mock.create.mock.calls[1]![1]).toMatchObject({ timeout: 30_000, maxRetries: 0 });
      await expect(client.generate({ ...request(), timeoutMs: 0 })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate({ ...request(), timeoutMs: Number.NaN })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    });

    it('AI-17: a caller timeout owns the SDK timeout, so a 45 s call inside an 80 s deadline is not cut at 30 s', async () => {
      const answer = await (mock.create.getMockImplementation() ?? (() => undefined))();
      mock.create.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(answer), 45_000)));
      const outcome = settle(client.generate({ ...request(), timeoutMs: 80_000 }));
      await vi.advanceTimersByTimeAsync(45_000);
      await expect(outcome).resolves.toBe('resolved');
      expect(mock.count.mock.calls[0]![1]).toMatchObject({ timeout: 80_000, maxRetries: 0 });
      expect(mock.create.mock.calls[0]![1]).toMatchObject({ timeout: 80_000, maxRetries: 0 });
    });

    it('cuts a message request that ignores both the SDK timeout and the abort signal off at the deadline plus the grace, and books it', async () => {
      mock.create.mockImplementation(SDK_NEVER);
      const outcome = settle(client.generate({ ...request(), userId: 'u1', timeoutMs: 5_000 }));
      await vi.advanceTimersByTimeAsync(5_499);
      expect(record).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      const row = record.mock.calls[0]![0];
      expect(row).toMatchObject({ outcome: 'provider_error', usage: null });
      expect(row.estimatedCostMicroUsd).toBeGreaterThan(0n);
      expect((mock.create.mock.calls[0]![1] as { signal: AbortSignal }).signal.aborted).toBe(true);
      expect(lease.release).toHaveBeenCalledOnce();
    });

    it('cuts a hanging token count off without a billed attempt', async () => {
      mock.count.mockImplementation(SDK_NEVER);
      const outcome = settle(client.generate({ ...request(), userId: 'u1', timeoutMs: 3_000 }));
      await vi.advanceTimersByTimeAsync(3_501);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(mock.create).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect(lease.release).toHaveBeenCalledOnce();
    });

    it('count and message share one deadline: a slow count leaves the message only what is left', async () => {
      mock.count.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ input_tokens: 100 }), 4_000)));
      mock.create.mockImplementation(SDK_NEVER);
      const outcome = settle(client.generate({ ...request(), timeoutMs: 5_000 }));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(mock.create.mock.calls[0]![1]).toMatchObject({ timeout: 1_000, maxRetries: 0 });
      await vi.advanceTimersByTimeAsync(1_501);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
    });

    it('fails an abort the SDK never reports shortly after the caller aborted', async () => {
      mock.create.mockImplementation(SDK_NEVER);
      const controller = new AbortController();
      const outcome = settle(client.generate({ ...request(), signal: controller.signal, timeoutMs: 60_000 }));
      await vi.advanceTimersByTimeAsync(1_000);
      controller.abort();
      await vi.advanceTimersByTimeAsync(501);
      await expect(outcome).resolves.toBe('AI_ABORTED');
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'aborted' });
    });

    it('does not multiply the wall time through SDK retries: a fake SDK that retries 529 for 20 s each honours maxRetries 0', async () => {
      const attempts: number[] = [];
      // Models the real SDK default (2 retries) when nothing is passed: every attempt takes 20 s and ignores the signal.
      mock.create.mockImplementation(async (_body: unknown, options: { maxRetries?: number }) => {
        for (let attempt = 0; attempt <= (options.maxRetries ?? 2); attempt += 1) {
          attempts.push(attempt);
          await new Promise((resolve) => setTimeout(resolve, 20_000));
        }
        throw new mock.errors.APIError('overloaded');
      });
      const started = Date.now();
      const outcome = settle(client.generate({ ...request(), timeoutMs: 25_000 }));
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(outcome).resolves.toBe('AI_PROVIDER_ERROR');
      expect(Date.now() - started).toBeLessThanOrEqual(25_500);
      expect(attempts).toEqual([0]);
    });

    it('ignores a late answer after the cutoff without an unhandled rejection', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        mock.create.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(new mock.errors.APIConnectionError()), 10_000)));
        const outcome = settle(client.generate({ ...request(), timeoutMs: 1_000 }));
        await vi.advanceTimersByTimeAsync(1_501);
        await expect(outcome).resolves.toBe('AI_TIMEOUT');
        await vi.advanceTimersByTimeAsync(20_000);
        vi.useRealTimers();
        await new Promise((resolve) => setImmediate(resolve));
        expect(unhandled).not.toHaveBeenCalled();
      } finally { process.off('unhandledRejection', unhandled); }
    });
  });

  describe('OC-04 04a: capture features, models and budgets (D2: one hard total)', () => {
    const OPUS_BUILD_WORST = 880_000n; // 80 000 x 5 (cache write) + 24 000 x 20 (output), USD per million tokens -> micro-USD.
    const OPUS_BUILD_OUTPUT_ONLY = 480_000n; // 24 000 x 20.
    const V1 = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
    const V2 = '0192f3a4-5b6c-7d8e-af01-23456789abce';
    const EXISTING = ['brief', 'room', 'selection', 'relations', 'layout-repair', 'notes', 'existing'] as const;
    let capture: { precheckModel: string; buildModel: string; judgeModel: string; monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint; buildMonthlyBudgetMicroUsd: bigint };
    let appSpend: bigint; let captureSpend: bigint; let vendorSpend: ReturnType<typeof vi.fn>;
    let captureClient: AiClient;
    // OC-10a part 5 review 6: a build feature must run under the `build` lease scope; the helper adds it unless a test sets one.
    const build = (over: Partial<AiRequest<{ value: number }>> = {}): AiRequest<{ value: number }> => {
      const made: AiRequest<{ value: number }> = { ...request(), feature: 'capture-build', vendorId: V1, maxTokens: 24_000, timeoutMs: 60_000, ...over };
      return !('leaseScope' in over) && isCaptureBuildFeature(made.feature) ? { ...made, leaseScope: 'build' } : made;
    };
    // The capture scope's live reserves and how many vendors hold one, read from the shared ledger's stand-in.
    const reserves = () => ({ total: budgetStore.reserved('capture'), vendors: budgetStore.vendorScopes });
    /** A streamed message request that answers only when released, so a call stays in flight (OC-04 04b: capture streams). */
    const holdCreate = async () => {
      const answer = await mock.final(); mock.final.mockClear();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      mock.final.mockImplementation(async () => { await gate; return answer; });
      return release;
    };
    beforeEach(() => {
      capture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5',
        // OC-10a part 5: the build ceiling equals the capture ceiling here, so it is never the first one crossed in these tests
        // (its own tests are in ai.client.build-scope.spec.ts).
        monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n, buildMonthlyBudgetMicroUsd: 180_000_000n };
      config.ai.monthlyBudgetMicroUsd = 200_000_000n;
      (config.ai as typeof config.ai & { leaseTtlSeconds: number }).leaseTtlSeconds = 120;
      mock.final.mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }],
        usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 } });
      appSpend = 0n; captureSpend = 0n;
      // Scope-aware stand-in of the ledger sums: no scope = every row (capture rows included), `{ features }` = capture rows.
      spend.mockImplementation(async (scope?: { features: readonly string[] }) => (scope ? captureSpend : appSpend));
      vendorSpend = vi.fn().mockResolvedValue(0n);
      captureClient = new AiClient({ ai: config.ai, aiCapture: capture, aiEnrich: config.aiEnrich } as unknown as AppConfigService,
        { record, monthlySpendMicroUsd: spend, vendorMonthlySpendMicroUsd: vendorSpend } as unknown as AiUsageService,
        { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
    });

    it('maps every existing feature to AI_MODEL and each capture feature to its own setting (one Record keyed by the capture features)', () => {
      const settings = { aiEnrich: { model: 'enrich' }, ai: { model: 'ai-model' }, aiCapture: { precheckModel: 'pre', buildModel: 'build', judgeModel: 'judge', refineModel: 'refine' } };
      for (const feature of Object.keys(AI_TOKEN_CAPS) as AiFeature[]) {
        const expected = { 'capture-precheck': 'pre', 'capture-build': 'build', 'capture-review': 'build', 'capture-judge': 'judge', 'capture-refine': 'refine', 'catalog-enrich': 'enrich' }[feature as string] ?? 'ai-model';
        expect(modelForFeature(feature, settings)).toBe(expected);
        expect(isCaptureFeature(feature)).toBe(!['ai-model', 'enrich'].includes(expected));
        expect(isEnrichFeature(feature)).toBe(expected === 'enrich');
      }
      // OC-11 slice 2a: settings built without `refineModel` run the refine feature on the judge's model.
      expect(modelForFeature('capture-refine', { aiEnrich: { model: 'enrich' }, ai: { model: 'ai-model' }, aiCapture: { precheckModel: 'pre', buildModel: 'build', judgeModel: 'judge' } })).toBe('judge');
      expect([...AI_CAPTURE_FEATURES].sort()).toEqual(['capture-build', 'capture-judge', 'capture-precheck', 'capture-refine', 'capture-review']);
      expect(Object.keys(AI_CAPTURE_MODEL_SETTING).sort()).toEqual([...AI_CAPTURE_FEATURES].sort());
      // Budget scopes: enrichment (offline, subject-free) counts only against the whole-app ceiling, never the chat or capture sums.
      expect(AI_CHAT_FEATURES.filter((f) => (AI_ENRICH_FEATURES as readonly string[]).includes(f))).toEqual([]);
      expect(AI_CAPTURE_FEATURES.filter((f) => (AI_ENRICH_FEATURES as readonly string[]).includes(f))).toEqual([]);
      // OC-10a part 5: the build cap is 32 000 (the frame and revise tasks); the review, which has no caller, keeps 24 000.
      expect(AI_TOKEN_CAPS).toMatchObject({ 'capture-precheck': 2048, 'capture-build': 32_000, 'capture-review': 24_000, 'capture-judge': 6000 });
    });
    it('runs a capture feature on its own model (OC-04 04b: through the streamed path), and records that model', async () => {
      await expect(captureClient.generate(build())).resolves.toMatchObject({ model: 'claude-opus-5-5' });
      expect(mock.count.mock.calls[0]![0].model).toBe('claude-opus-5-5');
      expect(mock.stream.mock.calls[0]![0]).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 24_000 });
      expect(mock.create).not.toHaveBeenCalled();
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'capture-build', model: 'claude-opus-5-5', vendorId: V1 });
      expect(acquire).toHaveBeenCalledWith(`vendor:${V1}:build`, { ttlSeconds: 400 });
      await captureClient.generate(build({ feature: 'capture-precheck', maxTokens: 2048 }));
      expect(acquire).toHaveBeenLastCalledWith(`vendor:${V1}`);
      expect(mock.stream.mock.calls[1]![0].model).toBe('claude-haiku-5-5');
    });
    it.each(['claude-haku-typo', 'Claude-Opus-5-5'])('an unpriced capture model (%s) fails only capture calls; the existing features keep working', async (bad) => {
      capture.precheckModel = bad; capture.buildModel = bad; capture.judgeModel = bad;
      for (const feature of EXISTING) {
        await expect(captureClient.generate({ ...request(), feature })).resolves.toMatchObject({ model: 'claude-haiku-5-5' });
      }
      for (const feature of AI_CAPTURE_FEATURES) {
        await expect(captureClient.generate(build({ feature, maxTokens: 100 }))).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
      }
      expect(mock.create).toHaveBeenCalledTimes(EXISTING.length); expect(mock.stream).not.toHaveBeenCalled();
    });
    it('OC-12 (owner 2026-11-28): claude-sonnet-5-5 is priced but not approved, so every capture feature on it fails closed (AI_MODEL_UNPRICED) before any SDK call, lease or ledger reservation', async () => {
      // A refine setting too (absent here, it would follow the judge's model; set so the refine feature names Sonnet itself).
      Object.assign(capture, { precheckModel: 'claude-sonnet-5-5', buildModel: 'claude-sonnet-5-5', judgeModel: 'claude-sonnet-5-5', refineModel: 'claude-sonnet-5-5' });
      for (const feature of AI_CAPTURE_FEATURES) {
        expect(modelForFeature(feature, { aiEnrich: { model: 'claude-haiku-5-5' }, ai: config.ai, aiCapture: capture })).toBe('claude-sonnet-5-5');
        await expect(captureClient.generate(build({ feature, maxTokens: 100 }))).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
      }
      expect(mock.constructor).not.toHaveBeenCalled();
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
      expect(acquire).not.toHaveBeenCalled();
      // No reservation: neither ceiling was read, nothing is held, and no ledger row was written.
      expect(spend).not.toHaveBeenCalled(); expect(vendorSpend).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(reserves()).toEqual({ total: 0n, vendors: 0 });
    });
    it('AI_MODEL=claude-opus-5-5 fails the existing features closed (AI_MODEL_UNPRICED, as before Opus was priced); capture is unaffected', async () => {
      config.ai.model = 'claude-opus-5-5';
      for (const feature of EXISTING) {
        await expect(captureClient.generate({ ...request(), feature, userId: 'u1' })).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
      }
      expect(acquire).not.toHaveBeenCalled(); expect(mock.constructor).not.toHaveBeenCalled(); expect(spend).not.toHaveBeenCalled();
      await expect(captureClient.generate(build())).resolves.toMatchObject({ model: 'claude-opus-5-5' });
      config.ai.model = 'unpriced';
      await expect(captureClient.generate(build())).resolves.toMatchObject({ model: 'claude-opus-5-5' });
    });
    it.each([
      ['with a userId', { userId: 'u1' }],
      ['without a vendorId', { vendorId: undefined }],
      ['with a non-UUID vendorId', { vendorId: 'v1' }],
      ['with an upper-case vendorId', { vendorId: V1.toUpperCase() }],
      ['with a padded vendorId', { vendorId: ` ${V1}` }],
      ['with a trailing-space vendorId', { vendorId: `${V1} ` }],
      ['with a braced vendorId', { vendorId: `{${V1}}` }],
      ['with a uuid v4 vendorId', { vendorId: '0192f3a4-5b6c-4d8e-9f01-23456789abcd' }],
      ['without dashes', { vendorId: V1.replaceAll('-', '') }],
    ] as const)('refuses a capture call %s as AI_REQUEST_INVALID before any lease or SDK call', async (_name, over) => {
      for (const feature of AI_CAPTURE_FEATURES) {
        await expect(captureClient.generate(build({ feature, maxTokens: 100, ...over }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      expect(acquire).not.toHaveBeenCalled(); expect(mock.constructor).not.toHaveBeenCalled(); expect(mock.count).not.toHaveBeenCalled();
    });
    it('keeps the existing features\' vendorId rule (any 1-128 character id)', async () => {
      await expect(captureClient.generate({ ...request(), vendorId: 'v1' })).resolves.toMatchObject({ callId: 'call1' });
      expect(acquire).toHaveBeenCalledWith('vendor:v1');
    });
    it.each(['monthlyBudgetMicroUsd', 'vendorMonthlyBudgetMicroUsd'] as const)('is off while %s is 0: refused before the key, the lease or any SDK call', async (ceiling) => {
      capture[ceiling] = 0n; config.ai.key = '';
      for (const feature of AI_CAPTURE_FEATURES) {
        await expect(captureClient.generate(build({ feature, maxTokens: 100 }))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      }
      expect(acquire).not.toHaveBeenCalled(); expect(mock.constructor).not.toHaveBeenCalled();
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled();
      expect(spend).not.toHaveBeenCalled(); expect(vendorSpend).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
    });

    type Ceiling = 'app' | 'capture' | 'vendor';
    const CEILINGS = [['the whole-app ceiling', 'app'], ['the capture ceiling', 'capture'], ['the vendor ceiling', 'vendor']] as const;
    const setCeiling = (which: Ceiling, value: bigint) => {
      if (which === 'app') config.ai.monthlyBudgetMicroUsd = value;
      else if (which === 'capture') capture.monthlyBudgetMicroUsd = value;
      else capture.vendorMonthlyBudgetMicroUsd = value;
    };
    const setSpent = (which: Ceiling, value: bigint) => {
      if (which === 'app') appSpend = value; else if (which === 'capture') captureSpend = value; else vendorSpend.mockResolvedValue(value);
    };
    it.each(CEILINGS)('step 2: %s refuses before the count against spend + an output-only worst case on the feature\'s model', async (_name, which) => {
      setSpent(which, 5n); setCeiling(which, OPUS_BUILD_OUTPUT_ONLY + 5n - 1n);
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(lease.release).toHaveBeenCalledOnce(); expect(reserves()).toEqual({ total: 0n, vendors: 0 });
      // At exactly the output-only worst case step 2 passes; the 100 counted prompt tokens then fail step 3.
      setCeiling(which, OPUS_BUILD_OUTPUT_ONLY + 5n);
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled();
      expect(reserves()).toEqual({ total: 0n, vendors: 0 });
    });
    it.each(CEILINGS)('step 3: %s refuses after the count with the counted prompt as a cache write; the Opus build worst case is exactly 880 000', async (_name, which) => {
      mock.count.mockResolvedValue({ input_tokens: 80_000 });
      setCeiling(which, OPUS_BUILD_WORST - 1n);
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(lease.release).toHaveBeenCalledOnce(); expect(reserves()).toEqual({ total: 0n, vendors: 0 });
      setCeiling(which, OPUS_BUILD_WORST);
      await expect(captureClient.generate(build())).resolves.toMatchObject({ model: 'claude-opus-5-5' });
      expect(mock.stream).toHaveBeenCalledOnce();
    });
    it('reads all three sums (and, for a build, the build features\' sum: OC-10a part 5) at both steps, books an aborted Opus build of 24 000 tokens at 0.88 USD, and fails closed when a sum cannot be read', async () => {
      mock.count.mockResolvedValue({ input_tokens: 80_000 });
      mock.final.mockRejectedValue(new mock.errors.APIUserAbortError('x'));
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_ABORTED' });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'aborted', model: 'claude-opus-5-5', estimatedCostMicroUsd: OPUS_BUILD_WORST });
      const sums = [[], [{ features: AI_CAPTURE_FEATURES }], [{ features: AI_CAPTURE_BUILD_FEATURES }]];
      expect(spend.mock.calls).toEqual([...sums, ...sums]);
      expect(vendorSpend.mock.calls).toEqual([[V1, AI_CAPTURE_FEATURES], [V1, AI_CAPTURE_FEATURES]]);
      mock.count.mockClear();
      vendorSpend.mockRejectedValue(new AiError('AI_ACCOUNTING_FAILED'));
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(mock.count).not.toHaveBeenCalled();
    });
    it('fails closed when a sum cannot be read at the counted step: no message, no row, the reserve released', async () => {
      vendorSpend.mockResolvedValueOnce(0n).mockRejectedValueOnce(new AiError('AI_ACCOUNTING_FAILED'));
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(mock.count).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(reserves()).toEqual({ total: 0n, vendors: 0 }); expect(lease.release).toHaveBeenCalledOnce();
    });
    it('D2: the existing features compare the unscoped sum (capture rows included) exactly as before, and ignore the capture ceilings', async () => {
      // Worst case for maxTokens 100 on Haiku: 10,050 micro-USD.
      config.ai.monthlyBudgetMicroUsd = 10_050n; capture.monthlyBudgetMicroUsd = 0n; capture.vendorMonthlyBudgetMicroUsd = 0n;
      for (const feature of EXISTING) {
        await expect(captureClient.generate({ ...request(), feature, userId: 'u1' })).resolves.toMatchObject({ model: 'claude-haiku-5-5' });
      }
      for (const call of spend.mock.calls) expect(call).toEqual([]);
      expect(vendorSpend).not.toHaveBeenCalled();
      appSpend = 1n; // one micro-USD of capture spending is enough to refuse them: one hard total
      await expect(captureClient.generate({ ...request(), userId: 'u1' })).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).toHaveBeenCalledTimes(EXISTING.length);
    });
    it('books a billed capture answer with unusable usage at the worst case; an existing feature keeps a null cost', async () => {
      const response = await mock.create(); mock.create.mockClear();
      mock.create.mockResolvedValue({ ...response, usage: { input_tokens: -1, output_tokens: 3 } });
      mock.final.mockResolvedValue({ ...response, usage: { input_tokens: -1, output_tokens: 3 } });
      await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      // 100 counted prompt tokens as an Opus cache write (500 000) + 24 000 output (480 000 000), in thousandths -> 480 500.
      expect(record.mock.calls[0]![0]).toMatchObject({ usage: null, outcome: 'success', estimatedCostMicroUsd: 480_500n });
      await expect(captureClient.generate(request())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(record.mock.calls[1]![0]).toMatchObject({ usage: null, outcome: 'success' });
      expect(record.mock.calls[1]![0]).not.toHaveProperty('estimatedCostMicroUsd');
    });

    describe('in-flight capture reserves', () => {
      it.each([['the capture ceiling', 'capture'], ['the whole-app ceiling', 'app']] as const)(
        'two vendors at once against %s that fits one worst case: the second is refused with no SDK call', async (_name, which) => {
          mock.count.mockResolvedValue({ input_tokens: 0 }); // the counted worst case equals the output-only one
          setCeiling(which, OPUS_BUILD_OUTPUT_ONLY);
          const release = await holdCreate();
          const first = captureClient.generate(build());
          await vi.waitFor(() => expect(mock.final).toHaveBeenCalledOnce());
          expect(reserves()).toEqual({ total: OPUS_BUILD_OUTPUT_ONLY, vendors: 1 });
          await expect(captureClient.generate(build({ vendorId: V2 }))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
          expect(mock.count).toHaveBeenCalledOnce(); expect(mock.final).toHaveBeenCalledOnce();
          // The ledger is shared by every feature: an existing feature's call now sees the capture reserve in flight too. Against the
          // whole-app ceiling (which fits only the one capture reserve) it is refused before its count; against the capture ceiling
          // alone it is unaffected (it is not a capture call).
          const existingCall = captureClient.generate({ ...request(), userId: 'u1' }).then(() => 'ok', (e: AiError) => e.code);
          await expect(existingCall).resolves.toBe(which === 'app' ? 'AI_BUDGET_EXCEEDED' : 'ok');
          expect(mock.create).toHaveBeenCalledTimes(which === 'app' ? 0 : 1);
          release();
          await expect(first).resolves.toMatchObject({ model: 'claude-opus-5-5' });
          expect(reserves()).toEqual({ total: 0n, vendors: 0 });
        });
      it('three parallel calls under one caller-owned vendor lease against a vendor ceiling that fits one: one runs, two are refused', async () => {
        mock.count.mockResolvedValue({ input_tokens: 0 });
        capture.vendorMonthlyBudgetMicroUsd = OPUS_BUILD_OUTPUT_ONLY;
        const release = await holdCreate();
        const own: AiLease = { subject: `vendor:${V1}:build`, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn() };
        const calls = [0, 1, 2].map(() => captureClient.generate(build({ lease: own })).then(() => 'ok', (e: AiError) => e.code));
        await vi.waitFor(() => expect(mock.final).toHaveBeenCalledOnce());
        release();
        expect((await Promise.all(calls)).sort()).toEqual(['AI_BUDGET_EXCEEDED', 'AI_BUDGET_EXCEEDED', 'ok']);
        expect(mock.count).toHaveBeenCalledOnce(); expect(acquire).not.toHaveBeenCalled();
        expect(reserves()).toEqual({ total: 0n, vendors: 0 });
      });
      it.each([
        ['success', (): void => undefined, 'resolved'],
        ['a provider error', (): void => { mock.final.mockRejectedValue(new mock.errors.APIConnectionError('x')); }, 'AI_UNAVAILABLE'],
        ['an abort', (): void => { mock.final.mockRejectedValue(new mock.errors.APIUserAbortError('x')); }, 'AI_ABORTED'],
      ] as const)('holds the counted reserve while the ledger row is written and is back to zero after %s', async (_name, arrange, outcome) => {
        mock.count.mockResolvedValue({ input_tokens: 80_000 });
        arrange();
        const seen: bigint[] = [];
        record.mockImplementation(async () => { seen.push(budgetStore.reserved('capture')); return 'call1'; });
        await expect(captureClient.generate(build()).then(() => 'resolved', (e: AiError) => e.code)).resolves.toBe(outcome);
        expect(seen).toEqual([OPUS_BUILD_WORST]);
        expect(reserves()).toEqual({ total: 0n, vendors: 0 });
      });
      it('is back to zero after a budget refusal at the counted step', async () => {
        mock.count.mockResolvedValue({ input_tokens: 80_000 });
        capture.vendorMonthlyBudgetMicroUsd = OPUS_BUILD_WORST - 1n;
        await expect(captureClient.generate(build())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
        expect(mock.count).toHaveBeenCalledOnce(); expect(reserves()).toEqual({ total: 0n, vendors: 0 });
      });
    });
  });

  it('defaults configuration without a key and exposes it through the typed facade', () => {
    expect(envSchema.shape.AI_MODEL.parse(undefined)).toBe('claude-haiku-5-5');
    expect(envSchema.shape.ANTHROPIC_API_KEY.parse(undefined)).toBe('');
    expect(envSchema.shape.AI_BASE_URL.parse(undefined)).toBe('');
    expect(envSchema.shape.AI_MONTHLY_BUDGET_USD.parse(undefined)).toBe(20);
    expect(envSchema.shape.AI_LEASE_TTL_SECONDS.parse(undefined)).toBe(120);
    expect(envSchema.shape.AI_MONTHLY_BUDGET_USD.parse('0.5')).toBe(0.5);
    expect(() => envSchema.shape.AI_MONTHLY_BUDGET_USD.parse('-1')).toThrow();
    const values: Record<string, unknown> = { AI_MODEL: 'claude-haiku-5-5', ANTHROPIC_API_KEY: '', AI_BASE_URL: '', AI_MONTHLY_BUDGET_USD: 0.5, AI_LEASE_TTL_SECONDS: 120, AI_PROPOSAL_DAILY_ATTEMPTS: 10, AI_DRAFT_DAILY_LIMIT: 20, AI_USER_MONTHLY_BUDGET_USD: 0.5 };
    // AI-12 F5: the two per-user limits are per plan now; the facade no longer exposes them even when the env sets them.
    const facade = new Config({ get: (name: string) => values[name] } as never);
    expect(facade.ai).toEqual({ model: 'claude-haiku-5-5', key: '', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 500_000n, leaseTtlSeconds: 120, draftDailyLimit: 20 });
    expect(envSchema.shape.AI_DRAFT_DAILY_LIMIT.parse(undefined)).toBe(20);
    // AI-12 F5 review: the deprecated per-user limits accept anything (an old .env never blocks the boot) and are never read.
    for (const value of [undefined, '', '0', '-1', 'abc', '10']) {
      expect(() => envSchema.shape.AI_PROPOSAL_DAILY_ATTEMPTS.parse(value)).not.toThrow();
      expect(() => envSchema.shape.AI_USER_MONTHLY_BUDGET_USD.parse(value)).not.toThrow();
    }
  });

  it('AI-12 F5: warns once at boot about the deprecated per-user env limits, and only when they are set', () => {
    expect(deprecatedAiEnvWarning({})).toBeNull();
    expect(deprecatedAiEnvWarning({ AI_PROPOSAL_DAILY_ATTEMPTS: '', AI_USER_MONTHLY_BUDGET_USD: '  ' })).toBeNull();
    const one = deprecatedAiEnvWarning({ AI_PROPOSAL_DAILY_ATTEMPTS: '10' });
    expect(one).toMatch(/AI_PROPOSAL_DAILY_ATTEMPTS/);
    expect(one).not.toMatch(/AI_USER_MONTHLY_BUDGET_USD/);
    expect(one!.split('\n')).toHaveLength(1);
    expect(deprecatedAiEnvWarning({ AI_PROPOSAL_DAILY_ATTEMPTS: '10', AI_USER_MONTHLY_BUDGET_USD: '0.5' })).toMatch(/AI_PROPOSAL_DAILY_ATTEMPTS, AI_USER_MONTHLY_BUDGET_USD/);
    const base = {
      DATABASE_URL: 'postgresql://x@localhost/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
      S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'http://localhost:9000/b',
    };
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      expect(() => validateEnv({ ...base, AI_USER_MONTHLY_BUDGET_USD: '-1', AI_PROPOSAL_DAILY_ATTEMPTS: 'x' })).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockClear();
      validateEnv(base);
      expect(warn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });
});
