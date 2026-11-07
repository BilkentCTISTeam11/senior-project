import { describe, expect, it } from 'vitest';
import type { CandidateContext, CandidateResult, CandidateSlot, CompactCandidate } from '../candidate-query.types';
import { World, toCandidate, worldCatalogue } from '../propose/__fixtures__/world';
import { categoryKey } from '../../../test/live/eval/catalogue';
import { classifyNoMatch, NO_MATCH_CAUSES, type ClassifyInput } from '../../../test/live/eval/classify';
import type { CandidatesPort, RecordedCall } from '../../../test/live/eval/recorder';

const world = new World();
const room = world.room;
const cand = (price: number, id = 'p'): CompactCandidate => ({ ...toCandidate(worldCatalogue().find((p) => p.category === 'kanepe')!), id, price });
const slot = (over: Partial<CandidateSlot> = {}): CandidateSlot => ({ slotId: 's1', category: 'kanepe', kind: 'OBJECT', style: [], colour: [], material: [], priceMin: 3_000, priceMax: 12_000, roomType: 'LIVING', ...over });
const empty = (over: Partial<CandidateResult> = {}): CandidateResult => ({ slotId: 's1', candidates: [], scanned: 0, truncated: false, emptyReason: 'NO_MATCH', emptyCause: 'PRICE_WINDOW', ...over });
const call = (s: CandidateSlot, result: CandidateResult = empty(), ctx: RecordedCall['ctx'] = { limit: 8 }): RecordedCall => ({ slot: s, ctx, result });

/** A fake port over a price list: honours price window and the roomType flag like the real service. */
function port(products: { price: number; roomOk?: boolean }[]): CandidatesPort & { calls: CandidateSlot[] } {
  const calls: CandidateSlot[] = [];
  return {
    calls,
    candidatesFor: async (s: CandidateSlot, _ctx: CandidateContext): Promise<CandidateResult> => {
      calls.push(s);
      const found = products
        .filter((p) => (s.roomType ? p.roomOk !== false : true))
        .filter((p) => p.price >= (s.priceMin ?? 0) && p.price <= s.priceMax)
        .sort((a, b) => a.price - b.price).map((p, i) => cand(p.price, `p${i}`));
      return { slotId: s.slotId, candidates: found, scanned: found.length, truncated: false };
    },
  };
}

const base = (over: Partial<ClassifyInput> = {}): ClassifyInput => ({
  slot: { slotId: 's1', category: 'kanepe', kind: 'OBJECT', layer: 'FURNITURE', count: 1, priority: 5, mustHave: true },
  calls: [call(slot())], port: port([{ price: 5_000 }]), room, bandMax: 90_000, emptyStatic: new Set(), ...over,
});

