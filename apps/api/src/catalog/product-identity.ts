import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

/** The only Prisma surface the identity helpers need; satisfied by PrismaService and by a transaction client. */
export type ProductIdentityDb = Pick<Prisma.TransactionClient, 'product'>;

/** True when a write lost the race for a slug another write took after `uniqueSlug` found it free. */
export function isSlugConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  return `${JSON.stringify(error.meta ?? {})} ${error.message}`.toLowerCase().includes('slug');
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[ıİ]/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ç/g, 'c')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
}

/** Slugs are globally unique over every product kind (`products.slug` is unique), live or deleted. */
export async function uniqueSlug(db: ProductIdentityDb, name: string): Promise<string> {
  const base = slugify(name) || 'urun';
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const taken = await db.product.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!taken) return candidate;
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
