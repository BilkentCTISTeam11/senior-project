import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregate, bootstrapMean, compareRuns, mean, noiseFromRepeats, nonInferiorText, pairedDifference, pooledNoise, quantile, sd, sigmaDelta } from '../../../test/live/eval/aggregate';
import { baselineProblem, buildResults, loadBaseline, renderReport } from '../../../test/live/eval/report';
import { fakeCell } from './support';

describe('aggregation', () => {
  it('mean, sample sd and nearest-rank quantiles', () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(sd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(sd([1])).toBe(0);
    expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
    expect(quantile([], 0.5)).toBeNaN();
  });

  it('the bootstrap CI is deterministic for the fixed seed and brackets the mean', () => {
    const values = [0.1, 0.4, 0.5, 0.6, 0.9, 0.3, 0.7, 0.2];
    const a = bootstrapMean(values);
    const b = bootstrapMean(values);
    expect(a).toEqual(b);
    expect(a.lo).toBeLessThanOrEqual(a.mean);
    expect(a.hi).toBeGreaterThanOrEqual(a.mean);
    expect(a.n).toBe(8);
    expect(bootstrapMean(values, 7).lo).not.toBe(a.lo);
    expect(bootstrapMean([])).toMatchObject({ n: 0 });
    expect(bootstrapMean([0.5, 0.5, 0.5])).toMatchObject({ lo: 0.5, hi: 0.5 });
  });

  it('sigmaC and sigmaDelta(n) follow the formulas on hand-made repeats', () => {
    // Three cells with repeats differing by +0.1, -0.1, +0.3: d = [0.1, -0.1, 0.3].
    const pair = (briefId: string, a: number, b: number) => [fakeCell({ briefId, repeat: 1, scoreAdj: a }), fakeCell({ briefId, repeat: 2, scoreAdj: b })];
    const cells = [...pair('b01', 0.6, 0.5), ...pair('b02', 0.5, 0.6), ...pair('b03', 0.9, 0.6)];
    const noise = noiseFromRepeats(cells);
    const d = [0.1, -0.1, 0.3];
    const sigmaC = sd(d) / Math.SQRT2;
    expect(noise.sigmaC).toBeCloseTo(sigmaC, 10);
    expect(noise.pairs).toBe(3);
    expect(noise.sigmaDelta32).toBeCloseTo(sigmaC * Math.sqrt(1.5 / 32), 10);
    expect(noise.sigmaDelta16).toBeCloseTo(sigmaC * Math.sqrt(2 / 16), 10);
    expect(sigmaDelta(0.1, 32, 1)).toBeCloseTo(0.1 * Math.sqrt(2 / 32), 10);
    // Candidates mode is deterministic: no repeats, no noise.
    expect(noiseFromRepeats([fakeCell()])).toMatchObject({ sigmaC: 0, sigmaDelta32: 0, sigmaDelta16: 0 });
    // Validation cells and excluded cells do not enter the noise.
    const noisy = [...cells, fakeCell({ briefId: 'b04', repeat: 1, scoreAdj: 0, split: 'validation' }), fakeCell({ briefId: 'b04', repeat: 2, scoreAdj: 1, split: 'validation' })];
    expect(noiseFromRepeats(noisy).pairs).toBe(3);
  });

  it('invalid cells are excluded from scores, the failure rate and paired comparisons, and mark the run not comparable', () => {
    const cells = [
      fakeCell({ briefId: 'b01', scoreAdj: 0.8, score: 0.8 }),
      fakeCell({ briefId: 'b02', scoreAdj: 0, score: 0, outcome: 'NO_CANDIDATES', failure: true }),
      fakeCell({ briefId: 'b03', scoreAdj: 0.1, score: 0.1, excluded: true, excludedReason: 'PHASE_TIMEOUT', scored: false, failure: false, outcome: 'ABORTED' }),
    ];
    const a = aggregate(cells);
    expect(a.cells).toEqual({ total: 3, excluded: 1, scored: 2 });
    expect(a.overall.scoreAdj).toBeCloseTo(0.4, 10);
    expect(a.failureRate).toBeCloseTo(0.5, 10);
    const results = buildResults({
      runId: 'r', label: '', mode: 'propose', matrix: 'core', split: 'all', repeat: 1, cap: 0.5, cells,
      catalogue: { hash: 'h', products: 1, emptyCategories: [], categoryEmptyStatic: [] },
      config: { hash: 'c', diffHash: 'd', diffStat: '', headSha: 'sha', model: 'm', effort: {}, maxTokens: {}, env: {}, promptHashes: {}, briefsHash: 'b' },
    });
    expect(results.comparable).toBe(false);
    expect(buildResults({ ...{ runId: 'r', label: '', mode: 'propose' as const, matrix: 'core', split: 'all', repeat: 1, cap: 0.5 }, cells: [cells[0]!], catalogue: results.catalogue, config: results.config }).comparable).toBe(true);
    expect(buildResults({ runId: 'r', label: '', mode: 'propose', matrix: 'core', split: 'all', repeat: 1, cap: 0.5, cells: [cells[0]!], catalogue: results.catalogue, config: results.config, aborted: 'SPEND_CAP' }).comparable).toBe(false);
    // The pair with the excluded cell is dropped from a paired comparison.
    const better = [fakeCell({ briefId: 'b01', scoreAdj: 0.9 }), fakeCell({ briefId: 'b02', scoreAdj: 0.2 }), fakeCell({ briefId: 'b03', scoreAdj: 0.9 })];
    const diff = pairedDifference(cells, better);
    expect(diff.dropped).toBe(1);
    expect(diff.deltas).toHaveLength(2);
    expect(diff.interval.mean).toBeCloseTo((0.1 + 0.2) / 2, 10);
  });

  it('a paired difference compares a one-repeat run with the mean of two baseline repeats', () => {
    const base = [fakeCell({ briefId: 'b01', repeat: 1, scoreAdj: 0.4 }), fakeCell({ briefId: 'b01', repeat: 2, scoreAdj: 0.6 })];
    const exp = [fakeCell({ briefId: 'b01', repeat: 1, scoreAdj: 0.7 })];
    expect(pairedDifference(base, exp).deltas).toEqual([expect.closeTo(0.2, 10)]);
    expect(pairedDifference(base, exp).interval).toEqual(pairedDifference(base, exp).interval);
  });

  it('latency and cost percentiles, rates and the NO_MATCH cause histogram', () => {
    const cells = [
      fakeCell({ latencyMs: 1000, costUsd: 0.002, noMatch: { slots: 2, byCategory: { kanepe: 2 }, causes: [], causeHistogram: { OVER_RELAXED: 1, STRICT_WINDOW_ONLY: 1 } }, unplacedHistogram: { NO_MATCH: 2 }, unplacedByCategory: { kanepe: { NO_MATCH: 2 } } }),
      fakeCell({ latencyMs: 5000, costUsd: 0.01, finishesOnly: true, tier: 'tight', cheap: { picks: 2, cheap: 1 } }),
      fakeCell({ latencyMs: 3000, costUsd: 0.004, expect: 'BUDGET_TOO_LOW', expectMet: true, scored: false, score: null, scoreAdj: null }),
      fakeCell({ latencyMs: 2000, costUsd: 0.004, expect: 'BUDGET_TOO_LOW', expectMet: false, scored: false, score: null, scoreAdj: null, failure: true }),
    ];
    const a = aggregate(cells);
    expect(a.latency).toEqual({ p50: 2000, p95: 5000 });
    expect(a.cost.p95).toBe(0.01);
    expect(a.cost.mean).toBeCloseTo(0.005, 10);
    expect(a.noMatchByCause).toEqual({ OVER_RELAXED: 1, STRICT_WINDOW_ONLY: 1 });
    expect(a.strictWindowOnly).toBe(1);
    expect(a.noMatchTopCategories).toEqual([{ category: 'kanepe', noMatch: 2, unplacedReasons: { NO_MATCH: 2 } }]);
    expect(a.expectMetRate).toBe(0.5);
    expect(a.finishesOnlyRate.overall).toBeCloseTo(0.25, 10);
    expect(a.cheapPickRate).toBeCloseTo(1 / 8, 10);
    expect(a.cells.scored).toBe(2);
  });

  it('the report carries numbers and ids only and prints the noise lines and the worst cells', () => {
    const cells = [fakeCell({ briefId: 'b01', scoreAdj: 0.2 }), fakeCell({ briefId: 'b02', scoreAdj: 0.9 })];
    const results = buildResults({
      runId: 'run-1', label: 'baseline', mode: 'propose', matrix: 'core', split: 'all', repeat: 1, cap: 0.5, cells,
      catalogue: { hash: 'abcdef0123456789', products: 166, emptyCategories: ['bitki'], categoryEmptyStatic: [] },
      config: { hash: 'c0ffee0123456789', diffHash: 'd', diffStat: '', headSha: 'sha1234567890', model: 'm', effort: {}, maxTokens: {}, env: {}, promptHashes: {}, briefsHash: 'b0b0b0b0b0b0b0' },
    });
    const text = renderReport(results, 4);
    expect(text).toContain('sigmaC');
    expect(text).toContain('sigmaDelta(32)');
    expect(text).toContain('Worst 5 cells');
    expect(text).toContain('cells 2/4 run');
    expect(text.indexOf('b01')).toBeLessThan(text.indexOf('b02', text.indexOf('Worst 5 cells')));
  });
});

