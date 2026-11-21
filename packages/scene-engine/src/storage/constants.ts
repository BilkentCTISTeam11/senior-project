/**
 * CV3-09 §4.2 — the interior constants shared by `resolveInterior`, `fitInterior` and (09b2) the storage generators.
 * Heights are 0.1 mm integer units (10 000 per metre), like the Part list.
 */
import { SHELF_PITCH_MIN } from '../carcass/constants';

/** Whole millimetres → 0.1 mm units (the engine's integer grid). Exact: 1 mm = 10 units. */
export const UNITS_PER_MM = 10;

/** `HANG`: the minimum clear height of a hanging zone (a short garment). */
export const HANG_MIN_H = 0.8;
/** `DRAWERS`: every drawer is between this tall ... */
export const DRAWER_MIN_H = 0.12;
/** ... and this tall (the zone is `n` drawers, so `n × DRAWER_MIN_H ≤ h ≤ n × DRAWER_MAX_H`). */
export const DRAWER_MAX_H = 0.32;
/** `SHELVES` pitch (CV3-02): the clear gap between two shelves, or a shelf and the zone edge. */
export const STORAGE_SHELF_PITCH_MIN = SHELF_PITCH_MIN;

/** Allowed shelf count per zone, and drawer count per zone (§3.2). */
export const SHELVES_N_RANGE = { min: 0, max: 8 } as const;
export const DRAWERS_N_RANGE = { min: 1, max: 5 } as const;

const U = 10_000;

/**
 * Minimum clear height of a zone of this kind and count, in 0.1 mm units, with divider panels `panelT` (units) thick:
 * `SHELVES` `(n + 1) × 0.12 m + n × panelT`, `HANG` 0.80 m, `DRAWERS` `n × 0.12 m`.
 */
export function zoneMinUnits(kind: 'SHELVES' | 'HANG' | 'DRAWERS', n: number, panelT: number): number {
  if (kind === 'SHELVES') return (n + 1) * Math.round(STORAGE_SHELF_PITCH_MIN * U) + n * panelT;
  if (kind === 'HANG') return Math.round(HANG_MIN_H * U);
  return n * Math.round(DRAWER_MIN_H * U);
}

/** Maximum clear height of a zone in units, or null when unbounded (only drawers are bounded: `n × 0.32 m`). */
export const zoneMaxUnits = (kind: 'SHELVES' | 'HANG' | 'DRAWERS', n: number): number | null =>
  kind === 'DRAWERS' ? n * Math.round(DRAWER_MAX_H * U) : null;
