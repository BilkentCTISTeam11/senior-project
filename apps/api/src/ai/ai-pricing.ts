import { AiError } from './ai.errors';
import type { AiFeature, AiUsage } from './ai.types';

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
  // OC-12 (owner decision 2026-11-28, device test 5 design §9.9): USD/M 2 input, 10 output, 2.50 cache write (5 min), 0.10 cache
  // read. Source: https://platform.claude.com/docs/en/about-claude/pricing, read 2026-11-28 ("Claude Sonnet 5.5 | $2 / MTok |
  // $2.50 / MTok | $4 / MTok | $0.10 / MTok | $10 / MTok"). Priced only: no feature uses it, and no capture call may use it before it
  // is measured and the owner is asked.
  'claude-sonnet-5-5': {
    short: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n },
    // The page lists no long-context premium for Sonnet 5.5 (the full context window at standard pricing), so `long` equals `short`.
    long: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n },
  },
} as const;
export type AiPricedModel = keyof typeof AI_PRICES;
export const AI_PRICED_MODELS = Object.keys(AI_PRICES) as [AiPricedModel, ...AiPricedModel[]];
/** The models the existing (non-capture) features may run on: the ones priced before OC-04. `AI_MODEL` must be one of them. */
export const AI_EXISTING_FEATURE_MODELS: readonly AiPricedModel[] = ['claude-haiku-5-5'];

/**
 * OC-12 (owner decision 2026-11-28): priced from the official table but not approved in general: no model setting may name
 * it, and no call may run on it except for the features `AI_MODEL_APPROVED_FEATURES` lists for it.
 */
export const AI_PRICED_NOT_APPROVED: readonly AiPricedModel[] = ['claude-sonnet-5-5'];

/**
 * OC-17 (owner decision 2026-12-13): Sonnet 5.5 is approved for the photo model's script agent and its reviewer, and for
 * nothing else. The approval is per feature and is asked with the feature (`isAiModelUsable(model, feature)`); only
 * `AiClient.converse` asks it that way, with a model named per call. A model SETTING is still asked without a feature, so
 * `AI_CAPTURE_BUILD_MODEL` cannot name Sonnet and every `generate` call (the FAST photo model, the judge, the pre-check,
 * the existing features on Haiku) is exactly as before.
 */
export const AI_MODEL_APPROVED_FEATURES: Readonly<Partial<Record<AiPricedModel, readonly AiFeature[]>>> = {
  'claude-sonnet-5-5': ['capture-build', 'capture-review'],
};

/**
 * Priced and approved for use. Without a feature: what a model setting may name (approved in general). With one: also a
 * model approved for that feature only (`AI_MODEL_APPROVED_FEATURES`).
 */
export function isAiModelUsable(model: string, feature?: AiFeature): model is AiPricedModel {
  if (!isAiModelPriced(model)) return false;
  if (!AI_PRICED_NOT_APPROVED.includes(model)) return true;
  return feature !== undefined && (AI_MODEL_APPROVED_FEATURES[model] ?? []).includes(feature);
}

export function isAiModelPriced(model: string): model is AiPricedModel {
  return Object.hasOwn(AI_PRICES, model);
}

/**
 * OC-12: a priced model that is not approved (`AI_PRICED_NOT_APPROVED`) fails closed here too, before any call is reserved.
 * OC-17: with `feature`, a model approved for that feature passes (`AI_MODEL_APPROVED_FEATURES`).
 */
export function assertAiModelPriced(model: string, feature?: AiFeature): asserts model is AiPricedModel {
  if (!isAiModelUsable(model, feature)) throw new AiError('AI_MODEL_UNPRICED');
}

/**
 * Round only the final total. OC-17: any PRICED model is priced here, approved or not: whether a call may run on a model
 * is decided before the call (`assertAiModelPriced`), and a call that did run must always get its ledger row and its cost.
 */
export function aiCostMicroUsd(model: string, usage: AiUsage): bigint {
  if (!isAiModelPriced(model)) throw new AiError('AI_MODEL_UNPRICED');
  for (const value of Object.values(usage)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new AiError('AI_ACCOUNTING_FAILED');
  }
  const prompt = BigInt(usage.inputTokens) + BigInt(usage.cacheReadTokens) + BigInt(usage.cacheWriteTokens);
  const rates = AI_PRICES[model][prompt > 100_000n ? 'long' : 'short'];
  const total = BigInt(usage.inputTokens) * rates.input + BigInt(usage.outputTokens) * rates.output
    + BigInt(usage.cacheWriteTokens) * rates.cacheWrite + BigInt(usage.cacheReadTokens) * rates.cacheRead;
  return (total + 999n) / 1000n;
}
