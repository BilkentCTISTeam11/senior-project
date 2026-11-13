import type { StairEvidence, StairEvidencePatch, Vec2 } from '@keyif/scene-schema';
import type { StairScanReason } from './stairFromScan';

/**
 * LV-6a: what the stair evidence (raw horizontal patches of the scan, `StairEvidenceSchema`) says about a stair (pure, metres).
 * Spec: docs/tasks/mobile/LV-6-stair-evidence.md section 5. The phone reports unclassified patches; every judgement is made here, so a
 * rule can change without a native build. Thresholds marked "provisional" are set by the LV-6p probe.
 *
 * Vocabulary: rung 0 is the room's floor at the vertical zero `z0`, treads are rungs 1 ... n-1, the upper floor is rung n (n = the
 * riser count). Elevations used by the rules are relative to `z0`. The summary never throws and never returns NaN.
 */

/** Wall registration peak above this (m) marks the fit as poor: the placement is not trusted, spacings are (provisional: LV-6p). */
export const STAIR_EVIDENCE_WALL_PEAK_MAX = 0.03;
/** Wall registration MAD above this (m) marks the fit as poor (provisional: LV-6p). */
export const STAIR_EVIDENCE_WALL_MAD_MAX = 0.03;
/** A patch within this many metres of the floor (before z0) and at least `STAIR_EVIDENCE_FLOOR_MIN_AREA` large is the room's floor. */
export const STAIR_EVIDENCE_FLOOR_MAX_ELEVATION = 0.05;
/** The floor patch needs at least this area, m2. */
export const STAIR_EVIDENCE_FLOOR_MIN_AREA = 0.1;
/** Riser heights searched for the ladder, m. */
export const STAIR_EVIDENCE_RISER_MIN = 0.1;
export const STAIR_EVIDENCE_RISER_MAX = 0.25;
/** Step of the riser height search, m. */
export const STAIR_EVIDENCE_RISER_STEP = 0.001;
/** A patch is on a rung when its elevation is within this many metres of the rung's height (provisional: LV-6p). */
export const STAIR_EVIDENCE_RUNG_TOLERANCE = 0.015;
/** The lowest occupied rung (when it is rung 1) and the highest occupied rung may be this far off (floor finishes; provisional: LV-6p). */
export const STAIR_EVIDENCE_END_RUNG_TOLERANCE = 0.03;
/** An end rung further than this from the interior ladder is noted (`EVIDENCE_END_RISER_DIFFERS`), m. */
export const STAIR_EVIDENCE_END_NOTE = 0.015;
/** Two chains with RMS residuals closer than this (m) tie, and the larger riser height wins (refuses the half-height ladder). */
export const STAIR_EVIDENCE_RESIDUAL_TIE = 0.0001;
/** Plan check: the patch centres move at least this far per rung ON AVERAGE, m (provisional: LV-6p). */
export const STAIR_EVIDENCE_PLAN_STEP_MIN = 0.12;
/** ... and no single step is over this, m per rung (provisional: LV-6p). Winder centres across a 0.5 m well step about 0.45 m. */
export const STAIR_EVIDENCE_PLAN_STEP_MAX = 0.6;
/** `observed` needs at least this many occupied tread rungs (landings are not treads). */
export const STAIR_EVIDENCE_MIN_TREADS = 5;
/** A ladder patch with an area over this multiple of the median tread area is a landing (provisional: LV-6p). */
export const STAIR_EVIDENCE_LANDING_AREA_RATIO = 2.5;
/** ... or with an extent along the way up (its least width) over this multiple of the median extent (provisional: LV-6p). */
export const STAIR_EVIDENCE_LANDING_EXTENT_RATIO = 1.6;
/**
 * A derived riser count (from the home's rise and the mean riser, the top not seen) is applied to a suggestion only when this is
 * true. False until the LV-6p probe shows a scale bias within G6-scale: with a 5 % scale error two thirds of the derived counts in
 * the synthetic sweep were off by one. While false a derived count is only a note.
 */
export const STAIR_EVIDENCE_APPLY_DERIVED = false;
/**
 * A patch with a hull vertex this close (m) to the ROI's boundary is cut off by the ROI: a surface that goes on beyond the stair's
 * area (the upper floor, a landing), not a tread (treads lie inside the boxes, which the ROI outgrows by 0.30 m). One and a half
 * cells (provisional: LV-6p).
 */
