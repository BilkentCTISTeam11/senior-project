import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppConfigService } from '../config/app-config.service';
import { AiClient } from './ai.client';
import { aiCostMicroUsd } from './ai-pricing';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import { ledgerReserves } from './__fixtures__/ledger-reserves';
import type { AiLease, AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';
import type { AiError } from './ai.errors';
import type { AiImageBlock, AiRequest } from './ai.types';

/**
 * OC-08 08b-1: a capture call may run under a lease subject of its own (`leaseScope: 'judge'` -> `vendor:<id>:judge`), so a
 * vendor's judge and pre-check never answer each other with AI_BUSY. Only the lease subject changes: the reserve (P0 merge: in
 * main's shared ledger, here its in-memory stand-in) and the vendor ceiling stay keyed on `vendorId`. Against a mocked SDK: nothing leaves the process.
 */
const mock = vi.hoisted(() => {
  class AnthropicError extends Error {}
  class APIError extends AnthropicError { status?: number; constructor(status?: number) { super('api'); this.status = status; } }
  const errors = Object.fromEntries(['RateLimitError', 'AuthenticationError', 'PermissionDeniedError', 'BadRequestError', 'APIConnectionError',
    'APIConnectionTimeoutError', 'APIUserAbortError'].map((name) => [name, class extends APIError {}]));
  return { count: vi.fn(), stream: vi.fn(), final: vi.fn(), create: vi.fn(), errors: { AnthropicError, APIError, ...errors } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK {
    messages = {
      create: mock.create, countTokens: mock.count,
      stream: (body: unknown, options: unknown) => { mock.stream(body, options); return { finalMessage: () => mock.final(body, options) }; },
    };
  }
  Object.assign(SDK, mock.errors);
  return { default: SDK };
});

const V1 = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const V2 = '0192f3a4-5b6c-7d8e-9f01-23456789abce';
const SCHEMA = { type: 'object', properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false };
const jpeg: AiImageBlock = { type: 'image', mediaType: 'image/jpeg', data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(44, 1)]).toString('base64') };
const call = (feature: 'capture-judge' | 'capture-precheck', vendorId: string, over: Partial<AiRequest<{ value: number }>> = {}): AiRequest<{ value: number }> => ({
  feature, vendorId, operationId: `op-${feature}`, systemPrefix: 'Stable instructions', schema: SCHEMA,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Photo' }, jpeg, { type: 'text', text: 'Task' }] }],
  effort: 'medium', maxTokens: feature === 'capture-judge' ? 6000 : 2048, timeoutMs: 100_000,
  parse: (value) => z.object({ value: z.number() }).strict().parse(value), ...over,
});
const answer = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }], usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };

/** Before the count a capture call reserves its output-only worst case. */
const JUDGE_RESERVE = aiCostMicroUsd('claude-opus-5-5', { inputTokens: 0, outputTokens: 6000, cacheReadTokens: 0, cacheWriteTokens: 0 });
const PRECHECK_RESERVE = aiCostMicroUsd('claude-haiku-5-5', { inputTokens: 0, outputTokens: 2048, cacheReadTokens: 0, cacheWriteTokens: 0 });

