/**
 * AI-33 Phase 2, agent A (design 2.1): tier resolution and classification of relation templates. A template's tiers are data (literal
 * numbers, `DSPath`s into DESIGN_STANDARDS, or a named computed band); this module turns them into numbers for ONE measured edge and
 * classifies the measured value, floor -> preferred -> aesthetic, the first breached tier winning (FQ's else-if chains), with FQ's
 * EPS 1e-6 on every comparison.
 *
 * Computed bands (contract amendment 2026-12-02; resolved from DS helpers, never from numbers in templates):
 *   tvFloorBand    tvViewingDistance(screenWidthM, availableDepthM).floor      (D4, screen-size aware, never clipped by the room)
 *   tvComfortBand  tvViewingDistance(screenWidthM, availableDepthM).preferred  (D4, clipped to the depth the room offers)
 *   diningTuckBand the allowed signed chair-front offset: >= -diningTuckLimitM(geometry) minus the measuring slack
 *                  (dining.tuck.overTuckToleranceM for a permitted tuck, 1e-6 otherwise; FQ chairAtTable().overTuckM). The REPORTED
 *                  limit is -diningTuckLimitM (FQ evidence `0 - tuckLimitM`).
 */
import { DESIGN_STANDARDS as DS, diningTuckLimitM, tvViewingDistance, type ChairTuckGeometry, type Range } from '../designStandards';
import { EPS } from './measures';
import { resolveDSPath } from './templates';
import type { Bound, ComputedTier, DSPath, TierOutcome, TierSpec } from './types';

/** Per-edge geometry a computed band needs (supplied by the evaluator from the measured scene). */
export interface TierGeometry {
  /** tvFloorBand / tvComfortBand: the focal's screen width (m; undefined = unknown screen) and the depth the room offers (m). */
  tv?: { screenWidthM?: number; availableDepthM?: number };
  /** diningTuckBand: the chair / table tuck geometry of this pair (diningMeasure `chairAtTable().geometry`). */
  tuck?: ChairTuckGeometry;
}

/** A tier band in numbers. `reported` = the limit a violation reports (a number for one-sided bands, the Range for two-sided ones). */
export interface ResolvedBound {
  min?: number;
  max?: number;
  reported: number | Range;
}

/** A DS path or literal to a number; throws on a path that is not a DS number (validateTemplates guarantees it never happens). */
export function resolveNumber(v: number | DSPath): number {
  if (typeof v === 'number') return v;
  const r = resolveDSPath(v);
  if (typeof r !== 'number') throw new Error(`DS path ${v} is not a number`);
  return r;
}

/** A DS path to a Range (throws otherwise). */
export function resolveRange(path: DSPath): Range {
  const r = resolveDSPath(path);
  if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'number' || typeof r[1] !== 'number') throw new Error(`DS path ${path} is not a Range`);
  return [r[0], r[1]];
}

/** A computed band for one edge (throws when the evaluator did not supply the geometry it needs: a programming error). */
export function resolveComputed(c: ComputedTier, geo: TierGeometry | undefined): ResolvedBound {
  switch (c) {
    case 'tvFloorBand':
    case 'tvComfortBand': {
      if (!geo?.tv) throw new Error(`computed tier ${c} needs tv geometry`);
      const band = tvViewingDistance(geo.tv.screenWidthM, geo.tv.availableDepthM);
      const r = c === 'tvFloorBand' ? band.floor : band.preferred;
      return { min: r[0], max: r[1], reported: r };
    }
    case 'diningTuckBand': {
      if (!geo?.tuck) throw new Error('computed tier diningTuckBand needs tuck geometry');
      const limit = diningTuckLimitM(geo.tuck);
      const slack = limit > 0 ? DS.dining.tuck.overTuckToleranceM : 1e-6;
      return { min: -limit - slack, reported: 0 - limit };
    }
  }
}

/** Resolves one tier band (literal / DS path / DS range / computed) to numbers. */
export function resolveBound(b: Bound | { computed: ComputedTier }, geo?: TierGeometry): ResolvedBound {
  if ('computed' in b) return resolveComputed(b.computed, geo);
  if ('range' in b) {
    const r = resolveRange(b.range);
    return { min: r[0], max: r[1], reported: r };
  }
  const min = b.min === undefined ? undefined : resolveNumber(b.min);
  const max = b.max === undefined ? undefined : resolveNumber(b.max);
  const reported: number | Range = min !== undefined && max !== undefined ? [min, max] : (min ?? max ?? 0);
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), reported };
}

/** Whether `v` lies outside the band (EPS 1e-6 on both sides, FQ `outside` / `> limit + EPS` / `< limit - EPS`). */
export const breaches = (v: number, b: ResolvedBound): boolean =>
  (b.min !== undefined && v < b.min - EPS) || (b.max !== undefined && v > b.max + EPS);

const TIER_ORDER = [['floor', 'floor'], ['preferred', 'comfort'], ['aesthetic', 'aesthetic']] as const;

/**
 * Classifies a measured value: floor -> preferred -> aesthetic, the first breached tier wins; `limit` = that tier's reported bound.
 * `target` and definitional-only specs never breach. Pure.
 */
export function classify(measured: number, tiers: TierSpec, geo?: TierGeometry): TierOutcome {
  for (const [key, tier] of TIER_ORDER) {
    const spec = tiers[key];
    if (!spec) continue;
    const b = resolveBound(spec, geo);
    if (breaches(measured, b)) return { tier, limit: b.reported };
  }
  return { tier: 'ok' };
}
