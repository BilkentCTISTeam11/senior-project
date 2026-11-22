import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppConfigService } from '../config/app-config.service';
import { AiClient } from './ai.client';
import type { AiRequest } from './ai.types';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import type { AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';

/**
 * OC-04 04a: pins, byte for byte, what the existing features send to the SDK (message body, count body, call options, SDK
 * constructor options) and where the monthly ceiling refuses them. The snapshots were taken against the client before OC-04
 * changed it; this file must keep passing unedited (never run with `-u`).
 */
const mock = vi.hoisted(() => {
  class APIError extends Error { status?: number; headers?: Headers }
  return { create: vi.fn(), count: vi.fn(), constructor: vi.fn(), errors: { APIError } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK {
    constructor(options: unknown) { mock.constructor(options); }
    messages = { create: mock.create, countTokens: mock.count };
  }
  Object.assign(SDK, mock.errors);
  return { default: SDK };
});

/** The seven features that are not capture features and must never change (OC-04 Goal). */
const UNCHANGED = ['brief', 'room', 'selection', 'relations', 'layout-repair', 'notes', 'existing'] as const;
type Variant = 'plain' | 'user-timeout-medium' | 'vendor';

const request = (feature: string, variant: Variant): AiRequest<{ value: number }> => ({
  feature: feature as AiRequest<unknown>['feature'], operationId: 'operation-1', systemPrefix: 'Stable instructions',
  schema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false },
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'First' }, { type: 'text', text: 'Second' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Reply' }] },
    { role: 'user', content: [{ type: 'text', text: 'Third' }] },
  ],
  effort: variant === 'user-timeout-medium' ? 'medium' : 'low', maxTokens: 100,
  parse: (value) => z.object({ value: z.number() }).strict().parse(value),
  ...(variant === 'user-timeout-medium' ? { userId: 'u1', timeoutMs: 12_000 } : {}),
  ...(variant === 'vendor' ? { vendorId: 'v1' } : {}),
});

const options = (sent: unknown) => {
  const o = sent as { signal: unknown; timeout: number; maxRetries: number };
  return { keys: Object.keys(o).join(','), timeout: o.timeout, maxRetries: o.maxRetries, signal: o.signal instanceof AbortSignal };
};

describe('AiClient wire snapshots of the existing features (OC-04 04a)', () => {
  let client: AiClient;
  let spend: ReturnType<typeof vi.fn>;
  let config: { ai: { key: string; model: string; baseUrl: string; monthlyBudgetMicroUsd: bigint } };
  // A frozen clock: the message request's timeout is what is left of the deadline, which must not depend on wall time.
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 100 });
    mock.create.mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }],
      usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 } });
    config = { ai: { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n } };
    spend = vi.fn().mockResolvedValue(0n);
    const lease = { subject: '', renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    client = new AiClient(config as AppConfigService, { record: vi.fn().mockResolvedValue('call1'), monthlySpendMicroUsd: spend } as unknown as AiUsageService,
      { acquire: vi.fn(async (subject: string) => ({ ...lease, subject })) } as unknown as AiLeaseService, new AiBudgetReservations(new MemoryBudgetStore()));
  });

  const wire = async (feature: string, variant: Variant) => {
    await expect(client.generate(request(feature, variant))).resolves.toMatchObject({ data: { value: 1 }, model: 'claude-haiku-5-5' });
    expect(mock.count).toHaveBeenCalledOnce(); expect(mock.create).toHaveBeenCalledOnce();
    return {
      sdk: JSON.stringify(mock.constructor.mock.calls[0]![0]),
      countBody: JSON.stringify(mock.count.mock.calls[0]![0]),
      countOptions: options(mock.count.mock.calls[0]![1]),
      body: JSON.stringify(mock.create.mock.calls[0]![0]),
      createOptions: options(mock.create.mock.calls[0]![1]),
    };
  };

  for (const feature of UNCHANGED) {
    for (const variant of ['plain', 'user-timeout-medium', 'vendor'] as const) {
      it(`${feature} (${variant}): body, count body and options are byte-identical`, async () => {
        expect(await wire(feature, variant)).toMatchSnapshot();
      });
    }
    it(`${feature}: the monthly ceiling compares spend + 80K cache write + maxTokens, refuses with no count call`, async () => {
      // Haiku worst case for maxTokens 100: ceil((80_000 x 125 + 100 x 500) / 1000) = 10_050 micro-USD.
      config.ai.monthlyBudgetMicroUsd = 10_050n + 7n; spend.mockResolvedValue(8n);
      await expect(client.generate(request(feature, 'user-timeout-medium'))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
      spend.mockResolvedValue(7n);
      await expect(client.generate(request(feature, 'user-timeout-medium'))).resolves.toMatchObject({ callId: 'call1' });
    });
  }
});
