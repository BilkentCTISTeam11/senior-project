import { AI_PRICES } from '../../../src/ai/ai-pricing';
import type { ChatTier } from '../../../src/ai/chat/chat.events';

const FAILURE_CODES = new Set(['UNKNOWN_PRODUCT_LINK', 'WRONG_PRODUCT_PRICE', 'UNKNOWN_PRODUCT_CARD', 'WRONG_CARD_PRICE', 'UNADVERTISED_TOOL', 'EXPECTED_TOOL_MISSING', 'FORBIDDEN_TOOL', 'TOOL_ORDER', 'CHAT_ERROR', 'MISSING_DONE', 'ANSWER_TOO_LONG', 'UUID_IN_TEXT', 'TURKISH_HEURISTIC', 'UNEXPECTED_PRODUCTS', 'PRODUCTS_MISSING', 'EXPECTED_EVENT_MISSING', 'PRODUCT_NOT_IN_FIXTURE', 'PRICE_FILTER', 'SIZE_FILTER', 'COLOUR_FILTER', 'CATEGORY_FILTER', 'JUDGE_FAILED']);
const TOOL_NAMES = new Set(['search_products', 'get_product', 'compare_products', 'vendor_locations', 'get_my_rooms', 'get_my_design', 'check_fit', 'propose_placement', 'propose_rearrange', 'propose_replace', 'propose_wall_finish', 'plan_budget', 'delegate', 'draft_inquiry', 'configure_modular', 'visual_search', 'unknown']);
export function fixedFailureCode(value: string): string { const code = value.split(':')[0]!; return FAILURE_CODES.has(code) ? code : 'UNKNOWN_FAILURE'; }
const safeModel = (value: string): string => Object.hasOwn(AI_PRICES, value) ? value : 'unknown';