export const STAIR_EVIDENCE_ROI_EDGE = 0.08;
/** A patch higher than the top candidate by more than this (m) means the top is not the top. */
export const STAIR_EVIDENCE_TOP_ABOVE_MARGIN = 0.05;
/** The residual of the interior fit counts as at least this much, m (provisional: LV-6p). */
export const STAIR_EVIDENCE_SIGMA_FLOOR = 0.005;
/** Counted: the n risers' height may differ from the home's rise by this much, m ... */
export const STAIR_EVIDENCE_COUNT_RISE_ABS = 0.1;
/** ... or by this share of the rise, whichever is larger. */
export const STAIR_EVIDENCE_COUNT_RISE_REL = 0.03;
/** Derived needs at least this many interior risers. */
export const STAIR_EVIDENCE_DERIVED_MIN_RISERS = 6;
/** The scale bias bound of the depth (share of a riser); the probe measures it (provisional: LV-6p, 0.02 until then). */
export const STAIR_EVIDENCE_SCALE_BIAS = 0.02;
/** The uncertainty of the home's rise, m: it comes from separately scanned rooms. */
export const STAIR_EVIDENCE_RISE_UNCERTAINTY = 0.05;
/** A counted stair's top elevation differs from the home's rise by more than this (m): `EVIDENCE_RISE_DIFFERS`. */
export const STAIR_EVIDENCE_RISE_DIFFERS = 0.03;
/** The riser counts a derived or ambiguous reading may offer. */
export const STAIR_EVIDENCE_COUNT_MIN = 2;
export const STAIR_EVIDENCE_COUNT_MAX = 40;
/** A run is this many or more consecutive ladder treads (landings end it). */
export const STAIR_EVIDENCE_RUN_MIN_TREADS = 5;
/** The centre steps of a run stay within this many degrees of its direction ... (provisional: LV-6p) */
export const STAIR_EVIDENCE_RUN_ANGLE_DEG = 15;
/**
 * ... or within this lateral distance of it, m: patch centres are noisy (two centres each +-5 cm off make a 10 cm sideways jitter, 24
 * degrees on a 22 cm step), a turning winder is not (provisional: LV-6p).
 */
export const STAIR_EVIDENCE_RUN_LATERAL = 0.1;
/**
 * A run whose nosing positions stray further than this (RMS, m) from their straight line along the rung numbers is not a flight of equal
 * treads (winder wedges in line with a flight look like treads): no going is measured from it (provisional: LV-6p).
 */
export const STAIR_EVIDENCE_RUN_RESIDUAL_MAX = 0.05;
/** A measured going outside these limits is not offered, m. */
export const STAIR_EVIDENCE_GOING_MIN = 0.1;
export const STAIR_EVIDENCE_GOING_MAX = 0.6;
/** Evidence of a stair is bound by this share of the stair's boxes lying inside its ROI. */
export const STAIR_EVIDENCE_MIN_OVERLAP = 0.5;
/** A poor-fit evidence that is the room's only one is bound when its ROI holds at least this share (its place is uncertain, not unknown). */
export const STAIR_EVIDENCE_MIN_OVERLAP_POOR = 0.2;

export type StairEvidenceCountKind = 'counted' | 'derived' | 'ambiguous' | 'none';
export interface StairEvidenceCount {
  kind: StairEvidenceCountKind;
  /** The riser count, for `counted` and `derived`. */
  value?: number;
  /** The riser counts the measured mean allows, for `ambiguous`. */
  candidates?: number[];
}
/** A straight run of 5 or more treads. */
export interface StairEvidenceRun {
  /** Rung numbers of the run's treads. */
  rungs: number[];
  /** Going (nosing line to nosing line) along the run, m. */
  going: number;
  /** Unit direction of the run, lowest to highest tread centre. */
  heading: Vec2;
}
export interface StairEvidenceSummary {
  /** At least 5 tread rungs on the ladder and a plausible plan: the patches are a stair. */
  observed: boolean;
  /** The registration was poor (placement not trusted; the spacings are still read). */
  fitPoor: boolean;
  /** A floor patch was seen. */
  floorSeen: boolean;
  /** The vertical zero (rung 0), m in the evidence's elevations. */
  z0: number;
  /** Occupied tread rungs of the chain (landings are not treads). */
  treadsSeen: number;
  /** Mean riser of the interior rungs, m. */
  meanRiser?: number;
  /** Uncertainty of the mean riser, m. */
  sigmaRiser?: number;
  count: StairEvidenceCount;
  runs: StairEvidenceRun[];
  /** The going of a straight run (two runs: average weighted by tread count), m. */
  going?: number;
  /** Largest minus smallest going of the runs, m (with two or more runs). */
  goingSpread?: number;
  /** Treads in all the runs. */
  goingTreads?: number;
  /** Median extent across the runs' treads, m: information only. */
  width?: number;
  /** Counted: the top rung's elevation minus the home's rise, m, when over 3 cm. */
  topDiffers?: number;
  reasons: StairScanReason[];
}

