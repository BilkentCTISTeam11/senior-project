/**
 * CV2-07a — effective anchor set and the "mountable" flag. One pure definition shared by the API
 * (product DTOs, design validation) and the editor, so both sides agree on where an item may go.
 */
import type { AnchorType, SceneDocument } from '@keyif/scene-schema';

/** Canonical order of an effective set (stable DTO output and tests). */
export const ANCHOR_ORDER: readonly AnchorType[] = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];

/** Category placement metadata shared by product responses and validation inputs. */
export type AnchorRule = {
  readonly allowedAnchors: readonly AnchorType[];
  readonly carriesItems?: boolean;
  /** CV2-09a1: the category may host recessed guests (independent of carriesItems). */
  readonly acceptsRecessed?: boolean;
  /** Task 63: guest category slugs a floor host accepts without `carriesItems` (cushions on a sofa), and the seat height fraction. */
  readonly softHostGuests?: readonly string[];
  readonly softHostSeatFraction?: number | null;
} | null | undefined;

interface AnchorProduct {
  anchorType: AnchorType | null;
}

interface MountableProduct extends AnchorProduct {
  kind: string;
  isBundle?: boolean;
}

/**
 * The anchors a product may be placed on: its category rule's allowed anchors plus the product's
 * own anchor type, in {@link ANCHOR_ORDER}. Without a rule it is only the product's anchor type.
 */
export function effectiveAnchors(product: AnchorProduct, rule: AnchorRule): AnchorType[] {
  const allowed = new Set<AnchorType>(rule?.allowedAnchors ?? []);
  if (product.anchorType) allowed.add(product.anchorType);
  return ANCHOR_ORDER.filter((anchor) => allowed.has(anchor));
}

/**
 * C4: an OBJECT (not a bundle) the user may put either on a wall or on the floor/a surface — a TV,
 * a mirror, a shelf. A hood or detector (wall/ceiling) is not "mountable".
 */
export function isMountable(product: MountableProduct, rule: AnchorRule): boolean {
  if (product.kind !== 'OBJECT' || product.isBundle) return false;
  const allowed = effectiveAnchors(product, rule);
  return allowed.includes('WALL') && (allowed.includes('FLOOR') || allowed.includes('SURFACE'));
}

/** Resolved placement metadata; capability alone does not enable guest placement. */
export function productPlacement(
  product: MountableProduct,
  rule: AnchorRule,
): { allowedAnchors: AnchorType[]; mountable: boolean; carriesItems: boolean; acceptsRecessed: boolean; softHostGuests: string[]; softHostSeatFraction: number | null } {
  const plainObject = product.kind === 'OBJECT' && !product.isBundle;
  return {
    allowedAnchors: effectiveAnchors(product, rule),
    mountable: isMountable(product, rule),
    carriesItems: plainObject && rule?.carriesItems === true,
    acceptsRecessed: plainObject && rule?.acceptsRecessed === true,
    softHostGuests: plainObject ? [...(rule?.softHostGuests ?? [])] : [],
    softHostSeatFraction: plainObject ? (rule?.softHostSeatFraction ?? null) : null,
  };
}

/**
 * The stored (productId, anchor) of every item of a saved design, keyed by item id. An item that
 * still has that product and anchor but whose anchor is no longer allowed is only a WARNING (C1).
 */
export type PreviousAnchors = ReadonlyMap<
  string,
  { readonly productId: string; readonly anchor: AnchorType }
>;

export function previousAnchorsOf(scene: Pick<SceneDocument, 'items'>): PreviousAnchors {
  return new Map(
    scene.items.map((item) => [item.id, { productId: item.productId, anchor: item.anchor }]),
  );
}
