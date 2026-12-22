import { AiError } from './ai.errors';
import type { AiFeature, AiUsage } from './ai.types';

/**
 * Names the price table the rates come from (not a model). Written to every ledger row; never read. Combined table after the
 * feat/ai-chat merge: main's 2026-11-03 table (Haiku 5.5, Opus 5.5) plus the Sonnet 5.5 row, re-read on 2026-12-14 (P0 merge
 * review: the cache read is 0.10 USD/M, 0.05x the base input; the 2026-11-09 row had 0.20). OC-31: plus the Opus 5.6 and Sonnet 5.6
 * rows, read on 2026-12-21.
 */
export const AI_PRICING_VERSION = 'price-table-2026-11-03+sonnet-5-5-2026-12-14+opus-sonnet-5-6-2026-12-21';
/**
 * Rates are thousandths of a micro-USD per token, i.e. USD per million tokens x 1000. Cache writes are the five-minute rate.
 * Source: Anthropic first-party global standard rates, https://platform.claude.com/docs/en/about-claude/pricing.
 *
 * OC-04: pricing a model here does not let the existing features use it. They run only on AI_EXISTING_FEATURE_MODELS; any other
 * `AI_MODEL` (Opus and Sonnet included) fails closed with AI_MODEL_UNPRICED at call time, as before Opus was priced. The capture
 * model settings may name any model here; an unlisted one fails that capture call with AI_MODEL_UNPRICED. Chat
 * (`AiClient.streamChat`) likewise runs on its own configured tier models (AI_CHAT_MODEL_FAST/BALANCED/STRONG) when they are
 * priced here. No server-side fallback model is enabled anywhere: the ledger prices a call by the model it requested.
 */
export const AI_PRICES = {
  // Haiku cache-read rates (10n/50n) are not verified against the pricing page; re-check before relying on them.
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
  // AI chat (balanced tier): USD/M 2 input, 10 output, 2.50 cache write (5 min), 0.10 cache read; no long tier.
  // P0 merge review (re-read 2026-12-14 on https://platform.claude.com/docs/en/about-claude/pricing): "Claude Sonnet 5.5 |
  // $2 / MTok | $2.50 / MTok | $4 / MTok | $0.10 / MTok | $10 / MTok", footnote 2: cache hits on Opus 5.5 and Sonnet 5.5 at
  // 0.05x the base input. Main had 0.20 (verified 2026-11-09); chat rows booked before this release keep their recorded cost.
  'claude-sonnet-5-5': {
    short: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n },
    long: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n },
  },
  // OC-31 (read 2026-12-21 on the pricing page): "Claude Opus 5.6 | $4 | $5 | $8 | $0.20 | $20" and "Claude Sonnet 5.6 | $2 | $2.50 |
  // $4 | $0.10 | $10" per MTok (input, 5m write, 1h write, cache hit, output): the 5.5 rates, no long-context tier. The 5.5 rows
  // above stay for the chat, for old ledger rows and for the replay scripts; no capture call may use them (below).
  'claude-opus-5-6': {
    short: { input: 4000n, output: 20000n, cacheWrite: 5000n, cacheRead: 200n },
    long: { input: 4000n, output: 20000n, cacheWrite: 5000n, cacheRead: 200n },
  },
  'claude-sonnet-5-6': {
    short: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n },
    long: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 100n },
  },
} as const;
export type AiPricedModel = keyof typeof AI_PRICES;
export const AI_PRICED_MODELS = Object.keys(AI_PRICES) as [AiPricedModel, ...AiPricedModel[]];
/** The models the existing (non-capture, non-chat) features may run on: the ones priced before OC-04. `AI_MODEL` must be one of them. */
export const AI_EXISTING_FEATURE_MODELS: readonly AiPricedModel[] = ['claude-haiku-5-5'];

/**
 * OC-12 (owner decision 2026-11-28): priced from the official table but not approved for any CAPTURE call in general: no
 * capture model setting may name it, and no capture call may run on it except for the features `AI_MODEL_APPROVED_FEATURES`
 * lists for it. P0 merge: main's AI chat runs on Sonnet 5.5 (its balanced tier), so the rule binds the capture settings and
 * capture calls only; chat and enrichment keep `assertAiModelPriced`.
 * OC-31 (owner decision 2026-12-21): capture runs on Opus 5.6 and Sonnet 5.6; the 5.5 models are approved for no capture call.
 */
export const AI_PRICED_NOT_APPROVED: readonly AiPricedModel[] = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6'];

/**
 * OC-17 (owner decision 2026-12-13; Sonnet 5.6 since OC-31): Sonnet is approved for the photo model's script agent and its reviewer, and for
 * no other capture feature. The approval is per feature and is asked with the feature (`isAiModelUsable(model, feature)`);
 * only `AiClient.converse` asks it that way, with a model named per call. A capture model SETTING is still asked without a
 * feature, so `AI_CAPTURE_BUILD_MODEL` cannot name Sonnet and every capture `generate` call is exactly as before.
 */
export const AI_MODEL_APPROVED_FEATURES: Readonly<Partial<Record<AiPricedModel, readonly AiFeature[]>>> = {
  'claude-sonnet-5-6': ['capture-build', 'capture-review'],
};

/**
 * Priced and approved for capture use. Without a feature: what a capture model setting may name (approved in general).
 * With one: also a model approved for that feature only (`AI_MODEL_APPROVED_FEATURES`).
 */
export function isAiModelUsable(model: string, feature?: AiFeature): model is AiPricedModel {
  if (!isAiModelPriced(model)) return false;
  if (!AI_PRICED_NOT_APPROVED.includes(model)) return true;
  return feature !== undefined && (AI_MODEL_APPROVED_FEATURES[model] ?? []).includes(feature);
}

export function isAiModelPriced(model: string): model is AiPricedModel {
  return Object.hasOwn(AI_PRICES, model);
}

/** Priced at all (main's rule: chat and enrichment). Capture calls use `assertAiModelUsableForCapture` as well. */
export function assertAiModelPriced(model: string): asserts model is AiPricedModel {
  if (!isAiModelPriced(model)) throw new AiError('AI_MODEL_UNPRICED');
}

/**
 * OC-12: a capture call on a priced model that is not approved for capture (`AI_PRICED_NOT_APPROVED`) fails closed, before
 * any reserve. OC-17: with `feature`, a model approved for that feature passes (`AI_MODEL_APPROVED_FEATURES`).
 */
export function assertAiModelUsableForCapture(model: string, feature?: AiFeature): asserts model is AiPricedModel {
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
