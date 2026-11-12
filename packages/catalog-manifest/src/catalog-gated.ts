/**
 * CV2-22 (spec section 4.4): the one gate list the public category tree uses. `CATALOG_GATED_SLUGS` = the 15 CV2-16a slugs (unchanged,
 * `CV216_GATED_SLUGS` keeps its own pinned size) plus the 28 CV2-22 slugs (2 roots, 6 sector groups, 20 leaves) = 43. A gated category is
 * shown only from `CATALOG_MIN_VISIBLE` cards; `withoutThinGated` (categories controller) is unchanged and recursive, so a group and its root
 * disappear when their leaves are thin.
 *
 * Exported ONLY through the `@keyif/catalog-manifest/catalog-gated` subpath; it embeds the overlays it unions and no seed data.
 */
import { CV216_GATED_SLUGS, CV216_MIN_VISIBLE } from './cv216-overlays';
import { CV222_GATED_SLUGS } from './cv222-overlays';

for (const slug of CV222_GATED_SLUGS)
  if (CV216_GATED_SLUGS.has(slug)) throw new Error(`gated_slug_in_both_sets:${slug}`);

export const CATALOG_GATED_SLUGS: ReadonlySet<string> = new Set([
  ...CV216_GATED_SLUGS,
  ...CV222_GATED_SLUGS,
]);
export const CATALOG_MIN_VISIBLE: number = CV216_MIN_VISIBLE;
