import { describe, expect, it } from 'vitest';
import {
  appearanceCosine, calibrateThreshold, type CandidateFeatures, cosine, decideMatch, DEFAULT_SIMILARITY_WEIGHTS, dimensionAgreement, type QueryFeatures,
  rankCandidates, retrievalMetrics, similarity,
} from './similarity';

/** A unit vector in 4-D with cosine `c` to e0 (injected embeddings: no model in CI). */
const vec = (c: number, axis = 1) => { const v = new Float32Array(4); v[0] = c; v[axis] = Math.sqrt(1 - c * c); return v; };
const e0 = vec(1);
const compat = (q: string, p: string) => (q === p ? 1 : q === 'sofa' && p === 'armchair' ? 0.5 : 0);
const query: QueryFeatures = { embeddings: [e0, e0], dims: [2.0, 0.85, 0.9], category: 'sofa', colourLab: [50, 0, 0] };
const cand = (id: string, over: Partial<CandidateFeatures> = {}): CandidateFeatures => ({
  productId: id, embeddings: [vec(0.8)], dims: [2.0, 0.85, 0.9], category: 'sofa', colourLab: [50, 0, 0], ...over,
});

describe('RS-01 three-part similarity', () => {
  it('cosine and best-photo appearance: mean over query views of the best product photo', () => {
    expect(cosine(e0, e0)).toBeCloseTo(1);
    const second = Math.max(0.5 * 0.9 + Math.sqrt(0.75 * 0.19), 0.5 * 0.4 + Math.sqrt(0.75 * 0.84));
    expect(appearanceCosine([e0, vec(0.5)], [vec(0.9), vec(0.4)])).toBeCloseTo((0.9 + second) / 2, 5);
    expect(appearanceCosine([], [e0])).toBeNull();
    expect(() => cosine(e0, new Float32Array(3))).toThrow();
  });

  it('dimension agreement is at scale 1 and may swap width/depth for floor items only', () => {
    expect(dimensionAgreement([2, 0.85, 0.9], [2, 0.85, 0.9]).score).toBe(1);
    const swapped = dimensionAgreement([0.9, 0.85, 2], [2, 0.85, 0.9]);
    expect(swapped.score).toBe(1);
    expect(swapped.swapped).toBe(true);
    expect(dimensionAgreement([0.9, 0.85, 2], [2, 0.85, 0.9], false).score).toBeLessThan(0.2);
    // 20 % larger on every axis: mean relative error 1/6 -> 1 - (1/6) / 0.5.
    expect(dimensionAgreement([1, 1, 1], [1.2, 1.2, 1.2]).score).toBeCloseTo(1 - 1 / 6 / 0.5, 5);
  });

  it('the score is the weighted mean of the components that exist; category 0 excludes', () => {
    const full = similarity(query, cand('a'), { compat })!;
    // appearance: cos 0.8 mapped with the siglip2 range [0.45, 0.8] -> 1; dimension 1; category 1; colour exp(0) = 1.
    expect(full.score).toBe(1);
    expect(full.components).toMatchObject({ appearance: 1, appearanceCos: 0.8, dimension: 1, category: 1, colour: 1, colourDE: 0 });
    const noColour = similarity({ ...query, colourLab: null }, cand('a', { embeddings: [vec(0.625)] }), { compat })!;
    const w = DEFAULT_SIMILARITY_WEIGHTS;
    expect(noColour.score).toBeCloseTo((0.5 * w.appearance + w.dimension + w.category) / (w.appearance + w.dimension + w.category), 3);
    expect(noColour.components.colour).toBeNull();
    expect(similarity(query, cand('t', { category: 'table' }), { compat })).toBeNull();
    expect(similarity(query, cand('z', { dims: [0, 1, 1] }), { compat })).toBeNull();
    expect(similarity(query, cand('arm', { category: 'armchair' }), { compat })!.components.category).toBe(0.5);
  });

  it('ranks best first; RS-03: never accepts by default, always the top 5 with the breakdown and "none" (generated)', () => {
    const ranked = rankCandidates(query, [cand('far', { dims: [1.2, 0.8, 0.8] }), cand('same'), cand('grey', { colourLab: [80, 0, 0] }), cand('t', { category: 'table' })], { compat });
    expect(ranked.map((r) => r.productId)).toEqual(['same', 'grey', 'far']);
    // A perfect score is still a question: the bench's look-alikes scored up to 0.97 out of the catalogue.
    const d = decideMatch(ranked);
    expect(d.kind).toBe('ask');
    if (d.kind !== 'ask') throw new Error('ask expected');
    expect(d).toMatchObject({ topScore: 1, none: 'generated', policy: 'ask' });
    expect(d.candidates.map((c) => [c.productId, c.rank])).toEqual([['same', 1], ['grey', 2], ['far', 3]]);
    expect(d.candidates[0]!.breakdown).toEqual({ image: 1, dimensions: 1, dimensionErr: 0, category: 1, colour: 1, colourDE: 0 });
    expect(d.candidates[1]!.breakdown.colour).toBeLessThan(1);
    const many = rankCandidates(query, Array.from({ length: 8 }, (_, i) => cand(`p${i}`, { dims: [2 + i * 0.05, 0.85, 0.9] })), { compat });
    const offer = decideMatch(many);
    expect(offer.kind === 'ask' && offer.candidates.length).toBe(5);
    expect(decideMatch([])).toEqual({ kind: 'ask', candidates: [], topScore: null, none: 'generated', policy: 'ask' });
  });

  it('rollback policy `threshold` keeps PR-1: accept at the threshold with visual evidence, else ask', () => {
    const ranked = rankCandidates(query, [cand('same'), cand('grey', { colourLab: [80, 0, 0] })], { compat });
    expect(decideMatch(ranked, { policy: 'threshold', threshold: 0.9 })).toEqual({ kind: 'accept', productId: 'same', score: 1, policy: 'threshold' });
    const below = decideMatch(ranked, { policy: 'threshold', threshold: 1.01, ask: 1 });
    expect(below.kind === 'ask' && below.candidates.map((c) => c.productId)).toEqual(['same']);
    // No visual evidence: size + category alone renormalise to 1, but nothing is accepted automatically.
    const blind = rankCandidates({ ...query, embeddings: [], colourLab: null }, [cand('same')], { compat });
    expect(blind[0]!.score).toBe(1);
    expect(decideMatch(blind, { policy: 'threshold', threshold: 0.75 }).kind).toBe('ask');
  });

  it('retrieval metrics: top-1/top-5 over catalogue objects, false matches over accepted ones, out-of-catalogue accept rate', () => {
    const cases = [
      { truth: ['a'], ranked: ['a', 'b'], topScore: 0.9 },
      { truth: ['c', 'c2'], ranked: ['x', 'y', 'c2'], topScore: 0.8 }, // top-5 hit via a same-shape variant, accepted wrongly at 0.75
      { truth: ['d'], ranked: ['q', 'r', 's', 't', 'u', 'd'], topScore: 0.6 },
      { truth: [], ranked: ['m'], topScore: 0.85 }, // not in the catalogue, accepted: a false match
      { truth: [], ranked: ['n'], topScore: 0.5 },
    ];
    const m = retrievalMetrics(cases, 0.75);
    expect(m).toMatchObject({ queries: 5, inCatalogue: 3, top1: 0.3333, top5: 0.6667, accepted: 3, falseAccepts: 2, falseMatchRate: 0.6667, falseAcceptRate: 0.4,
      outOfCatalogueAcceptRate: 0.5, correctAcceptRate: 0.3333 });
    const cal = calibrateThreshold(cases, 0);
    expect(cal.threshold).toBe(0.9);
    expect(cal.metrics.falseAccepts).toBe(0);
    expect(calibrateThreshold([{ truth: [], ranked: ['m'], topScore: 1 }], 0).threshold).toBeGreaterThan(1);
  });
});
