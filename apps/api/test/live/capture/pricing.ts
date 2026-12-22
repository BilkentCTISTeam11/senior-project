/**
 * OC-01 spike only — what one call cost. Rates are USD per million tokens, from the Anthropic price table cached on
 * 2026-11-03; a five-minute cache write is taken as 1.25 × input. Production prices live in `src/ai/ai-pricing.ts`
 * (Haiku only until OC-04). Every call's raw token counts are stored next to its cost, so a cost can be recomputed.
 */
export const SPIKE_PRICES = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  'claude-opus-5-6': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
} as const;
export type SpikeModel = keyof typeof SPIKE_PRICES;

export const isSpikeModel = (model: string): model is SpikeModel => Object.hasOwn(SPIKE_PRICES, model);

export interface SpikeUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

/** Above this prompt size Haiku 5.5 charges five times its short-prompt rates (as `src/ai/ai-pricing.ts` has it). */
const LONG_PROMPT_TOKENS = 100_000;
const longFactor = (model: SpikeModel, promptTokens: number) => (model === 'claude-haiku-5-5' && promptTokens > LONG_PROMPT_TOKENS ? 5 : 1);

/** Micro-USD of one call (USD per million tokens × tokens). It never throws: a call that was billed must be booked. */
export function spikeCostMicroUsd(model: SpikeModel, usage: SpikeUsage): number {
  const rates = SPIKE_PRICES[model];
  const factor = longFactor(model, usage.inputTokens + usage.cacheWriteTokens + usage.cacheReadTokens);
  return Math.ceil(
    factor *
      (usage.inputTokens * rates.input +
        usage.outputTokens * rates.output +
        usage.cacheWriteTokens * rates.cacheWrite +
        usage.cacheReadTokens * rates.cacheRead),
  );
}

/** The most a call can cost: the whole prompt written to the cache, `maxTokens` generated. */
export function spikeWorstCaseMicroUsd(model: SpikeModel, promptTokens: number, maxTokens: number): number {
  const rates = SPIKE_PRICES[model];
  return Math.ceil(longFactor(model, promptTokens) * (promptTokens * rates.cacheWrite + maxTokens * rates.output));
}
