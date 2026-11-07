import { productPlacement } from '@keyif/scene-engine';
import { Prisma, type AnchorType } from '../generated/prisma/client';

/**
 * CV2-07a — the one place product reads load the category placement rule (C9): public cards and
 * detail, the editor batch with bundle members, and design validation. Responses expose only the
 * derived `allowedAnchors`/`mountable` (`productPlacement` in @keyif/scene-engine), never the rule;
 * the recess fallback depth is read here only to resolve `resolvedRecessDepth` (catalog/recess.ts).
 */
export const PLACEMENT_CATEGORY_SELECT = {
  slug: true,
  placementRule: {
    select: { allowedAnchors: true, carriesItems: true, acceptsRecessed: true, defaultRecessDepth: true, softHostGuests: true, softHostSeatFraction: true },
  },
} as const;

/**
 * SQL twins of `effectiveAnchors`/`isMountable` for the listing (alias `p`); values stay bound
 * parameters. Kept in parity with the TS helpers by the catalog e2e truth table.
 */
export function allowsAnchorSql(anchor: AnchorType): Prisma.Sql {
  return Prisma.sql`(p.anchor_type IS NOT DISTINCT FROM ${anchor}::"AnchorType" OR EXISTS (
    SELECT 1 FROM category_placement_rules r WHERE r.category_id = p.category_id
      AND ${anchor}::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))))`;
}

/** C4: an OBJECT (not a bundle) whose effective set holds WALL and FLOOR or SURFACE. */
export function mountableSql(): Prisma.Sql {
  return Prisma.sql`(p.kind = 'OBJECT' AND NOT p.is_bundle
    AND ${allowsAnchorSql('WALL')} AND (${allowsAnchorSql('FLOOR')} OR ${allowsAnchorSql('SURFACE')}))`;
}

/**
 * Task 63: placement fields for public cards and product detail. The soft-host capability (cushions on a sofa) is an
 * editor/validation input, so it is only exposed on the editor batch (`productPlacement` itself), never here.
 */
export function publicPlacement(...args: Parameters<typeof productPlacement>) {
  const { softHostGuests: _guests, softHostSeatFraction: _fraction, ...rest } = productPlacement(...args);
  void _guests; void _fraction;
  return rest;
}
