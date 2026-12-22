import { describe, expect, it } from 'vitest';
import type { CompactCandidate } from '../candidate-query.types';
import { spreadByPrice } from '../price-spread';
import { mergedProfile } from './style-profiles';
import {
  lightnessChroma, PAINT_WEIGHTS, paintTerm, wantsLightWall, rankCandidates, scoreCandidate, SCORE_WEIGHTS, seededUnit, styleRankingMode, unionById, type ScoreContext, type StyleRankingInput,
} from './style-ranking';

const cand = (id: string, price: number, tags: { style?: string[]; colour?: string[]; material?: string[] } = {}): CompactCandidate => ({
  id, name: id, price, currency: 'TRY', style: tags.style ?? [], colour: tags.colour ?? [], material: tags.material ?? [], variants: [], variantsTruncated: false,
  kind: 'OBJECT', dimsM: [1, 1, 1], anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], assetVersion: 1,
});
const ctx = (over: Partial<ScoreContext> = {}): ScoreContext => ({
  styles: ['japandi'], profile: mergedProfile(['japandi']), unitBudget: 0, prior: new Set(), scene: new Set(), spreadIds: new Set(), seed: 's', slotId: 'slot', ...over,
});
const ranking = (over: Partial<StyleRankingInput> = {}): StyleRankingInput => ({ mode: 'on', seed: 'req-1', priorProductIds: [], sceneProductIds: [], ...over });

describe('RD-3 style ranking: score', () => {
  it('flag parser: anything but shadow/on is off', () => {
    expect(styleRankingMode('on')).toBe('on');
    expect(styleRankingMode('shadow')).toBe('shadow');
    for (const v of [undefined, '', 'off', 'ON', true, false, 1]) expect(styleRankingMode(v)).toBe('off');
  });

  it('style tag, profile colour and material add; avoid hits subtract', () => {
    const plain = scoreCandidate(cand('a', 100), ctx());
    const styled = scoreCandidate(cand('b', 100, { style: ['Japandi'] }), ctx());
    expect(styled.style).toBe(SCORE_WEIGHTS.style);
    expect(styled.total - plain.total - (styled.jitter - plain.jitter)).toBeCloseTo(SCORE_WEIGHTS.style, 5);
    const tagged = scoreCandidate(cand('c', 100, { colour: ['bej', 'krem', 'ekru'], material: ['meşe', 'keten', 'bambu'] }), ctx());
    // two matches are the cap for each kind
    expect(tagged.colour).toBeCloseTo(2 * SCORE_WEIGHTS.colour);
    expect(tagged.material).toBeCloseTo(2 * SCORE_WEIGHTS.material);
    const avoided = scoreCandidate(cand('d', 100, { colour: ['altın'], material: ['kadife', 'plastik'] }), ctx());
    expect(avoided.avoid).toBeCloseTo(-3 * SCORE_WEIGHTS.avoid);
    expect(avoided.total).toBeLessThan(plain.total - 2.9 * SCORE_WEIGHTS.avoid + 0.31);
  });

  it('style dominates: the worst style-tagged product outranks the best untagged one (max colour + material, ideal price, spread, max jitter)', () => {
    const c = ctx({ unitBudget: 1000 });
    const worstTagged = Math.min(...Array.from({ length: 200 }, (_, i) => scoreCandidate(cand(`t${i}`, 300000, { style: ['japandi'] }), { ...c, seed: `s${i}` }).total));
    const bestUntagged = Math.max(...Array.from({ length: 200 }, (_, i) =>
      scoreCandidate(cand(`u${i}`, 1000, { colour: ['bej', 'krem'], material: ['meşe', 'keten'] }), { ...c, seed: `s${i}`, spreadIds: new Set([`u${i}`]) }).total));
    expect(worstTagged).toBeGreaterThan(bestUntagged);
  });

  it('price band: best at the unit budget, zero at a factor of 3 either side, none without a budget', () => {
    const at = (price: number, unitBudget: number) => scoreCandidate(cand('p', price), ctx({ unitBudget })).price;
    expect(at(1000, 1000)).toBeCloseTo(SCORE_WEIGHTS.price);
    expect(at(3000, 1000)).toBeCloseTo(0);
    expect(at(334, 1000)).toBeCloseTo(0, 1);
    expect(at(1500, 1000)).toBeGreaterThan(at(2500, 1000));
    expect(at(500, 0)).toBe(0);
  });

  it('prior and scene picks are penalised, never excluded', () => {
    const base = scoreCandidate(cand('x', 100), ctx());
    const both = scoreCandidate(cand('x', 100), ctx({ prior: new Set(['x']), scene: new Set(['x']) }));
    expect(both.penalty).toBeCloseTo(-(SCORE_WEIGHTS.prior + SCORE_WEIGHTS.scene));
    expect(both.total).toBeCloseTo(base.total + both.penalty);
  });

  it('seeded unit is deterministic, in [0,1) and seed sensitive', () => {
    expect(seededUnit('a|b|c')).toBe(seededUnit('a|b|c'));
    const values = Array.from({ length: 50 }, (_, i) => seededUnit(`k${i}|slot|p`));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThan(1);
    expect(new Set(values).size).toBe(50);
  });
});