const finite = (n: number) => Number.isFinite(n);
const mm = (v: number) => Math.round(v * 1000) / 1000;
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const unit = (a: Vec2): Vec2 | null => {
  const l = Math.hypot(a[0], a[1]);
  return l > 1e-9 ? [a[0] / l, a[1] / l] : null;
};
const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** A patch the summary can read: untrusted input (a patch that is not an object, has no hull or an oversized one) is skipped, never thrown on. */
const patchOk = (p: StairEvidencePatch): boolean =>
  !!p && typeof p === 'object' && finite(p.elevation) && finite(p.area) && p.area >= 0
  && Array.isArray(p.centre) && finite(p.centre[0]) && finite(p.centre[1])
  && Array.isArray(p.hull) && p.hull.length >= 1 && p.hull.length <= 64 && p.hull.every((q) => Array.isArray(q) && finite(q[0]) && finite(q[1]));

/** True when the evidence's registration is poor: a wall peak or MAD over the limits, or a degenerate fit. A missing fit is not poor. */
export function stairEvidenceFitPoor(evidence: Pick<StairEvidence, 'fit'>): boolean {
  const f = evidence?.fit;
  if (!f) return false;
  return f.degenerate === true || !(f.wallPeak <= STAIR_EVIDENCE_WALL_PEAK_MAX) || !(f.wallMad <= STAIR_EVIDENCE_WALL_MAD_MAX);
}

/**
 * The riser counts n (2 ... 40) whose riser `rise / n` agrees with the measured mean within `u = 2 sigma + beta mean + delta / n`
 * (beta the scale bias bound, delta the uncertainty of the rise). `minCount`: no fewer risers than rungs seen.
 */
export function stairRiserCandidates(rise: number, meanRiser: number, sigmaRiser: number, minCount = STAIR_EVIDENCE_COUNT_MIN): number[] {
  if (!(rise > 0) || !finite(rise) || !(meanRiser > 0) || !finite(meanRiser) || !finite(sigmaRiser)) return [];
  const out: number[] = [];
  for (let n = Math.max(STAIR_EVIDENCE_COUNT_MIN, minCount); n <= STAIR_EVIDENCE_COUNT_MAX; n++) {
    const u = 2 * sigmaRiser + STAIR_EVIDENCE_SCALE_BIAS * meanRiser + STAIR_EVIDENCE_RISE_UNCERTAINTY / n;
    if (Math.abs(rise / n - meanRiser) <= u + 1e-12) out.push(n);
  }
  return out;
}

/** A patch on the ladder: its rung, the patch, and the elevation relative to z0. */
interface Rung {
  rung: number;
  patch: StairEvidencePatch;
  e: number;
}
interface Chain {
  rungs: Rung[];
  h: number;
  residual: number;
}

