import { AiError } from './ai.errors';
import type { AiUsage } from './ai.types';

/**
 * Names the price table the rates come from (not a model). Written to every ledger row; never read. Combined table after the
 * feat/ai-chat merge: main's 2026-11-03 table (Haiku 5.5, Opus 5.5) plus the Sonnet 5.5 row verified on 2026-11-09.
 */
export const AI_PRICING_VERSION = 'price-table-2026-11-03+sonnet-5-5-2026-11-09';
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
  // AI chat (balanced tier): USD/M 2 input, 10 output, 2.50 cache write (5 min), 0.20 cache read, verified 2026-11-09; no long tier.
  // P0 merge: the capture branch (OC-12, read 2026-11-28) had the cache read at 0.10 USD/M; main's 0.20 is kept because live chat
  // rows are already booked at it and the higher rate errs towards refusing. To be re-read on the pricing page (OC-17-P0 plan).
  'claude-sonnet-5-5': {
    short: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 200n },
    long: { input: 2000n, output: 10000n, cacheWrite: 2500n, cacheRead: 200n },
  },
} as const;
export type AiPricedModel = keyof typeof AI_PRICES;
export const AI_PRICED_MODELS = Object.keys(AI_PRICES) as [AiPricedModel, ...AiPricedModel[]];
/** The models the existing (non-capture, non-chat) features may run on: the ones priced before OC-04. `AI_MODEL` must be one of them. */
export const AI_EXISTING_FEATURE_MODELS: readonly AiPricedModel[] = ['claude-haiku-5-5'];

/**
 * OC-12 (owner decision 2026-11-28): priced from the official table but not approved for any CAPTURE call yet: no capture
 * setting may name it until it is measured and the owner says so. P0 merge: main's AI chat runs on Sonnet 5.5 (its balanced
 * tier), so the rule binds the capture settings and capture calls only; chat and enrichment keep `isAiModelPriced`.
 */
export const AI_PRICED_NOT_APPROVED: readonly AiPricedModel[] = ['claude-sonnet-5-5'];

/** Priced and approved for capture: what a capture model setting may name. */
export function isAiModelUsable(model: string): model is AiPricedModel {
  return isAiModelPriced(model) && !AI_PRICED_NOT_APPROVED.includes(model);
}

export function isAiModelPriced(model: string): model is AiPricedModel {
  return Object.hasOwn(AI_PRICES, model);
}

export function assertAiModelPriced(model: string): asserts model is AiPricedModel {
  if (!isAiModelPriced(model)) throw new AiError('AI_MODEL_UNPRICED');
}

/** OC-12: a capture call on a priced model that is not approved for capture (`AI_PRICED_NOT_APPROVED`) fails closed, before any reserve. */
export function assertAiModelUsableForCapture(model: string): asserts model is AiPricedModel {
  if (!isAiModelUsable(model)) throw new AiError('AI_MODEL_UNPRICED');
}

/** Round only the final total. */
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
