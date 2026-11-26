import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertChatEvalConnectedDatabase, assertConfiguredDatabase, assertFreshSharedSpend, chatEvalDatabase, dryRunSummary, estimatedCostUsd, loadScenarios, scenarioSchema, RunSpend, runLimitMicroUsd } from '../../../../test/live/chat-eval/plan';
import { cacheByModelTier, renderReport, tierMetrics, type TurnRecord } from '../../../../test/live/chat-eval/report';
import { gradeTools, gradeTurn } from '../../../../test/live/chat-eval/grading';

const rows = [{ feature: 'chat', model: 'claude-sonnet-5-5', inputTokens: 100, outputTokens: 20, cacheReadTokens: 600, cacheWriteTokens: 300, costMicroUsd: 3000n },
  { feature: 'chat-worker', model: 'claude-haiku-5-5', inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 1000n }];
const record: TurnRecord = { scenarioId: 'chat-01', turn: 1, tier: 'balanced', tools: ['search_products'], failures: [], answerLength: 20, productCount: 1, rows };

describe('P5 chat eval harness safety and reporting', () => {
  it('loads exactly 30 bounded Turkish scenarios spanning multi-turn, auto/strong, P1-P4 and photos', () => {
    const scenarios = loadScenarios();
    expect(scenarios).toHaveLength(30);
    expect(scenarios.some((s) => s.turns.length > 1)).toBe(true);
    expect(scenarios.some((s) => s.turns.some((t) => t.photo))).toBe(true);
    for (const mode of ['auto', 'fast', 'balanced', 'strong']) expect(scenarios.some((s) => s.turns.some((t) => t.mode === mode))).toBe(true);
    for (const name of ['delegate', 'visual_search', 'draft_inquiry', 'propose_placement', 'vendor_locations', 'configure_modular']) expect(scenarios.some((s) => s.expectedTools.includes(name as never))).toBe(true);
    const summary = dryRunSummary(scenarios, true);
    expect(summary).toContain('NO database access'); expect(summary).toContain('judge: planned, not called');
    expect(estimatedCostUsd(scenarios[0]!, true)).toBeGreaterThan(estimatedCostUsd(scenarios[0]!));
  });
  it.each(['keyif', 'keyif_main', 'keyif_ai_eval_other', 'keyif_ai_chat'])('refuses database %s before any connection', (name) => {
    expect(() => chatEvalDatabase(`postgresql://localhost/${name}`)).toThrow();
    expect(() => assertChatEvalConnectedDatabase(name)).toThrow();
  });
  it('accepts only an exact local eval DB and rejects remote/override URLs', () => {
    expect(chatEvalDatabase('postgresql://localhost/keyif_ai_eval').name).toBe('keyif_ai_eval');
    expect(() => chatEvalDatabase('postgresql://example.com/keyif_ai_eval')).toThrow();
    expect(() => chatEvalDatabase('postgresql://localhost/keyif_ai_eval?dbname=keyif')).toThrow();
    expect(() => assertChatEvalConnectedDatabase('keyif_ai_eval')).not.toThrow();
  });
  it('rejects stale cached DB configuration and nonfresh shared spend before connecting', () => {
    const url = 'postgresql://localhost/keyif_ai_eval';
    expect(() => assertConfiguredDatabase(url, url)).not.toThrow();
    expect(() => assertConfiguredDatabase(url, 'postgresql://localhost/keyif')).toThrow();
    expect(() => assertConfiguredDatabase(url, 'postgresql://127.0.0.1/keyif_ai_eval')).toThrow();
    expect(() => assertFreshSharedSpend('0')).not.toThrow();
    for (const value of [undefined, '', 'NaN', '-1', '1', '100000']) expect(() => assertFreshSharedSpend(value)).toThrow();
  });
  it('preserves a strict spend allowance, including failed/judge calls, with a $1 default', () => {
    expect(runLimitMicroUsd(undefined)).toBe(1_000_000n);
    const spend = new RunSpend(100n); expect(spend.admit()).toBe(100n);
    spend.debit(75n); expect(spend.admit()).toBe(25n); spend.debit(25n);
    expect(() => spend.admit()).toThrow('spend stop');
    for (const value of ['NaN', '-1', '0', '1000']) expect(() => runLimitMicroUsd(value)).toThrow();
  });
  it('counts router/workers toward parent message cost and groups cache by actual model tier', () => {
    const metrics = tierMetrics([record]);
    expect(metrics[0]).toMatchObject({ tier: 'balanced', messages: 1, calls: 2, averageMessageCostUsd: 0.004 });
    expect(cacheByModelTier([record])).toEqual(expect.arrayContaining([expect.objectContaining({ tier: 'balanced', model: 'claude-sonnet-5-5', cacheHitRate: 0.6 }), expect.objectContaining({ tier: 'fast', cacheHitRate: 0 })]));
    expect(tierMetrics([{ ...record, rows: [{ ...rows[0]!, feature: 'chat-eval-judge' }] }]).find((row) => row.tier === 'judge')?.costUsd).toBe(0.003);
    expect(tierMetrics([record, { ...record, turn: 2, rows: [] }])[0]?.averageMessageCostUsd).toBe(0.002);
  });
  it('does not publish arbitrary raw model strings in failure codes', () => {
    const report = renderReport('safe-run', [{ ...record, failures: ['UNKNOWN_PRODUCT_LINK:PHOTO_BASE64_SENTINEL', 'bad\nraw output', 'PHOTO_BASE64_SENTINEL'] }], 1, false);
    expect(report).toContain('UNKNOWN_PRODUCT_LINK'); expect(report).not.toContain('PHOTO_BASE64_SENTINEL'); expect(report).not.toContain('raw output');
  });
  it('checks subset and ordered tools and rejects hidden tool attempts', () => {
    const scenario = loadScenarios()[6]!;
    expect(gradeTools(scenario, ['search_products', 'delegate', 'compare_products'])).toEqual([]);
    expect(gradeTools(scenario, ['unknown'])).toContain('UNADVERTISED_TOOL');
    expect(gradeTools(scenario, ['compare_products', 'delegate', 'search_products'])).toContain('TOOL_ORDER');
  });
  it('checks filters for linked products even when the stream omitted the cards', () => {
    const scenario = loadScenarios()[0]!;
    const product = { id: '019a1122-1234-7123-8123-123456789abc', slug: 'sofa', price: 40000, currency: 'TRY', widthCm: 200, colours: ['bej'], category: 'kanepe' };
    expect(gradeTurn(scenario, [{ event: 'delta', data: { text: 'Bu ürün [kanepe](/p/sofa) 40000 TL.' } }, { event: 'done', data: { messageId: 'm' } }], [product], true)).toContain('PRICE_FILTER');
  });
  it('runs the CLI in CI with deliberately invalid credentials and DB URL without touching them', () => {
    const cwd = resolve(__dirname, '../../../..');
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'test/live/chat-eval/runner.ts', '--dry-run'], { cwd, encoding: 'utf8', env: { ...process.env, CI: '1', RUN_AI_LIVE: '1', DATABASE_URL: 'bad://must-not-open', ANTHROPIC_API_KEY: 'invalid-key-never-used' } });
    expect(child.status, child.stderr).toBe(0); expect(child.stdout).toContain('Scenarios: 30');
    expect(child.stdout).not.toContain('invalid-key'); expect(child.stdout).toContain('NO files written');
  });
  it('keeps paid code behind the existing live guard and preserves fixture provenance', () => {
    const root = resolve(__dirname, '../../../../test/live/chat-eval');
    expect(readFileSync(resolve(root, 'eval.live.ts'), 'utf8').split('\n')[0]).toContain("from '../guard'");
    expect(readFileSync(resolve(root, 'fixtures/LICENSE.md'), 'utf8')).toContain('CC0');
    expect(readFileSync(resolve(root, 'fixtures/room-style.png')).subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  });
});

it('recognizes pending edit tools in future eval scenarios and metadata reports', () => {
  const scenario = { ...loadScenarios()[0]!, expectedTools: ['propose_rearrange', 'propose_replace'] };
  expect(scenarioSchema.safeParse(scenario).success).toBe(true);
  const report = renderReport('edits', [{ ...record, tools: scenario.expectedTools }], 1, false);
  expect(report).toContain('propose_rearrange, propose_replace');
});