describe('AI-07 E6a aggregates, comparisons and the hard-probe report', () => {
  const rel = (a5Items: number, dropped: number, trimmed: number, forgotten: number, bare = 0) => ({ a5Items, dropped, trimmed, forgotten, nullItemDrops: 0, bare, truncated: false, retried: false });

  it('relationDropRate is Σ(dropped + trimmed + forgotten) / Σ a5Items over scored OK cells, per split; cells without the fields count as zeros', () => {
    const cells = [
      fakeCell({ relations: rel(10, 1, 0, 0, 3), split: 'train' }),
      fakeCell({ relations: { ...rel(10, 0, 1, 1), truncated: true, retried: true }, split: 'validation' }),
      fakeCell({ relations: rel(10, 9, 0, 0), outcome: 'NO_CANDIDATES', failure: true }), // not OK: out of the rate
      fakeCell(), // written before E6a: no fields at all
      fakeCell({ unmetCount: 2, surfaceWish: { wished: 2, matched: 1 }, resizeSuggestions: 1, unplacedCauseHistogram: { ROOM_TYPE: 1, CATEGORY_EMPTY: 1 } }),
      fakeCell({ surfaceWish: { wished: 1, matched: 1 }, unplacedCauseHistogram: { ROOM_TYPE: 2 } }),
    ];
    const e6 = aggregate(cells).e6;
    expect(e6.relationDropRate).toBeCloseTo(3 / 20, 10);
    expect(e6.relationDropRateBySplit).toEqual({ train: expect.closeTo(1 / 10, 10), validation: expect.closeTo(2 / 10, 10) });
    expect(e6.relationBareRate).toBeCloseTo(3 / 20, 10);
    expect(e6.relationsTruncRate).toBeCloseTo(1 / 6, 10);
    expect(e6.retryRate).toBeCloseTo(1 / 6, 10);
    expect(e6.unmetCount).toBe(2);
    expect(e6.surfaceWish).toEqual({ wished: 3, matched: 2 });
    expect(e6.surfaceWishMatchRate).toBeCloseTo(2 / 3, 10);
    expect(e6.resizeSuggestions).toBe(1);
    expect(e6.unplacedCauseHistogram).toEqual({ ROOM_TYPE: 3, CATEGORY_EMPTY: 1 });
    expect(aggregate([fakeCell()]).e6.relationDropRate).toBeNaN();
    expect(aggregate([fakeCell()]).e6.surfaceWishMatchRate).toBeNaN();
  });

  it('AI-07 E6d: candidate phase timing over the cells that report it; NaN without any', () => {
    const phase = (phaseMs: number, maxSlotMs: number, maxSlotQueries: number, unfinished = 0) => ({ phaseMs, queries: 10, maxSlotMs, maxSlotQueries, unfinished });
    const e6 = aggregate([fakeCell({ candidatePhase: phase(1_000, 400, 4) }), fakeCell({ candidatePhase: phase(3_000, 2_500, 2, 1) }), fakeCell()]).e6;
    expect(e6.candidatePhase).toEqual({ cells: 2, meanMs: 2_000, maxMs: 3_000, maxSlotMs: 2_500, maxSlotQueries: 4, unfinished: 1 });
    expect(aggregate([fakeCell()]).e6.candidatePhase.meanMs).toBeNaN();
  });

  it('compareRuns: paired deltas per split with sigmaDelta(32) for train and (16) for validation from the baseline repeats', () => {
    const pair = (briefId: string, a: number, b: number) => [fakeCell({ briefId, repeat: 1, scoreAdj: a }), fakeCell({ briefId, repeat: 2, scoreAdj: b })];
    const base = [...pair('b01', 0.6, 0.5), ...pair('b02', 0.5, 0.6), ...pair('b03', 0.9, 0.6), fakeCell({ briefId: 'b04', split: 'validation', scoreAdj: 0.5 })];
    const cand = [fakeCell({ briefId: 'b01', scoreAdj: 0.55 }), fakeCell({ briefId: 'b02', scoreAdj: 0.45 }), fakeCell({ briefId: 'b03', scoreAdj: 0.75 }), fakeCell({ briefId: 'b04', split: 'validation', scoreAdj: 0.1 }), fakeCell({ briefId: 'h1', split: 'hard', scored: false, scoreAdj: null })];
    const noise = noiseFromRepeats(base);
    const out = compareRuns('anchor', 'e5-run', base, cand);
    expect(out.map((c) => c.split)).toEqual(['train', 'validation']);
    const train = out[0]!;
    expect(train.delta.mean).toBeCloseTo(-0.1 / 3, 10); // b01 0, b02 -0.1, b03 0 against the repeat means
    expect(train.sigmaDelta).toBeCloseTo(noise.sigmaDelta32, 10);
    expect(train.nonInferior).toBe(train.delta.mean >= -2 * noise.sigmaDelta32);
    expect(out[1]!.sigmaDelta).toBeCloseTo(noise.sigmaDelta16, 10);
    expect(out[1]!.nonInferior).toBe(false); // -0.4 is far below -2 sigmaDelta(16)
  });

  it('AI-07 E9c: a validation-only comparison without repeats reports sigma unavailable, not NO, or takes sigma from the batch', () => {
    const base = [fakeCell({ briefId: 'b04', split: 'validation', scoreAdj: 0.5 }), fakeCell({ briefId: 'b05', split: 'validation', scoreAdj: 0.6 })];
    const cand = [fakeCell({ briefId: 'b04', split: 'validation', scoreAdj: 0.49 }), fakeCell({ briefId: 'b05', split: 'validation', scoreAdj: 0.59 })];
    const alone = compareRuns('previous', 'e9c0-v', base, cand);
    expect(alone).toHaveLength(1);
    expect(alone[0]).toMatchObject({ split: 'validation', sigmaSource: 'none', nonInferior: null, sigmaDelta: 0 });
    expect(nonInferiorText(alone[0]!)).toBe('sigma unavailable');
    // Train repeats of two other runs of the batch (ta, tb): their differences pool, the runs are never paired with each other.
    const pair = (briefId: string, a: number, b: number) => [fakeCell({ briefId, repeat: 1, scoreAdj: a }), fakeCell({ briefId, repeat: 2, scoreAdj: b })];
    const ta = [...pair('b01', 0.6, 0.5), ...pair('b02', 0.5, 0.6)];
    const tb = [...pair('b01', 0.9, 0.6), ...pair('b03', 0.4, 0.4)];
    const pooled = pooledNoise([ta, tb]);
    expect(pooled.pairs).toBe(4);
    expect(pooled.sigmaC).toBeCloseTo(sd([0.1, -0.1, 0.3, 0]) / Math.SQRT2, 10);
    const withBatch = compareRuns('previous', 'e9c0-v', base, cand, [ta, tb]);
    expect(withBatch[0]).toMatchObject({ sigmaSource: 'batch', nonInferior: true });
    expect(withBatch[0]!.sigmaDelta).toBeCloseTo(pooled.sigmaDelta16, 10);
    expect(nonInferiorText(withBatch[0]!)).toBe('yes');
    // A baseline with its own repeats keeps using them.
    expect(compareRuns('anchor', 'x', [...ta, ...base], cand, [tb])[0]!.sigmaSource).toBe('baseline');
    // The report prints the unavailable case in words.
    const results = buildResults({
      runId: 'run-v', label: 'e9c-v', mode: 'propose', matrix: 'core', split: 'validation', repeat: 1, cap: 0.5, cells: cand,
      catalogue: { hash: 'h', products: 1, emptyCategories: [], categoryEmptyStatic: [] },
      config: { hash: 'c', diffHash: 'd', diffStat: '', headSha: 'sha', model: 'm', effort: {}, maxTokens: {}, env: {}, promptHashes: {}, briefsHash: 'b' },
      comparisons: alone,
    });
    expect(renderReport(results)).toMatch(/\| none \| 0 \| sigma unavailable \|/);
  });

  it('the report prints the E6 metrics, both paired deltas and a hard-probe section with ids and numbers only', () => {
    const cells = [
      fakeCell({ briefId: 'b01', scoreAdj: 0.5, relations: rel(4, 1, 0, 0) }),
      fakeCell({ briefId: 'h1', templateKey: 'h1-acik-plan', split: 'hard', scored: false, score: null, scoreAdj: null, relations: rel(12, 1, 2, 0), unmetCount: 1, surfaceWish: { wished: 1, matched: 0 }, resizeSuggestions: 1, unplacedHistogram: { NO_FIT: 1 }, unplacedCauseHistogram: { ROOM_TYPE: 1 } }),
    ];
    const results = buildResults({
      runId: 'run-h', label: 'e6a-hard', mode: 'propose', matrix: 'hard', split: 'all', repeat: 1, cap: 0.5, cells,
      catalogue: { hash: 'h', products: 1, emptyCategories: [], categoryEmptyStatic: [] },
      config: { hash: 'c', diffHash: 'd', diffStat: '', headSha: 'sha', model: 'm', effort: {}, maxTokens: {}, env: {}, promptHashes: {}, briefsHash: 'b' },
      comparisons: compareRuns('previous', 'prev-run', [fakeCell({ briefId: 'b01', scoreAdj: 0.4 })], cells),
    });
    const text = renderReport(results);
    expect(text).toContain('## E6 metrics');
    expect(text).toContain('relationDropRate');
    expect(text).toContain('## Paired deltas');
    expect(text).toMatch(/\| previous \| prev-run \| train \| 1 \| 0\.1000 /);
    expect(text).toContain('## Hard probes');
    expect(text).toMatch(/\| h1 \| h1-acik-plan \| 1 \| OK \| NO_FIT:1 \| ROOM_TYPE:1 \| 1\/2\/0\/0 of 12 \| 1 \| 0\/1 \| 1 \|/);
    expect(renderReport(buildResults({ ...results, cells: [cells[0]!], cap: 0.5, comparisons: undefined } as never))).not.toContain('## Hard probes');
  });

  it('a compared run must share mode, catalogue, briefs and model and be comparable; a missing run id is an error, not n=0', () => {
    const key = { mode: 'propose' as const, catalogueHash: 'cat', briefsHash: 'briefs', model: 'm' };
    const base = { mode: 'propose' as const, comparable: true, catalogue: { hash: 'cat', products: 1, emptyCategories: [], categoryEmptyStatic: [] },
      config: { hash: 'other-code', diffHash: 'd', diffStat: '', headSha: 's', model: 'm', effort: {}, maxTokens: {}, env: {}, promptHashes: {}, briefsHash: 'briefs' } };
    expect(baselineProblem(base, key)).toBeNull(); // config.hash may differ: the anchor is another code state
    expect(baselineProblem({ ...base, mode: 'candidates' }, key)).toMatch(/mode/);
    expect(baselineProblem({ ...base, comparable: false }, key)).toMatch(/not comparable/);
    expect(baselineProblem({ ...base, catalogue: { ...base.catalogue, hash: 'x' } }, key)).toMatch(/catalogue/);
    expect(baselineProblem({ ...base, config: { ...base.config, briefsHash: 'x' } }, key)).toMatch(/briefs/);
    expect(baselineProblem({ ...base, config: { ...base.config, model: 'x' } }, key)).toMatch(/model/);
    const out = mkdtempSync(join(tmpdir(), 'ai-eval-base-'));
    try {
      expect(() => loadBaseline(join(out, 'typo'), 'typo', key)).toThrow(/not found/);
      mkdirSync(join(out, 'run'));
      writeFileSync(join(out, 'run', 'cells.jsonl'), `${JSON.stringify(fakeCell({ briefId: 'b01' }))}\n`);
      writeFileSync(join(out, 'run', 'results.json'), JSON.stringify(base));
      expect(loadBaseline(join(out, 'run'), 'run', key).map((c) => c.briefId)).toEqual(['b01']);
      writeFileSync(join(out, 'run', 'results.json'), JSON.stringify({ ...base, mode: 'candidates' }));
      expect(() => loadBaseline(join(out, 'run'), 'run', key)).toThrow(/mode/);
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
});
