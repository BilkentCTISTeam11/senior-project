import { createHash } from 'node:crypto';
import { familyOf, isAutoPopulation } from '@keyif/jobs';
import { isMatchOnlyCaptureKey } from '@keyif/scene-schema';

export { familyOf };

/**
 * M9-4 P1d (docs/tasks/mobile/M9-4-P1d-calibration-spec.md): the pure part of the threshold calibration. Family, the labelled population, the
 * T_auto rule of parent 3.6 with leave-one-object-out, the Clopper-Pearson bound, the digest the approval is compared against, the export rows
 * and the read-only tuning statistics. No I/O: everything here is a function of label rows (derived ids, scores and enums only).
 */
export const LABELS = ['SAME', 'SIMILAR', 'DIFFERENT', 'SKIP'] as const;
export type CalibrationLabel = (typeof LABELS)[number];
export const MIN_N = 5;
export const MIN_PRECISION = 0.9;
/** The one-sided confidence of the (informational) Clopper-Pearson lower bound. */
export const CP_ALPHA = 0.05;
/** Reference values the tuning view shows beside the numbers (the worker's constants; the page never writes them). */
export const REFERENCE_CONSTANTS = { tChoose: 0.6, sizeOnlyExtra: 0.1, approxMinSize: 0.5, r1DecideMargin: 3.0 } as const;

/** Match-only keys (parent F16): the one definition lives in scene-schema, shared with the matcher's AUTO test. */
export const isMatchOnlyKey = isMatchOnlyCaptureKey;

export interface LabelRow {
  id: string;
  matcherVersion: string;
  catalogueVersion?: string | null;
  /** `model@revision` of the embedder that scored the run (from `run.params.embedding`). */
  embedder?: string | null;
  roomId: string;
  runId: string;
  capturedId: string;
  groupId: string | null;
  category: string;
  family: string;
  productId: string;
  rank: number;
  score: number;
  basis: string;
  /** The candidate's own appearance component was present (vendor products without a vector are scored without it). */
  appearanceScored: boolean;
  fits: boolean;
  approximate: boolean;
  tier: string;
  label: CalibrationLabel;
  labelledAt: string;
  components?: Record<string, unknown> | null;
  sizeDeltaCm?: Record<string, unknown> | null;
}

const isPositive = (l: CalibrationLabel) => l === 'SAME' || l === 'SIMILAR';

/** The rows a T_auto derivation may use: exactly the population the AUTO gate would act on (spec 7.1). */
export function isAutoPopulationRow(r: LabelRow, matcherVersion: string): boolean {
  return r.label !== 'SKIP' && isAutoPopulation({ ...r, matchOnly: isMatchOnlyKey(r.category) }, matcherVersion);
}

