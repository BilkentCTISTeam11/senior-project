import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppConfigService } from '../config/app-config.service';
import { PHOTO_MODEL_CALL_LIMITS, photoModelOperationId } from '../photo-model/call-limits';
import { FRAME_SCHEMA } from '../photo-model/prompts';
import { AiClient } from './ai.client';
import { aiCostMicroUsd } from './ai-pricing';
import type { AiLease, AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';
import type { AiError } from './ai.errors';
import { AI_CAPTURE_BUILD_FEATURES, AI_LEASE_SCOPES, AI_TOKEN_CAPS, leaseTtlSecondsOf, type AiFeature, type AiImageBlock, type AiRequest } from './ai.types';

/**
 * OC-10a part 5: what the photo model job needs from the client. A lease TTL per scope (the global 120 s stays the default), the
 * `build` scope with 400 s, the build cap of 32 000 tokens, a ceiling for the build features inside the capture ceiling, and one
 * ledger operation per run. Against a mocked SDK: nothing leaves the process.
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
type Call = AiRequest<{ value: number }>;
const parse = (value: unknown) => z.object({ value: z.number() }).strict().parse(value);
const messages: Call['messages'] = [{ role: 'user', content: [{ type: 'text', text: 'Photo' }, jpeg, { type: 'text', text: 'Task' }] }];
/** A frame call as the job sends it: plain JSON, effort high, the `build` scope, the task's own cap and deadline. */
const build = (vendorId: string, over: Partial<Call> = {}): Call => ({
  feature: 'capture-build', vendorId, operationId: photoModelOperationId('run1'), systemPrefix: 'Stable instructions', messages,
  effort: 'high', leaseScope: 'build', ...PHOTO_MODEL_CALL_LIMITS.frame, parse, ...over,
});
const judge = (vendorId: string, over: Partial<Call> = {}): Call => ({
  feature: 'capture-judge', vendorId, operationId: 'judge-1', systemPrefix: 'Stable instructions', schema: SCHEMA, messages,
  effort: 'medium', leaseScope: 'judge', maxTokens: 6000, timeoutMs: 100_000, parse, ...over,
});
const answer = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"value":1}' }], usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
const opus = (outputTokens: number, cacheWriteTokens: number) => aiCostMicroUsd('claude-opus-5-5', { inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens });
/** One build's reserve before the count (output only), and its worst case at the largest prompt. */
const BUILD_RESERVE = opus(32_000, 0);
const BUILD_WORST = opus(32_000, 80_000);
const settle = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as AiError).code ?? String(e));

