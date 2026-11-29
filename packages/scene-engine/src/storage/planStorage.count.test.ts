/**
 * CV3-09 bölüm count — `planStorage` with `span.count`: the same width built from more, narrower bölüm of equal width; the counts a width
 * offers (`storageFeasibleCounts`); a count that cannot be built is refused; without a count the plan is the default one.
 */
import { describe, expect, it } from 'vitest';
import { rectRoom } from '../runs/runs.testkit';
import { storageFeasibleCounts, type StoragePlanRequest } from './plan';
import { okPlan, planIssues, planOf, requestOf } from './planStorage.testkit';
import { STORAGE_CATALOG } from './storageRuns.testkit';

const w0 = [{ wallId: 'w0' }];
const withCount = (width: number, count?: number): Pick<StoragePlanRequest, 'span'> => ({ span: { width, align: 'center', ...(count !== undefined ? { count } : {}) } });
const widths = (plan: ReturnType<typeof okPlan>) => plan.members.map((m) => Math.round(m.config.width * 1000) / 1000);

describe('storageFeasibleCounts', () => {
  it('hinged 2.40 m: two to six bölüm (0.4-1.2 m each), widest bölüm listed', () => {
    const counts = storageFeasibleCounts(STORAGE_CATALOG, 'HINGED', 'wardrobe', 2.4);
    expect(counts.map((c) => c.count)).toEqual([2, 3, 4, 5, 6]);
    expect(counts.map((c) => Math.round(c.width * 100))).toEqual([120, 80, 60, 48, 40]);
  });

  it('a narrow width offers only what fits: 0.9 m is one bölüm or two', () => {
    expect(storageFeasibleCounts(STORAGE_CATALOG, 'HINGED', 'wardrobe', 0.9).map((c) => c.count)).toEqual([1, 2]);
    expect(storageFeasibleCounts(STORAGE_CATALOG, 'HINGED', 'wardrobe', 0.4).map((c) => c.count)).toEqual([1]);
  });

  it('a sliding wardrobe up to 3.6 m a module, a TV unit and an unknown template give their own answers', () => {
    expect(storageFeasibleCounts(STORAGE_CATALOG, 'SLIDING', 'sliding', 2.4).map((c) => c.count)).toEqual([1, 2]);
    expect(storageFeasibleCounts(STORAGE_CATALOG, 'TV', 'tv', 1.8)).toEqual([]);
    expect(storageFeasibleCounts(STORAGE_CATALOG, 'HINGED', 'nope', 2.4)).toEqual([]);
  });
});

describe('planStorage: a bölüm count', () => {
  const room = rectRoom(4.4, 3);

  it('the default (no count) is two bölüm of 1.20 m at 2.40 m, and the same count asked for changes nothing', () => {
    const dflt = okPlan(planOf(room, requestOf('HINGED', w0, withCount(2.4))));
    expect(widths(dflt)).toEqual([1.2, 1.2]);
    expect(okPlan(planOf(room, requestOf('HINGED', w0, withCount(2.4, 2))))).toEqual(dflt);
  });

  it('more bölüm build narrower bölüm of equal width over the same width, validating clean', () => {
    for (const [count, each] of [[3, 0.8], [4, 0.6], [6, 0.4]] as const) {
      const plan = okPlan(planOf(room, requestOf('HINGED', w0, withCount(2.4, count))));
      expect(widths(plan)).toEqual(Array(count).fill(each));
      expect(plan.members.every((m) => m.role === 'main')).toBe(true);
      expect(planIssues(room, plan).filter((i) => i.severity === 'BLOCK')).toEqual([]);
    }
  });

  it('a width that does not divide evenly spreads the remainder in whole steps (equal within one step)', () => {
    const plan = okPlan(planOf(room, requestOf('HINGED', w0, withCount(2.45, 3))));
    const w = widths(plan);
    expect(w).toHaveLength(3);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(2.45, 3);
    expect(Math.max(...w) - Math.min(...w)).toBeLessThan(0.0101);
  });

  it('a count that cannot be built is refused with the nearest width', () => {
    for (const count of [1, 7]) {
      const r = planOf(room, requestOf('HINGED', w0, withCount(2.4, count)));
      expect('refused' in r && r.refused).toBe('span');
    }
  });

  it('a sliding wardrobe can be split in two equal modules', () => {
    const plan = okPlan(planOf(rectRoom(5, 3), requestOf('SLIDING', w0, withCount(2.4, 2))));
    expect(widths(plan)).toEqual([1.2, 1.2]);
  });

  it('without a span the count is ignored (whole wall unchanged)', () => {
    expect(okPlan(planOf(room, requestOf('HINGED', w0)))).toEqual(okPlan(planOf(room, requestOf('HINGED', w0, { span: undefined }))));
  });
});
