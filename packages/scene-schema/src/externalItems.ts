import { z } from 'zod';

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): an off-platform product in a scene. Its `productId` is `external:<uuid>` of a
 * row of the designer's project; the item carries only the kind and size it was saved with, never a name, price, supplier, link or photo.
 */
export const EXTERNAL_PRODUCT_PREFIX = 'external:';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const externalProductId = (uuid: string): string => `${EXTERNAL_PRODUCT_PREFIX}${uuid}`;
export const isExternalProductId = (productId: string): boolean => productId.startsWith(EXTERNAL_PRODUCT_PREFIX);
/** The row id behind an `external:` product id; null for any other id and for a malformed one. */
export function externalProductUuid(productId: string): string | null {
  if (!isExternalProductId(productId)) return null;
  const uuid = productId.slice(EXTERNAL_PRODUCT_PREFIX.length);
  return UUID_RE.test(uuid) ? uuid : null;
}

/** The kind only picks the overlap rules (rug, table, chair); every kind but GENERAL stands on the floor. */
export const EXTERNAL_ITEM_KINDS = ['GENERAL', 'RUG', 'TABLE', 'CHAIR'] as const;
export type ExternalItemKind = (typeof EXTERNAL_ITEM_KINDS)[number];

/**
 * The size block of an off-platform item, in metres (the limits of `external_products`). The rules that tie it to the `external:` id and
 * keep other item fields away are `validateScene` BLOCKs, so a stored scene always parses. Capability `external-products-v1`.
 */
export const PlacedItemExternalSchema = z
  .object({
    kind: z.enum(EXTERNAL_ITEM_KINDS),
    width: z.number().min(0.01).max(10),
    depth: z.number().min(0.01).max(10),
    height: z.number().min(0.01).max(6),
  })
  .strict();
export type PlacedItemExternal = z.infer<typeof PlacedItemExternalSchema>;
