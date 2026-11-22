import { colourScore, mapCos, sizeEval } from '../room-match/core/score.js';
import type { Lab } from '../room-match/core/colour.js';
import type { Dims } from '../room-match/core/group.js';

/**
 * RS-01: the founder's three-part similarity for "is this scanned object that catalogue product?" (decision 2026-11-22, ClickUp z8tj1j2x6y):
 *   (1) appearance: image-embedding cosine (SigLIP 2 base in production), best catalogue photo per query view, mean over the query views,
 *       mapped to 0..1 with the matcher's calibrated range (`mapCos`);
 *   (2) dimension agreement: the ARKit box (w, h, d) against the product's catalogue size at scale 1 (a product is sold at its own size;
 *       w/d may swap for floor items), the matcher's `sizeEval` raw score;
 *   (3) category + colour: the category compatibility (0 excludes the product) and exp(-dE2000 / 30) of the dominant colours.
 * The score is the weighted mean of the components that exist (a missing colour or missing embeddings renormalise the weights).
 * RS-03: the user always chooses among the top 5 (`decideMatch`, policy `ask`); PR-1's accept threshold remains only for rollback and for
 * the retrieval metrics. Weights and thresholds are
 * PROVISIONAL and are calibrated on the 20-object evaluation (pre-registered); the false-match rate at the chosen threshold is reported.
 * Pure: embeddings are injected (no model is loaded here), so it runs in CI without any download.
 */
export interface SimilarityWeights {
  appearance: number;
  dimension: number;
  category: number;
  colour: number;
}

/** Provisional (not calibrated): appearance and size dominate as in the matcher's WEIGHTS_PHOTO; category and colour share the rest. */
export const DEFAULT_SIMILARITY_WEIGHTS: Readonly<SimilarityWeights> = { appearance: 0.45, dimension: 0.3, category: 0.1, colour: 0.15 };
/** Provisional threshold of PR-1 (policy `threshold`, rollback only) and of the retrieval metrics' "would be accepted" counts. */
export const DEFAULT_ACCEPT_THRESHOLD = 0.75;

export interface QueryFeatures {
  /** One L2-normalised embedding per query view (e.g. MATCH crops). May be empty (appearance then drops out). */
  embeddings: readonly Float32Array[];
  /** Measured box size in metres: width, height, depth. */
  dims: Dims;
  category: string;
  colourLab: Lab | null;
  /** Wall items keep their facing: no width/depth swap. */
  allowSwap?: boolean;
}

export interface CandidateFeatures {
  productId: string;
  /** L2-normalised embeddings of the product's catalogue photos (or renders). */
  embeddings: readonly Float32Array[];
  dims: Dims;
  category: string;
  colourLab: Lab | null;
}

/** Category compatibility in 0..1; 0 excludes the product. */
export type CategoryCompat = (queryCategory: string, productCategory: string) => number;

export interface SimilarityOptions {
  weights?: Readonly<SimilarityWeights>;
  compat: CategoryCompat;
  /** Key of the embedding model's calibrated cosine range in `APP_RANGE` (score.ts). */
  model?: string;
}

export interface SimilarityComponents {
  appearance: number | null;
  appearanceCos: number | null;
  dimension: number;
  dimensionErr: number;
  swapped: boolean;
  category: number;
  colour: number | null;
  colourDE: number | null;
}

