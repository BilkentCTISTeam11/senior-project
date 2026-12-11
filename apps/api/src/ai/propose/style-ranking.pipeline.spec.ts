import { describe, expect, it } from 'vitest';
import type { CandidateContext, CandidateResult, CandidateSlot, CompactCandidate } from '../candidate-query.types';
import { ProposalPipeline, type PipelinePorts } from './pipeline';
import { DEFAULT_OPTIONS, realClock, type Clock } from './stage-runner';
import { PREFERENCE_MIN_HEADROOM_MS } from './style-ranking';
import type { PlanSlot } from './slots';
import type { StyleRankingInput, StyleRankingSlotTrace } from './style-ranking';

/** RD-3: how the ranking hooks into `fetchCandidates` (flag off = unchanged cut; shadow = recorded only; on = ranked pool). */

const product = (i: number): CompactCandidate => ({
  id: `p${String(i).padStart(2, '0')}`, name: `p${i}`, price: 1000 + i * 100, currency: 'TRY',
  style: i % 5 === 0 ? ['japandi'] : i % 7 === 0 ? ['modern'] : [], colour: i % 5 === 0 ? ['bej'] : [], material: i % 5 === 0 ? ['meşe'] : [],
  variants: [], variantsTruncated: false, kind: 'OBJECT', dimsM: [2, 1, 0.8], anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], assetVersion: 1,
});
const CATALOGUE = Array.from({ length: 60 }, (_, i) => product(i));

/** A stand-in for the real service: category filter, the style overlap filter, price order, and the SPREAD pool of `limit` rows. */
function ports(clock: Clock = realClock, onCall?: () => void) {
  const calls: { style: string[]; colour: string[]; limit?: number }[] = [];
  const candidates = {
    async candidatesFor(slot: CandidateSlot, ctx: CandidateContext): Promise<CandidateResult> {
      calls.push({ style: slot.style, colour: slot.colour, limit: ctx.limit });
      onCall?.();
      const rows = CATALOGUE
        .filter((c) => slot.style.length === 0 || c.style.some((s) => slot.style.includes(s)))
        .filter((c) => c.price <= slot.priceMax && c.price >= (slot.priceMin ?? 0));
      // SPREAD: `limit` rows evenly over the price range (like spreadByPrice)
      const limit = ctx.limit ?? 10;
      const picked = rows.length <= limit ? rows : Array.from({ length: limit }, (_, k) => rows[Math.round((k * (rows.length - 1)) / (limit - 1))]!);
      return { slotId: slot.slotId, candidates: picked, scanned: rows.length, truncated: false, ...(picked.length ? {} : { emptyReason: 'NO_MATCH' as const }) };
    },
  };
  return { calls, pipeline: new ProposalPipeline({ candidates } as unknown as PipelinePorts, DEFAULT_OPTIONS, clock) };
}

const slot: PlanSlot = { slotId: 's1', category: 'kanepe', kind: 'OBJECT', layer: 'FURNITURE', count: 1, priority: 1, mustHave: true, named: false };
const room = { openings: [] } as never;
const budgets = new Map([['s1', { slotBudget: 20000, unitBudget: 3000 }]]);

type Fetch = (...a: unknown[]) => Promise<Map<string, { candidates: CompactCandidate[] }>>;
async function run(p: ReturnType<typeof ports>, ranking?: { input: StyleRankingInput; styles: string[]; trace: StyleRankingSlotTrace[] }, over: { slot?: PlanSlot; compact?: Set<string>; available?: number } = {}) {
  const fetch = (p.pipeline as unknown as { fetchCandidates: Fetch }).fetchCandidates.bind(p.pipeline);
  const out = await fetch([over.slot ?? slot], budgets, room, 'LIVING', over.available ?? 100000, over.compact ?? new Set(), ranking);
  return out.get('s1')!.candidates.map((c) => c.id);
}
const input = (over: Partial<StyleRankingInput> = {}): StyleRankingInput => ({ mode: 'on', seed: 'req-1', priorProductIds: [], sceneProductIds: [], ...over });

