import { describe, expect, it, vi } from 'vitest';
import { AiError, AiInvalidOutputError } from '../ai.errors';
import type { AiRequest } from '../ai.types';
import { DEFAULT_OPTIONS, StageRunner, type Clock, type PipelineOptions } from './stage-runner';

/** AI-15: the best-effort call the designer notes use (StageRunner.runBestEffort). */
describe('StageRunner.runBestEffort', () => {
  const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
  const spec = {
    feature: 'notes' as const, effort: 'low' as const, firstMaxTokens: 512, typicalInputTokens: 2000,
    systemPrefix: 'p', schema: { type: 'object' }, messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'x' }] }],
    parse: (json: unknown) => json as { notes: string[] },
  };
  const setup = (opts: { now?: number; spent?: bigint; options?: Partial<PipelineOptions>; answer?: () => unknown } = {}) => {
    let now = opts.now ?? 0;
    const clock: Clock = { now: () => now, signal: () => new AbortController().signal };
    const requests: AiRequest<unknown>[] = [];
    const ai = {
      generate: vi.fn(async (request: AiRequest<unknown>) => {
        requests.push(request);
        const out = opts.answer ? opts.answer() : { notes: ['ok'] };
        if (out instanceof Error) throw out;
        return { data: out, callId: 'c', model: 'claude-haiku-5-5', durationMs: 1 };
      }),
    };
    const usage = { operationUsage: async () => ({ costMicroUsd: opts.spent ?? 0n }) as never };
    const runner = new StageRunner({ ai: ai as never, usage, model: 'claude-haiku-5-5' }, { userId: 'u1', operationId: 'prop-1', lease, startedAt: 0 }, { ...DEFAULT_OPTIONS, ...opts.options }, clock);
    return { runner, ai, requests, advance: (ms: number) => { now += ms; } };
  };
  const limits = { minMs: 6_000, capMs: 8_000 };

  it('makes one call capped at capMs, with its own signal, and does not count it against maxCalls', async () => {
    const { runner, requests } = setup();
    expect(await runner.runBestEffort(spec, limits)).toEqual({ notes: ['ok'] });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.timeoutMs).toBe(8_000);
    expect(requests[0]!.maxTokens).toBe(512);
    expect(requests[0]!.signal).toBeDefined();
    expect(runner.callCount).toBe(0);
  });

  it('the cap never exceeds what is left of the deadline', async () => {
    const { runner, requests } = setup({ now: DEFAULT_OPTIONS.deadlineMs - 7_000 });
    await runner.runBestEffort(spec, limits);
    expect(requests[0]!.timeoutMs).toBe(7_000);
  });

  it('is skipped below its own time floor, after a cut-off, and when the cost cap would be crossed', async () => {
    const late = setup({ now: DEFAULT_OPTIONS.deadlineMs - 5_999 });
    expect(await late.runner.runBestEffort(spec, limits)).toBeNull();
    expect(late.ai.generate).not.toHaveBeenCalled();

    const cut = setup();
    cut.runner.cancel();
    expect(await cut.runner.runBestEffort(spec, limits)).toBeNull();
    expect(cut.ai.generate).not.toHaveBeenCalled();

    const poor = setup({ spent: BigInt(DEFAULT_OPTIONS.costCapMicroUsd - 100) });
    expect(await poor.runner.runBestEffort(spec, limits)).toBeNull();
    expect(poor.ai.generate).not.toHaveBeenCalled();
  });

  it('runs even when the proposal used all of maxCalls', async () => {
    const { runner, ai } = setup({ options: { maxCalls: 0 } });
    expect(await runner.runBestEffort(spec, limits)).toEqual({ notes: ['ok'] });
    expect(ai.generate).toHaveBeenCalledTimes(1);
  });

  it('any error (AiError or not) is null, never a retry', async () => {
    for (const error of [new AiError('AI_TIMEOUT'), new AiInvalidOutputError(), new TypeError('boom')]) {
      const { runner, ai } = setup({ answer: () => error });
      expect(await runner.runBestEffort(spec, limits)).toBeNull();
      expect(ai.generate).toHaveBeenCalledTimes(1);
      expect(runner.retried).toBe(false);
    }
  });
});