/** Longest chain of occupied rungs for a riser height h (at most one empty rung between occupied ones), or none. */
function bestChainFor(patches: readonly { patch: StairEvidencePatch; e: number }[], h: number): Chain | null {
  const strict = new Map<number, Rung>();
  const loose = new Map<number, Rung>();
  for (const p of patches) {
    const i = Math.round(p.e / h);
    if (i < 1 || i > STAIR_EVIDENCE_COUNT_MAX) continue;
    const dev = Math.abs(p.e - i * h);
    if (dev > STAIR_EVIDENCE_END_RUNG_TOLERANCE + 1e-12) continue;
    const target = dev <= STAIR_EVIDENCE_RUNG_TOLERANCE + 1e-12 ? strict : loose;
    const cur = target.get(i);
    if (!cur || p.patch.area > cur.patch.area) target.set(i, { rung: i, patch: p.patch, e: p.e });
  }
  const occupied = [...strict.keys()].sort((a, b) => a - b);
  if (occupied.length === 0) return null;
  // Segments of strictly occupied rungs with at most one empty rung between them.
  const segments: number[][] = [];
  for (const r of occupied) {
    const last = segments[segments.length - 1];
    if (last && r - last[last.length - 1]! <= 2) last.push(r);
    else segments.push([r]);
  }
  let best: Chain | null = null;
  for (const seg of segments) {
    const rungs: Rung[] = seg.map((r) => strict.get(r)!);
    // The lowest end may reach down to rung 1 and the highest end up by one or two rungs, each off by up to the end tolerance.
    const first = seg[0]!;
    if (first > 1 && first <= 3 && !strict.has(1) && loose.has(1)) rungs.unshift(loose.get(1)!);
    const lastR = seg[seg.length - 1]!;
    const up = !strict.has(lastR + 1) && loose.has(lastR + 1) ? lastR + 1 : !strict.has(lastR + 1) && !strict.has(lastR + 2) && loose.has(lastR + 2) ? lastR + 2 : 0;
    if (up) rungs.push(loose.get(up)!);
    // Refit the riser height through the origin (rung 0 is the zero) and take the RMS residual.
    let num = 0, den = 0;
    for (const r of rungs) {
      num += r.rung * r.e;
      den += r.rung * r.rung;
    }
    const hFit = den > 0 ? num / den : h;
    const ss = rungs.reduce((s, r) => s + (r.e - r.rung * hFit) ** 2, 0);
    const chain: Chain = { rungs, h: hFit, residual: Math.sqrt(ss / rungs.length) };
    if (!best || better(chain, best)) best = chain;
  }
  return best;
}

/** Most occupied rungs; then the lowest residual (within a tie); then the larger riser height. */
function better(a: Chain, b: Chain): boolean {
  if (a.rungs.length !== b.rungs.length) return a.rungs.length > b.rungs.length;
  if (Math.abs(a.residual - b.residual) > STAIR_EVIDENCE_RESIDUAL_TIE) return a.residual < b.residual;
  return a.h > b.h;
}

function ladderChain(patches: readonly { patch: StairEvidencePatch; e: number }[]): Chain | null {
  let best: Chain | null = null;
  const steps = Math.round((STAIR_EVIDENCE_RISER_MAX - STAIR_EVIDENCE_RISER_MIN) / STAIR_EVIDENCE_RISER_STEP);
  for (let s = 0; s <= steps; s++) {
    const c = bestChainFor(patches, STAIR_EVIDENCE_RISER_MIN + s * STAIR_EVIDENCE_RISER_STEP);
    if (c && (!best || better(c, best))) best = c;
  }
  return best;
}

/** True when a hull vertex lies within `STAIR_EVIDENCE_ROI_EDGE` of the ROI's boundary (the patch is cut off by the ROI). */
function cutByRoi(hull: readonly Vec2[], roi: readonly Vec2[]): boolean {
  if (roi.length < 3) return false;
  for (const q of hull)
    for (let i = 0; i < roi.length; i++) {
      const a = roi[i]!;
      const b = roi[(i + 1) % roi.length]!;
      const ab = sub(b, a);
      const len2 = dot(ab, ab);
      const t = len2 > 1e-12 ? Math.max(0, Math.min(1, dot(sub(q, a), ab) / len2)) : 0;
      if (Math.hypot(q[0] - (a[0] + ab[0] * t), q[1] - (a[1] + ab[1] * t)) <= STAIR_EVIDENCE_ROI_EDGE + 1e-9) return true;
    }
  return false;
}

/** The least width of a point set over all directions (rotating over the hull's edge normals), m. */
function minWidth(points: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const n = unit([-(b[1] - a[1]), b[0] - a[0]]);
    if (!n) continue;
    const ps = points.map((q) => dot(q, n));
    best = Math.min(best, Math.max(...ps) - Math.min(...ps));
  }
  return Number.isFinite(best) ? best : 0;
}

