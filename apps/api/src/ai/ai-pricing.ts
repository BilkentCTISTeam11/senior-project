import { AiError } from './ai.errors';
import type { AiUsage } from './ai.types';

export const AI_PRICING_VERSION = 'haiku-sonnet-opus-5-5-2026-11-09';
// Anthropic first-party global standard rates, verified 2026-11-09:
// https://platform.claude.com/docs/en/about-claude/pricing (5-minute cache writes).
export const AI_PRICES = {
  'claude-opus-5-5': {
    short: { input: 4000n, output: 20000n, cacheWrite: 5000n, cacheRead: 200n },
    long: { input: 4000n, output: 20000n, cacheWrite: 5000n, cacheRead: 200n },
  },
  'claude-sonnet-5-5': {
    short: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 200n },
    long: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 200n },
  },
  // Haiku cache-read rates (10n/50n) are not verified against the pricing page; re-check before relying on them.
  'claude-haiku-5-5': {
    short: { input: 100n, output: 500n, cacheWrite: 125n, cacheRead: 10n },
    long: { input: 500n, output: 2500n, cacheWrite: 625n, cacheRead: 50n },
  },
} as const;

export function assertAiModelPriced(model: string): asserts model is keyof typeof AI_PRICES {
  if (!Object.hasOwn(AI_PRICES, model)) throw new AiError('AI_MODEL_UNPRICED');
}

/** Rates are thousandths of a micro-USD per token. Round only the final total. */
export function aiCostMicroUsd(model: string, usage: AiUsage): bigint {
  assertAiModelPriced(model);
  for (const value of Object.values(usage)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new AiError('AI_ACCOUNTING_FAILED');
  }
  const prompt =
    BigInt(usage.inputTokens) + BigInt(usage.cacheReadTokens) + BigInt(usage.cacheWriteTokens);
  const rates = AI_PRICES[model][prompt > 100_000n ? 'long' : 'short'];
  const total =
    BigInt(usage.inputTokens) * rates.input +
    BigInt(usage.outputTokens) * rates.output +
    BigInt(usage.cacheWriteTokens) * rates.cacheWrite +
    BigInt(usage.cacheReadTokens) * rates.cacheRead;
  return (total + 999n) / 1000n;
}
