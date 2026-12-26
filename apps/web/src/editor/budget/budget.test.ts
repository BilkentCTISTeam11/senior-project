// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { budgetKey, budgetStatus, parseBudget, readBudget, writeBudget } from './budget';

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('budget target (task 73)', () => {
  it('reads whole lira, grouped or not, and nothing else', () => {
    expect(['50000', '50.000', '50,000 ₺', ' 1 250 000 TL'].map(parseBudget)).toEqual([50000, 50000, 50000, 1250000]);
    expect(['', '0', '-5', '12,5', '1.5', 'abc', '9999999999'].map(parseBudget)).toEqual([null, null, null, null, null, null, null]);
  });

  it('is over only above the budget, to the kuruş', () => {
    expect(budgetStatus(1000, 1000)).toEqual({ over: false, difference: 0 });
    expect(budgetStatus(1000.4, 1000)).toEqual({ over: true, difference: 0.4 });
    expect(budgetStatus(750.25, 1000)).toEqual({ over: false, difference: 249.75 });
  });

  it('keeps one figure per design and clears it', () => {
    writeBudget('a', 5000);
    writeBudget('b', 7000);
    expect(window.localStorage.getItem(budgetKey('a'))).toBe('5000');
    expect([readBudget('a'), readBudget('b'), readBudget('c')]).toEqual([5000, 7000, null]);
    writeBudget('a', null);
    expect(readBudget('a')).toBeNull();
  });

  it('survives blocked storage in memory', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    expect(readBudget('x')).toBeNull();
    writeBudget('x', 900);
    expect(readBudget('x')).toBe(900);
    writeBudget('x', null);
    expect(readBudget('x')).toBeNull();
  });
});
