import { describe, expect, it } from 'vitest';
import { choicesToCases, matchChoiceSchema, recordChoice } from './match-choice';
import { calibrateThreshold, type CandidateFeatures, decideMatch, DEFAULT_SIMILARITY_WEIGHTS, type QueryFeatures, rankCandidates, retrievalMetrics } from './similarity';

const vec = (c: number) => { const v = new Float32Array(4); v[0] = c; v[1] = Math.sqrt(1 - c * c); return v; };
const compat = (q: string, p: string) => (q === p ? 1 : 0);
const query: QueryFeatures = { embeddings: [vec(1)], dims: [2, 0.85, 0.9], category: 'sofa', colourLab: [50, 0, 0] };
const cand = (id: string, c: number): CandidateFeatures => ({ productId: id, embeddings: [vec(c)], dims: [2, 0.85, 0.9], category: 'sofa', colourLab: [50, 0, 0] });
const ctx = { objectKey: 'obj-1', model: 'siglip2', weights: DEFAULT_SIMILARITY_WEIGHTS, at: new Date('2026-11-23T10:00:00Z') };

function offer() {
  const d = decideMatch(rankCandidates(query, [cand('a', 0.8), cand('b', 0.7), cand('c', 0.6)], { compat }));
  if (d.kind !== 'ask') throw new Error('ask expected');
  return d;
}

describe('RS-03 match choice record (calibration input)', () => {
  it('records the pick with rank and breakdown; "none" falls back to the generated model', () => {
    const r = recordChoice(offer(), { kind: 'product', productId: 'b' }, ctx);
    expect(r.choice).toEqual({ kind: 'product', productId: 'b', rank: 2 });
    expect(r.offered.map((o) => o.productId)).toEqual(['a', 'b', 'c']);
    expect(r.offered[0]!.breakdown).toMatchObject({ image: 1, dimensions: 1, category: 1, colour: 1 });
    expect(Object.keys(r).sort()).toEqual(['at', 'choice', 'model', 'objectKey', 'offered', 'policy', 'v', 'weights']);
    expect(recordChoice(offer(), { kind: 'none' }, ctx).choice).toEqual({ kind: 'none', fallback: 'generated' });
    expect(() => recordChoice(offer(), { kind: 'product', productId: 'zzz' }, ctx)).toThrow();
    // `ask` above 5 is capped, so a record can always be made.
    const many = decideMatch(rankCandidates(query, Array.from({ length: 8 }, (_, i) => cand(`p${i}`, 0.8 - i * 0.02)), { compat }), { ask: 8 });
    if (many.kind !== 'ask') throw new Error('ask expected');
    expect(many.candidates).toHaveLength(5);
    expect(recordChoice(many, { kind: 'product', productId: 'p4' }, ctx).choice).toMatchObject({ rank: 5 });
  });

  it('the schema refuses a pick that was not offered at that rank, extra fields and more than 5 rows', () => {
    const r = recordChoice(offer(), { kind: 'product', productId: 'a' }, ctx);
    expect(matchChoiceSchema.safeParse({ ...r, choice: { kind: 'product', productId: 'a', rank: 2 } }).success).toBe(false);
    expect(matchChoiceSchema.safeParse({ ...r, userId: 'u1' }).success).toBe(false);
    const six = Array.from({ length: 6 }, (_, i) => ({ ...r.offered[0]!, productId: `p${i}`, rank: i + 1 }));
    expect(matchChoiceSchema.safeParse({ ...r, offered: six }).success).toBe(false);
    expect(matchChoiceSchema.safeParse({ ...r, offered: [r.offered[1], r.offered[0]] }).success).toBe(false);
  });

  it('records become retrieval cases: the pick is the truth, "none" is out of catalogue; other weights are skipped', () => {
    const recs = [
      recordChoice(offer(), { kind: 'product', productId: 'a' }, ctx),
      recordChoice(offer(), { kind: 'product', productId: 'c' }, ctx),
      recordChoice(offer(), { kind: 'none' }, ctx),
      { ...recordChoice(offer(), { kind: 'none' }, ctx), weights: { appearance: 1, dimension: 0, category: 0, colour: 0 } },
    ];
    const cases = choicesToCases(recs, { model: 'siglip2', weights: DEFAULT_SIMILARITY_WEIGHTS });
    expect(cases).toHaveLength(3);
    expect(cases[2]).toEqual({ truth: [], ranked: ['a', 'b', 'c'], topScore: 1 });
    const m = retrievalMetrics(cases, 0.75);
    expect(m).toMatchObject({ queries: 3, inCatalogue: 2, top1: 0.5, top5: 1, falseAccepts: 2 });
    expect(calibrateThreshold(cases, 0).threshold).toBeGreaterThan(1);
  });
});