describe('RD-3 style ranking: pick', () => {
  // 20 equal products (all ties on every term) and 3 clear japandi ones
  const ties = Array.from({ length: 20 }, (_, i) => cand(`t${String(i).padStart(2, '0')}`, 1000 + i * 50));
  const pool = [...ties, cand('j1', 1100, { style: ['japandi'], colour: ['bej'], material: ['meşe'] }), cand('j2', 1700, { style: ['japandi'], colour: ['krem'], material: ['keten'] }), cand('j3', 2300, { style: ['japandi'], material: ['bambu'] })];
  const run = (seed: string, extra: Partial<StyleRankingInput> = {}, p = pool) =>
    rankCandidates(p, 8, { styles: ['japandi'], unitBudget: 0, ranking: ranking({ seed, ...extra }), slotId: 's1' });

  it('style matches beat unrelated products and always reach the 8', () => {
    const ids = run('req-1').picked.map((c) => c.id);
    expect(ids).toHaveLength(8);
    for (const j of ['j1', 'j2', 'j3']) expect(ids).toContain(j);
  });

  it('same seed gives the same 8 rows in the same order; the input order does not matter', () => {
    expect(run('req-1').picked.map((c) => c.id)).toEqual(run('req-1').picked.map((c) => c.id));
    expect(run('req-1', {}, [...pool].reverse()).picked.map((c) => c.id)).toEqual(run('req-1').picked.map((c) => c.id));
  });

  it('a different seed changes the tied picks (not the clear winners)', () => {
    const sets = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => run(s).picked.map((c) => c.id).join(','));
    expect(new Set(sets).size).toBeGreaterThan(1);
    for (const s of sets) for (const j of ['j1', 'j2', 'j3']) expect(s).toContain(j);
  });

  it('output is price ordered like the spread cut', () => {
    const prices = run('req-1').picked.map((c) => c.price);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  it('prior and scene products are demoted but a slot with few candidates still fills', () => {
    const demoted = run('req-1', { priorProductIds: ['j1', 'j2'], sceneProductIds: ['j3'] });
    // j* lose their +3 style edge to the penalties, so unrelated products can now take their place
    expect(demoted.scores.find((s) => s.id === 'j1')?.total ?? -Infinity).toBeLessThan(run('req-1').scores.find((s) => s.id === 'j1')!.total);
    const few = [cand('only1', 100), cand('only2', 200)];
    const out = run('req-1', { priorProductIds: ['only1', 'only2'], sceneProductIds: ['only1'] }, few);
    expect(out.picked.map((c) => c.id)).toEqual(['only1', 'only2']);
  });

  it('a pool no larger than the limit keeps every row, in spread order', () => {
    const small = pool.slice(0, 5);
    expect(run('x', {}, small).picked.map((c) => c.id)).toEqual(spreadByPrice(small, 8).map((c) => c.id));
  });

  it('keeps a price spread term: with no other signal the pick still covers the price range', () => {
    const out = rankCandidates(ties, 8, { styles: ['japandi'], unitBudget: 0, ranking: ranking({ seed: 'k' }), slotId: 's' });
    const prices = out.picked.map((c) => c.price);
    expect(Math.min(...prices)).toBeLessThan(1000 + 20 * 50 / 3);
    expect(out.spread.map((c) => c.id)).toEqual(spreadByPrice(ties, 8).map((c) => c.id));
  });

  it('unionById dedupes by id, first list wins', () => {
    const a = cand('a', 1), a2 = cand('a', 2), b = cand('b', 3);
    expect(unionById([a], [a2, b]).map((c) => `${c.id}:${c.price}`)).toEqual(['a:1', 'b:3']);
  });
});

describe('RD-4 wall paint lightness/chroma term', () => {
  const paint = (id: string, hex: string | null, target: 'WALL' | 'FLOOR' = 'WALL') => ({
    ...cand(id, 100), kind: 'SURFACE', target, priceUnit: 'LITRE', coverageM2PerLitre: 10, coats: 2, repeatM: [1, 1], paintHex: hex,
  }) as unknown as CompactCandidate;
  it('prefers an off-white to a cream under a light palette, and reads hex safely', () => {
    expect(paintTerm(paint('a', '#f4f1ea'))).toBeGreaterThan(1.5);
    expect(paintTerm(paint('b', '#e9d2a2'))).toBeLessThan(0);
    expect(paintTerm(paint('c', '#7a1f1f'))).toBeLessThan(0);
    expect(paintTerm(paint('d', null))).toBe(0);
    expect(paintTerm(paint('e', 'nonsense'))).toBe(0);
    expect(paintTerm(paint('f', '#f4f1ea', 'FLOOR'))).toBe(0);
    expect(lightnessChroma('#ffffff')).toEqual({ lightness: 1, chroma: 0 });
  });
  it('is only applied with lightWall, and stays far below the style weight', () => {
    const c = ctx();
    expect(scoreCandidate(paint('a', '#f4f1ea'), c).paint).toBe(0);
    const on = scoreCandidate(paint('a', '#f4f1ea'), { ...c, lightWall: true });
    expect(on.paint).toBeGreaterThan(0);
    expect(on.total - scoreCandidate(paint('a', '#f4f1ea'), c).total).toBeCloseTo(on.paint, 6);
    expect(PAINT_WEIGHTS.paintMax).toBeLessThan(SCORE_WEIGHTS.style);
  });
  it('wantsLightWall: light tone or a soft style', () => {
    expect(wantsLightWall('LIGHT', ['modern'])).toBe(true);
    expect(wantsLightWall('DARK', ['Japandi'])).toBe(true);
    expect(wantsLightWall('MID', ['endüstriyel'])).toBe(false);
  });
});
