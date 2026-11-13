/**
 * CV2-25a1: the feature-flag change test of `skirting-v1` (like `changedRailLayers`). New or changed skirting-v1 content needs
 * `SKIRTING_ENABLED`; unchanged stored content and every removal-only edit never do, so a design with stored skirting stays
 * editable and cleanable while the flag is off.
 */
import type { Baseboard, BaseboardWallOverride } from '@keyif/scene-schema';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const atKey = (override: BaseboardWallOverride): string => `${override.at[0]},${override.at[1]}`;

/**
 * True when `after` holds skirting-v1 content (`profile`, `productId`, `variantId`, `matchFloor`, an override) that is not
 * identical in `before`. Overrides are compared by their `at` point. Dropping a field or an override, or dropping the whole
 * baseboard, is not a change. A new `key`, `height` or `thickness` alone is plain legacy content and is not a change either.
 */
export function changedSkirting(before: Baseboard | undefined, after: Baseboard | undefined): boolean {
  if (!after) return false;
  for (const field of ['profile', 'productId', 'variantId', 'matchFloor'] as const) {
    if (after[field] !== undefined && after[field] !== before?.[field]) return true;
  }
  const stored = new Map((before?.wallOverrides ?? []).map((override) => [atKey(override), override] as const));
  if (after.wallOverrides !== undefined && before?.wallOverrides === undefined) return true;
  return (after.wallOverrides ?? []).some((override) => !same(stored.get(atKey(override)), override));
}
