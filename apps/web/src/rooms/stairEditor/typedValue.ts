/**
 * P3-6j: the rules of a typed stepper value, shared in spirit with the phone copy (`apps/mobile/src/capture/stairEditor/typedValue.ts`).
 * Everything here is in the unit the person sees (cm, degrees, count); the stepper converts to and from the model unit.
 */

export type TypedLimit = 'min' | 'max';
export type TypedOutcome =
  | { ok: false }
  | { ok: true; value: number; /** Set when the clamp changed the (rounded) entry: which bound applied. */ limit?: TypedLimit };

const NUMBER = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/;

/** "12,5" and "12.5" both give 12.5; empty, text, several separators, exponents and "Infinity" give null. */
export function parseTyped(text: string): number | null {
  const raw = text.trim();
  if (!NUMBER.test(raw)) return null;
  const n = Number(raw.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** The number of decimals a step needs (0.5 -> 1, 0.05 -> 2, 15 -> 0). */
function decimalsOf(step: number): number {
  let d = 0;
  while (d < 6 && Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) > 1e-9) d += 1;
  return d;
}

/** Rounds to a multiple of `step` (and to the decimals the step has, so 0.1 + 0.2 style noise never reaches the model). */
export function roundToStep(value: number, step: number): number {
  if (!(step > 0)) return value;
  const rounded = Math.round(value / step) * step;
  return Number(rounded.toFixed(decimalsOf(step)));
}

/**
 * Parses the entry, rounds it to the stepper's step and clamps it to [min, max] (the same limits as the buttons). An empty or
 * unparsable entry is `{ ok: false }` (the caller restores the previous value). `limit` says which bound changed the value.
 */
export function resolveTyped(text: string, range: { min: number; max: number; step: number }): TypedOutcome {
  const parsed = parseTyped(text);
  if (parsed === null) return { ok: false };
  const rounded = roundToStep(parsed, range.step);
  if (rounded < range.min) return { ok: true, value: range.min, limit: 'min' };
  if (rounded > range.max) return { ok: true, value: range.max, limit: 'max' };
  return { ok: true, value: rounded };
}

/** The value as it is prefilled in the field: at most one decimal here is enough for 0.5 cm steps; the separator follows the language. */
export function formatTyped(value: number, comma: boolean): string {
  const text = String(Number(value.toFixed(3)));
  return comma ? text.replace('.', ',') : text;
}
