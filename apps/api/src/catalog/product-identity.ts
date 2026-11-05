import { slugBase } from '@keyif/catalog-manifest/tr-fold';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

/**
 * The only Prisma surface the identity helpers need; satisfied by PrismaService and by a transaction client. CV2-17: includes the
 * slug redirects, because a former slug (`product_slug_redirects.old_slug`) is taken too.
 */
export type ProductIdentityDb = Pick<Prisma.TransactionClient, 'product' | '$queryRaw'>;

/** True when a write lost the race for a slug another write took after `uniqueSlug` found it free. */
export function isSlugConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  return `${JSON.stringify(error.meta ?? {})} ${error.message}`.toLowerCase().includes('slug');
}

/** CV2-17: the shared Turkish fold (`@keyif/catalog-manifest/tr-fold`), at most 70 characters. */
export function slugify(input: string): string {
  return slugBase(input, 70);
}

/**
 * True when `slug` is held by a product (live or deleted) or is a former slug of one (CV2-17 `product_slug_redirects`). One statement
 * (security review L1: no two parallel reads on one client, which a transaction client does not allow). The resolver prefers the live
 * slug, so the race between this check and a concurrent refold insert is harmless (CV2-17 §5.1 S4).
 */
export async function isSlugTaken(db: ProductIdentityDb, slug: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ taken: boolean }[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 FROM products WHERE slug = ${slug})
        OR EXISTS (SELECT 1 FROM product_slug_redirects WHERE old_slug = ${slug}) AS taken`);
  return rows[0]?.taken === true;
}

/** Slugs are globally unique over every product kind (`products.slug` is unique), live or deleted, and never reuse a former slug. */
export async function uniqueSlug(db: ProductIdentityDb, name: string): Promise<string> {
  const base = slugify(name) || 'urun';
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    if (!(await isSlugTaken(db, candidate))) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/**
 * Creates with a free slug. Two listings with the same name can both find the same slug free; the database takes the
 * first, and the other picks the next free one (a few tries), so it then fails only for a real reason such as its SKU.
 * `create` must be a whole write unit: a unique violation inside an open transaction aborts it, so retry outside it.
 */
export async function withFreshSlug<T>(db: ProductIdentityDb, name: string, create: (slug: string) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await create(await uniqueSlug(db, name));
    } catch (error) {
      if (attempt >= 3 || !isSlugConflict(error)) throw error;
    }
  }
}

export const SKU_TAKEN = { code: 'SKU_TAKEN', message: 'You already have a product with this stock code.' };

/** SKUs are unique per vendor among live products of ANY kind (case-insensitive). */
export async function assertSkuFree(db: ProductIdentityDb, vendorId: string, sku: string | undefined | null, exceptId?: string): Promise<void> {
  const value = sku?.trim();
  if (!value) return;
  const clash = await db.product.findFirst({
    where: { vendorId, deletedAt: null, sku: { equals: value, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw new ConflictException(SKU_TAKEN);
}
