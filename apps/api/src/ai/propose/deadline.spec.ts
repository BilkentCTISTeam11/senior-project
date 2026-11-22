import { emptyScene } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppConfigService } from '../../config/app-config.service';
import { AiClient } from '../ai.client';
import { MemoryBudgetStore } from '../ai-budget-memory-store';
import { AiBudgetReservations } from '../ai-budget-reservations';
import type { AiLeaseService } from '../ai-lease.service';
import type { AiUsageService } from '../ai-usage.service';
import { FakeAi, FakeUsage, World, uuid, type Responder } from './__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from './pipeline';
import { DEFAULT_OPTIONS, StageRunner, type Clock, type StageSpec } from './stage-runner';

// A fake SDK that never touches the network: `create` and `countTokens` are scripted per test.
const sdk = vi.hoisted(() => {
  class APIError extends Error { status?: number }
  class APIConnectionError extends APIError {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  class APIUserAbortError extends APIError {}
  return { create: vi.fn(), count: vi.fn(), errors: { APIError, APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK { messages = { create: sdk.create, countTokens: sdk.count }; }
  for (const name of ['RateLimitError', 'AuthenticationError', 'PermissionDeniedError', 'BadRequestError']) Object.assign(SDK, { [name]: class extends sdk.errors.APIError {} });
  Object.assign(SDK, sdk.errors);
  return { default: SDK };
});

/** A clock on the (fake) timers: `signal(ms)` aborts after `ms` like `AbortSignal.timeout`. */
const timerClock: Clock = {
  now: () => Date.now(),
  signal: (ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; },
};
const NEVER = () => new Promise<never>(() => undefined);
const outcomeOf = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as { reason?: string; code?: string }).reason ?? (e as { code?: string }).code ?? String(e));

describe('one proposal never exceeds its deadline by more than the grace', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  describe('real AiClient + StageRunner over a fake SDK', () => {
    const record = vi.fn();
    const lease = { subject: 'user:u1', renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    const spec: StageSpec<{ value: number }> = {
      feature: 'brief', effort: 'low', firstMaxTokens: 2048, retryMaxTokens: 3072, typicalInputTokens: 2400,
      systemPrefix: 'prefix', schema: { type: 'object' }, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      parse: (json) => z.object({ value: z.number() }).parse(json),
    };
    const runner = (startedAt: number, deadlineMs = DEFAULT_OPTIONS.deadlineMs) => {
      const config = { ai: { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n } };
      const client = new AiClient(config as AppConfigService, { record, monthlySpendMicroUsd: vi.fn().mockResolvedValue(0n) } as unknown as AiUsageService, {} as AiLeaseService, new AiBudgetReservations(new MemoryBudgetStore()));
      const usage = { operationUsage: async () => ({ costMicroUsd: 0n }) as never };
      return new StageRunner({ ai: client, usage, model: 'claude-haiku-5-5' }, { userId: 'u1', operationId: 'prop-1', lease, startedAt }, { ...DEFAULT_OPTIONS, deadlineMs }, timerClock);
    };
    beforeEach(() => {
      vi.clearAllMocks();
      sdk.count.mockResolvedValue({ input_tokens: 100 });
    });

    it('a request that ignores the SDK timeout and the abort signal fails at deadline + grace with WALL_TIME and a booked call', async () => {
      sdk.create.mockImplementation(NEVER);
      const started = Date.now();
      const run = outcomeOf(runner(started, 20_000).run(spec));
      await vi.advanceTimersByTimeAsync(20_499);
      expect(record).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      await expect(run).resolves.toBe('WALL_TIME');
      expect(Date.now() - started).toBeLessThanOrEqual(20_000 + 2_000);
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'brief', outcome: 'provider_error', usage: null });
      expect(sdk.create).toHaveBeenCalledOnce();
    });

    it('SDK retries cannot stack: even a fake SDK that retries 3 x 25 s (its default behaviour) is passed maxRetries 0 and is bounded', async () => {
      let attempts = 0;
      sdk.create.mockImplementation(async (_body: unknown, options: { maxRetries?: number; timeout?: number }) => {
        for (let i = 0; i <= (options.maxRetries ?? 2); i += 1) { attempts += 1; await new Promise((resolve) => setTimeout(resolve, 25_000)); }
        throw new sdk.errors.APIError('overloaded');
      });
      const started = Date.now();
      const run = outcomeOf(runner(started).run(spec));
      await vi.advanceTimersByTimeAsync(25_000);
      await expect(run).resolves.toBe('AI_PROVIDER_ERROR');
      expect(attempts).toBe(1);
      expect(Date.now() - started).toBeLessThanOrEqual(DEFAULT_OPTIONS.deadlineMs + 2_000);
      // AI-17 (rev 2 item 1): the SDK timeout is what is left of the proposal deadline, no longer a fixed 30 s.
      expect(sdk.create.mock.calls[0]![1]).toMatchObject({ maxRetries: 0, timeout: DEFAULT_OPTIONS.deadlineMs });
    });

    it('AI-17 (rev 2 item 2): a call with a reserve gets the time left less the reserve, and a timeout inside the reserve is WALL_TIME', async () => {
      sdk.create.mockImplementation(NEVER);
      const started = Date.now();
      const run = outcomeOf(runner(started, 30_000).run({ ...spec, reserveMs: 8_000 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(sdk.create.mock.calls[0]![1]).toMatchObject({ maxRetries: 0, timeout: 22_000 });
      await vi.advanceTimersByTimeAsync(22_501);
      await expect(run).resolves.toBe('WALL_TIME');
      expect(Date.now() - started).toBeLessThanOrEqual(30_000 - 8_000 + 1_000);
    });

    it('AI-17 (rev 2 item 2): a call does not start with less than its floor plus its reserve left', async () => {
      const started = Date.now();
      await expect(outcomeOf(runner(started, DEFAULT_OPTIONS.stageMinMs + 8_000 - 1).run({ ...spec, reserveMs: 8_000 }))).resolves.toBe('WALL_TIME');
      expect(sdk.create).not.toHaveBeenCalled();
      sdk.create.mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }], usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
      record.mockResolvedValue('c1');
      await expect(runner(Date.now(), DEFAULT_OPTIONS.stageMinMs + 8_000).run({ ...spec, reserveMs: 8_000 })).resolves.toEqual({ value: 1 });
    });

    it('a stalled retry-after-invalid-output cannot run past the deadline either (the second call only gets the time that is left)', async () => {
      let call = 0;
      sdk.create.mockImplementation(async () => {
        call += 1;
        if (call === 1) { await new Promise((resolve) => setTimeout(resolve, 15_000)); return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }], usage: { input_tokens: 1, output_tokens: 1 } }; }
        return new Promise<never>(() => undefined);
      });
      record.mockResolvedValue('c1');
      const started = Date.now();
      const run = outcomeOf(runner(started, 30_000).run(spec));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sdk.create.mock.calls[1]![1]).toMatchObject({ timeout: 15_000, maxRetries: 0 });
      await vi.advanceTimersByTimeAsync(15_501);
      await expect(run).resolves.toBe('WALL_TIME');
      expect(Date.now() - started).toBeLessThanOrEqual(30_000 + 2_000);
    });

    it('a late success after the deadline is discarded (a stalled host): mandatory WALL_TIME, optional null', async () => {
      sdk.create.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 120_000); // the host slept: no timer fired, the answer arrives two minutes late
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }], usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
      });
      record.mockResolvedValue('c1');
      await expect(outcomeOf(runner(Date.now()).run(spec))).resolves.toBe('WALL_TIME');
      await expect(runner(Date.now()).run(spec, true)).resolves.toBeNull();
    });
  });

  describe('ProposalPipeline.run outer race', () => {
    const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
    const build = (responders: Partial<Record<string, Responder>>) => {
      const world = new World();
      const usage = new FakeUsage();
      const ai = new FakeAi(usage, responders);
      const pipeline = new ProposalPipeline({ ai, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog }, DEFAULT_OPTIONS, timerClock);
      const scene = emptyScene(uuid(1));
      const input = (): PipelineInput => ({
        roomId: uuid(1), userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-0123456789ab', lease, startedAt: Date.now(),
        mode: 'FULL_ROOM', brief: 'Sakin salon', priceBand: { min: 30_000, max: 90_000 }, allowMoveManual: false, pinned: [],
        room: world.room, working: scene, stored: scene, maxNewItems: 15, styles: ['modern'], finalChecks: async () => undefined,
      });
      return { ai, pipeline, input };
    };

    it('a provider that never answers (and ignores the signal) ends the proposal at deadline + grace with WALL_TIME and starts no further call', async () => {
      const r = build({ brief: NEVER });
      const started = Date.now();
      const run = outcomeOf(r.pipeline.run(r.input()));
      await vi.advanceTimersByTimeAsync(DEFAULT_OPTIONS.deadlineMs + 1_999);
      expect(Date.now() - started).toBeLessThan(DEFAULT_OPTIONS.deadlineMs + 2_000);
      await vi.advanceTimersByTimeAsync(2);
      await expect(run).resolves.toBe('WALL_TIME');
      expect(r.ai.calls.map((c) => c.feature)).toEqual(['brief']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a slow answer that arrives after the cutoff does not revive the abandoned run', async () => {
      let resolveBrief: (v: unknown) => void = () => undefined;
      const r = build({ brief: () => new Promise((resolve) => { resolveBrief = resolve; }) });
      const run = outcomeOf(r.pipeline.run(r.input()));
      await vi.advanceTimersByTimeAsync(DEFAULT_OPTIONS.deadlineMs + 2_001);
      await expect(run).resolves.toBe('WALL_TIME');
      resolveBrief({});
      await vi.advanceTimersByTimeAsync(10_000);
      expect(r.ai.calls.map((c) => c.feature)).toEqual(['brief']);
    });
  });
});
