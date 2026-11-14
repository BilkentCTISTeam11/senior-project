import '../guard';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isSpikeModel, spikeCostMicroUsd, spikeWorstCaseMicroUsd } from './pricing';
import { jsonOf } from '../../../src/ai/ai-plain-json';
import { estimatePromptTokens } from '../../../src/photo-model/image-budget';
import { appendLedger, cellTotals, invocationMicroUsd, ledgerMicroUsd, readLedger, spendRefusal, type LedgerEntry } from './spend';

/**
 * The money rules of the OC-01 spike, without the network: nothing here calls a model or costs anything. It lives
 * under the live config so that it runs with the spike (`pnpm --filter @keyif/api test:ai-live -- test/live/capture`),
 * also when RUN_AI_LIVE is unset.
 */
describe('OC-01 spike spend rules (offline)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc01-spend-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
    at: '2026-11-13T00:00:00.000Z', run: 'run-1', product: 'table', cell: 'claude-opus-5-5', model: 'claude-opus-5-5', servedBy: 'claude-opus-5-5',
    role: 'review', round: 0, stop: 'end_turn', refusal: null, inputTokens: 1000, outputTokens: 2000, thinkingTokens: 500,
    cacheWriteTokens: 3000, cacheReadTokens: 4000, costMicroUsd: 60_000, ms: 12_000, ...over,
  });

  it('prices a call from its four token counts and never refuses to price one', () => {
    const million = { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    expect(spikeCostMicroUsd('claude-opus-5-5', million)).toBe(4_000_000);
    expect(spikeCostMicroUsd('claude-sonnet-5-5', { ...million, inputTokens: 0, outputTokens: 1_000_000 })).toBe(10_000_000);
    expect(spikeCostMicroUsd('claude-opus-5-5', { inputTokens: 1000, outputTokens: 2000, cacheWriteTokens: 3000, cacheReadTokens: 4000 })).toBe(4000 + 40_000 + 15_000 + 800);
    // Haiku above 100k prompt tokens is five times dearer; the short rate applies below.
    expect(spikeCostMicroUsd('claude-haiku-5-5', { inputTokens: 100_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 })).toBe(10_000);
    expect(spikeCostMicroUsd('claude-haiku-5-5', { inputTokens: 200_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 })).toBe(100_000);
    expect(isSpikeModel('claude-opus-5-5')).toBe(true);
    expect(isSpikeModel('some-other-model')).toBe(false);
  });

  it('reserves at least what a call of that size can cost', () => {
    const prompt = estimatePromptTokens({ textChars: 30_000, photos: 12, renders: 6 });
    expect(prompt).toBe(10_000 + 28_800 + 4_200 + 500);
    for (const model of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const) {
      const reserve = spikeWorstCaseMicroUsd(model, prompt, 24_000);
      // Any split of that prompt between plain, cache-write and cache-read input costs no more than the reserve.
      for (const usage of [
        { inputTokens: prompt, outputTokens: 24_000, cacheWriteTokens: 0, cacheReadTokens: 0 },
        { inputTokens: 0, outputTokens: 24_000, cacheWriteTokens: prompt, cacheReadTokens: 0 },
        { inputTokens: 5_000, outputTokens: 9_000, cacheWriteTokens: 0, cacheReadTokens: prompt - 5_000 },
      ]) expect(spikeCostMicroUsd(model, usage)).toBeLessThanOrEqual(reserve);
    }
  });

  it('refuses a call that could pass either limit, before it is sent', () => {
    const state = { ledgerMicroUsd: 29_000_000, capMicroUsd: 30_000_000, invocationMicroUsd: 1_000_000, invocationCapMicroUsd: 12_000_000, reserveMicroUsd: 700_000 };
    expect(spendRefusal(state)).toBeNull();
    expect(spendRefusal({ ...state, ledgerMicroUsd: 29_400_000 })).toMatch(/^spike cap reached: 29\.40 USD in the ledger, 0\.70 USD reserved/);
    expect(spendRefusal({ ...state, invocationMicroUsd: 11_400_000 })).toMatch(/^AI_LIVE_MAX_USD reached: 11\.40 USD in this run/);
    // The guard's default of 0.10 USD lets no call through at all: nothing is sent before the owner sets a limit.
    expect(spendRefusal({ ...state, invocationMicroUsd: 0, invocationCapMicroUsd: 100_000 })).toMatch(/^AI_LIVE_MAX_USD reached/);
    expect(spendRefusal({ ...state, capMicroUsd: 0, ledgerMicroUsd: 0 })).toMatch(/^spike cap reached/);
  });

  it('keeps a ledger that survives a torn line and sums one cell of one run', () => {
    const file = join(dir, 'nested', 'calls.jsonl');
    expect(readLedger(file)).toEqual([]);
    appendLedger(file, entry({}));
    appendLedger(file, entry({ role: 'referee', costMicroUsd: 40_000, ms: 3_000, thinkingTokens: null }));
    appendLedger(file, entry({ cell: 'claude-haiku-5-5', costMicroUsd: 1_000 }));
    appendLedger(file, entry({ run: 'run-2', costMicroUsd: 7_000 }));
    writeFileSync(file, `${'{"at":"torn'}`, { flag: 'a' });
    const ledger = readLedger(file);
    expect(ledger).toHaveLength(4);
    expect(ledgerMicroUsd(ledger)).toBe(108_000);
    expect(cellTotals(ledger, 'run-1', 'table', 'claude-opus-5-5')).toEqual({
      calls: 2, inputTokens: 16_000, outputTokens: 4000, thinkingTokens: 500, cacheReadTokens: 8000, costUsd: 0.1, seconds: 15,
    });
  });

  it('reads what the guard has counted in this invocation', () => {
    expect(invocationMicroUsd(undefined)).toBe(0);
    expect(invocationMicroUsd(join(dir, 'missing'))).toBe(0);
    const file = join(dir, 'spend.json');
    writeFileSync(file, '1234567');
    expect(invocationMicroUsd(file)).toBe(1_234_567);
    writeFileSync(file, 'garbage');
    expect(invocationMicroUsd(file)).toBe(0);
  });

  it('finds the JSON object in a plain-text answer', () => {
    expect(jsonOf('{"score": 80, "revised": null}')).toEqual({ score: 80, revised: null });
    expect(jsonOf('Here it is:\n```json\n{"a": {"b": [1, 2]}}\n```\nDone.')).toEqual({ a: { b: [1, 2] } });
    expect(jsonOf('no object here')).toBeNull();
    expect(jsonOf('{"cut": [1, 2')).toBeNull();
  });
});
