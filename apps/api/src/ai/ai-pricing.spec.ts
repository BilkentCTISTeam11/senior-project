import { describe, expect, it } from 'vitest';
import { AI_EXISTING_FEATURE_MODELS, AI_MODEL_APPROVED_FEATURES, AI_PRICED_MODELS, AI_PRICED_NOT_APPROVED, AI_PRICES, AI_PRICING_VERSION, aiCostMicroUsd, assertAiModelPriced, assertAiModelUsableForCapture, isAiModelUsable } from './ai-pricing';
import { AI_CONVERSE_MODELS } from './ai.types';

describe('AI token pricing', () => {
  const cost = (inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0) =>
    aiCostMicroUsd('claude-haiku-5-5', {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    });
  it('prices uncached tokens, caches and rounds the final sum only', () => {
    expect(cost()).toBe(0n);
    expect(cost(1)).toBe(1n);
    expect(cost(1, 1, 1, 1)).toBe(1n);
    expect(cost(1000, 1000, 1000, 1000)).toBe(735n);
  });
  it('uses all prompt classes for the 100K boundary', () => {
    expect(cost(0, 1000, 50_000, 50_000)).toBe(7250n);
    expect(cost(1, 1000, 50_000, 50_000)).toBe(36251n);
  });
  it('prices Sonnet 5.5 standard rates including the 0.05x cache read ($0.10/MTok, re-read 2026-12-14) across the full context', () => {
    expect(
      aiCostMicroUsd('claude-sonnet-5-5', {
        inputTokens: 1000,
        outputTokens: 1000,
        cacheReadTokens: 1000,
        cacheWriteTokens: 1000,
      }),
    ).toBe(14600n);
    expect(
      aiCostMicroUsd('claude-sonnet-5-5', {
        inputTokens: 100001,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(200002n);
  });
  it('refuses unknown models and invalid usage', () => {
    expect(() =>
      aiCostMicroUsd('unknown', {
        inputTokens: 1,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toThrow('AI_MODEL_UNPRICED');
    for (const n of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => cost(n)).toThrow('AI_ACCOUNTING_FAILED');
    }
  });
  it('prices Opus standard tokens and caches with the same rates beyond 100K', () => {
    expect(
      aiCostMicroUsd('claude-opus-5-5', {
        inputTokens: 1000,
        outputTokens: 1000,
        cacheReadTokens: 1000,
        cacheWriteTokens: 1000,
      }),
    ).toBe(29200n);
    expect(
      aiCostMicroUsd('claude-opus-5-5', {
        inputTokens: 100001,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(400004n);
  });
  it('OC-04: prices Opus 5.5 at USD/M 4 input, 20 output, 5 cache write, 0.20 cache read, with no long tier', () => {
    const opus = (inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0) =>
      aiCostMicroUsd('claude-opus-5-5', { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
    expect(opus(1_000_000)).toBe(4_000_000n);
    expect(opus(0, 1_000_000)).toBe(20_000_000n);
    expect(opus(0, 0, 1_000_000)).toBe(200_000n);
    expect(opus(0, 0, 0, 1_000_000)).toBe(5_000_000n);
    expect(opus(1000, 1000, 1000, 1000)).toBe(29_200n);
    expect(opus(1, 0, 1)).toBe(5n); // 4.2 rounded up once
    // The capture-build worst case: an 80K prompt as a cache write plus 24 000 output tokens.
    expect(opus(0, 24_000, 0, 80_000)).toBe(880_000n);
    // Above 100K prompt tokens the rate is unchanged (long = short).
    expect(opus(0, 1000, 50_000, 50_001)).toBe(opus(0, 1000, 50_000, 50_000) + 5n);
    // Haiku unchanged.
    expect(cost(1000, 1000, 1000, 1000)).toBe(735n);
  });
  it('OC-04: the version names the price table date, and the priced models are Haiku 5.5, and Opus and Sonnet 5.5 and 5.6', () => {
    expect(AI_PRICING_VERSION).toBe('price-table-2026-11-03+sonnet-5-5-2026-12-14+opus-sonnet-5-6-2026-12-21');
    expect([...AI_PRICED_MODELS].sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6']);
  });
  it('OC-31: 5.6 costs what 5.5 does; the 5.5 rows still price old rows, and no capture feature may run on 5.5', () => {
    expect(AI_PRICES['claude-opus-5-6']).toEqual(AI_PRICES['claude-opus-5-5']);
    expect(AI_PRICES['claude-sonnet-5-6']).toEqual(AI_PRICES['claude-sonnet-5-5']);
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5'] as const) {
      expect(aiCostMicroUsd(model, { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeGreaterThan(0n);
      for (const feature of [undefined, 'capture-build', 'capture-review', 'capture-precheck', 'capture-judge', 'capture-refine'] as const) expect(isAiModelUsable(model, feature)).toBe(false);
      expect(AI_CONVERSE_MODELS).not.toContain(model);
    }
  });
  it('OC-12 + P0 merge: Sonnet 5.6 is priced at the official rates (USD/M 2 input, 10 output, 2.50 cache write, 0.10 cache read), usable by chat, not approved for capture', () => {
    const rates = { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n };
    expect(AI_PRICES['claude-sonnet-5-6']).toEqual({ short: rates, long: rates });
    expect(AI_PRICED_NOT_APPROVED).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6']);
    expect(isAiModelUsable('claude-sonnet-5-6')).toBe(false);
    expect(isAiModelUsable('claude-haiku-5-5')).toBe(true);
    expect(isAiModelUsable('claude-opus-5-6')).toBe(true);
    expect(AI_EXISTING_FEATURE_MODELS).not.toContain('claude-sonnet-5-6');
    // Chat prices it; a capture call fails closed before anything is reserved or sent.
    // OC-17 (owner 2026-12-13): approved for the photo model's script agent and its reviewer only, and only when asked with the feature.
    expect(AI_MODEL_APPROVED_FEATURES).toEqual({ 'claude-sonnet-5-6': ['capture-build', 'capture-review'] });
    expect(isAiModelUsable('claude-sonnet-5-6', 'capture-build')).toBe(true);
    expect(isAiModelUsable('claude-sonnet-5-6', 'capture-review')).toBe(true);
    for (const feature of ['capture-precheck', 'capture-judge', 'capture-refine', 'brief', 'room', 'selection', 'relations', 'layout-repair', 'notes', 'existing'] as const) {
      expect(isAiModelUsable('claude-sonnet-5-6', feature)).toBe(false);
      expect(() => assertAiModelUsableForCapture('claude-sonnet-5-6', feature)).toThrow('AI_MODEL_UNPRICED');
    }
    // Without a feature (a capture model setting, every capture `generate` call) it still fails closed before any call.
    expect(() => assertAiModelUsableForCapture('claude-sonnet-5-6')).toThrow('AI_MODEL_UNPRICED');
    expect(() => assertAiModelUsableForCapture('claude-sonnet-5-6', 'capture-build')).not.toThrow();
    expect(() => assertAiModelUsableForCapture('claude-unknown', 'capture-build')).toThrow('AI_MODEL_UNPRICED');
    // P0 merge: main's chat asks only whether it is priced.
    expect(() => assertAiModelPriced('claude-sonnet-5-6')).not.toThrow();
    expect(() => assertAiModelPriced('claude-unknown')).toThrow('AI_MODEL_UNPRICED');
    // OC-17: a call that did run on it is always priced for its ledger row (approval is decided before the call, not here).
    expect(aiCostMicroUsd('claude-sonnet-5-6', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(2_000_000n);
    expect(() => aiCostMicroUsd('claude-unknown', { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toThrow('AI_MODEL_UNPRICED');
  });
  it('OC-04: the existing features may run only on the models priced before OC-04 (Haiku 5.5)', () => {
    expect(AI_EXISTING_FEATURE_MODELS).toEqual(['claude-haiku-5-5']);
  });
});
