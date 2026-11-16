import { summarizeCost } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { World, toCandidate, uuid } from './__fixtures__/world';
import {
  choiceTotal, choicesByTotal, choicesOf, enforceBudget, minimumTotal, proposalTotal, scratchScene, surfaceAreaOf, surfaceUnitWindow, toPriced, unitBudgets, unitPriceOf, type Pick,
} from './budget';
import type { PlanSlot } from './slots';
import { DEFAULT_BUDGET_SHARE } from './vocabulary';

const w = new World();
const room = w.room;
const roomId = uuid(1);
const make = (category: string, slot: Partial<PlanSlot>, pinned = false): Pick => {
  const list = w.products.filter((p) => p.category === category).sort((a, b) => a.price - b.price).map(toCandidate);
  const k = list[0]!.kind;
  return { slot: { slotId: 's1', category, kind: k, layer: 'FURNITURE', count: 1, priority: 3, mustHave: false, ...slot } as PlanSlot, candidates: list, candidateIndex: list.length - 1, variantIndex: null, pinned };
};

describe('totals are summarizeCost over a scratch scene', () => {
  it('05a5d: the AI budget total is vendor money only; it exposes no kitchen estimate', () => {
    const floor = make('parke', { slotId: 's1', kind: 'SURFACE', surfaceTarget: 'FLOOR', layer: 'FLOOR' });
    const total = proposalTotal(roomId, room, [floor]);
    expect(Object.keys(total).sort()).toEqual(['total', 'unpriced']);
    const priced = new Map(floor.candidates.map((c) => [c.id, toPriced(c, 'parke')] as const));
    expect(summarizeCost(scratchScene(roomId, [floor]), priced, room)).not.toHaveProperty('estimate');
  });
  it('prices LITRE and M2 surfaces exactly like summarizeCost', () => {
    const floor = make('parke', { slotId: 's1', kind: 'SURFACE', surfaceTarget: 'FLOOR', layer: 'FLOOR' });
    const paint = make('boya', { slotId: 's2', kind: 'SURFACE', surfaceTarget: 'WALL', layer: 'WALL' });
    const scene = scratchScene(roomId, [floor, paint]);
    const priced = new Map([
      ...floor.candidates.map((c) => [c.id, toPriced(c, 'parke')] as const),
      ...paint.candidates.map((c) => [c.id, toPriced(c, 'boya')] as const),
    ]);
    const direct = summarizeCost(scene, priced, room);
    expect(proposalTotal(roomId, room, [floor, paint]).total).toBe(direct.total);
    const area = surfaceAreaOf(floor.slot, room);
    const unit = floor.candidates[floor.candidateIndex]!.price;
    // CV2-18: a floor carries its category's waste allowance (parke 7 %), so it is billed for more than its area.
    const floorLine = direct.surfaceLines.find((l) => l.target === 'FLOOR')!;
    expect(floorLine.wastePct).toBe(7);
    expect(floorLine.quantity).toBeCloseTo(Math.ceil(area * 1.07 * 100 - 1e-9) / 100, 2);
    expect(floorLine.total).toBeCloseTo(floorLine.quantity * unit, 1);
    const wallLine = direct.surfaceLines.find((l) => l.target === 'WALL')!;
    expect(wallLine.unit).toBe('LITRE');
    expect(wallLine.quantity).toBeCloseTo(Math.ceil((wallLine.area * 2) / 10 * 10 - 1e-9) / 10, 5);
  });
  it('counts instances and opening products, and reports nothing unpriced', () => {
    const sofa = { ...make('kanepe', { count: 2 }), instances: 2 };
    const door = make('kapi', { slotId: 's9-o1', layer: 'DOOR', openingId: 'door-main', openingKind: 'DOOR' });
    const r = proposalTotal(roomId, room, [sofa, door]);
    expect(r.unpriced).toEqual([]);
    expect(r.total).toBe(2 * 82_900 + 16_800);
  });
});