describe('AiClient OC-10a part 5: the build scope, its cap and its ceiling', () => {
  let client: AiClient;
  let acquire: ReturnType<typeof vi.fn>;
  let record: ReturnType<typeof vi.fn>;
  let spent: { app: bigint; capture: bigint; build: bigint; vendor: bigint };
  /** When set, the next read of the build features' sum takes its value and then waits here: a check held between read and comparison. */
  let holdBuildRead: (() => Promise<void>) | undefined;
  let aiCapture: { precheckModel: string; buildModel: string; judgeModel: string; monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint; buildMonthlyBudgetMicroUsd: bigint };
  const leaseOf = (subject: string, ttlMs?: number): AiLease => ({ subject, ...(ttlMs === undefined ? {} : { ttlMs }), renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) });
  const untouched = () => { expect(acquire).not.toHaveBeenCalled(); expect(mock.count).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled(); };

  beforeEach(() => {
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 100 });
    mock.final.mockResolvedValue(answer);
    acquire = vi.fn(async (subject: string, options?: { ttlSeconds?: number }) => leaseOf(subject, (options?.ttlSeconds ?? 120) * 1000));
    record = vi.fn().mockResolvedValue('call1');
    spent = { app: 0n, capture: 0n, build: 0n, vendor: 0n };
    holdBuildRead = undefined;
    const ai = { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120 };
    aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 200_000_000n, vendorMonthlyBudgetMicroUsd: 20_000_000n, buildMonthlyBudgetMicroUsd: 160_000_000n };
    const monthlySpendMicroUsd = vi.fn(async (scope?: { features: readonly AiFeature[] }) => {
      if (!scope) return spent.app;
      if (scope.features !== AI_CAPTURE_BUILD_FEATURES) return spent.capture;
      const [value, hold] = [spent.build, holdBuildRead];
      holdBuildRead = undefined;
      await hold?.();
      return value;
    });
    client = new AiClient({ ai, aiCapture } as unknown as AppConfigService,
      { record, monthlySpendMicroUsd, vendorMonthlySpendMicroUsd: vi.fn(async () => spent.vendor) } as unknown as AiUsageService,
      { acquire } as unknown as AiLeaseService);
  });

  describe('lease TTL per scope', () => {
    it('the scopes: judge on the global TTL, build on 400 s; no scope is the global TTL', () => {
      expect(AI_LEASE_SCOPES).toEqual({ judge: { features: ['capture-judge'], ttlSeconds: null }, refine: { features: ['capture-refine'], ttlSeconds: null },
        build: { features: ['capture-build', 'capture-review'], ttlSeconds: 400 } });
      expect([leaseTtlSecondsOf(undefined, 120), leaseTtlSecondsOf('judge', 120), leaseTtlSecondsOf('build', 120), leaseTtlSecondsOf('build', 900)]).toEqual([120, 120, 400, 400]);
    });
    it('a build call takes `vendor:<id>:build` with a TTL of 400 s; a judge call takes its lease exactly as before (no TTL argument)', async () => {
      await client.generate(build(V1));
      await client.generate(judge(V1));
      expect(acquire.mock.calls).toEqual([[`vendor:${V1}:build`, { ttlSeconds: 400 }], [`vendor:${V1}:judge`]]);
    });
    it('the deadline is held to the scope: 365 s and 395 s pass under `build` while the global TTL is 120 s; 395 001 ms does not', async () => {
      await expect(client.generate(build(V1, { timeoutMs: 365_000 }))).resolves.toMatchObject({ data: { value: 1 } });
      await expect(client.generate(build(V1, { timeoutMs: 395_000 }))).resolves.toMatchObject({ data: { value: 1 } });
      acquire.mockClear(); mock.count.mockClear(); mock.stream.mockClear();
      await expect(client.generate(build(V1, { timeoutMs: 395_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      untouched();
    });
    it('the global TTL still binds every other call: a judge and a pre-check are refused above 115 s', async () => {
      const precheck = { feature: 'capture-precheck', maxTokens: 2048, leaseScope: undefined } as const;
      await expect(client.generate(judge(V1, { timeoutMs: 115_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate(judge(V1, { ...precheck, timeoutMs: 115_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      untouched();
      await expect(client.generate(judge(V1, { ...precheck, timeoutMs: 115_000 }))).resolves.toMatchObject({ data: { value: 1 } });
      expect(acquire.mock.calls).toEqual([[`vendor:${V1}`]]);
    });
    it('a build call without the `build` scope is refused: it may never take the plain vendor lease a pre-check needs', async () => {
      for (const feature of ['capture-build', 'capture-review'] as const) {
        await expect(client.generate(build(V1, { feature, maxTokens: 12_000, timeoutMs: 100_000, leaseScope: undefined }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
        await expect(client.generate(build(V1, { feature, maxTokens: 12_000, timeoutMs: 100_000, leaseScope: undefined, lease: leaseOf(`vendor:${V1}`, 400_000) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      untouched();
    });
    it('a caller-owned lease is held to the TTL it was taken with, not to the scope', async () => {
      const short = leaseOf(`vendor:${V1}:build`, 120_000);
      await expect(client.generate(build(V1, { lease: short }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(short.renew).not.toHaveBeenCalled();
      const long = leaseOf(`vendor:${V1}:build`, 400_000);
      await expect(client.generate(build(V1, { lease: long }))).resolves.toMatchObject({ data: { value: 1 } });
      expect(long.renew).toHaveBeenCalledOnce();
      // A caller-owned lease must carry the scoped subject, as for the judge.
      await expect(client.generate(build(V1, { lease: leaseOf(`vendor:${V1}`, 400_000) }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      expect(acquire).not.toHaveBeenCalled();
      expect(mock.count).toHaveBeenCalledOnce();
    });
    it.each([
      ['`build` on the judge', judge(V1, { leaseScope: 'build' })],
      ['`build` on the pre-check', judge(V1, { feature: 'capture-precheck', maxTokens: 2048, leaseScope: 'build' })],
      ['`judge` on a build', build(V1, { leaseScope: 'judge', timeoutMs: 100_000 })],
      ['an inherited property name as a scope', build(V1, { leaseScope: 'toString' as never })],
    ])('%s is AI_REQUEST_INVALID before any lease or SDK call', async (_name, request) => {
      await expect(client.generate(request)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      untouched();
    });
    it('`capture-review` may use the build scope too (the build ceiling covers both features)', async () => {
      await client.generate(build(V1, { feature: 'capture-review', maxTokens: 24_000 }));
      expect(acquire.mock.calls).toEqual([[`vendor:${V1}:build`, { ttlSeconds: 400 }]]);
    });
  });

  describe('output caps', () => {
    it('capture-build admits 32 000 and refuses 32 001; capture-review stays at 24 000; the tasks ask for 14 000 or 32 000', async () => {
      expect(AI_TOKEN_CAPS['capture-build']).toBe(32_000);
      await client.generate(build(V1, { maxTokens: 32_000 }));
      expect(mock.stream.mock.calls[0]![0]).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 32_000 });
      await expect(client.generate(build(V1, { maxTokens: 32_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate(build(V1, { feature: 'capture-review', maxTokens: 24_001 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await client.generate(build(V1, PHOTO_MODEL_CALL_LIMITS.draft));
      // The draft's limits since part 7 (part 4's measurement): 14 000 tokens within 173 s, under the build lease.
      expect(mock.stream.mock.calls[1]![0]).toMatchObject({ max_tokens: 14_000 });
    });
    it('one worst case of a build on Opus is 1.04 USD (80 000 tokens written to the cache 0.40 + 32 000 of output 0.64)', () => {
      expect(opus(0, 80_000)).toBe(400_000n);
      expect(opus(32_000, 0)).toBe(640_000n);
      expect(BUILD_WORST).toBe(1_040_000n);
    });
  });

  describe('the build ceiling', () => {
    it('0 (the default) turns the build features off before any lease or SDK call; a judgement still passes', async () => {
      aiCapture.buildMonthlyBudgetMicroUsd = 0n;
      await expect(client.generate(build(V1))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      await expect(client.generate(build(V1, { feature: 'capture-review', maxTokens: 24_000 }))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      untouched();
      await expect(client.generate(judge(V1))).resolves.toMatchObject({ data: { value: 1 } });
    });
    it('a missing build ceiling is off too (fails closed), and the judge does not read it', async () => {
      delete (aiCapture as Partial<typeof aiCapture>).buildMonthlyBudgetMicroUsd;
      await expect(client.generate(build(V1))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      untouched();
      await expect(client.generate(judge(V1))).resolves.toMatchObject({ data: { value: 1 } });
    });
    it('builds stop at their ceiling while a judgement still passes', async () => {
      mock.count.mockResolvedValue({ input_tokens: 0 });
      // The build features have spent their ceiling less one micro-USD short of a build's reserve; capture as a whole has room.
      spent.build = aiCapture.buildMonthlyBudgetMicroUsd - BUILD_RESERVE + 1n;
      spent.capture = spent.build; spent.app = spent.build;
      await expect(client.generate(build(V1))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).not.toHaveBeenCalled();
      await expect(client.generate(judge(V1))).resolves.toMatchObject({ data: { value: 1 } });
      // One micro-USD less of build spend and the build passes its first check.
      spent.build -= 1n;
      await expect(client.generate(build(V1))).resolves.toMatchObject({ data: { value: 1 } });
    });
    it('is checked again after the count, with the counted prompt as a cache write', async () => {
      mock.count.mockResolvedValue({ input_tokens: 80_000 });
      spent.build = aiCapture.buildMonthlyBudgetMicroUsd - BUILD_WORST + 1n;
      await expect(client.generate(build(V1))).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).toHaveBeenCalledOnce();
      expect(mock.stream).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect([client.captureReserves.totalMicroUsd, client.captureReserves.buildMicroUsd]).toEqual([0n, 0n]);
    });
    it('build reserves in flight count: of two vendors\' builds against a ceiling that fits one, the second is refused; a judge is not', async () => {
      aiCapture.buildMonthlyBudgetMicroUsd = 2n * BUILD_RESERVE - 1n;
      let open!: () => void;
      mock.count.mockImplementationOnce(() => new Promise((resolve) => { open = () => resolve({ input_tokens: 0 }); }));
      const first = settle(client.generate(build(V1)));
      await vi.waitFor(() => expect(open).toBeTypeOf('function'));
      expect([client.captureReserves.totalMicroUsd, client.captureReserves.buildMicroUsd]).toEqual([BUILD_RESERVE, BUILD_RESERVE]);
      expect(await settle(client.generate(build(V2)))).toBe('AI_BUDGET_EXCEEDED');
      expect(mock.count).toHaveBeenCalledTimes(1);
      // A judge's reserve is not a build reserve: it passes, and leaves the build tally alone.
      expect(await settle(client.generate(judge(V2)))).toBe('resolved');
      expect(client.captureReserves.buildMicroUsd).toBe(BUILD_RESERVE);
      open();
      expect(await first).toBe('resolved');
      expect([client.captureReserves.totalMicroUsd, client.captureReserves.buildMicroUsd, client.captureReserves.vendorCount]).toEqual([0n, 0n, 0]);
    });
    it('review 2: only build reserves count against the build ceiling: with a judge in flight, a ceiling that fits exactly one build admits it', async () => {
      mock.count.mockResolvedValue({ input_tokens: 0 });
      aiCapture.buildMonthlyBudgetMicroUsd = BUILD_RESERVE;
      let open!: () => void;
      mock.final.mockImplementationOnce(() => new Promise((resolve) => { open = () => resolve(answer); }));
      const first = settle(client.generate(judge(V2)));
      await vi.waitFor(() => expect(open).toBeTypeOf('function'));
      expect(client.captureReserves.totalMicroUsd).toBeGreaterThan(0n);
      expect(client.captureReserves.buildMicroUsd).toBe(0n);
      expect(await settle(client.generate(build(V1)))).toBe('resolved');
      open();
      expect(await first).toBe('resolved');
    });
    it('review 2: in the look-ahead a non-build reserve in flight does not cross the build ceiling', async () => {
      spent.build = aiCapture.buildMonthlyBudgetMicroUsd - BUILD_WORST;
      client.captureReserves.shift(V2, 0n, 500_000n);
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toMatchObject({ build: false });
      client.captureReserves.shift(V2, 0n, 1n, true);
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toMatchObject({ build: true });
    });
    it('review 3: the look-ahead reads a missing build ceiling as 0, as `generate` does', async () => {
      delete (aiCapture as Partial<typeof aiCapture>).buildMonthlyBudgetMicroUsd;
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toEqual({ app: false, capture: false, vendor: false, build: true });
      expect(await client.captureCeilings('capture-judge', V1, 6000)).toEqual({ app: false, capture: false, vendor: false, build: false });
    });
    it('review 1: a reserve released while another check is between its reads and its comparison still counts in that comparison', async () => {
      // The build ceiling fits one build's reserve, not two. A is in flight; B reads the spend before A's row exists.
      mock.count.mockResolvedValue({ input_tokens: 0 });
      aiCapture.buildMonthlyBudgetMicroUsd = 2n * BUILD_RESERVE - 1n;
      let finishA!: () => void;
      mock.final.mockImplementationOnce(() => new Promise((resolve) => { finishA = () => resolve(answer); }));
      // A's ledger row: from then on the recorded spend holds what A cost (here: its whole reserve).
      record.mockImplementationOnce(async () => { spent.build += BUILD_RESERVE; spent.capture += BUILD_RESERVE; spent.app += BUILD_RESERVE; return 'callA'; });
      const a = settle(client.generate(build(V1)));
      await vi.waitFor(() => expect(finishA).toBeTypeOf('function'));
      let compareB!: () => void;
      holdBuildRead = () => new Promise<void>((resolve) => { compareB = resolve; });
      const b = settle(client.generate(build(V2)));
      await vi.waitFor(() => expect(compareB).toBeTypeOf('function'));
      // A writes its row and releases its reserve while B still holds spend sums from before the row.
      finishA();
      expect(await a).toBe('resolved');
      expect(record).toHaveBeenCalledOnce();
      // Held for B: A is in neither B's sums nor, without the hold, the reserves.
      expect(client.captureReserves.buildMicroUsd).toBe(BUILD_RESERVE);
      compareB();
      expect(await b).toBe('AI_BUDGET_EXCEEDED');
      // Once B has compared, the held release is applied and nothing is left behind.
      expect([client.captureReserves.totalMicroUsd, client.captureReserves.buildMicroUsd, client.captureReserves.vendorCount]).toEqual([0n, 0n, 0]);
      // The next check sees A in the recorded spend alone: the same build is still refused, on the row this time.
      expect(await settle(client.generate(build(V2)))).toBe('AI_BUDGET_EXCEEDED');
      spent.build = 0n;
      expect(await settle(client.generate(build(V2)))).toBe('resolved');
    });
    it('review 1: releases are held for the look-ahead and for overlapping checks alike, and applied when the last one ends', () => {
      const reserves = client.captureReserves;
      reserves.shift(V1, 0n, 10n, true);
      reserves.beginCheck(); reserves.beginCheck();
      reserves.release(V1, 10n, true);
      reserves.endCheck();
      expect([reserves.totalMicroUsd, reserves.buildMicroUsd, reserves.vendorMicroUsd(V1)]).toEqual([10n, 10n, 10n]);
      reserves.endCheck();
      expect([reserves.totalMicroUsd, reserves.buildMicroUsd, reserves.vendorCount]).toEqual([0n, 0n, 0]);
      reserves.shift(V1, 0n, 5n);
      reserves.release(V1, 5n);
      expect(reserves.totalMicroUsd).toBe(0n);
    });
    it('the look-ahead names the build ceiling for a build feature only', async () => {
      const none = { app: false, capture: false, vendor: false, build: false };
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toEqual(none);
      spent.build = aiCapture.buildMonthlyBudgetMicroUsd - BUILD_WORST + 1n;
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toEqual({ ...none, build: true });
      expect(await client.captureCeilings('capture-review', V1, 24_000)).toEqual({ ...none, build: opus(24_000, 80_000) > BUILD_WORST - 1n });
      expect(await client.captureCeilings('capture-judge', V1, 6000)).toEqual(none);
      // A build reserve in flight crosses it as recorded spend does.
      spent.build -= 1n;
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toEqual(none);
      client.captureReserves.shift(V2, 0n, 1n, true);
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toEqual({ ...none, build: true });
      expect(acquire).not.toHaveBeenCalled();
      expect(mock.count).not.toHaveBeenCalled();
    });
    it('the vendor ceiling of 20 USD admits a worst-case build while the vendor has spent up to 18.96 USD', async () => {
      spent.vendor = 20_000_000n - BUILD_WORST;
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toMatchObject({ vendor: false });
      spent.vendor += 1n;
      expect(await client.captureCeilings('capture-build', V1, 32_000)).toMatchObject({ vendor: true });
    });
  });

  describe('one ledger operation per run', () => {
    it('every call of a run is recorded under `pm-<runId>`, a timed-out one at its worst case', async () => {
      expect(photoModelOperationId('run1')).toBe('pm-run1');
      await client.generate(build(V1, PHOTO_MODEL_CALL_LIMITS.draft));
      mock.count.mockResolvedValue({ input_tokens: 80_000 });
      mock.final.mockRejectedValueOnce(new (mock.errors as Record<string, new () => Error>).APIConnectionTimeoutError!());
      await expect(client.generate(build(V1))).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
      const rows = record.mock.calls.map(([row]) => row as { operationId: string; vendorId: string; feature: string; outcome: string; estimatedCostMicroUsd?: bigint });
      expect(rows.map((row) => [row.operationId, row.vendorId, row.feature, row.outcome])).toEqual([
        ['pm-run1', V1, 'capture-build', 'success'], ['pm-run1', V1, 'capture-build', 'provider_error'],
      ]);
      expect(rows[1]!.estimatedCostMicroUsd).toBe(BUILD_WORST);
    });
  });

  describe('OC-10a part 8: the frame call as the runner sends it', () => {
    it('FRAME_SCHEMA as structured output, twelve JPEG photos, the PNG map and a correction image, effort high, the frame\'s limits: accepted and sent as such', async () => {
      const png: AiImageBlock = { type: 'image', mediaType: 'image/png', data: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString('base64') };
      const content: Call['messages'][number]['content'][number][] = [];
      for (let index = 0; index < 12; index++) content.push({ type: 'text', text: `Photo ${index}` }, { ...jpeg, ...(index === 11 ? { cache: true as const } : {}) });
      content.push({ type: 'text', text: 'The map of the landmarks' }, png, { type: 'text', text: 'Correction 1' }, { ...jpeg, cache: true }, { type: 'text', text: 'Task: write the frame' });
      mock.final.mockResolvedValueOnce({ ...answer, content: [{ type: 'text', text: JSON.stringify({ topology: 't', joints: [], bars: [], questions: [], uncertain: [] }) }] });
      const frame = {
        ...build(V1), schema: FRAME_SCHEMA as Record<string, unknown>, messages: [{ role: 'user' as const, content }],
        parse: (json: unknown) => json as { value: number },
      };
      await expect(client.generate(frame)).resolves.toMatchObject({ data: { topology: 't', bars: [] } });
      const [body] = mock.stream.mock.calls[0]! as [{ max_tokens: number; output_config: { effort: string; format?: { type: string; schema: unknown } }; messages: { content: { type: string; source?: { media_type: string } }[] }[] }];
      expect(body.max_tokens).toBe(32_000);
      expect(body.output_config).toEqual({ format: { type: 'json_schema', schema: FRAME_SCHEMA }, effort: 'high' });
      expect(body.messages[0]!.content.filter((block) => block.type === 'image').map((block) => block.source!.media_type)).toEqual([...Array(12).fill('image/jpeg'), 'image/png', 'image/jpeg']);
    });
  });
});
