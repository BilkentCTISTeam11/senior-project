/** Generator size parameters and reference-size deviation (pure, no I/O). */
import type { Dimensions } from './schema';

const AXES = ['width', 'depth', 'height'] as const;
const SIZE_PARAMS = {
  width: { metres: 'width', millimetres: ['width_mm', 'length_mm', 'w_mm'] },
  depth: { metres: 'depth', millimetres: ['depth_mm', 'd_mm'] },
  height: { metres: 'height', millimetres: ['height_mm', 'h_mm'] },
} as const;
const KNOWN_SIZE_PARAMS = new Set<string>(
  Object.values(SIZE_PARAMS).flatMap((axis) => [axis.metres, ...axis.millimetres]),
);
/** Keys that look like a size but are not in the reviewed mapping stop conversion. */
const SIZE_LIKE_PARAM =
  /(?:^|_)(?:w|d|h|width|depth|height|length|size)(?:_(?:mm|cm|m))?$|_(?:mm|cm|m)$/;

/**
 * CV2-05a3 §5 (moved from the worker converter unchanged): the axes that gen_fixture.py parameters
 * size explicitly, in metres. Axes without a size parameter are absent.
 */
export function generatorParamAxes(params: Record<string, unknown>): Partial<Dimensions> {
  for (const key of Object.keys(params))
    if (!KNOWN_SIZE_PARAMS.has(key) && SIZE_LIKE_PARAM.test(key))
      throw new Error('unknown_generator_size_param');
  const result: Partial<Dimensions> = {};
  for (const axis of AXES) {
    const { metres, millimetres } = SIZE_PARAMS[axis];
    const supplied = [params[metres], ...millimetres.map((key) => params[key])]
      .map((value, index) => {
        if (value === undefined) return undefined;
        // Numbers or plain decimal strings only; booleans, signs, exponents and units are rejected.
        if (
          !(typeof value === 'number' && Number.isFinite(value)) &&
          !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))
        )
          throw new Error('invalid_generator_dimensions');
        return Number(value) / (index === 0 ? 1 : 1000);
      })
      .filter((value): value is number => value !== undefined);
    if (
      supplied.some((value) => !Number.isFinite(value) || value <= 0 || value > 10) ||
      new Set(supplied).size > 1
    )
      throw new Error('invalid_generator_dimensions');
    if (supplied.length) result[axis] = supplied[0]!;
  }
  return result;
}

/**
 * CV2-05a5 §1.2: A's 1 mm rounding, decimal half-up on the shortest round-trip decimal (the digits
 * Python's `Decimal(str(value))` sees). Returns metres; a positive extent rounding to 0 throws.
 */
export function roundHalfUpMm(value: number): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error('invalid_dimension');
  const [mantissa, exponent] = value.toExponential().split('e');
  const digits = mantissa!.replace('.', '');
  // value = d.ddd × 10^e, so value in millimetres has e + 4 integer digits.
  const integerDigits = Number(exponent) + 4;
  const integer =
    integerDigits <= 0 ? 0n : BigInt(digits.padEnd(integerDigits, '0').slice(0, integerDigits));
  const next = integerDigits < 0 ? '0' : (digits[integerDigits] ?? '0');
  const millimetres = integer + (next >= '5' ? 1n : 0n);
  if (millimetres === 0n) throw new Error('invalid_dimension');
  return Number(millimetres) / 1000;
}
export function roundDimensionsMm(size: Dimensions): Dimensions {
  return {
    width: roundHalfUpMm(size.width),
    depth: roundHalfUpMm(size.depth),
    height: roundHalfUpMm(size.height),
  };
}

/** Largest per-axis `|dimension − reference| / reference` over the reference's axes (4 decimals). */
export function referenceDeviation(
  dimensions: Dimensions,
  reference: Partial<Dimensions>,
): { maxRatio: number; axes: Partial<Dimensions> } {
  const axes: Partial<Dimensions> = {};
  let maxRatio = 0;
  for (const axis of AXES) {
    const value = reference[axis];
    if (value === undefined) continue;
    const ratio = Math.round((Math.abs(dimensions[axis] - value) / value) * 10_000) / 10_000;
    axes[axis] = ratio;
    maxRatio = Math.max(maxRatio, ratio);
  }
  return { maxRatio, axes };
}