/**
 * Plan check (rule 4): between consecutive occupied rungs, landings exempt, no centre step is over the maximum and the MEAN step
 * is at least the minimum. A mean, not every pair: a short going with a few cm of position noise falls under the minimum pair by
 * pair, while things stacked in one place (shelves) stay near zero on average. No direction test: winder centres turn.
 */
function planOk(chain: readonly Rung[], landing: readonly boolean[]): boolean {
  const steps: number[] = [];
  for (let k = 1; k < chain.length; k++) {
    if (landing[k - 1] || landing[k]) continue;
    const a = chain[k - 1]!;
    const b = chain[k]!;
    const v = sub(b.patch.centre, a.patch.centre);
    const per = Math.hypot(v[0], v[1]) / Math.max(1, b.rung - a.rung);
    if (per > STAIR_EVIDENCE_PLAN_STEP_MAX + 1e-9) return false;
    steps.push(per);
  }
  if (steps.length === 0) return false;
  return steps.reduce((x, y) => x + y, 0) / steps.length >= STAIR_EVIDENCE_PLAN_STEP_MIN - 1e-9;
}

/** Least squares line y = a + b x; null when x has no spread. */
function lsq(xs: readonly number[], ys: readonly number[]): { a: number; b: number } | null {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i]! - mx) ** 2;
    sxy += (xs[i]! - mx) * (ys[i]! - my);
  }
  if (!(sxx > 1e-12)) return null;
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}

/** Runs of 5 or more consecutive tread patches (landings end a run) whose centre steps stay near one direction. */
function findRuns(chain: readonly Rung[], landing: readonly boolean[]): StairEvidenceRun[] {
  const runs: StairEvidenceRun[] = [];
  const segments: Rung[][] = [];
  let cur: Rung[] = [];
  chain.forEach((r, i) => {
    if (landing[i]) {
      if (cur.length) segments.push(cur);
      cur = [];
    } else cur.push(r);
  });
  if (cur.length) segments.push(cur);
  const runOk = (seg: readonly Rung[], i: number, j: number): Vec2 | null => {
    const d = unit(sub(seg[j]!.patch.centre, seg[i]!.patch.centre));
    if (!d) return null;
    for (let k = i; k < j; k++) {
      const s = sub(seg[k + 1]!.patch.centre, seg[k]!.patch.centre);
      const along = dot(s, d);
      const lateral = Math.abs(s[0] * d[1] - s[1] * d[0]);
      if (along <= 0) return null;
      const ang = (Math.atan2(lateral, along) * 180) / Math.PI;
      if (ang > STAIR_EVIDENCE_RUN_ANGLE_DEG && lateral > STAIR_EVIDENCE_RUN_LATERAL) return null;
    }
    return d;
  };
  for (const seg of segments) {
    let i = 0;
    while (i + STAIR_EVIDENCE_RUN_MIN_TREADS <= seg.length) {
      let j = i + STAIR_EVIDENCE_RUN_MIN_TREADS - 1;
      if (!runOk(seg, i, j)) {
        i++;
        continue;
      }
      while (j + 1 < seg.length && runOk(seg, i, j + 1)) j++;
      const d = runOk(seg, i, j)!;
      const members = seg.slice(i, j + 1);
      const xs = members.map((m) => m.rung);
      const nosings = members.map((m) => Math.min(...m.patch.hull.map((q) => dot(q, d))));
      const fit = lsq(xs, nosings);
      const rms = fit ? Math.sqrt(nosings.reduce((a, y, k) => a + (y - (fit.a + fit.b * xs[k]!)) ** 2, 0) / nosings.length) : Infinity;
      if (fit && rms <= STAIR_EVIDENCE_RUN_RESIDUAL_MAX && fit.b >= STAIR_EVIDENCE_GOING_MIN && fit.b <= STAIR_EVIDENCE_GOING_MAX) runs.push({ rungs: xs, going: fit.b, heading: d });
      i = j + 1;
    }
  }
  return runs;
}

const emptySummary = (z0: number, fitPoor: boolean, reasons: StairScanReason[]): StairEvidenceSummary => ({
  observed: false, fitPoor, floorSeen: false, z0, treadsSeen: 0, count: { kind: 'none' }, runs: [], reasons,
});