/** One sample per (room, object): a later run of the same version must not count the same object twice (the newest label wins). */
export function dedupeObjects(rows: readonly LabelRow[]): LabelRow[] {
  const byObject = new Map<string, LabelRow>();
  for (const r of rows) {
    const key = `${r.roomId}\u0000${r.capturedId}`;
    const prev = byObject.get(key);
    if (!prev || r.labelledAt > prev.labelledAt || (r.labelledAt === prev.labelledAt && r.id > prev.id)) byObject.set(key, r);
  }
  return [...byObject.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * The population of a version: the newest rank-1 label of each (room, object) FIRST (a newer SKIP, approximate, size-basis or no-fit row removes the
 * object, it does not leave an older eligible label behind), then the AUTO-gate predicate.
 */
export function populationRows(all: readonly LabelRow[], matcherVersion: string): LabelRow[] {
  return dedupeObjects(all.filter((r) => r.matcherVersion === matcherVersion && r.rank === 1)).filter((r) => isAutoPopulationRow(r, matcherVersion));
}

interface Point { score: number; positive: boolean }

/**
 * The smallest observed score `T` with `precision(score >= T) >= minPrecision` and `n(score >= T) >= minN`, or null (parent 3.6). One sorted pass from the
 * top (suffix counts), so a leave-one-out over thousands of labels stays cheap.
 */
export function smallestThreshold(points: readonly Point[], minN = MIN_N, minPrecision = MIN_PRECISION): number | null {
  const sorted = [...points].sort((a, b) => b.score - a.score); // descending
  let n = 0;
  let pos = 0;
  let best: number | null = null;
  for (let i = 0; i < sorted.length; i++) {
    n++;
    if (sorted[i]!.positive) pos++;
    const t = sorted[i]!.score;
    if (i + 1 < sorted.length && sorted[i + 1]!.score === t) continue; // a tie is taken or left together
    if (n >= minN && pos / n >= minPrecision - 1e-12) best = t; // smaller T = larger suffix: keep the last (lowest) that qualifies
  }
  return best;
}

/** ln Gamma (Lanczos), enough for the binomial terms of a few thousand labels. */
function lnGamma(x: number): number {
  const c = [76.18009172947146, -86.5053203294168, 24.014098240830911, -1.231739572450155, 0.001208650973866179, -0.000005395239384953];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log((2.5066282746310007 * ser) / x);
}
const lnChoose = (n: number, k: number) => lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1);

/** P(X >= k) for X ~ Binomial(n, p). */
function binomialUpperTail(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  let sum = 0;
  for (let i = k; i <= n; i++) sum += Math.exp(lnChoose(n, i) + i * Math.log(p) + (n - i) * Math.log1p(-p));
  return Math.min(1, sum);
}

/** One-sided Clopper-Pearson lower bound of a proportion: the p at which P(X >= k) = alpha. 0 for k = 0 or n = 0. */
export function clopperPearsonLower(k: number, n: number, alpha = CP_ALPHA): number {
  if (n <= 0 || k <= 0) return 0;
  if (k >= n) return Math.pow(alpha, 1 / n);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (binomialUpperTail(k, n, mid) < alpha) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export type FamilyStatus = 'ok' | 'insufficient' | 'no-threshold' | 'unstable' | 'unconfirmed';

export interface FamilyReport {
  family: string;
  /** Labelled objects of the population (SAME + SIMILAR + DIFFERENT; SKIP is counted apart). */
  n: number;
  same: number;
  similar: number;
  different: number;
  skipped: number;
  tAuto: number | null;
  /** Precision of `score >= tAuto`, point estimate; null without a threshold. */
  precisionAtT: number | null;
  precisionSameOnlyAtT: number | null;
  /** Objects with `score >= tAuto` over `n`. */
  coverage: number | null;
  nAtT: number;
  cpLower: number | null;
  publicEligible: boolean;
  looN: number;
  looPrecision: number | null;
  looCoverage: number | null;
  status: FamilyStatus;
}

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/** One family's report from its (already filtered and de-duplicated) population rows plus the count of its skipped labels. */
export function deriveFamily(family: string, rows: readonly LabelRow[], skipped = 0, minN = MIN_N, minPrecision = MIN_PRECISION): FamilyReport {
  const pts: Point[] = rows.map((r) => ({ score: r.score, positive: isPositive(r.label) }));
  const base: FamilyReport = {
    family, n: rows.length, same: rows.filter((r) => r.label === 'SAME').length, similar: rows.filter((r) => r.label === 'SIMILAR').length,
    different: rows.filter((r) => r.label === 'DIFFERENT').length, skipped, tAuto: null, precisionAtT: null, precisionSameOnlyAtT: null, coverage: null, nAtT: 0,
    cpLower: null, publicEligible: false, looN: 0, looPrecision: null, looCoverage: null, status: 'insufficient',
  };
  if (rows.length < minN) return base;
  const t = smallestThreshold(pts, minN, minPrecision);
  if (t === null) return { ...base, status: 'no-threshold' };
  const above = rows.filter((r) => r.score >= t);
  const pos = above.filter((r) => isPositive(r.label)).length;
  const same = above.filter((r) => r.label === 'SAME').length;
  // leave-one-object-out: the threshold is re-derived without object j, which then counts as an automatic decision when it clears it.
  let looN = 0;
  let looOk = 0;
  for (let j = 0; j < pts.length; j++) {
    const tj = smallestThreshold(pts.filter((_, i) => i !== j), minN, minPrecision);
    if (tj !== null && pts[j]!.score >= tj) { looN++; if (pts[j]!.positive) looOk++; }
  }
  const looPrecision = looN ? looOk / looN : null;
  const cp = clopperPearsonLower(pos, above.length);
  const status: FamilyStatus = looN < minN ? 'unconfirmed' : (looPrecision as number) < minPrecision - 1e-12 ? 'unstable' : 'ok';
  return {
    ...base, tAuto: status === 'ok' ? t : null, precisionAtT: round(pos / above.length), precisionSameOnlyAtT: round(same / above.length), coverage: round(above.length / rows.length),
    nAtT: above.length, cpLower: round(cp), publicEligible: status === 'ok' && cp >= minPrecision, looN, looPrecision: looPrecision === null ? null : round(looPrecision), looCoverage: round(looN / rows.length), status,
  };
}

export interface ThresholdReport {
  matcherVersion: string;
  minN: number;
  minPrecision: number;
  families: FamilyReport[];
  /** Pooled over the families that have a threshold: objects at or above their own T over all population objects. */
  overall: { n: number; autoN: number; coverage: number | null; precision: number | null };
  /** Labelled rows of this version that no derivation used (SIZE basis, approximate, match-only, rank 2/3, misfits), counted for the page. */
  excluded: { sizeBasis: number; approximate: number; matchOnly: number; notFits: number; lowerRanks: number };
  /** Top-1 population size of the version regardless of basis: tells the page why there is nothing to derive ("yetersiz örnek"). */
  photoRows: number;
  /** Distinct embedders / catalogue versions among the population rows (more than one embedder blocks a proposal: scores are not comparable). */
  scoring: { embedders: string[]; catalogueVersions: number };
  digest: string;
  /** `tAuto` per family with status ok: what a PROPOSED config stores. */
  tAuto: Record<string, number>;
}

/** The digest an approval is compared against: sha256 of the params and the (id, label, score) of every population row, sorted. */
export function thresholdDigest(matcherVersion: string, rows: readonly LabelRow[], minN = MIN_N, minPrecision = MIN_PRECISION): string {
  const payload = JSON.stringify({ v: matcherVersion, minN, minPrecision, rows: rows.map((r) => [r.id, r.label, r.score]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)) });
  return createHash('sha256').update(payload).digest('hex');
}

export function deriveThresholds(all: readonly LabelRow[], matcherVersion: string, minN = MIN_N, minPrecision = MIN_PRECISION): ThresholdReport {
  const ofVersion = all.filter((r) => r.matcherVersion === matcherVersion);
  const top1 = ofVersion.filter((r) => r.rank === 1 && r.label !== 'SKIP');
  const population = populationRows(ofVersion, matcherVersion);
  const byFamily = new Map<string, LabelRow[]>();
  for (const r of population) (byFamily.get(r.family) ?? byFamily.set(r.family, []).get(r.family)!).push(r);
  const skippedBy = new Map<string, number>();
  for (const r of ofVersion) if (r.rank === 1 && r.label === 'SKIP') skippedBy.set(r.family, (skippedBy.get(r.family) ?? 0) + 1);
  const families = new Set([...byFamily.keys(), ...skippedBy.keys(), ...top1.map((r) => r.family)]);
  const reports = [...families].sort().map((f) => deriveFamily(f, byFamily.get(f) ?? [], skippedBy.get(f) ?? 0, minN, minPrecision));
  const tAuto: Record<string, number> = {};
  let autoN = 0;
  let autoOk = 0;
  for (const rep of reports) {
    if (rep.status !== 'ok' || rep.tAuto === null) continue;
    tAuto[rep.family] = rep.tAuto;
    for (const r of byFamily.get(rep.family) ?? []) if (r.score >= rep.tAuto) { autoN++; if (isPositive(r.label)) autoOk++; }
  }
  return {
    matcherVersion, minN, minPrecision, families: reports,
    overall: { n: population.length, autoN, coverage: population.length ? round(autoN / population.length) : null, precision: autoN ? round(autoOk / autoN) : null },
    excluded: {
      sizeBasis: top1.filter((r) => r.basis !== 'photo').length,
      approximate: top1.filter((r) => r.basis === 'photo' && r.approximate).length,
      matchOnly: top1.filter((r) => r.basis === 'photo' && !r.approximate && isMatchOnlyKey(r.category)).length,
      notFits: top1.filter((r) => r.basis === 'photo' && !r.approximate && !isMatchOnlyKey(r.category) && (!r.fits || !r.appearanceScored)).length,
      lowerRanks: ofVersion.filter((r) => r.rank > 1 && r.label !== 'SKIP').length,
    },
    photoRows: top1.filter((r) => r.basis === 'photo').length,
    scoring: { embedders: [...new Set(population.map((r) => r.embedder ?? 'unknown'))].sort(), catalogueVersions: new Set(population.map((r) => r.catalogueVersion ?? 'unknown')).size },
    digest: thresholdDigest(matcherVersion, population, minN, minPrecision),
    tAuto,
  };
}

/** The population rows a report was made from (the approval recomputes the digest over exactly these). */
export function populationOf(all: readonly LabelRow[], matcherVersion: string): LabelRow[] {
  return populationRows(all, matcherVersion);
}

export interface RankingStats {
  families: { family: string; objects: number; top1Positive: number | null; bestOf3Positive: number | null; meanFirstPositiveRank: number | null }[];
  /** Precision of the top-1 candidate per basis and score band (information next to T_choose, spec 7.5). */
  bands: { basis: string; from: number; to: number; n: number; positive: number; precision: number | null }[];
}

/** Ranking statistics over all labels of a version (any basis): how often the right product is first, or in the top three. */
export function rankingStats(all: readonly LabelRow[], matcherVersion: string): RankingStats {
  const rows = all.filter((r) => r.matcherVersion === matcherVersion && r.label !== 'SKIP');
  const objects = new Map<string, LabelRow[]>();
  for (const r of rows) (objects.get(`${r.runId}\u0000${r.capturedId}`) ?? objects.set(`${r.runId}\u0000${r.capturedId}`, []).get(`${r.runId}\u0000${r.capturedId}`)!).push(r);
  const fam = new Map<string, { objects: number; top1: number; best3: number; firstRankSum: number; firstRankN: number }>();
  for (const list of objects.values()) {
    const f = list[0]!.family;
    const s = fam.get(f) ?? { objects: 0, top1: 0, best3: 0, firstRankSum: 0, firstRankN: 0 };
    s.objects++;
    const positives = list.filter((r) => isPositive(r.label)).map((r) => r.rank);
    if (list.some((r) => r.rank === 1 && isPositive(r.label))) s.top1++;
    if (positives.length) { s.best3++; s.firstRankSum += Math.min(...positives); s.firstRankN++; }
    fam.set(f, s);
  }
  const bands: RankingStats['bands'] = [];
  for (const basis of ['photo', 'size']) {
    for (let from = 0.5; from < 0.9 - 1e-9; from += 0.05) {
      const lo = round(from, 2);
      const hi = round(from + 0.05, 2);
      const inBand = rows.filter((r) => r.rank === 1 && r.basis === basis && r.score >= lo && (hi >= 0.9 ? true : r.score < hi));
      const positive = inBand.filter((r) => isPositive(r.label)).length;
      bands.push({ basis, from: lo, to: hi, n: inBand.length, positive, precision: inBand.length ? round(positive / inBand.length) : null });
    }
  }
  return {
    families: [...fam.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([family, s]) => ({
      family, objects: s.objects, top1Positive: s.objects ? round(s.top1 / s.objects) : null, bestOf3Positive: s.objects ? round(s.best3 / s.objects) : null,
      meanFirstPositiveRank: s.firstRankN ? round(s.firstRankSum / s.firstRankN, 2) : null,
    })),
    bands,
  };
}

/**
 * M9-7b review B5: a LOW-quality detector entry (`reasonCode` 'LOW_QUALITY': a fragment, a clamped or default size, a level edge, no window, ...) offers its
 * candidates as "yaklasik" WITHOUT the size re-rank, and its box size is a bound or a guess. Labelling it would put those guesses into the approximate-size
 * bands (APPROX_MIN_SIZE) and into the T_auto population, which is about how well a MEASURED size predicts a match. A label row has no reason column, so the
 * entry is kept out where the label tasks are built (the service), and this is the one place that says which reasons are kept out.
 */
export const CALIBRATION_EXCLUDED_REASON_CODES: readonly string[] = ['LOW_QUALITY'];
export const isCalibrationReason = (reasonCode: unknown): boolean => !(typeof reasonCode === 'string' && CALIBRATION_EXCLUDED_REASON_CODES.includes(reasonCode));

/** APPROX_MIN_SIZE view: labelled approximate top-1 candidates by raw size score band (0.30 to 0.80). */
export function approxSizeBands(all: readonly LabelRow[], matcherVersion: string): { from: number; to: number; n: number; positive: number; different: number }[] {
  const rows = all.filter((r) => r.matcherVersion === matcherVersion && r.rank === 1 && r.approximate && r.label !== 'SKIP');
  const out: { from: number; to: number; n: number; positive: number; different: number }[] = [];
  for (let from = 0.3; from < 0.8 - 1e-9; from += 0.05) {
    const lo = round(from, 2);
    const hi = round(from + 0.05, 2);
    const inBand = rows.filter((r) => {
      const size = typeof r.components?.size === 'number' ? r.components.size : NaN;
      return size >= lo && (hi >= 0.8 ? true : size < hi);
    });
    out.push({ from: lo, to: hi, n: inBand.length, positive: inBand.filter((r) => isPositive(r.label)).length, different: inBand.filter((r) => r.label === 'DIFFERENT').length });
  }
  return out;
}

export interface R1Sample {
  score: number;
  answer: 'appliances.range_hood' | 'climate.air_conditioner';
  evidence: { term: string; value: number }[];
}
export interface MarginSweepRow { margin: number; decided: number; correct: number; wrong: number; stillAsked: number }

/** R1 margin sweep over the questions the owner answered (the only ground truth): a question decides at |score| >= margin with the sign's side. */
export function r1MarginSweep(samples: readonly R1Sample[], margins: readonly number[] = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]): MarginSweepRow[] {
  return margins.map((margin) => {
    let correct = 0;
    let wrong = 0;
    for (const s of samples) {
      if (Math.abs(s.score) < margin || s.score === 0) continue;
      const decided = s.score > 0 ? 'climate.air_conditioner' : 'appliances.range_hood';
      if (decided === s.answer) correct++; else wrong++;
    }
    return { margin, decided: correct + wrong, correct, wrong, stillAsked: samples.length - correct - wrong };
  });
}