describe('RD-3 fetchCandidates ranking hook', () => {
  it('flag off (no ranking argument): one query, the plain spread of the pool', async () => {
    const p = ports();
    const ids = await run(p);
    expect(p.calls).toHaveLength(1);
    expect(ids).toHaveLength(8);
    expect(p.calls[0]).toMatchObject({ style: [], limit: 20 });
  });

  it('shadow: NO extra query, the response candidates equal the flag-off ones, the comparison of the existing pool is recorded', async () => {
    const off = await run(ports());
    const p = ports();
    const trace: StyleRankingSlotTrace[] = [];
    const ids = await run(p, { input: input({ mode: 'shadow' }), styles: ['japandi'], trace });
    expect(ids).toEqual(off);
    expect(p.calls).toHaveLength(1);
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({ slotId: 's1', mode: 'shadow', preferenceQuery: false, spread: off });
    expect(trace[0]!.picked.length).toBe(8);
  });

  it('on: the style-matching products of the preference query reach the 8', async () => {
    const p = ports();
    const ids = await run(p, { input: input(), styles: ['japandi'], trace: [] });
    expect(p.calls).toHaveLength(2);
    const japandi = ids.filter((id) => CATALOGUE.find((c) => c.id === id)!.style.includes('japandi'));
    const off = await run(ports());
    const offJapandi = off.filter((id) => CATALOGUE.find((c) => c.id === id)!.style.includes('japandi'));
    expect(japandi.length).toBeGreaterThan(offJapandi.length);
    expect(japandi.length).toBeGreaterThanOrEqual(6);
  });

  it('on: same seed, same 8 rows fed to selection; another seed differs among the ties', async () => {
    const a = await run(ports(), { input: input({ seed: 'k1' }), styles: ['japandi'], trace: [] });
    const a2 = await run(ports(), { input: input({ seed: 'k1' }), styles: ['japandi'], trace: [] });
    expect(a2).toEqual(a);
    const others = await Promise.all(['k2', 'k3', 'k4', 'k5'].map((s) => run(ports(), { input: input({ seed: s }), styles: ['japandi'], trace: [] })));
    expect(others.some((o) => o.join() !== a.join())).toBe(true);
  });

  it('on: products of a recent proposal are demoted but the slot still fills', async () => {
    const base = await run(ports(), { input: input(), styles: ['japandi'], trace: [] });
    const prior = await run(ports(), { input: input({ priorProductIds: base }), styles: ['japandi'], trace: [] });
    expect(prior).toHaveLength(8);
    expect(prior.filter((id) => base.includes(id)).length).toBeLessThan(8);
  });

  it('a brief without a style asks no preference query (objects)', async () => {
    const p = ports();
    const trace: StyleRankingSlotTrace[] = [];
    await run(p, { input: input(), styles: [], trace });
    expect(p.calls).toHaveLength(1);
    expect(trace[0]).toMatchObject({ preferenceQuery: false });
  });

  it('on: without deadline headroom the preference query is skipped (not counted) and the pool is ranked as is', async () => {
    let t = 0;
    const clock: Clock = { now: () => t, signal: realClock.signal };
    // the first (pool) query consumes the phase: leaves less than the headroom of the 5 s candidate phase
    const p = ports(clock, () => { t = DEFAULT_OPTIONS.candidatePhaseMs - PREFERENCE_MIN_HEADROOM_MS + 1; });
    const trace: StyleRankingSlotTrace[] = [];
    const ids = await run(p, { input: input(), styles: ['japandi'], trace });
    expect(p.calls).toHaveLength(1);
    expect(ids).toHaveLength(8);
    expect(trace[0]).toMatchObject({ preferenceQuery: false });
    // exactly at the headroom the query still runs
    t = 0;
    const q = ports(clock, () => { t = DEFAULT_OPTIONS.candidatePhaseMs - PREFERENCE_MIN_HEADROOM_MS; });
    await run(q, { input: input(), styles: ['japandi'], trace: [] });
    expect(q.calls).toHaveLength(2);
  });

  it('a compact-first slot skips ranking entirely (no query, no trace)', async () => {
    const off = await run(ports(), undefined, { compact: new Set(['s1']) });
    const p = ports();
    const trace: StyleRankingSlotTrace[] = [];
    const ids = await run(p, { input: input(), styles: ['japandi'], trace }, { compact: new Set(['s1']) });
    expect(ids).toEqual(off);
    expect(p.calls).toHaveLength(1);
    expect(trace).toEqual([]);
  });

  it('a surface slot with a colour wish takes the untouched wish path: no extra query, no trace', async () => {
    const surface: PlanSlot = { slotId: 's1', category: 'parke', kind: 'SURFACE', layer: 'FLOOR', surfaceTarget: 'FLOOR', count: 1, priority: 1, mustHave: true, named: false, wishColours: ['bej'] };
    const p = ports();
    const trace: StyleRankingSlotTrace[] = [];
    const ids = await run(p, { input: input(), styles: ['japandi'], trace }, { slot: surface, available: Number.MAX_SAFE_INTEGER });
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]!.colour).toEqual(['bej']);
    expect(ids.length).toBeGreaterThan(0);
    expect(trace).toEqual([]);
  });

  it('a surface slot without a wish asks the profile colours in its preference query', async () => {
    const surface: PlanSlot = { slotId: 's1', category: 'parke', kind: 'SURFACE', layer: 'FLOOR', surfaceTarget: 'FLOOR', count: 1, priority: 1, mustHave: true, named: false };
    const p = ports();
    await run(p, { input: input(), styles: ['japandi'], trace: [] }, { slot: surface, available: Number.MAX_SAFE_INTEGER });
    expect(p.calls).toHaveLength(2);
    expect(p.calls[1]!.colour).toContain('bej');
    expect(p.calls[1]!.style).toEqual([]);
  });

  it('a failing preference query only shrinks the pool', async () => {
    const p = ports();
    const real = p.pipeline as unknown as { ports: PipelinePorts };
    const first = real.ports.candidates.candidatesFor.bind(real.ports.candidates);
    let n = 0;
    real.ports.candidates.candidatesFor = async (s, c) => { n += 1; if (n === 2) throw new Error('boom'); return first(s, c); };
    expect(await run(p, { input: input(), styles: ['japandi'], trace: [] })).toHaveLength(8);
  });
});
