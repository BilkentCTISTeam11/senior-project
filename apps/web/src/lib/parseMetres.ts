import { RECESS_MAX_DEPTH, RECESS_MIN_DEPTH } from '@keyif/scene-engine';

/**
 * Strict decimal input for a length in metres: digits with an optional decimal point or comma (Turkish keyboards).
 * Hex (`0x1`), exponent (`1e-1`), signs, separators and blanks are not numbers here; anything else is NaN.
 */
export function parseMetres(text: string): number {
  const value = text.trim();
  return /^\d+([.,]\d+)?$/.test(value) ? Number(value.replace(',', '.')) : Number.NaN;
}

/** A positive recess depth the API admits: finite, RECESS_MIN_DEPTH..RECESS_MAX_DEPTH. Server stays the authority. */
export const isRecessDepthInRange = (value: number): boolean =>
  Number.isFinite(value) && value >= RECESS_MIN_DEPTH && value <= RECESS_MAX_DEPTH;