/** Per evidence term: how many answered questions it appears in and its mean value for each answer (which terms separate hood from klima). */
export function r1TermTable(samples: readonly R1Sample[]): { term: string; hoodN: number; hoodMean: number | null; acN: number; acMean: number | null }[] {
  const acc = new Map<string, { h: number[]; a: number[] }>();
  for (const s of samples) for (const e of s.evidence) {
    const entry = acc.get(e.term) ?? acc.set(e.term, { h: [], a: [] }).get(e.term)!;
    (s.answer === 'appliances.range_hood' ? entry.h : entry.a).push(e.value);
  }
  const mean = (v: number[]) => (v.length ? round(v.reduce((x, y) => x + y, 0) / v.length, 3) : null);
  return [...acc.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([term, v]) => ({ term, hoodN: v.h.length, hoodMean: mean(v.h), acN: v.a.length, acMean: mean(v.a) }));
}

export const EXPORT_COLUMNS = [
  'labelId', 'matcherVersion', 'pass', 'runId', 'roomId', 'capturedId', 'groupId', 'family', 'category', 'productId', 'rank', 'score', 'appearance', 'colour', 'size', 'material',
  'categoryScore', 'sizeDeltaWCm', 'sizeDeltaDCm', 'sizeDeltaHCm', 'fits', 'basis', 'tier', 'approximate', 'matchOnly', 'label', 'labelledAt', 'reviewState', 'reviewSource',
] as const;
export type ExportRow = Record<(typeof EXPORT_COLUMNS)[number], string | number | boolean | null>;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One export row: ids, numbers and enums only (no name, URL, storage key or position). `reviewState` is a hint from the owner's designs, never a label. */
export function exportRow(r: LabelRow & { pass: string }, review: { state: string; source: string } | null): ExportRow {
  return {
    labelId: r.id, matcherVersion: r.matcherVersion, pass: r.pass, runId: r.runId, roomId: r.roomId, capturedId: r.capturedId, groupId: r.groupId, family: r.family, category: r.category,
    productId: r.productId, rank: r.rank, score: r.score, appearance: num(r.components?.appearance), colour: num(r.components?.colour), size: num(r.components?.size), material: num(r.components?.material),
    categoryScore: num(r.components?.category), sizeDeltaWCm: num(r.sizeDeltaCm?.w), sizeDeltaDCm: num(r.sizeDeltaCm?.d), sizeDeltaHCm: num(r.sizeDeltaCm?.h), fits: r.fits, basis: r.basis, tier: r.tier,
    approximate: r.approximate, matchOnly: isMatchOnlyKey(r.category), label: r.label, labelledAt: r.labelledAt, reviewState: review?.state ?? null, reviewSource: review?.source ?? null,
  };
}
