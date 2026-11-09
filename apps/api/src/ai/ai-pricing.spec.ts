import { describe, expect, it } from 'vitest';
import { aiCostMicroUsd } from './ai-pricing';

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
  it('prices Sonnet 5.5 standard rates including the 10% cache read ($0.20/MTok) across the full context', () => {
    expect(
      aiCostMicroUsd('claude-sonnet-5-5', {
        inputTokens: 1000,
        outputTokens: 1000,
        cacheReadTokens: 1000,
        cacheWriteTokens: 1000,
      }),
    ).toBe(14700n);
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
});
