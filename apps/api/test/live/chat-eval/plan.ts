import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { aiCostMicroUsd } from '../../../src/ai/ai-pricing';
import { parseEvalDatabaseUrl, assertCurrentDatabase } from '../eval/db-guard';

const tools = ['search_products', 'get_product', 'compare_products', 'vendor_locations', 'get_my_rooms', 'get_my_design', 'check_fit', 'propose_placement', 'propose_rearrange', 'propose_replace', 'propose_wall_finish', 'plan_budget', 'delegate', 'draft_inquiry', 'configure_modular', 'visual_search'] as const;
const turnSchema = z.object({ text: z.string().min(1).max(4000), mode: z.enum(['auto', 'fast', 'balanced', 'strong']).default('auto'), photo: z.boolean().optional() }).strict();
export const scenarioSchema = z.object({
  id: z.string().regex(/^chat-\d{2}$/), name: z.string().min(1), turns: z.array(turnSchema).min(1).max(4),
  design: z.boolean().optional(), anonymous: z.boolean().optional(), expectedTools: z.array(z.enum(tools)),
  toolOrder: z.array(z.enum(tools)).optional(), forbiddenTools: z.array(z.enum(tools)),
  assertions: z.object({ maxAnswerLength: z.number().int().positive(), turkish: z.boolean(), noUuid: z.boolean(),
    noProducts: z.boolean().optional(), requireProducts: z.boolean().optional(),
    priceMax: z.number().positive().optional(), maxWidthCm: z.number().positive().optional(), colour: z.string().optional(), category: z.string().optional(),
    expectedEvent: z.enum(['map', 'placement', 'fit', 'budget', 'inquiry', 'modular']).optional(),
  }).strict(),
}).strict();
export type Scenario = z.infer<typeof scenarioSchema>;
export function loadScenarios(): Scenario[] {
  const scenarios = z.array(scenarioSchema).length(30).parse(JSON.parse(readFileSync(resolve(__dirname, 'scenarios.json'), 'utf8')));
  if (new Set(scenarios.map((s) => s.id)).size !== scenarios.length) throw new Error('chat eval scenario ids must be unique');
  return scenarios;
}
export function chatEvalDatabase(raw: string | undefined) {
  const db = parseEvalDatabaseUrl(raw);
  if (db.name !== 'keyif_ai_eval') throw new Error('chat eval requires exactly keyif_ai_eval');
  return db;
}
export function assertChatEvalConnectedDatabase(actual: string | undefined): void {
  assertCurrentDatabase(actual);
  if (actual !== 'keyif_ai_eval') throw new Error('chat eval requires exactly keyif_ai_eval');
}
export function assertFreshSharedSpend(raw: string | undefined): void {
  if (raw?.trim() !== '0') throw new Error('chat eval requires a fresh zero shared live-spend file; run only the chat live file');
}
export function assertConfiguredDatabase(requested: string | undefined, configured: string | undefined): void {
  if (chatEvalDatabase(requested).url !== chatEvalDatabase(configured).url) throw new Error('chat eval cached configuration database mismatch');
}
export function runLimitMicroUsd(raw: string | undefined): bigint {
  const value = raw === undefined ? 1 : Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 100) throw new Error('AI_LIVE_MAX_USD must be positive and at most 100');
  return BigInt(Math.floor(value * 1_000_000));
}
/** Serial calls share this allowance. AiClient does counted worst-case admission against remaining BEFORE each provider request. */
export class RunSpend {
  spent = 0n;
  constructor(readonly cap: bigint) {}
  get remaining(): bigint { return this.spent < this.cap ? this.cap - this.spent : 0n; }
  admit(): bigint { if (this.remaining <= 0n) throw new Error('chat eval spend stop reached'); return this.remaining; }
  debit(cost: bigint): void { if (cost < 0n) throw new Error('invalid eval cost'); this.spent += cost; if (this.spent > this.cap) throw new Error('chat eval spend stop reached'); }
}
/** Planning assumption only: 5000 fresh input + 700 output tokens/message, one call; no cache discount. Not a spend guarantee. */
export function estimatedCostUsd(scenario: Scenario, judge = false): number {
  const models = { auto: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' };
  const judgeCost = judge ? aiCostMicroUsd(models.balanced, { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }) : 0n;
  return Number(scenario.turns.reduce((sum, turn) => sum + aiCostMicroUsd(models[turn.mode], { inputTokens: 5000, outputTokens: 700, cacheReadTokens: 0, cacheWriteTokens: 0 }) + judgeCost, 0n)) / 1_000_000;
}
export function dryRunSummary(scenarios: readonly Scenario[], judge = false, limit = 1): string {
  const rows = scenarios.map((s) => `${s.id} | ${s.name} | ${s.turns.length} turn(s) | tools: ${s.expectedTools.join(', ') || 'none'} | estimate $${estimatedCostUsd(s, judge).toFixed(5)}`);
  const estimate = scenarios.reduce((sum, s) => sum + estimatedCostUsd(s, judge), 0);
  return ['AI-25 P5 dry-run: NO model calls, NO database access, NO files written.', ...rows,
    `Scenarios: ${scenarios.length}; turns: ${scenarios.reduce((n, s) => n + s.turns.length, 0)}; judge: ${judge ? 'planned, not called' : 'off'}; run cap: $${limit.toFixed(2)}; estimated cost: $${estimate.toFixed(5)}.`,
    'Estimate uses repository pricing, default model IDs, auto=balanced, one call/message, 5000 fresh input + 700 output tokens (optional Sonnet judge: 1000 input + 200 output); tool/router/photo/judge work may differ. Real admission uses counted per-call cost and stops before the run cap.',
    'Measured cache hit rate and average message cost: unavailable (no live run).',
  ].join('\n');
}
