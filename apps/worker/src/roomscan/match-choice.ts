import { z } from 'zod';
import type { MatchDecision, MatchOfferCandidate, RetrievalCase, SimilarityWeights } from './similarity.js';

/**
 * RS-03 (PR-2): the record of what the user picked on the "is it one of these?" sheet, for the later calibration of an identity signal
 * (an auto-accept rule is only allowed once a signal beyond the three-part score is proven on such records).
 * Ids, ranks and scores only: no photo, no embedding, no user id, no world coordinate. `objectKey` is the scanned object's own id.
 * Storage is NOT wired in this PR: the intended home is the existing match-decisions record (API 2.4 `entries`), which is already covered
 * by the room/account delete paths; a new table would need a migration and its own purge (see RS-03 spec).
 */
const breakdown = z.object({
  image: z.number().min(0).max(1).nullable(),
  dimensions: z.number().min(0).max(1),
  dimensionErr: z.number().min(0),
  category: z.number().min(0).max(1),
  colour: z.number().min(0).max(1).nullable(),
  colourDE: z.number().min(0).nullable(),
}).strict();

const offered = z.object({ productId: z.string().min(1).max(64), rank: z.number().int().min(1).max(5), score: z.number().min(0).max(1), breakdown }).strict();

export const matchChoiceSchema = z.object({
  v: z.literal(1),
  objectKey: z.string().min(1).max(64),
  policy: z.enum(['ask', 'threshold']),
  /** Embedding model key and the weights the scores were made with (scores of different weights are not comparable). */
  model: z.string().min(1).max(32),
  weights: z.object({ appearance: z.number(), dimension: z.number(), category: z.number(), colour: z.number() }).strict(),
  offered: z.array(offered).max(5),
  choice: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('product'), productId: z.string().min(1).max(64), rank: z.number().int().min(1).max(5) }).strict(),
    /** "None of these": the object keeps its generated model (or the box/template when there is none). */
    z.object({ kind: z.literal('none'), fallback: z.literal('generated') }).strict(),
  ]),
  at: z.iso.datetime(),
}).strict().superRefine((r, ctx) => {
  r.offered.forEach((c, i) => { if (c.rank !== i + 1) ctx.addIssue({ code: 'custom', message: 'offered ranks must be 1..n in order', path: ['offered', i, 'rank'] }); });
  if (r.choice.kind === 'product') {
    const { productId, rank } = r.choice;
    if (!r.offered.some((c) => c.productId === productId && c.rank === rank)) ctx.addIssue({ code: 'custom', message: 'the chosen product was not offered at that rank', path: ['choice'] });
  }
});

export type MatchChoiceRecord = z.infer<typeof matchChoiceSchema>;
export type UserChoice = { kind: 'product'; productId: string } | { kind: 'none' };

export function recordChoice(
  decision: Extract<MatchDecision, { kind: 'ask' }>,
  choice: UserChoice,
  ctx: { objectKey: string; model: string; weights: Readonly<SimilarityWeights>; at: Date },
): MatchChoiceRecord {
  const offeredRows: MatchOfferCandidate[] = decision.candidates;
  let c: MatchChoiceRecord['choice'];
  if (choice.kind === 'product') {
    const hit = offeredRows.find((o) => o.productId === choice.productId);
    if (!hit) throw new Error('the chosen product was not offered');
    c = { kind: 'product', productId: hit.productId, rank: hit.rank };
  } else {
    c = { kind: 'none', fallback: 'generated' };
  }
  return matchChoiceSchema.parse({
    v: 1, objectKey: ctx.objectKey, policy: decision.policy, model: ctx.model, weights: { ...ctx.weights },
    offered: offeredRows.map((o) => ({ productId: o.productId, rank: o.rank, score: o.score, breakdown: { ...o.breakdown } })),
    choice: c, at: ctx.at.toISOString(),
  });
}

/**
 * Records -> retrieval cases for `retrievalMetrics` / `calibrateThreshold`. The user's pick is the truth; "none" counts as not in the
 * catalogue. Bias: a product the user would have recognised below rank 5 is never seen, so "none" is an upper bound of out-of-catalogue
 * and top-5 accuracy is optimistic. Records made with other weights or another model are skipped (their scores are not comparable).
 */
export function choicesToCases(records: readonly MatchChoiceRecord[], filter?: { model: string; weights: Readonly<SimilarityWeights> }): RetrievalCase[] {
  const same = (w: MatchChoiceRecord['weights'], f: Readonly<SimilarityWeights>) => w.appearance === f.appearance && w.dimension === f.dimension && w.category === f.category && w.colour === f.colour;
  return records
    .filter((r) => !filter || (r.model === filter.model && same(r.weights, filter.weights)))
    .map((r) => ({
      truth: r.choice.kind === 'product' ? [r.choice.productId] : [],
      ranked: r.offered.map((o) => o.productId),
      topScore: r.offered[0]?.score ?? null,
    }));
}