describe('AiClient OC-08: the judge lease scope', () => {
  let client: AiClient;
  let acquire: ReturnType<typeof vi.fn>;
  let record: ReturnType<typeof vi.fn>;
  let aiCapture: { precheckModel: string; buildModel: string; judgeModel: string; monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint };
  let reserves: ReturnType<typeof ledgerReserves>;
  const leaseOf = (subject: string): AiLease => ({ subject, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) });
  const settle = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as AiError).code ?? String(e));

  beforeEach(() => {
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 100 });
    mock.final.mockResolvedValue(answer);
    acquire = vi.fn(async (subject: string) => leaseOf(subject));
    record = vi.fn().mockResolvedValue('call1');
    const ai = { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120 };
    aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n };
    const budgetStore = new MemoryBudgetStore();
    reserves = ledgerReserves(budgetStore);
    client = new AiClient({ ai, aiCapture } as unknown as AppConfigService,
      { record, monthlySpendMicroUsd: vi.fn().mockResolvedValue(0n), vendorMonthlySpendMicroUsd: vi.fn().mockResolvedValue(0n) } as unknown as AiUsageService,
      { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
  });

  it('a judge call takes `vendor:<id>:judge`; a call without a scope keeps `vendor:<id>`; the ledger row names the vendor', async () => {
    await client.generate(call('capture-judge', V1, { leaseScope: 'judge' }));
    await client.generate(call('capture-precheck', V1));
    expect(acquire.mock.calls.map(([subject]) => subject)).toEqual([`vendor:${V1}:judge`, `vendor:${V1}`]);
    expect(record.mock.calls.map(([row]) => (row as { vendorId: string }).vendorId)).toEqual([V1, V1]);
  });

  it('a judge and a pre-check of one vendor run at once: two subjects, neither gets AI_BUSY', async () => {
    const held = new Set<string>();
    acquire.mockImplementation(async (subject: string) => {
      if (held.has(subject)) throw Object.assign(new Error('AI_BUSY'), { code: 'AI_BUSY' });
      held.add(subject);
      return { ...leaseOf(subject), release: vi.fn(async () => { held.delete(subject); }) };
    });
    let open!: () => void;
    mock.count.mockImplementationOnce(() => new Promise((resolve) => { open = () => resolve({ input_tokens: 100 }); }));
    const judge = settle(client.generate(call('capture-judge', V1, { leaseScope: 'judge' })));
    await vi.waitFor(() => expect(open).toBeTypeOf('function'));
    expect(await settle(client.generate(call('capture-precheck', V1)))).toBe('resolved');
    open();
    expect(await judge).toBe('resolved');
  });

  it('the reserve and the vendor ceiling stay per vendor: a judge in flight still holds the vendor headroom against its pre-check', async () => {
    // Room for the judge's reserve and not for a pre-check's on top of it.
    aiCapture.vendorMonthlyBudgetMicroUsd = JUDGE_RESERVE + PRECHECK_RESERVE - 1n;
    let open!: () => void;
    mock.count.mockImplementationOnce(() => new Promise((resolve) => { open = () => resolve({ input_tokens: 0 }); }));
    const judge = settle(client.generate(call('capture-judge', V1, { leaseScope: 'judge' })));
    await vi.waitFor(() => expect(open).toBeTypeOf('function'));
    expect(reserves.vendorMicroUsd(V1)).toBe(JUDGE_RESERVE);
    // Same vendor, other lease subject: refused by the reserve, before any SDK request of its own.
    expect(await settle(client.generate(call('capture-precheck', V1)))).toBe('AI_BUDGET_EXCEEDED');
    expect(mock.count).toHaveBeenCalledTimes(1);
    // Another vendor has its own headroom.
    expect(await settle(client.generate(call('capture-precheck', V2)))).toBe('resolved');
    open();
    expect(await judge).toBe('resolved');
    expect(reserves.totalMicroUsd).toBe(0n);
  });

  it('a caller-owned lease must carry the scoped subject', async () => {
    await expect(client.generate(call('capture-judge', V1, { leaseScope: 'judge', lease: leaseOf(`vendor:${V1}`) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    await expect(client.generate(call('capture-judge', V1, { lease: leaseOf(`vendor:${V1}:judge`) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    const own = leaseOf(`vendor:${V1}:judge`);
    await expect(client.generate(call('capture-judge', V1, { leaseScope: 'judge', lease: own }))).resolves.toMatchObject({ data: { value: 1 } });
    expect(own.renew).toHaveBeenCalledOnce();
    expect(acquire).not.toHaveBeenCalled();
  });

  it.each([
    ['an existing feature', { feature: 'brief', vendorId: undefined, userId: 'u1', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], effort: 'low', maxTokens: 100 }],
    ['an unknown scope', { leaseScope: 'precheck' }],
    // 08b-1 review m7: the judge scope belongs to the judge alone, not to any capture feature.
    ['another capture feature', { feature: 'capture-precheck', maxTokens: 2048 }],
  ])('a scope on %s is AI_REQUEST_INVALID before any lease or SDK call', async (_name, over) => {
    await expect(client.generate({ ...call('capture-judge', V1), leaseScope: 'judge', ...over } as unknown as AiRequest<{ value: number }>)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(acquire).not.toHaveBeenCalled();
    expect(mock.count).not.toHaveBeenCalled();
    expect(mock.create).not.toHaveBeenCalled();
    expect(mock.stream).not.toHaveBeenCalled();
  });
});

/**
 * OC-08 08b-1 review M1: the judge's look-ahead. It prices one call at the largest prompt the client admits (80K tokens written to
 * the cache) plus `maxTokens`, and compares exactly as the client's own capture check does (recorded spend plus the reserves in
 * flight), per ceiling, without reserving anything or calling the provider.
 */
describe('AiClient.captureCeilings', () => {
  const WORST = aiCostMicroUsd('claude-opus-5-5', { inputTokens: 0, outputTokens: 6000, cacheReadTokens: 0, cacheWriteTokens: 80_000 });
  function clientWith(spend: { app?: bigint; capture?: bigint; vendor?: bigint }) {
    const ai = { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n, leaseTtlSeconds: 120 };
    const aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 10_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n };
    const monthlySpendMicroUsd = vi.fn(async (scope?: unknown) => (scope ? spend.capture ?? 0n : spend.app ?? 0n));
    const vendorMonthlySpendMicroUsd = vi.fn(async () => spend.vendor ?? 0n);
    const acquire = vi.fn();
    const budgetStore = new MemoryBudgetStore();
    const client = new AiClient({ ai, aiCapture } as unknown as AppConfigService,
      { record: vi.fn(), monthlySpendMicroUsd, vendorMonthlySpendMicroUsd } as unknown as AiUsageService, { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
    return { client, acquire, vendorMonthlySpendMicroUsd, reserves: ledgerReserves(budgetStore) };
  }

  it('one worst-case Opus judge call is 0.52 USD (80K cache write + 6000 output)', () => {
    expect(WORST).toBe(520_000n);
  });
  it('names only the ceiling that would be crossed, with the reserves in flight added', async () => {
    const none = clientWith({ vendor: 5_000_000n - WORST });
    expect(await none.client.captureCeilings('capture-judge', V1, 6000)).toEqual({ app: false, capture: false, vendor: false, build: false });
    expect(none.vendorMonthlySpendMicroUsd).toHaveBeenCalledWith(V1, expect.arrayContaining(['capture-judge', 'capture-precheck']));
    // One micro-USD more of this vendor's spend, or a reserve of this vendor in flight, crosses its ceiling alone.
    expect(await clientWith({ vendor: 5_000_000n - WORST + 1n }).client.captureCeilings('capture-judge', V1, 6000)).toEqual({ app: false, capture: false, vendor: true, build: false });
    await none.reserves.hold(V1, 1n);
    expect(await none.client.captureCeilings('capture-judge', V1, 6000)).toEqual({ app: false, capture: false, vendor: true, build: false });
    // Another vendor's reserve counts for the capture and app ceilings only.
    expect(await none.client.captureCeilings('capture-judge', V2, 6000)).toEqual({ app: false, capture: false, vendor: false, build: false });
    expect(await clientWith({ capture: 10_000_000n - WORST + 1n }).client.captureCeilings('capture-judge', V1, 6000)).toEqual({ app: false, capture: true, vendor: false, build: false });
    expect(await clientWith({ app: 20_000_000n }).client.captureCeilings('capture-judge', V1, 6000)).toEqual({ app: true, capture: false, vendor: false, build: false });
  });
  it('reserves nothing, takes no lease and calls no provider', async () => {
    const { client, acquire, reserves } = clientWith({});
    await client.captureCeilings('capture-judge', V1, 6000);
    expect(reserves.totalMicroUsd).toBe(0n);
    expect(acquire).not.toHaveBeenCalled();
    expect(mock.count).not.toHaveBeenCalled();
  });
  // P0 merge review B1: before a converse call the look-ahead prices what converse reserves (its 100K prompt, the tier's model).
  it('prices a converse call at its own model and prompt limit when the caller names them', async () => {
    const at80k = aiCostMicroUsd('claude-opus-5-5', { inputTokens: 0, outputTokens: 16_000, cacheReadTokens: 0, cacheWriteTokens: 80_000 });
    const at100k = aiCostMicroUsd('claude-opus-5-5', { inputTokens: 0, outputTokens: 16_000, cacheReadTokens: 0, cacheWriteTokens: 100_000 });
    expect(at100k).toBeGreaterThan(at80k);
    // The vendor's spend leaves room for the 80K worst case but not for the 100K one.
    const { client } = clientWith({ vendor: 5_000_000n - at80k });
    expect((await client.captureCeilings('capture-build', V1, 16_000)).vendor).toBe(false);
    expect((await client.captureCeilings('capture-build', V1, 16_000, { promptTokens: 100_000 })).vendor).toBe(true);
    expect((await client.captureCeilings('capture-build', V1, 16_000, { model: 'claude-opus-5-5', promptTokens: 100_000 })).vendor).toBe(true);
  });
  it('prices the named model, not the feature setting (Sonnet is cheaper than the Opus build setting)', async () => {
    const opus = aiCostMicroUsd('claude-opus-5-5', { inputTokens: 0, outputTokens: 16_000, cacheReadTokens: 0, cacheWriteTokens: 100_000 });
    const sonnet = aiCostMicroUsd('claude-sonnet-5-5', { inputTokens: 0, outputTokens: 16_000, cacheReadTokens: 0, cacheWriteTokens: 100_000 });
    expect(sonnet).toBeLessThan(opus);
    const { client } = clientWith({ vendor: 5_000_000n - sonnet });
    expect((await client.captureCeilings('capture-build', V1, 16_000, { promptTokens: 100_000 })).vendor).toBe(true);
    expect((await client.captureCeilings('capture-build', V1, 16_000, { model: 'claude-sonnet-5-5', promptTokens: 100_000 })).vendor).toBe(false);
    // One micro-USD more crosses it at the Sonnet price too.
    const tight = clientWith({ vendor: 5_000_000n - sonnet + 1n });
    expect((await tight.client.captureCeilings('capture-build', V1, 16_000, { model: 'claude-sonnet-5-5', promptTokens: 100_000 })).vendor).toBe(true);
  });
  it('refuses an unpriced model or a bad prompt size before reading anything', async () => {
    const { client, vendorMonthlySpendMicroUsd } = clientWith({});
    await expect(client.captureCeilings('capture-build', V1, 16_000, { model: 'claude-unknown' })).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
    await expect(client.captureCeilings('capture-build', V1, 16_000, { promptTokens: -1 })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(vendorMonthlySpendMicroUsd).not.toHaveBeenCalled();
  });
});
