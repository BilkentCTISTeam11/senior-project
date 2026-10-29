import { describe, expect, it } from 'vitest';
import { aggregate, bootstrapMean, mean, noiseFromRepeats, pairedDifference, quantile, sd, sigmaDelta } from '../../../test/live/eval/aggregate';
import { buildResults, renderReport } from '../../../test/live/eval/report';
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
