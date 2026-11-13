/**
 * CV2-25a1: the feature-flag change test of `skirting-v1` (like `changedRailLayers`). New or changed skirting-v1 content needs
 * `SKIRTING_ENABLED`; unchanged stored content and every removal or narrowing edit never do, so a design with stored skirting
 * stays editable and cleanable while the flag is off.
 */
import type { Baseboard, BaseboardStyle, BaseboardWallOverride } from '@keyif/scene-schema';

const atKey = (override: BaseboardWallOverride): string => `${override.at[0]},${override.at[1]}`;
const STYLE_FIELDS = ['key', 'height', 'thickness', 'productId', 'variantId', 'matchFloor', 'profile'] as const;

/** A style gains or alters content: a field present in `after` that `before` lacks or holds differently. Dropped fields do not count. */
function styleGrew(before: BaseboardStyle | undefined, after: BaseboardStyle | undefined): boolean {
  if (!after) return false;
  if (!before) return true;
  return STYLE_FIELDS.some((field) => after[field] !== undefined && after[field] !== before[field]);
}

/** An override with the same `at` gains or alters content only by enabling (false to true) or by a style that grew. `wallIndex` alone never counts. */
function overrideGrew(before: BaseboardWallOverride, after: BaseboardWallOverride): boolean {
  return (after.enabled && !before.enabled) || styleGrew(before.style, after.style);
}

/**
 * True when `after` holds skirting-v1 content (`profile`, `productId`, `variantId`, `matchFloor`, a non-empty override list)
 * that is new or altered against `before`. Overrides are matched by their `at` point: a new override, an enabled flip
 * false to true, or a style that gains or changes a field is a change. Dropping a field, a style field, an override, flipping
 * enabled true to false, or dropping the baseboard is not. An empty `wallOverrides` counts as absent. A new `key`,
 * `height` or `thickness` alone is plain legacy content and is not a change either.
 */
export function changedSkirting(before: Baseboard | undefined, after: Baseboard | undefined): boolean {
  if (!after) return false;
  for (const field of ['profile', 'productId', 'variantId', 'matchFloor'] as const) {
    if (after[field] !== undefined && after[field] !== before?.[field]) return true;
  }
  const stored = new Map((before?.wallOverrides ?? []).map((override) => [atKey(override), override] as const));
  return (after.wallOverrides ?? []).some((override) => {
    const was = stored.get(atKey(override));
    return !was || overrideGrew(was, override);
  });
}
