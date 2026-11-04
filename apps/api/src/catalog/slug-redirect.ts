import { type ProductIdentityDb } from './product-identity';

/**
 * CV2-17 §5.1 resolver, step 2: the product a former slug (`product_slug_redirects.old_slug`) points to, or null.
 * - The live slug wins: when any product (visible or not) holds `slug` as its live slug, the redirect is never consulted.
 * - The caller applies the same public visibility rule to the returned id as to a live slug, so a hidden, taken-down or deleted
 *   target answers 404 exactly like an unknown slug and its new slug never leaks.
 * - Chains collapse: a redirect stores the product id, never another slug, so an old slug always lands on the current slug.
 */
export async function redirectedProductId(
  db: ProductIdentityDb,
  slug: string,
): Promise<string | null> {
  const live = await db.product.findUnique({ where: { slug }, select: { id: true } });
  if (live) return null;
  const redirect = await db.productSlugRedirect.findUnique({
    where: { oldSlug: slug },
    select: { productId: true },
  });
  return redirect?.productId ?? null;
}
