import { expect, it } from 'vitest';
import { AiClient } from '../../src/ai/ai.client';
import { AiLeaseService } from '../../src/ai/ai-lease.service';
import type { AiUsageService } from '../../src/ai/ai-usage.service';
import { briefStage } from '../../src/ai/propose/stages/brief';
import { relationsProvider, repairProvider } from '../../src/ai/propose/stages/relations';
import { selectionProvider } from '../../src/ai/propose/stages/selection';
import { inlineLayoutRunner, ProposalPipeline } from '../../src/ai/propose/pipeline';
import { newOperationId } from '../../src/ai/propose/stage-runner';
import { DEFAULT_STYLE_VOCABULARY } from '../../src/ai/propose/vocabulary';
import { uuid, World } from '../../src/ai/propose/__fixtures__/world';
import { emptyScene } from '@keyif/scene-schema';
import { describeLive, liveAi, liveConfig, printTable } from './guard';
import { MemoryLeaseStore, RecordingUsage } from './live-support';

/**
 * Opt-in, paid (about 0.003 to 0.006 USD), never in CI: `RUN_AI_LIVE=1 pnpm --filter @keyif/api test:ai-live`.
 * Real `AiClient` and real Haiku; everything else is in memory (no database, no Redis): the proposal runs against the
 * `World` fixture (the real living-room template, a small catalogue, the real scene-engine). The file never prints the key,
 * a prompt, a brief or a model output; it asserts structure only.
 */
const USD_TRY = Number(process.env.AI_LIVE_USD_TRY ?? '40');

function rig() {
  const config = liveConfig();
  const usage = new RecordingUsage();
  const leases = new AiLeaseService(config, new MemoryLeaseStore());
  const client = new AiClient(config, usage as unknown as AiUsageService, leases);
  return { config, usage, leases, client };
}

describeLive('live Haiku: schema smoke', () => {
  const styles = [...DEFAULT_STYLE_VOCABULARY];
  const cases = [
    { feature: 'brief' as const, schema: briefStage(styles).provider.schema, effort: 'low' as const },
    { feature: 'selection' as const, schema: selectionProvider.schema, effort: 'low' as const },
    { feature: 'relations' as const, schema: relationsProvider.schema, effort: 'low' as const },
    { feature: 'layout-repair' as const, schema: repairProvider.schema, effort: 'low' as const },
  ];

  it.each(cases)('$feature: the provider accepts the converted schema (one minimal call, end_turn)', async ({ feature, schema, effort }) => {
    liveAi();
    const { usage, leases, client } = rig();
    const lease = await leases.acquire('user:smoke');
    try {
      const result = await client.generate({
        feature, userId: 'smoke', operationId: newOperationId(), lease, schema: schema as Record<string, unknown>, effort, maxTokens: 1024,
        systemPrefix: 'You are a JSON generator. Return the smallest valid instance of the output schema. Use only values the schema allows.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Return the smallest valid instance.' }] }],
        parse: (json) => json,
      });
      expect(typeof result.callId).toBe('string');
    } finally { await lease.release(); }
    const last = usage.rows.at(-1)!;
    expect(last.stopReason).toBe('end_turn');
    expect(last.outcome).toBe('success');
    expect((last.costMicroUsd ?? 0n) < 1000n).toBe(true);
  });

  it('records, without asserting, whether 11 and 17 optional properties are accepted (observation for the converter limit)', async () => {
    liveAi();
    const { usage, leases, client } = rig();
    const observed: Record<string, string> = {};
    for (const n of [11, 17]) {
      const schema = { type: 'object', properties: Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${i}`, { type: 'string' }])), required: [], additionalProperties: false };
      const lease = await leases.acquire('user:probe');
      try {
        await client.generate({
          feature: 'selection', userId: 'probe', operationId: newOperationId(), lease, schema, effort: 'low', maxTokens: 1024,
          systemPrefix: 'Return an empty JSON object.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Return {}.' }] }], parse: (json) => json,
        });
        observed[`${n} optional`] = 'accepted';
      } catch (error) {
        observed[`${n} optional`] = `rejected (${(error as { code?: string }).code ?? 'error'})`;
      } finally { await lease.release(); }
    }
    printTable('optional-property probe (observation only)', Object.entries(observed).map(([probe, result]) => ({ probe, result })));
    expect(Object.keys(observed)).toHaveLength(2);
    void usage;
  });
});

describeLive('live Haiku: one FULL_ROOM proposal', () => {
  it('produces a valid proposal inside the band and the cost cap, with real stages', async () => {
    const ai = liveAi();
    const { usage, leases, client } = rig();
    const world = new World();
    const pipeline = new ProposalPipeline({
      ai: client, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner,
      model: ai.model, catalog: world.catalog,
    });
    const roomId = uuid(1);
    const scene = emptyScene(roomId);
    const operationId = newOperationId();
    const lease = await leases.acquire('user:live-user');
    let out;
    const started = Date.now();
    try {
      out = await pipeline.run({
        roomId, userId: 'live-user', designId: uuid(2), baseVersion: 1, operationId, lease, startedAt: started, mode: 'FULL_ROOM',
        brief: 'Sakin, açık tonlarda modern bir salon. TV karşısında kanepe, halı, sehpa ve perde olsun.',
        priceBand: { min: 30_000, max: 200_000 }, allowMoveManual: false, pinned: [], room: world.room, working: scene, stored: scene,
        maxNewItems: 15, styles: DEFAULT_STYLE_VOCABULARY,
      });
    } finally { await lease.release(); }

    const ledger = await usage.operationUsage(operationId);
    const stages = ledger.rows.map((r) => ({
      feature: r.feature, outcome: r.outcome, input: r.inputTokens, output: r.outputTokens, cacheRead: r.cacheReadTokens,
      cacheWrite: r.cacheWriteTokens, costMicroUsd: Number(r.costMicroUsd ?? 0n), durationMs: r.durationMs,
    }));
    const durations = stages.map((s) => s.durationMs).sort((a, b) => a - b);
    const p95 = durations[Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1)] ?? 0;
    const totalUsd = Number(ledger.costMicroUsd) / 1_000_000;
    printTable('per-stage usage', stages);
    printTable('run summary', [{
      model: ai.model, calls: ledger.calls, totalUsd, totalTry: Math.round(totalUsd * USD_TRY * 10_000) / 10_000, assumedUsdTry: USD_TRY, p95StageMs: p95,
      wallMs: Date.now() - started, placed: out.aiItemIds.length, unplaced: out.unplaced.length, downgrades: out.band.downgrades.length,
      proposalTotalTry: out.band.proposalTotal,
    }]);

    expect(out.band.proposalTotal).toBeLessThanOrEqual(out.band.max);
    expect(out.aiItemIds.length).toBeGreaterThan(0);
    const evaluated = await world.catalog.evaluate(roomId, out.scene, scene);
    expect(evaluated.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    const written = [
      ...out.scene.items.map((i) => i.productId), out.scene.floor.productId, out.scene.defaultWall.productId, out.scene.ceiling?.productId,
      ...out.scene.openings.map((o) => o.productId),
    ].filter((id): id is string => !!id);
    for (const id of written) expect(world.shown.has(id)).toBe(true);
    expect(ledger.calls).toBeLessThanOrEqual(5);
    expect(Number(ledger.costMicroUsd)).toBeLessThan(20_000);
    // A total above 0.01 USD or a slow stage is a finding for tuning token budgets and deadlines, not a failure.
    if (totalUsd > 0.01) process.stdout.write('finding: proposal cost above 0.01 USD\n');
  });
});