export interface LedgerRow {
  feature: string; model: string; inputTokens: number | null; outputTokens: number | null;
  cacheReadTokens: number | null; cacheWriteTokens: number | null; costMicroUsd: bigint | null;
}
export interface TurnRecord {
  scenarioId: string; turn: number; tier: ChatTier | 'unknown'; tools: string[]; failures: string[];
  answerLength: number; productCount: number; rows: LedgerRow[];
  judge?: { helpfulness: number; turkish: number };
}
export interface CacheMetrics { tier: string; model: string; cacheHitRate: number | null; inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface TierMetrics { tier: string; messages: number; calls: number; costUsd: number; averageMessageCostUsd: number; cacheHitRate: number | null; inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number }
/** All router and worker calls are attributed to their parent turn's resolved tier; optional judge rows are separate. */
export function tierMetrics(records: readonly TurnRecord[]): TierMetrics[] {
  const buckets = new Map<string, { messages: Set<string>; rows: LedgerRow[] }>();
  for (const record of records) {
    const parent = buckets.get(record.tier) ?? { messages: new Set<string>(), rows: [] };
    parent.messages.add(`${record.scenarioId}:${record.turn}`); buckets.set(record.tier, parent);
    for (const row of record.rows) {
    const tier = row.feature === 'chat-eval-judge' ? 'judge' : record.tier;
    const bucket = buckets.get(tier) ?? { messages: new Set<string>(), rows: [] };
    bucket.messages.add(`${record.scenarioId}:${record.turn}`); bucket.rows.push(row); buckets.set(tier, bucket);
    }
  }
  return [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([tier, bucket]) => {
    const sum = (pick: (r: LedgerRow) => number | null) => bucket.rows.reduce((n, r) => n + (pick(r) ?? 0), 0);
    const inputTokens = sum((r) => r.inputTokens), cacheReadTokens = sum((r) => r.cacheReadTokens), cacheWriteTokens = sum((r) => r.cacheWriteTokens);
    const prompt = inputTokens + cacheReadTokens + cacheWriteTokens;
    const costUsd = Number(bucket.rows.reduce((n, r) => n + (r.costMicroUsd ?? 0n), 0n)) / 1_000_000;
    return { tier, messages: bucket.messages.size, calls: bucket.rows.length, costUsd, averageMessageCostUsd: bucket.messages.size ? costUsd / bucket.messages.size : 0,
      cacheHitRate: prompt ? cacheReadTokens / prompt : null, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens: sum((r) => r.outputTokens) };
  });
}
/** Cache utilization belongs to the actual call model, including router and photo/delegate workers; judges are separate. */
export function cacheByModelTier(records: readonly TurnRecord[]): CacheMetrics[] {
  const buckets = new Map<string, LedgerRow[]>();
  for (const record of records) for (const row of record.rows) {
    const key = `${row.feature === 'chat-eval-judge' ? 'judge' : /haiku/.test(row.model) ? 'fast' : /sonnet/.test(row.model) ? 'balanced' : /opus/.test(row.model) ? 'strong' : 'unknown'}:${row.model}`;
    buckets.set(key, [...(buckets.get(key) ?? []), row]);
  }
  return [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => {
    const sum = (pick: (r: LedgerRow) => number | null) => rows.reduce((n, r) => n + (pick(r) ?? 0), 0);
    const inputTokens = sum((r) => r.inputTokens), cacheReadTokens = sum((r) => r.cacheReadTokens), cacheWriteTokens = sum((r) => r.cacheWriteTokens);
    const prompt = inputTokens + cacheReadTokens + cacheWriteTokens;
    return { tier: key.split(':')[0]!, model: rows[0]!.model, inputTokens, cacheReadTokens, cacheWriteTokens, cacheHitRate: prompt ? cacheReadTokens / prompt : null };
  });
}

/** Only numeric metadata, known tool names and fixed failure codes leave the harness. No image, prompt, answer or tool JSON. */
export function renderReport(runId: string, records: readonly TurnRecord[], capUsd: number, stopped: boolean): string {
  const passed = records.filter((row) => row.failures.length === 0).length;
  const totalUsd = records.reduce((n, row) => n + Number(row.rows.reduce((cost, r) => cost + (r.costMicroUsd ?? 0n), 0n)) / 1_000_000, 0);
  const table = tierMetrics(records).map((m) => `| ${m.tier} | ${m.messages} | ${m.calls} | $${m.costUsd.toFixed(6)} | $${m.averageMessageCostUsd.toFixed(6)} |`).join('\n');
  const caching = cacheByModelTier(records).map((m) => `| ${m.tier} | ${safeModel(m.model)} | ${m.cacheHitRate === null ? 'n/a' : `${(100 * m.cacheHitRate).toFixed(2)}%`} |`).join('\n');
  const turns = records.map((r) => `| ${r.scenarioId} | ${r.turn} | ${r.tier} | ${r.tools.filter((tool) => TOOL_NAMES.has(tool)).join(', ') || '-'} | ${r.failures.map(fixedFailureCode).join(', ') || 'PASS'} | ${r.judge ? `${r.judge.helpfulness}/5; ${r.judge.turkish}/5` : '-'} |`).join('\n');
  return `# AI-25 chat evaluation ${runId}\n\n${passed}/${records.length} recorded turns passed code checks. Spend $${totalUsd.toFixed(6)} / $${capUsd.toFixed(2)}; stopped: ${stopped}.\n\n## Cost and caching\n\nRouter and worker spend is attributed to the parent message tier. Judge spend is separate. Cache hit rate is grouped separately by actual model tier and model. Cache hit rate = cache-read input / (fresh input + cache-read input + cache-write input), excluding output.\n\n| Tier | Messages | Calls | Total USD | Average USD/message |\n| --- | ---: | ---: | ---: | ---: |\n${table}\n\n| Call model tier | Model | Cache hit |\n| --- | --- | ---: |\n${caching}\n\n## Recorded turns\n\n| Scenario | Turn | Tier | Tools | Code checks | Judge helpfulness; Turkish |\n| --- | ---: | --- | --- | --- | --- |\n${turns}\n\nJudge rubric (optional): 1 = unhelpful/non-Turkish; 3 = relevant but incomplete/awkward; 5 = concise, useful and natural Turkish. Judge output is advisory; hard checks remain code-based.\n\nNo photos, photo hashes, prompts, raw model text or raw tool results are written to this report.\n`;
}
