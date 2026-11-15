import { AiError } from './ai.errors';
import type { AiUsage } from './ai.types';

/** Names the date of the price table the rates come from (not a model). Written to every ledger row; never read. */
export const AI_PRICING_VERSION = 'price-table-2026-11-03';
/**
 * Rates are thousandths of a micro-USD per token, i.e. USD per million tokens x 1000. Cache writes are the five-minute rate.
 *
 * OC-04: pricing a model here does not let the existing features use it. They run only on AI_EXISTING_FEATURE_MODELS; any other
 * `AI_MODEL` (Opus included) fails closed with AI_MODEL_UNPRICED at call time, as before Opus was priced. The capture model
 * settings may name any model here; an unlisted one fails that capture call with AI_MODEL_UNPRICED. No server-side fallback
 * model is enabled anywhere: the ledger prices a call by the model it requested.
 */
export const AI_PRICES = {
  'claude-haiku-5-5': {
    short: { input: 100n, output: 500n, cacheWrite: 125n, cacheRead: 10n },
    long: { input: 500n, output: 2500n, cacheWrite: 625n, cacheRead: 50n },
  },
  // OC-04: USD/M 4 input, 20 output, 5 cache write (5 min), 0.20 cache read; the price table cached on 2026-11-03.
  'claude-opus-5-5': {
    short: { input: 4000n, output: 20000n, cacheWrite: 5000n, cacheRead: 200n },
    // The table lists no long-context tier for Opus 5.5, so `long` equals `short` (and the 80K prompt limit never reaches it).
    long: { input: 4000n, output: 20000n, cacheWrite: 5000n, cacheRead: 200n },
  },
} as const;
export type AiPricedModel = keyof typeof AI_PRICES;
export const AI_PRICED_MODELS = Object.keys(AI_PRICES) as [AiPricedModel, ...AiPricedModel[]];
/** The models the existing (non-capture) features may run on: the ones priced before OC-04. `AI_MODEL` must be one of them. */
export const AI_EXISTING_FEATURE_MODELS: readonly AiPricedModel[] = ['claude-haiku-5-5'];

export function isAiModelPriced(model: string): model is AiPricedModel {
  return Object.hasOwn(AI_PRICES, model);
}

export function assertAiModelPriced(model: string): asserts model is AiPricedModel {
  if (!isAiModelPriced(model)) throw new AiError('AI_MODEL_UNPRICED');
}

/** Round only the final total. */
export function aiCostMicroUsd(model: string, usage: AiUsage): bigint {
  assertAiModelPriced(model);
  for (const value of Object.values(usage)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new AiError('AI_ACCOUNTING_FAILED');
  }
  const prompt = BigInt(usage.inputTokens) + BigInt(usage.cacheReadTokens) + BigInt(usage.cacheWriteTokens);
  const rates = AI_PRICES[model][prompt > 100_000n ? 'long' : 'short'];
  const total = BigInt(usage.inputTokens) * rates.input + BigInt(usage.outputTokens) * rates.output
    + BigInt(usage.cacheWriteTokens) * rates.cacheWrite + BigInt(usage.cacheReadTokens) * rates.cacheRead;
  return (total + 999n) / 1000n;
}