describe('unitBudgets', () => {
  it('splits by layer share (rescaled over layers that have a slot), then by priority x count; surfaces keep the slot budget', () => {
    const slots = [
      make('kanepe', { slotId: 's1', priority: 5, count: 1 }).slot,
      make('hali', { slotId: 's2', layer: 'TEXTILE', priority: 5, count: 2 }).slot,
      make('parke', { slotId: 's3', kind: 'SURFACE', layer: 'FLOOR', surfaceTarget: 'FLOOR' }).slot,
    ];
    const share = { ...DEFAULT_BUDGET_SHARE };
    const b = unitBudgets(slots, share, 100_000);
    const used = share.furniture + share.textile + share.floor;
    expect(b.get('s1')!.unitBudget).toBeCloseTo(100_000 * share.furniture / used);
    expect(b.get('s2')!.unitBudget).toBeCloseTo(100_000 * share.textile / used / 2);
    expect(b.get('s3')!.slotBudget).toBeCloseTo(100_000 * share.floor / used);
    expect([...b.values()].reduce((n, x) => n + x.slotBudget, 0)).toBeCloseTo(100_000);
  });
  it('surface windows have no floor and cover LITRE products up to the upper bound', () => {
    const win = surfaceUnitWindow(10_000, 20);
    expect(win.min).toBe(0);
    expect(win.max).toBeCloseTo(1.25 * 2500);
  });
});