/**
 * Classify the patches of one stair evidence (spec 5.1 to 5.3). `rise`: the home's floor-to-floor at the stair, null / not finite /
 * not above 0 when unknown (then nothing is counted or derived; the mean riser is still reported). Never throws.
 */
export function stairEvidenceSummary(evidence: StairEvidence, rise: number | null): StairEvidenceSummary {
  const fitPoor = stairEvidenceFitPoor(evidence);
  const all = (Array.isArray(evidence?.patches) ? evidence.patches : []).filter(patchOk);
  const notObserved: StairScanReason = { code: 'EVIDENCE_NOT_OBSERVED' };

  // Rule 2: the floor, and the vertical zero (rung 0).
  const floors = all.filter((p) => Math.abs(p.elevation) <= STAIR_EVIDENCE_FLOOR_MAX_ELEVATION && p.area >= STAIR_EVIDENCE_FLOOR_MIN_AREA);
  const floorSeen = floors.length > 0;
  const fitDelta = evidence?.fit?.floorDelta;
  const z0 = floorSeen ? floors.reduce((a, b) => (b.area > a.area ? b : a)).elevation : typeof fitDelta === 'number' && finite(fitDelta) ? fitDelta : 0;
  const ladderPatches = all
    .filter((p) => !floors.includes(p))
    .map((p) => ({ patch: p, e: p.elevation - z0 }))
    .filter((p) => p.e > STAIR_EVIDENCE_RISER_MIN - STAIR_EVIDENCE_END_RUNG_TOLERANCE);

  // Rule 3: the ladder.
  const found = ladderChain(ladderPatches);
  if (!found || found.rungs.length === 0) return { ...emptySummary(z0, fitPoor, [notObserved]), floorSeen };
  const chain = found.rungs.slice().sort((a, b) => a.rung - b.rung);

  // Rule 6: landings. The extent of a patch "along the run" is its smaller dimension (the least width over all directions): a tread is
  // wide and shallow, so its short side is the run direction, and no direction has to be guessed before the runs exist (a direction
  // from the noisy centres would add the tread's width to the extent).
  const extents = chain.map((r) => minWidth(r.patch.hull));
  const medArea = median(chain.map((r) => r.patch.area));
  const medExtent = median(extents);
  // ... or it is cut off by the ROI: the upper floor of a stair whose boxes hold only the flight is a strip no bigger than a tread.
  const roi = Array.isArray(evidence?.roi) ? evidence.roi.filter((q) => Array.isArray(q) && finite(q[0]) && finite(q[1])) : [];
  const landing = chain.map((r, i) => r.patch.area > STAIR_EVIDENCE_LANDING_AREA_RATIO * medArea + 1e-12 || extents[i]! > STAIR_EVIDENCE_LANDING_EXTENT_RATIO * medExtent + 1e-12 || cutByRoi(r.patch.hull, roi));

  // Rules 4 and 5.
  const treadsSeen = chain.filter((_, i) => !landing[i]).length;
  const observed = treadsSeen >= STAIR_EVIDENCE_MIN_TREADS && planOk(chain, landing);
  if (!observed) return { ...emptySummary(z0, fitPoor, [notObserved]), floorSeen, treadsSeen };

  const reasons: StairScanReason[] = [];
  const lowest = chain[0]!;
  const highest = chain[chain.length - 1]!;

  // Rule 8: mean riser over the interior rungs (the chain without a lowest rung 1 and the highest rung).
  const interior = chain.filter((r) => !(r === lowest && r.rung === 1) && r !== highest);
  const line = lsq(interior.map((r) => r.rung), interior.map((r) => r.e));
  let meanRiser: number | undefined;
  let sigmaRiser: number | undefined;
  if (line && line.b > 0) {
    meanRiser = line.b;
    const rms = Math.sqrt(interior.reduce((s, r) => s + (r.e - (line.a + line.b * r.rung)) ** 2, 0) / interior.length);
    sigmaRiser = (Math.SQRT2 * Math.max(rms, STAIR_EVIDENCE_SIGMA_FLOOR)) / Math.max(1, interior.length - 1);
  }
  if (line && line.b > 0) {
    const ends = lowest.rung === 1 && lowest !== highest ? [lowest, highest] : [highest];
    const worst = Math.max(0, ...ends.map((r) => Math.abs(r.e - (line.a + line.b * r.rung))));
    if (worst > STAIR_EVIDENCE_END_NOTE) reasons.push({ code: 'EVIDENCE_END_RISER_DIFFERS', value: mm(worst) });
  }

  // Rule 7: the top candidate.
  const top = highest;
  const topIdx = chain.length - 1;
  const maxE = Math.max(...ladderPatches.map((p) => p.e));
  const topCandidate = landing[topIdx]! && maxE <= top.e + STAIR_EVIDENCE_TOP_ABOVE_MARGIN;

  // Section 5.2: the riser count.
  const usable = typeof rise === 'number' && finite(rise) && rise > 0;
  let count: StairEvidenceCount = { kind: 'none' };
  let topDiffers: number | undefined;
  if (usable && meanRiser !== undefined && sigmaRiser !== undefined) {
    const rs = rise as number;
    let counted = false;
    if (topCandidate) {
      const n = top.rung;
      if (Math.abs(n * meanRiser - rs) <= Math.max(STAIR_EVIDENCE_COUNT_RISE_ABS, STAIR_EVIDENCE_COUNT_RISE_REL * rs) + 1e-12) {
        const everyRung = lowest.rung === 1 && chain.length === n;
        const each = rs / n;
        if (floorSeen && everyRung && n >= STAIR_EVIDENCE_COUNT_MIN && n <= STAIR_EVIDENCE_COUNT_MAX && each >= STAIR_EVIDENCE_RISER_MIN - 1e-9 && each <= STAIR_EVIDENCE_RISER_MAX + 1e-9) {
          counted = true;
          count = { kind: 'counted', value: n };
          reasons.push({ code: 'EVIDENCE_RISERS_COUNTED', value: n });
          const diff = top.e - rs;
          if (Math.abs(diff) > STAIR_EVIDENCE_RISE_DIFFERS) {
            topDiffers = mm(diff);
            reasons.push({ code: 'EVIDENCE_RISE_DIFFERS', value: mm(Math.abs(diff)) });
          }
        }
      } else reasons.push({ code: 'EVIDENCE_TOP_UNCERTAIN' });
    }
    if (!counted && interior.length - 1 >= STAIR_EVIDENCE_DERIVED_MIN_RISERS) {
      const candidates = stairRiserCandidates(rs, meanRiser, sigmaRiser, highest.rung);
      if (candidates.length === 1) {
        count = { kind: 'derived', value: candidates[0]! };
        reasons.push({ code: 'EVIDENCE_RISERS_DERIVED', value: candidates[0]! });
      } else if (candidates.length > 1) {
        count = { kind: 'ambiguous', candidates };
        reasons.push({ code: 'EVIDENCE_RISERS_AMBIGUOUS', value: mm(meanRiser) });
      }
    }
  }

  // Section 5.3: runs and the going.
  const runs = findRuns(chain, landing);
  let going: number | undefined;
  let goingSpread: number | undefined;
  let goingTreads: number | undefined;
  let width: number | undefined;
  if (runs.length > 0) {
    goingTreads = runs.reduce((s, r) => s + r.rungs.length, 0);
    going = runs.reduce((s, r) => s + r.going * r.rungs.length, 0) / goingTreads;
    if (runs.length > 1) goingSpread = Math.max(...runs.map((r) => r.going)) - Math.min(...runs.map((r) => r.going));
    const across: number[] = [];
    for (const run of runs) {
      const d = run.heading;
      const perp: Vec2 = [-d[1], d[0]];
      for (const m of chain.filter((c) => run.rungs.includes(c.rung))) {
        const ps = m.patch.hull.map((q) => dot(q, perp));
        across.push(Math.max(...ps) - Math.min(...ps));
      }
    }
    width = median(across);
  }

  return {
    observed: true,
    fitPoor,
    floorSeen,
    z0,
    treadsSeen,
    ...(meanRiser !== undefined ? { meanRiser } : {}),
    ...(sigmaRiser !== undefined ? { sigmaRiser } : {}),
    count,
    runs,
    ...(going !== undefined ? { going } : {}),
    ...(goingSpread !== undefined ? { goingSpread } : {}),
    ...(goingTreads !== undefined ? { goingTreads } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(topDiffers !== undefined ? { topDiffers } : {}),
    reasons,
  };
}