describe('noMatchCause classifier (real candidates port in a run, a fake one here)', () => {
  it('has the documented causes', () => {
    expect(NO_MATCH_CAUSES).toEqual(['PHASE_TIMEOUT', 'CATEGORY_EMPTY_STATIC', 'ROOM_TYPE', 'OVER_AVAILABLE', 'OVER_RELAXED', 'STRICT_WINDOW_ONLY', 'NO_OPENING', 'UNEXPLAINED']);
  });

  it('PHASE_TIMEOUT: no recorded result for the slot, or a result the pipeline never saw', async () => {
    expect(await classifyNoMatch(base({ calls: [] }))).toBe('PHASE_TIMEOUT');
    expect(await classifyNoMatch(base({ calls: [call(slot(), { slotId: 's1', candidates: [cand(5_000)], scanned: 1, truncated: false })] }))).toBe('PHASE_TIMEOUT');
  });

  it('CATEGORY_EMPTY_STATIC wins over everything else, without looking at the room type', async () => {
    const p = port([{ price: 5_000 }]);
    expect(await classifyNoMatch(base({ port: p, emptyStatic: new Set([categoryKey('kanepe', 'OBJECT')]) }))).toBe('CATEGORY_EMPTY_STATIC');
    expect(p.calls).toHaveLength(0); // decided from the fixture alone
  });

  it('ROOM_TYPE: products exist only without the room type filter (a pipeline defect, so it stays in the Adj denominator)', async () => {
    expect(await classifyNoMatch(base({ port: port([{ price: 5_000, roomOk: false }]) }))).toBe('ROOM_TYPE');
  });

  it('OVER_AVAILABLE: even the cheapest eligible product costs more than the band max', async () => {
    expect(await classifyNoMatch(base({ port: port([{ price: 95_000 }]), bandMax: 90_000 }))).toBe('OVER_AVAILABLE');
  });

  it('OVER_RELAXED: the cheapest eligible product is dearer than the relaxed ceiling (or the strict one when no relaxed query ran)', async () => {
    const strict = call(slot({ priceMin: 3_000, priceMax: 12_000 }));
    const relaxed = call(slot({ priceMin: 0, priceMax: 40_000 }), empty(), { limit: 20 });
    expect(await classifyNoMatch(base({ calls: [strict, relaxed], port: port([{ price: 60_000 }]) }))).toBe('OVER_RELAXED');
    expect(await classifyNoMatch(base({ calls: [strict], port: port([{ price: 20_000 }]) }))).toBe('OVER_RELAXED');
  });

  it('STRICT_WINDOW_ONLY: an eligible product sits inside the relaxed window yet the slot ended NO_MATCH (target 0)', async () => {
    const strict = call(slot({ priceMin: 3_000, priceMax: 12_000 }));
    const relaxed = call(slot({ priceMin: 0, priceMax: 40_000 }), empty(), { limit: 20 });
    expect(await classifyNoMatch(base({ calls: [strict, relaxed], port: port([{ price: 30_000 }]) }))).toBe('STRICT_WINDOW_ONLY');
    // No relaxed query ran and the product is below the strict floor: also a window miss.
    expect(await classifyNoMatch(base({ calls: [strict], port: port([{ price: 1_000 }]) }))).toBe('STRICT_WINDOW_ONLY');
  });

  it('UNEXPLAINED when nothing is eligible with or without the room type and the fixture did not say empty', async () => {
    expect(await classifyNoMatch(base({ port: port([]) }))).toBe('UNEXPLAINED');
  });

  it('applies the order: timeout, then static emptiness, then room type, then the price causes', async () => {
    // roomOk false AND dear: room type is reported first.
    expect(await classifyNoMatch(base({ port: port([{ price: 99_000, roomOk: false }]) }))).toBe('ROOM_TYPE');
    // static emptiness beats room type.
    expect(await classifyNoMatch(base({ port: port([{ price: 5_000, roomOk: false }]), emptyStatic: new Set([categoryKey('kanepe', 'OBJECT')]) }))).toBe('CATEGORY_EMPTY_STATIC');
    // a missing record beats static emptiness.
    expect(await classifyNoMatch(base({ calls: [], emptyStatic: new Set([categoryKey('kanepe', 'OBJECT')]) }))).toBe('PHASE_TIMEOUT');
  });

  it('prices a surface through its covered area (a floor finish dearer than the band is OVER_AVAILABLE)', async () => {
    const surfaceSlot = slot({ slotId: 's2', category: 'parke', kind: 'SURFACE', surfaceTarget: 'FLOOR', priceMin: 0, priceMax: 100 });
    const parke = toCandidate(worldCatalogue().find((p) => p.category === 'parke')!);
    const dear = { ...parke, price: 5_000 };
    const surfacePort: CandidatesPort = { candidatesFor: async (s) => ({ slotId: s.slotId, candidates: [dear], scanned: 1, truncated: false }) };
    const cause = await classifyNoMatch(base({
      slot: { slotId: 's2', category: 'parke', kind: 'SURFACE', surfaceTarget: 'FLOOR', layer: 'FLOOR', count: 1, priority: 3, mustHave: false },
      calls: [call(surfaceSlot, empty({ slotId: 's2' }))], port: surfacePort, bandMax: 10_000,
    }));
    expect(cause).toBe('OVER_AVAILABLE');
  });
});