export interface SimilarityResult {
  productId: string;
  score: number;
  components: SimilarityComponents;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error('embedding length mismatch');
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** Mean over the query views of the best cosine against the product's photos; null when either side has no embedding. */
export function appearanceCosine(query: readonly Float32Array[], product: readonly Float32Array[]): number | null {
  if (!query.length || !product.length) return null;
  let total = 0;
  for (const q of query) {
    let best = -Infinity;
    for (const p of product) best = Math.max(best, cosine(q, p));
    total += best;
  }
  return total / query.length;
}

/** Size agreement at scale 1 (the matcher's raw size score): 1 = same size, 0 = mean relative axis error >= 50 %. */
export function dimensionAgreement(measured: Dims, product: Dims, allowSwap = true): { score: number; err: number; swapped: boolean } {
  const ev = sizeEval([measured], product, allowSwap, 0);
  return { score: ev.rawScore, err: ev.rawErr, swapped: ev.swappedRaw };
}

const round = (x: number, n = 4) => Math.round(x * 10 ** n) / 10 ** n;

/** The three-part score of one candidate, or null when the category excludes it or its size is unusable. */
export function similarity(query: QueryFeatures, candidate: CandidateFeatures, opts: SimilarityOptions): SimilarityResult | null {
  const w = opts.weights ?? DEFAULT_SIMILARITY_WEIGHTS;
  const category = opts.compat(query.category, candidate.category);
  if (!(category > 0)) return null;
  if (Math.min(...candidate.dims) <= 0 || Math.min(...query.dims) <= 0) return null;
  const cos = appearanceCosine(query.embeddings, candidate.embeddings);
  const appearance = cos === null ? null : mapCos(opts.model ?? 'siglip2', cos);
  const dim = dimensionAgreement(query.dims, candidate.dims, query.allowSwap ?? true);
  let colour: number | null = null;
  let de: number | null = null;
  if (query.colourLab && candidate.colourLab) {
    const c = colourScore(query.colourLab, candidate.colourLab);
    colour = c.score;
    de = c.de;
  }
  const parts: Array<[number | null, number]> = [[appearance, w.appearance], [dim.score, w.dimension], [Math.min(1, category), w.category], [colour, w.colour]];
  let num = 0;
  let den = 0;
  for (const [v, wt] of parts) {
    if (v === null || !(wt > 0)) continue;
    num += v * wt;
    den += wt;
  }
  return {
    productId: candidate.productId,
    score: round(den > 0 ? num / den : 0),
    components: {
      appearance: appearance === null ? null : round(appearance), appearanceCos: cos === null ? null : round(cos), dimension: round(dim.score), dimensionErr: round(dim.err),
      swapped: dim.swapped, category: round(category, 3), colour: colour === null ? null : round(colour), colourDE: de === null ? null : round(de, 2),
    },
  };
}

/** Every compatible candidate, best first (ties: smaller size error, then product id). */
export function rankCandidates(query: QueryFeatures, candidates: readonly CandidateFeatures[], opts: SimilarityOptions): SimilarityResult[] {
  const out: SimilarityResult[] = [];
  for (const c of candidates) {
    const r = similarity(query, c, opts);
    if (r) out.push(r);
  }
  return out.sort((a, b) => b.score - a.score || a.components.dimensionErr - b.components.dimensionErr || (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0));
}

export type MatchPolicy = 'ask' | 'threshold';

/** One row of the "is it one of these?" sheet: the candidate and the three parts of its score, as the user sees them. */
export interface MatchOfferCandidate {
  productId: string;
  /** 1-based rank in the offer. */
  rank: number;
  score: number;
  breakdown: {
    /** Appearance (image embedding), 0..1; null when no photo was compared. */
    image: number | null;
    /** Dimension agreement at scale 1, 0..1, and the mean relative axis error behind it. */
    dimensions: number;
    dimensionErr: number;
    /** Category compatibility 0..1 and colour agreement 0..1 (null without colours), with the colour distance (dE2000). */
    category: number;
    colour: number | null;
    colourDE: number | null;
  };
}

export type MatchDecision =
  | { kind: 'accept'; productId: string; score: number; policy: 'threshold' }
  /** The user picks one of `candidates` or "none of these" (`none`: the object keeps its generated model, else the box/template). */
  | { kind: 'ask'; candidates: MatchOfferCandidate[]; topScore: number | null; none: 'generated'; policy: MatchPolicy };

export interface DecideOptions {
  /** ask (default, RS-03): never accept automatically. threshold: PR-1's rule, kept for rollback (`ROOMSCAN_MATCH_POLICY=threshold`). */
  policy?: MatchPolicy;
  threshold?: number;
  /** How many candidates the user sees (default 5). */
  ask?: number;
}

export const OFFER_SIZE = 5;

/** At most `OFFER_SIZE` (the sheet and the choice record hold 5). */
export function offerCandidates(ranked: readonly SimilarityResult[], n = OFFER_SIZE): MatchOfferCandidate[] {
  return ranked.slice(0, Math.max(0, Math.min(n, OFFER_SIZE))).map((r, i) => ({
    productId: r.productId, rank: i + 1, score: r.score,
    breakdown: { image: r.components.appearance, dimensions: r.components.dimension, dimensionErr: r.components.dimensionErr, category: Math.min(1, r.components.category),
      colour: r.components.colour, colourDE: r.components.colourDE },
  }));
}

/**
 * RS-03 (founder decision after the benchmark, 2026-11-23): the score alone never accepts. In the bench 11 of 12 out-of-catalogue objects
 * scored at or above 0.75 (look-alikes of other brands/colours, top scores up to 0.97 against 0.88-0.97 in the catalogue), so any threshold
 * with 0 false matches accepted almost nothing. The user always sees the top 5 with the breakdown and a "none of these" that falls back
 * to the generated model; the choice is recorded (`recordChoice`) for the calibration of a later identity signal.
 * `policy: 'threshold'` restores PR-1's rule (accept at or above the threshold, and only with visual evidence).
 */
export function decideMatch(ranked: readonly SimilarityResult[], opts: DecideOptions = {}): MatchDecision {
  const policy = opts.policy ?? 'ask';
  const top = ranked[0];
  if (policy === 'threshold' && top && top.score >= (opts.threshold ?? DEFAULT_ACCEPT_THRESHOLD) && top.components.appearance !== null) {
    return { kind: 'accept', productId: top.productId, score: top.score, policy };
  }
  return { kind: 'ask', candidates: offerCandidates(ranked, opts.ask ?? OFFER_SIZE), topScore: top ? top.score : null, none: 'generated', policy };
}

export interface RetrievalCase {
  /** Products that count as a correct match (the product and, if wanted, its same-shape variants); empty = not in the catalogue. */
  truth: readonly string[];
  /** Ranked product ids (best first) and the top score. */
  ranked: readonly string[];
  topScore: number | null;
}

export interface RetrievalMetrics {
  queries: number;
  inCatalogue: number;
  /** Over the in-catalogue queries. */
  top1: number | null;
  top5: number | null;
  /** Accepted queries (top score >= threshold). */
  accepted: number;
  /** Accepted with a wrong top-1 (including every accepted out-of-catalogue query). */
  falseAccepts: number;
  /** falseAccepts / accepted (null when nothing was accepted): the share of automatic matches that are wrong. */
  falseMatchRate: number | null;
  /** falseAccepts / queries. */
  falseAcceptRate: number;
  /** Out-of-catalogue queries that were accepted / out-of-catalogue queries. */
  outOfCatalogueAcceptRate: number | null;
  /** In-catalogue queries accepted with the right product / in-catalogue queries. */
  correctAcceptRate: number | null;
}

export function retrievalMetrics(cases: readonly RetrievalCase[], threshold = DEFAULT_ACCEPT_THRESHOLD): RetrievalMetrics {
  const inside = cases.filter((c) => c.truth.length > 0);
  const outside = cases.filter((c) => c.truth.length === 0);
  const hit = (c: RetrievalCase, k: number) => c.ranked.slice(0, k).some((id) => c.truth.includes(id));
  const accepted = cases.filter((c) => c.topScore !== null && c.topScore >= threshold);
  const falseAccepts = accepted.filter((c) => !hit(c, 1)).length;
  const ratio = (n: number, d: number) => (d > 0 ? round(n / d) : null);
  return {
    queries: cases.length,
    inCatalogue: inside.length,
    top1: ratio(inside.filter((c) => hit(c, 1)).length, inside.length),
    top5: ratio(inside.filter((c) => hit(c, 5)).length, inside.length),
    accepted: accepted.length,
    falseAccepts,
    falseMatchRate: ratio(falseAccepts, accepted.length),
    falseAcceptRate: cases.length ? round(falseAccepts / cases.length) : 0,
    outOfCatalogueAcceptRate: ratio(accepted.filter((c) => c.truth.length === 0).length, outside.length),
    correctAcceptRate: ratio(accepted.filter((c) => c.truth.length > 0 && hit(c, 1)).length, inside.length),
  };
}

/**
 * The lowest threshold (among the observed top scores, plus 1) whose false-match rate is at most `maxFalseMatchRate`; the lowest one keeps
 * the most automatic matches. Calibration input only: the 20-object run reports the curve, the threshold is a product decision.
 */
export function calibrateThreshold(cases: readonly RetrievalCase[], maxFalseMatchRate: number): { threshold: number; metrics: RetrievalMetrics } {
  const candidates = [...new Set(cases.map((c) => c.topScore).filter((s): s is number => s !== null)), 1.0001].sort((a, b) => a - b);
  for (const t of candidates) {
    const m = retrievalMetrics(cases, t);
    if ((m.falseMatchRate ?? 0) <= maxFalseMatchRate) return { threshold: t, metrics: m };
  }
  const t = candidates[candidates.length - 1]!;
  return { threshold: t, metrics: retrievalMetrics(cases, t) };
}
