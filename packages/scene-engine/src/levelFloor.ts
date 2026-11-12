import type { HomePlanSpace } from './homePlan';
import type { StairWarning } from './stairs';

/**
 * P3-6h h1.8: the floor a level "normally" sits at, and the stair ends that sit off it.
 *
 * A captured stair hall can be recorded at the bottom of a descending stair (the dev home has one at -1.001 while the
 * other rooms of its level sit between -0.18 and +0.14), which would make the stair start below the floor. The stair
 * keeps its own heights (it is a design representation); this module only notices the difference so the UI can offer to
 * align the space ("Zemine hizala").
 */
export const FLOOR_MISMATCH_THRESHOLD = 0.25;

const finite = (n: number) => Number.isFinite(n);

/**
 * Median `elevation` of the other placed, non-STAIR_HALL spaces of `levelId` (a space-relative height, the level's own
 * elevation is not added); `null` when there are none (nothing to compare with: no mismatch warning, no "align" offer).
 * `exceptSpaceId` leaves the checked space out.
 */
export function levelFloorReference(input: { spaces: readonly HomePlanSpace[] }, levelId: string, exceptSpaceId: string | null): number | null {
  const v = input.spaces
    .filter((s) => s.levelId === levelId && s.id !== exceptSpaceId && s.placed && s.kind !== 'STAIR_HALL' && finite(s.elevation))
    .map((s) => s.elevation)
    .sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = v.length >> 1;
  return v.length % 2 === 1 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

/** The info warning for one end of a stair, or null when its floor is within `FLOOR_MISMATCH_THRESHOLD` of the level reference. */
export function stairFloorMismatch(
  input: { spaces: readonly HomePlanSpace[] },
  space: Pick<HomePlanSpace, 'id' | 'levelId' | 'elevation'>,
  side: 'lower' | 'upper',
): StairWarning | null {
  if (!finite(space.elevation)) return null;
  const reference = levelFloorReference(input, space.levelId, space.id);
  if (reference === null) return null;
  const value = space.elevation - reference;
  if (!(Math.abs(value) > FLOOR_MISMATCH_THRESHOLD)) return null;
  return { code: 'STAIR_FLOOR_MISMATCH', value, side, spaceId: space.id, severity: 'info' };
}

/** Both ends of a stair: lower first, then upper (each only when it is off its level). */
export function stairFloorMismatches(
  input: { spaces: readonly HomePlanSpace[] },
  lower: Pick<HomePlanSpace, 'id' | 'levelId' | 'elevation'>,
  upper: Pick<HomePlanSpace, 'id' | 'levelId' | 'elevation'>,
): StairWarning[] {
  return [stairFloorMismatch(input, lower, 'lower'), stairFloorMismatch(input, upper, 'upper')].filter((w): w is StairWarning => w !== null);
}
