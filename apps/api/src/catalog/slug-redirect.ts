import { Prisma } from '../generated/prisma/client';
import { PUBLIC_WHERE } from './public-where';

/** The one Prisma surface the resolver needs (PrismaService or a transaction client). */
export type SlugResolverDb = Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * CV2-17 §5.1 resolver, in ONE statement (security review L2: every miss — unknown, hidden, or a redirect to a hidden product —
 * costs exactly this one query, so the timing does not tell them apart):
 * - the live slug wins: a product whose live slug is `slug`, under the public visibility rule;
 * - else, only when NO product (visible or not) holds `slug` as its live slug, the product a former slug
 *   (`product_slug_redirects.old_slug`) points to, under the same visibility rule. A hidden, taken-down or deleted target is not
 *   returned, so its new slug never leaks;
 * - chains collapse: a redirect stores the product id, never another slug, so an old slug always lands on the current slug.
 * Returns the canonical id, slug and name, or null.
 */
export async function resolveVisibleProduct(
  db: SlugResolverDb,
  slug: string,
): Promise<{ id: string; slug: string; name: string } | null> {
  const rows = await db.$queryRaw<{ id: string; slug: string; name: string }[]>(Prisma.sql`
    SELECT p.id, p.slug, p.name FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
     WHERE ${PUBLIC_WHERE}
       AND (p.slug = ${slug}
            OR (NOT EXISTS (SELECT 1 FROM products l WHERE l.slug = ${slug})
                AND p.id = (SELECT r.product_id FROM product_slug_redirects r WHERE r.old_slug = ${slug})))
     LIMIT 1`);
  return rows[0] ?? null;
}
