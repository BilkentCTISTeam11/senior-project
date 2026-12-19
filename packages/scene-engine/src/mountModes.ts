/**
 * CV2-12c-2 — the placement modes the editor's "where and how" chooser may offer for a product, from its effective
 * anchor set (`ANCHOR_ORDER`). One mode: the product is placed without asking. The size guard and the walls and hosts
 * of the room are judged by the caller (`wallMountRefusal`), not here.
 */
import type { AnchorType } from '@keyif/scene-schema';
import { ANCHOR_ORDER } from './anchors';
import { WALL_VARIANT_CATEGORIES } from './wallMount';

export function mountModes(
  product: { anchorType: AnchorType | null; allowedAnchors?: readonly AnchorType[] },
  categorySlug: string | undefined,
  options: { hasWallVariant?: boolean } = {},
): AnchorType[] {
  const allowed = new Set<AnchorType | null>(product.allowedAnchors ?? [product.anchorType]);
  const modes = ANCHOR_ORDER.filter((anchor) => allowed.has(anchor));
  // A TV or monitor without a stand-less variant (until CV2-12g): "on top" only (owner decision 2).
  if (product.anchorType !== 'WALL' && categorySlug && WALL_VARIANT_CATEGORIES.has(categorySlug) && !options.hasWallVariant)
    return modes.includes('SURFACE') ? ['SURFACE'] : modes.filter((anchor) => anchor !== 'WALL');
  return modes;
}