describe('enforceBudget', () => {
  const picks = (): Pick[] => [
    make('kanepe', { slotId: 's1', priority: 5, mustHave: true }),
    make('hali', { slotId: 's2', layer: 'TEXTILE', priority: 2 }),
    make('tv-unitesi', { slotId: 's3', priority: 3 }),
  ];
  it('returns the input when it already fits', () => {
    const r = enforceBudget(roomId, room, picks(), 1_000_000);
    expect(r).toMatchObject({ ok: true, downgrades: [], dropped: [] });
  });
  it('downgrades the lowest priority first, ties by higher unit price, to the next strictly cheaper choice, and records it', () => {
    const start = proposalTotal(roomId, room, picks()).total;
    const r = enforceBudget(roomId, room, picks(), start - 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.downgrades).toHaveLength(1);
    expect(r.downgrades[0]).toMatchObject({ slotId: 's2' });
    expect(r.downgrades[0]!.savedTry).toBe(17_500);
    expect(r.total).toBeLessThanOrEqual(start - 1);
  });
  it('is deterministic and never touches pinned picks', () => {
    const list = [...picks(), make('lambader', { slotId: 'p1', priority: 1 }, true)];
    const a = enforceBudget(roomId, room, list, 40_000);
    const b = enforceBudget(roomId, room, list, 40_000);
    expect(a).toEqual(b);
    if (a.ok) expect(a.picks.find((p) => p.pinned)!.candidateIndex).toBe(list[3]!.candidateIndex);
  });
  it('drops non-mustHave picks (lowest priority first) only when everyone is at the cheapest, and keeps mustHave to the end', () => {
    const cheapest = picks().map((p) => ({ ...p, candidateIndex: 0 }));
    const total = proposalTotal(roomId, room, cheapest).total;
    const r = enforceBudget(roomId, room, cheapest, total - 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dropped.map((d) => d.slotId)).toEqual(['s2']);
    const impossible = enforceBudget(roomId, room, [cheapest[0]!], 100);
    expect(impossible).toMatchObject({ ok: false });
  });
  it('AI-16 B1: a protected count keeps one curtain; extra instances are trimmed (one entry each) before the budget fails', () => {
    const sofa = { ...make('kanepe', { slotId: 's1', priority: 5, mustHave: true }), candidateIndex: 0 };
    const curtains = { ...make('perde', { slotId: 's2', layer: 'TEXTILE', priority: 3, mustHave: true, named: true, count: 3, protectedCount: 1 }), candidateIndex: 0 };
    const unit = unitPriceOf(curtains);
    const all = proposalTotal(roomId, room, [sofa, curtains]).total;
    const r = enforceBudget(roomId, room, [sofa, curtains], all - 2 * unit);
    expect(r).toMatchObject({ ok: true, dropped: [], trimmed: [{ slotId: 's2' }, { slotId: 's2' }] });
    if (r.ok) expect(r.picks.find((p) => p.slot.slotId === 's2')!.slot.count).toBe(1);
    expect(enforceBudget(roomId, room, [sofa, curtains], all - 2 * unit - 1)).toMatchObject({ ok: false });
    // minimumTotal prices only the protected instance; without protectedCount every instance counts.
    expect(minimumTotal(roomId, room, [], [sofa, curtains])).toBe(all - 2 * unit);
    expect(minimumTotal(roomId, room, [], [sofa, { ...curtains, slot: { ...curtains.slot, protectedCount: undefined } }])).toBe(all);
    // A non-mustHave pick still goes first, whole.
    const lamp = { ...make('lambader', { slotId: 's3', priority: 1 }), candidateIndex: 0 };
    const withLamp = enforceBudget(roomId, room, [sofa, curtains, lamp], all - unit);
    expect(withLamp).toMatchObject({ ok: true, dropped: [{ slotId: 's3' }], trimmed: [{ slotId: 's2' }] });
  });
  it('minimumTotal is pinned plus every mustHave slot at its cheapest', () => {
    const must = [make('kanepe', { slotId: 's1', mustHave: true }), make('tv-unitesi', { slotId: 's3', mustHave: true })];
    expect(minimumTotal(roomId, room, [], must)).toBe(58_900 + 14_900);
    expect(minimumTotal(roomId, room, [make('lambader', { slotId: 'p1' }, true)], must)).toBe(58_900 + 14_900 + 24_500);
  });
  it('choicesOf orders every (candidate, variant) pair cheapest first', () => {
    const list = w.products.filter((p) => p.category === 'kanepe').map(toCandidate);
    const c = choicesOf(list);
    expect(c.map((x) => x.unitPrice)).toEqual([...c.map((x) => x.unitPrice)].sort((a, b) => a - b));
    expect(c.length).toBe((1 + 2) + (1 + 2));
  });
  describe('S5: a surface slot with mixed M2 and LITRE candidates is compared by TRY total', () => {
    const paint = w.products.filter((p) => p.category === 'boya').map(toCandidate)[1]!;
    const parke = w.products.filter((p) => p.category === 'parke').map(toCandidate)[0]!;
    // A paint at 600 TRY/L covers 10 m2 per litre with 2 coats, so it costs 120 TRY/m2; a 150 TRY/m2 product costs more
    // although its unit price is far lower.
    const dear = { ...paint, id: uuid(901), name: 'Pahalı Boya', price: 600 };
    const m2 = { ...parke, id: uuid(902), name: 'Duvar Kaplama', target: 'WALL' as const, price: 150 };
    const wallPick = (candidateIndex: number): Pick => ({
      slot: { slotId: 's1', category: 'boya', kind: 'SURFACE', layer: 'WALL', surfaceTarget: 'WALL', count: 1, priority: 3, mustHave: true } as PlanSlot,
      candidates: [m2, dear], candidateIndex, variantIndex: null, pinned: false,
    });
    const area = surfaceAreaOf(wallPick(0).slot, room);

    it('orders the choices by their real TRY total, not by unit price', () => {
      expect(choicesOf([m2, dear]).map((c) => c.unitPrice)).toEqual([150, 600]);
      const byTotal = choicesByTotal(roomId, room, wallPick(0));
      expect(byTotal.map((c) => c.candidateIndex)).toEqual([1, 0]);
      expect(byTotal[0]!.total).toBeLessThan(byTotal[1]!.total);
      expect(byTotal[0]!.total).toBe(choiceTotal(roomId, room, wallPick(0), { candidateIndex: 1, variantIndex: null, unitPrice: 600 }));
      expect(byTotal[0]!.total).toBeCloseTo(120 * area, -2);
    });

    it('downgrades to the cheaper total instead of failing with a false BUDGET_TOO_LOW, and savedTry is a TRY difference', () => {
      const start = proposalTotal(roomId, room, [wallPick(0)]).total;
      const cheaper = proposalTotal(roomId, room, [wallPick(1)]).total;
      expect(cheaper).toBeLessThan(start);
      const max = (start + cheaper) / 2;
      expect(minimumTotal(roomId, room, [], [wallPick(0)])).toBe(cheaper);
      const r = enforceBudget(roomId, room, [wallPick(0)], max);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.picks[0]!.candidateIndex).toBe(1);
      expect(r.dropped).toEqual([]);
      expect(r.total).toBe(cheaper);
      expect(r.downgrades).toHaveLength(1);
      expect(r.downgrades[0]).toMatchObject({ fromProductId: m2.id, toProductId: dear.id });
      expect(r.downgrades[0]!.savedTry).toBeCloseTo(start - cheaper, 2);
      expect(r.downgrades[0]!.savedTry).toBeGreaterThan(1); // a TRY amount (unit delta x 1 would have been -450)
    });

    it('never moves a slot to a dearer total: from the cheapest total it stays put, and below that the result is not ok', () => {
      const cheaper = proposalTotal(roomId, room, [wallPick(1)]).total;
      expect(enforceBudget(roomId, room, [wallPick(1)], cheaper + 1)).toMatchObject({ ok: true, downgrades: [] });
      expect(enforceBudget(roomId, room, [wallPick(1)], cheaper - 1)).toMatchObject({ ok: false, minimumTotal: cheaper });
    });
  });
});
