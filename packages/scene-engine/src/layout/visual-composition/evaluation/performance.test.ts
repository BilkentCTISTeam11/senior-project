// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
import { describe, expect, it } from 'vitest';
import { assessVisualComposition, VisualCompositionCache } from '../index';
import { allPoolRuns, engineProducts, sha256Of } from './pools.testkit';
import { appearanceFor, classifyAb, compareRun, quantile, writeArtifact, writeLog } from './visual.testkit';

const runs = allPoolRuns();
const bucketOf = (items: number) => items <= 4 ? '3-4 items' : items <= 6 ? '5-6 items' : items <= 9 ? '7-9 items' : '10+ items';
const round = (n: number) => Math.round(n * 100) / 100;
/** Semantic hash: everything the adapter decides, none of the timing. */
const semantic = (result: ReturnType<typeof compareRun>) => sha256Of(result);

describe('S4.3 performance, determinism and budget trade-off (offline)', () => {
  it('measures assessment latency per pool size, adapter overhead, stage counts and cache hits', () => {
    const perBucket: Record<string, number[]> = {};
    const log: string[] = [];
    const pools: Record<string, unknown>[] = [];
    for (const run of runs) {
      const times: number[] = [];
      for (const { candidate } of run.byId.values()) {
        const start = performance.now();
        assessVisualComposition({ room: run.spec.room, scene: candidate.scene, products: engineProducts, graph: run.context.graph, appearance: appearanceFor(candidate.scene) });
        times.push(performance.now() - start);
      }
      (perBucket[bucketOf(run.spec.seed.items.length)] ??= []).push(...times);
      const cache = new VisualCompositionCache();
      const start = performance.now();
      const first = compareRun(run, 'neutral', 3, cache);
      const adapterMs = performance.now() - start;
      const warmStart = performance.now();
      const second = compareRun(run, 'neutral', 3, cache);
      const warmMs = performance.now() - warmStart;
      expect(second.selectedId).toBe(first.selectedId);
      expect(second.counters.stage1Count).toBe(first.counters.stage1Count);
      expect(second.counters.stage2Count).toBe(first.counters.stage2Count);
      expect(second.counters.cacheHits).toBeGreaterThanOrEqual(first.counters.cacheHits);
      pools.push({ pool: run.record.id, items: run.spec.seed.items.length, candidates: run.byId.size, assessMedianMs: round(quantile(times, 0.5)), assessP95Ms: round(quantile(times, 0.95)),
        selectorMs: round(run.selectMs), adapterColdMs: round(adapterMs), adapterWarmMs: round(warmMs), stage1: first.counters.stage1Count, stage2: first.counters.stage2Count,
        cacheHitsCold: first.counters.cacheHits, cacheHitsAfterRepeat: second.counters.cacheHits, band: first.band.length });
      log.push(`${run.record.id}: items=${run.spec.seed.items.length} cands=${run.byId.size} assess median=${round(quantile(times, 0.5))}ms p95=${round(quantile(times, 0.95))}ms selector=${round(run.selectMs)}ms`
        + ` adapter cold=${round(adapterMs)}ms warm=${round(warmMs)}ms band=${first.band.length} stage1=${first.counters.stage1Count} stage2=${first.counters.stage2Count} hits=${first.counters.cacheHits}->${second.counters.cacheHits}`);
    }
    const buckets = Object.fromEntries(Object.entries(perBucket).sort().map(([k, v]) => [k, { n: v.length, medianMs: round(quantile(v, 0.5)), p95Ms: round(quantile(v, 0.95)) }]));
    log.push(`per size: ${JSON.stringify(buckets)}`);
    writeArtifact('performance', { buckets, pools });
    writeLog('performance', log);
    expect(Object.keys(buckets).length).toBeGreaterThan(0);
  }, 900_000);

  it('is deterministic: two cold runs give equal semantic hashes for every pool and both configurations', () => {
    for (const config of ['neutral', 'preferred'] as const) {
      const first = runs.map((run) => semantic(compareRun(run, config)));
      const second = runs.map((run) => semantic(compareRun(run, config)));
      expect(second).toEqual(first);
    }
  }, 900_000);

  it('records the finalist-budget trade-off (finalists 1 / 3 / 5)', () => {
    const out: Record<string, unknown> = {};
    const log: string[] = [];
    for (const finalists of [1, 3, 5]) {
      const rows = runs.map((run) => { const start = performance.now(); const result = compareRun(run, 'preferred', finalists); return { run, result, ms: performance.now() - start }; });
      const outcomes = rows.reduce<Record<string, number>>((acc, { result }) => { acc[result.outcome] = (acc[result.outcome] ?? 0) + 1; return acc; }, {});
      const classes = rows.reduce<Record<string, number>>((acc, { run, result }) => { const c = classifyAb(run, result).cls; acc[c] = (acc[c] ?? 0) + 1; return acc; }, {});
      const stage2 = rows.reduce((sum, { result }) => sum + result.counters.stage2Count, 0);
      const totalMs = rows.reduce((sum, { ms }) => sum + ms, 0);
      for (const { run, result } of rows) expect(run.selection.ranked.find((r) => r.id === result.selectedId)!.inNearTie).toBe(true);
      out[`finalists${finalists}`] = { outcomes, classes, stage2Total: stage2, totalMs: round(totalMs) };
      log.push(`finalists=${finalists}: outcomes=${JSON.stringify(outcomes)} classes=${JSON.stringify(classes)} stage2Total=${stage2} totalMs=${round(totalMs)}`);
    }
    writeArtifact('budget', out);
    writeLog('budget', log);
    expect(Object.keys(out)).toHaveLength(3);
  }, 900_000);
});
