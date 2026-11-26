import { describe, expect, it } from 'vitest';
import { DEFAULT_PRICE, modelCost, SKELETON_ROUTE_COSTS, type CostInputs } from './cost';

const simple: CostInputs = {
  calls: [{ name: 'one call', usdPerCall: { typical: 1, worst: 2 }, perModel: 1, source: 'test', assumption: false }],
  retryShare: 0,
  server: { minutesPerModel: 0, usdPerMinute: 0, source: 'test', assumption: false },
  storage: { mbPerModel: 0, usdPerGbMonth: 0, months: 0, source: 'test', assumption: false },
};

describe('OC-12 S2 cost model (the price is a variable)', () => {
  it('adds the lines, the retries and turns USD into a covering price', () => {
    const report = modelCost({ ...simple, retryShare: 0.5 }, { tryPerUsd: 50, paymentFeeShare: 0, targetMargin: 0 });
    expect(report.usd).toEqual({ typical: 1.5, worst: 3 });
    expect(report.try).toEqual({ typical: 75, worst: 150 });
    expect(report.priceRangeTry).toEqual({ low: 75, high: 150 });
  });

  it('the margin and the payment fee raise the price; a subscription covers a whole number of models', () => {
    const report = modelCost(simple, { tryPerUsd: 50, paymentFeeShare: 0.5, targetMargin: 0.5 });
    expect(report.priceRangeTry).toEqual({ low: 200, high: 400 });
    expect(report.modelsCovered(999)).toEqual({ typical: 4, worst: 2 });
  });

  it('server minutes and storage months are their own lines', () => {
    const report = modelCost({ ...simple, calls: [], server: { minutesPerModel: 10, usdPerMinute: 0.01, source: 's', assumption: true },
      storage: { mbPerModel: 1024, usdPerGbMonth: 0.02, months: 12, source: 's', assumption: true } }, { tryPerUsd: 1, paymentFeeShare: 0, targetMargin: 0 });
    expect(report.items.map((i) => [i.name, i.usd.typical])).toEqual([['server', 0.1], ['storage', 0.24]]);
  });

  it('refuses shares outside their range', () => {
    expect(() => modelCost({ ...simple, retryShare: 1.2 }, DEFAULT_PRICE)).toThrow(RangeError);
    expect(() => modelCost(simple, { ...DEFAULT_PRICE, paymentFeeShare: 1 })).toThrow(RangeError);
    expect(() => modelCost(simple, { ...DEFAULT_PRICE, targetMargin: 1 })).toThrow(RangeError);
    expect(() => modelCost(simple, { ...DEFAULT_PRICE, tryPerUsd: 0 })).toThrow(RangeError);
  });

  it('the route\'s defaults: every assumption is marked, and the numbers stay what the measured calls give', () => {
    const report = modelCost(SKELETON_ROUTE_COSTS, DEFAULT_PRICE);
    expect(report.items.filter((i) => i.assumption).map((i) => i.name)).toEqual(['fit check look (Opus)', 'server', 'storage']);
    // Typical: (0.0023 + 0.11 + 2 × 0.135 + 0.1164) × 1.3 + server 0.013 + storage 0.0088 = 0.6701.
    expect(report.usd.typical).toBeCloseTo(0.6701, 3);
    expect(report.usd.worst).toBeCloseTo(1.8158, 3);
    expect(report.priceRangeTry.low).toBeGreaterThan(40);
    expect(report.priceRangeTry.high).toBeLessThan(150);
  });
});
