import { describe, expect, it } from 'vitest';
import type { CompactCandidate } from '../candidate-query.types';
import { CAPACITY_RULE, isTightRoom, TIGHT_FLOOR_M2 } from './capacity';
import { COMPACT_KEEP, COMPACT_LIMIT, compactEligible, compactFirst, compactPlan } from './compact';

/** AI-07 E10e-c (spec 4.6.3.7): compact-first A3 ranking, eligibility and the tight-room rule. */

const obj = (id: string, w: number, d: number, price: number): CompactCandidate => ({
  id, name: id, price, currency: 'TRY', style: [], colour: [], material: [], variants: [], variantsTruncated: false,
  kind: 'OBJECT', dimsM: [w, d, 0.8], anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], assetVersion: 1,
});
/** Today's order: price ascending. 12 sofas, footprints 1.0 .. 3.2 m², the smallest ones are the most expensive. */
const pool = Array.from({ length: 12 }, (_, i) => obj(`c${String(i).padStart(2, '0')}`, 1 + 0.1 * (11 - i), 1, 1000 + 100 * i));
const fp = (c: CompactCandidate) => (c.kind === 'OBJECT' ? Math.round(c.dimsM[0] * c.dimsM[1] * 100) / 100 : NaN);

describe('AI-07 E10e-c compactFirst', () => {
  it('keeps the 6 smallest above the same-thing floor, then 2 from today\'s order', () => {
    const out = compactFirst(pool, pool);
    expect(out).toHaveLength(COMPACT_LIMIT);
    // Today's top 8: footprints 2.1 .. 1.4, median 1.75; floor 0.6 x 1.75 = 1.05, so 1.0 (c11) is not promoted.
    expect(out.slice(0, COMPACT_KEEP).map((c) => c.id)).toEqual(['c10', 'c09', 'c08', 'c07', 'c06', 'c05']);
    expect(out.slice(COMPACT_KEEP).map((c) => c.id)).toEqual(['c00', 'c01']);
  });

  it('the 0.6 x median floor holds: nothing below it is promoted, but it can still come from today\'s order', () => {
    const tiny = obj('tiny', 0.3, 0.3, 1);
    const today = [tiny, ...pool.slice(0, 7)];
    const out = compactFirst([...pool.slice(0, 7), tiny], today);
    expect(out.slice(0, COMPACT_KEEP).map((c) => c.id)).not.toContain('tiny');
    expect(out.map((c) => c.id)).toContain('tiny'); // first of today's order
  });

  it('is deterministic and independent of the pool order (ties: smaller max side, lower price, id)', () => {
    const shuffled = [...pool].reverse();
    expect(compactFirst(shuffled, pool)).toEqual(compactFirst(pool, pool));
    const a = obj('a', 2, 1, 500), b = obj('b', 1, 2, 400), c = obj('c', 1.6, 1.25, 300), d = obj('d', 2, 1, 500);
    expect(compactFirst([d, a, b, c], [c, b, a, d]).map((x) => x.id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('review F3: the cheapest of today\'s 8 is always offered, also when today\'s order is not by price (relaxed paths)', () => {
    // nearestToBudget-like order: the cheapest (the largest footprint) sits last of today's 8 and is not compact.
    const big = obj('cheap-big', 3, 1.2, 10);
    const today = [...pool.slice(0, 7), big, ...pool.slice(7)];
    const out = compactFirst([...pool, big], today);
    expect(out).toHaveLength(COMPACT_LIMIT);
    expect(out.map((c) => c.id)).toContain('cheap-big');
    expect(Math.min(...out.map((c) => c.price))).toBe(Math.min(...today.slice(0, COMPACT_LIMIT).map((c) => c.price)));
  });

  it('a pool of 8 or fewer keeps its content', () => {
    const small = pool.slice(0, 5);
    expect(new Set(compactFirst(small, small).map((c) => c.id))).toEqual(new Set(small.map((c) => c.id)));
    expect(compactFirst([], [])).toEqual([]);
  });
});

describe('AI-07 E10e-c eligibility and the tight-room rule', () => {
  it('floor-object categories only; adult beds never; a dining table only without planned seats', () => {
    for (const c of ['kanepe', 'koltuk', 'gardirop', 'sehpa', 'cocuk-karyolasi']) expect(compactEligible(c, false), c).toBe(true);
    for (const c of ['yatak', 'hali', 'lambader', 'perde', 'tablo', 'parke', 'kapi']) expect(compactEligible(c, false), c).toBe(false);
    expect(compactEligible('yemek-masasi', false)).toBe(true);
    expect(compactEligible('yemek-masasi', true)).toBe(false);
    expect(compactEligible('kanepe', true)).toBe(true);
  });

  it('tight: planned floor instances above N, or usable floor below TIGHT_FLOOR_M2 (edges)', () => {
    expect(TIGHT_FLOOR_M2).toBe(12);
    expect(CAPACITY_RULE).toEqual({ kind: 'perItem', a: 2.5 });
    expect(isTightRoom(6, { floorItems: 6, usableFloorM2: 15 })).toBe(false);
    expect(isTightRoom(7, { floorItems: 6, usableFloorM2: 15 })).toBe(true);
    expect(isTightRoom(1, { floorItems: 6, usableFloorM2: 12 })).toBe(false);
    expect(isTightRoom(1, { floorItems: 6, usableFloorM2: 11.5 })).toBe(true);
  });

  it('compactPlan counts floor instances (slots + pinned), picks floor OBJECT slots, never openings, surfaces, rugs or lights', () => {
    const slots = [
      { slotId: 's1', category: 'kanepe', kind: 'OBJECT' as const, count: 1 }, { slotId: 's2', category: 'koltuk', kind: 'OBJECT' as const, count: 2 },
      { slotId: 's3', category: 'hali', kind: 'OBJECT' as const, count: 1 }, { slotId: 's4', category: 'parke', kind: 'SURFACE' as const, count: 1 },
      { slotId: 's5-o1', category: 'kapi', kind: 'OBJECT' as const, openingId: 'd1', count: 1 }, { slotId: 's6', category: 'yatak', kind: 'OBJECT' as const, count: 1 },
      { slotId: 's7', category: 'lambader', kind: 'OBJECT' as const, count: 1 },
    ];
    const roomy = compactPlan(slots, [], { floorItems: 10, usableFloorM2: 30 });
    expect(roomy).toMatchObject({ tight: false, plannedFloorItems: 4 });
    expect(roomy.slotIds.size).toBe(0);
    const tight = compactPlan(slots, ['sehpa', 'tablo'], { floorItems: 4, usableFloorM2: 30 });
    expect(tight).toMatchObject({ tight: true, plannedFloorItems: 5 });
    expect([...tight.slotIds].sort()).toEqual(['s1', 's2']);
    const dining = compactPlan([{ slotId: 's1', category: 'yemek-masasi', kind: 'OBJECT', count: 1 }, { slotId: 's2', category: 'sandalye', kind: 'OBJECT', count: 4 }], [], { floorItems: 2, usableFloorM2: 30 });
    expect([...dining.slotIds]).toEqual(['s2']);
    // Review F4: a pinned seat also keeps the dining table out of compact-first.
    const pinnedSeat = compactPlan([{ slotId: 's1', category: 'yemek-masasi', kind: 'OBJECT', count: 1 }, { slotId: 's2', category: 'kanepe', kind: 'OBJECT', count: 1 }], ['sandalye'], { floorItems: 1, usableFloorM2: 30 });
    expect(pinnedSeat).toMatchObject({ tight: true, plannedFloorItems: 3 });
    expect([...pinnedSeat.slotIds]).toEqual(['s2']);
  });
});

describe('AI-07 E10e-c ranking fixtures', () => {
  it('footprints of the fixture pool are what the cases above assume', () => {
    expect(pool.map(fp)).toEqual([2.1, 2, 1.9, 1.8, 1.7, 1.6, 1.5, 1.4, 1.3, 1.2, 1.1, 1]);
  });
});
