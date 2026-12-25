/**
 * PRO-V2-14 section 5: the one place that turns typed lengths into metres and metres into text. Rooms are stored in metres with corners on
 * whole millimetres, so a value is rounded where a person enters it and where it is shown, never when it is only loaded or passed on.
 */
export type LengthUnit = 'mm' | 'cm';

export type LengthRefusal =
  | 'EMPTY'
  | 'NOT_A_NUMBER'
  /** "3.850" as millimetres: a thousands separator in Turkish, a decimal one in English. Never guessed. */
  | 'SEPARATOR_IN_MM'
  /** Finer than a millimetre: 385.55 cm. Refused, not rounded. */
  | 'TOO_PRECISE'
  /** Over `MAX_LENGTH_M`. The limits of a wall, a door or a ceiling are narrower and belong to their form. */
  | 'TOO_LARGE';

export type ParsedLength = { ok: true; metres: number } | { ok: false; reason: LengthRefusal };

/** The longest length there is: a room may be 1000 m wide (the API's limit). */
export const MAX_LENGTH_M = 1000;

/** Whole millimetres, as an integer (never negative zero). */
export const mmOf = (metres: number): number => Math.round(metres * 1000) + 0;

/** The same number for the same millimetre: 3850 mm is 3.85, never 3.8499999999999996. */
export const roundToMm = (metres: number): number => mmOf(metres) / 1000;

/** Decimals a unit may have, so that the last digit is a millimetre. */
const DECIMALS = { mm: 0, cm: 1, m: 3 } as const;
const refused = (reason: LengthRefusal): ParsedLength => ({ ok: false, reason });

/**
 * A length as a person types it, in metres on the millimetre grid. A unit written behind the number (`385 cm`, `3,85 m`) counts instead of the
 * unit of the field, and in cm and m a point or a comma is always the decimal separator. No signs, exponents or hex. `385,` is 385, half typed.
 */
export function parseLength(text: string, unit: LengthUnit): ParsedLength {
  const trimmed = text.trim();
  if (trimmed === '') return refused('EMPTY');
  const parts = /^(\d[\d.,]*)\s*(mm|cm|m)?$/i.exec(trimmed);
  if (!parts) return refused('NOT_A_NUMBER');
  const number = parts[1]!;
  const written = (parts[2]?.toLowerCase() ?? unit) as keyof typeof DECIMALS;
  if (written === 'mm' && /[.,]/.test(number)) return refused('SEPARATOR_IN_MM');
  const [whole = '', decimals = '', more] = number.split(/[.,]/);
  if (more !== undefined) return refused('NOT_A_NUMBER');
  if (decimals.length > DECIMALS[written]) return refused('TOO_PRECISE');
  // Read as a whole number of millimetres, so no float remainder can arise.
  const mm = Number(whole + decimals.padEnd(DECIMALS[written], '0'));
  return mm <= MAX_LENGTH_M * 1000 ? { ok: true, metres: mm / 1000 } : refused('TOO_LARGE');
}

/** `3850` or `385,5`: rounded to the millimetre, without a thousands separator and without the unit, which stands in the label. */
export function formatLength(metres: number, unit: LengthUnit, locale: string): string {
  const mm = mmOf(metres);
  if (unit === 'mm') return String(mm);
  const text = String(mm / 10);
  return /^tr\b/i.test(locale) ? text.replace('.', ',') : text;
}
