import { describe, expect, it } from 'vitest';
import { equivalenceScore, type EquivalentCandidate, isSimilarSize, rankEquivalentPages, rankEquivalents } from './equivalents';

const reference = { categorySlug: 'sofa', width: 2, depth: 0.9, height: 0.8, price: 1000, anchorType: 'FLOOR' };
const card = (id: string, scale: [number, number, number], extra: Partial<EquivalentCandidate> = {}): EquivalentCandidate => ({
  id,
  width: reference.width * scale[0],
  depth: reference.depth * scale[1],
  height: reference.height * scale[2],
  price: 1000,
  anchorType: 'FLOOR',
  ...extra,
});

describe('equivalents (60-E)', () => {
  it('ranks an identical size first and scores half and double size equally', () => {
    const same = card('same', [1, 1, 1]);
    const half = card('half', [0.5, 0.5, 0.5]);
    const double = card('double', [2, 2, 2]);
    expect(equivalenceScore(same, reference, 'FLOOR')).toBe(0);
    expect(equivalenceScore(half, reference, 'FLOOR')).toBeCloseTo(equivalenceScore(double, reference, 'FLOOR'), 12);
    const { similar, rest } = rankEquivalents([double, half, same], reference, 'FLOOR');
    expect(similar.map((c) => c.id)).toEqual(['same']);
    // Equal scores fall back to the id order (stable).
    expect(rest.map((c) => c.id)).toEqual(['double', 'half']);
  });

  it('weighs width over height over depth', () => {
    const wider = card('wider', [1.2, 1, 1]);
    const deeper = card('deeper', [1, 1.2, 1]);
    const taller = card('taller', [1, 1, 1.2]);
    const order = rankEquivalents([wider, deeper, taller], reference, 'FLOOR');
    expect([...order.similar, ...order.rest].map((c) => c.id)).toEqual(['deeper', 'taller', 'wider']);
  });

  it("penalises another anchor than the item's current one (N2), not the product's primary one", () => {
    const wall = card('wall', [1, 1, 1], { anchorType: 'WALL' });
    const floor = card('floor', [1.1, 1, 1]);
    expect(rankEquivalents([wall, floor], reference, 'FLOOR').similar.map((c) => c.id)).toEqual(['floor', 'wall']);
    // A wall-mounted TV whose product's primary anchor is FLOOR: WALL candidates now win.
    expect(rankEquivalents([wall, floor], reference, 'WALL').similar.map((c) => c.id)).toEqual(['wall', 'floor']);
    // Without the current anchor the reference product's own anchor is used.
    expect(equivalenceScore(wall, reference, undefined)).toBeCloseTo(0.15, 12);
  });

  it('adds a light price term that never outweighs size, and skips it when a price is 0', () => {
    const cheap = card('a-cheap', [1, 1, 1], { price: 250 });
    const close = card('b-close', [1, 1, 1], { price: 1100 });
    expect(rankEquivalents([cheap, close], reference, 'FLOOR').similar.map((c) => c.id)).toEqual(['b-close', 'a-cheap']);
    expect(equivalenceScore(card('free', [1, 1, 1], { price: 0 }), reference, 'FLOOR')).toBe(0);
    expect(equivalenceScore(cheap, { ...reference, price: undefined }, 'FLOOR')).toBe(0);
    // A clearly better size still beats a price match.
    const bigger = card('bigger', [1.3, 1, 1], { price: 1000 });
    expect(equivalenceScore(cheap, reference, 'FLOOR')).toBeLessThan(equivalenceScore(bigger, reference, 'FLOOR'));
  });

  it('compares thin dimensions from 1 cm (ε) so a zero depth does not explode', () => {
    const rug = { width: 2, depth: 0, height: 0.001 };
    const score = equivalenceScore({ id: 'r', ...rug, price: 1, anchorType: 'FLOOR' }, { ...rug, depth: 0.005 }, 'FLOOR');
    expect(Number.isFinite(score)).toBe(true);
    expect(score).toBe(0);
  });

  it('groups "Benzer boyut" only when every dimension is within ±25 % (N3)', () => {
    expect(isSimilarSize(card('in', [1.24, 0.81, 1.2]), reference)).toBe(true);
    // One dimension out is enough to leave the group, even when the weighted mean is small.
    expect(isSimilarSize(card('out', [1, 1.3, 1]), reference)).toBe(false);
  });

  it('rankEquivalentPages keeps the first batch and appends each later page ranked within itself (2026-11-03)', () => {
    const page1 = [card('a-far', [3, 3, 3]), card('a-same', [1, 1, 1])];
    const page2 = [card('b-mid', [1.5, 1.5, 1.5])];
    const page3 = [card('c-mid', [1.4, 1.4, 1.4]), card('c-same', [1.02, 1, 1]), card('a-same', [1, 1, 1])];
    const first = rankEquivalentPages([page1, page2], 2, reference, 'FLOOR');
    expect(first).toEqual({ similar: [page1[1]], rest: [page2[0], page1[0]], more: [] });
    const later = rankEquivalentPages([page1, page2, page3], 2, reference, 'FLOOR');
    // What was shown keeps its order; the new page's similar-size card first, then its rest; the repeat is dropped.
    expect(later.similar).toEqual(first.similar);
    expect(later.rest).toEqual(first.rest);
    expect(later.more.map((c) => c.id)).toEqual(['c-same', 'c-mid']);
    // A short first batch (page 2 failed and was retried later) appends page 2 too.
    expect(rankEquivalentPages([page1, page2], 1, reference, 'FLOOR').more.map((c) => c.id)).toEqual(['b-mid']);
  });
});
