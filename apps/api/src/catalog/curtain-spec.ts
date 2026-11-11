import { BadRequestException } from '@nestjs/common';
import type { CurtainType, Prisma } from '../generated/prisma/client';

/**
 * CV2-21 21a0 (spec section 3.5): the curtain type of a `perde` product ("Perde türü": Tül / Fon / Karartma).
 *
 * Stored in `product_curtain_specs` (1:1, absent row = unknown). The category is NOT a database CHECK (a stale row on a product
 * that left `perde` is kept and harmless, R8 option a): the API exposes the type only while the product's leaf is `perde`, and the
 * engine ignores it elsewhere.
 */
export const CURTAIN_CATEGORY_SLUG = 'perde';

/** The wire shape of the nested `curtain` field (create/update bodies and every product response). */
export interface CurtainSpecView {
  curtainType: CurtainType;
}

/** The includes every product read that returns `curtain` needs: the row and the leaf slug that decides whether it is exposed. */
export const CURTAIN_INCLUDE = { curtain: true, category: { select: { slug: true } } } as const;

/** R8: `{ curtainType }` only while the leaf is `perde`; `null` for no row and for any other leaf. */
export function curtainSpecOf(
  row: { curtainType: CurtainType } | null | undefined,
  categorySlug: string | null | undefined,
): CurtainSpecView | null {
  return row && categorySlug === CURTAIN_CATEGORY_SLUG ? { curtainType: row.curtainType } : null;
}

/**
 * Setting a type is allowed only for kind OBJECT in the `perde` leaf (400 CURTAIN_TYPE_INVALID otherwise). `null` (remove) and
 * `undefined` (not sent) are never refused here.
 */
export function assertCurtainWritable(kind: string, categorySlug: string, curtain: CurtainSpecView | null | undefined): void {
  if (!curtain) return;
  if (kind !== 'OBJECT' || categorySlug !== CURTAIN_CATEGORY_SLUG)
    throw new BadRequestException({
      code: 'CURTAIN_TYPE_INVALID',
      field: kind !== 'OBJECT' ? 'kind' : 'categoryId',
      message: 'A curtain type can only be set on a curtain (perde) listing.',
    });
}

/** Activation (R8): a `perde` OBJECT needs a type. Drafts, creates, moves and edits never require it; ACTIVE untyped products stay. */
export function assertCurtainTypeForActivation(product: { kind: string; curtain?: { curtainType: CurtainType } | null; category?: { slug: string } | null }): void {
  if (product.kind === 'OBJECT' && product.category?.slug === CURTAIN_CATEGORY_SLUG && !product.curtain)
    throw new BadRequestException({ code: 'CURTAIN_TYPE_REQUIRED', field: 'curtain', message: 'Select the curtain type before publishing.' });
}

/**
 * Writes (or removes) the type row inside the caller's transaction. Insert and changed-value update are bumped by the database
 * trigger; there is no DELETE trigger (a cascade from a gone product must not touch it), so removing a row bumps the product's content
 * version here, in the same transaction. Returns the type before and after.
 */
export async function writeCurtainType(
  tx: Prisma.TransactionClient,
  productId: string,
  curtain: CurtainSpecView | null,
): Promise<{ before: CurtainType | null; after: CurtainType | null }> {
  const stored = await tx.productCurtainSpec.findUnique({ where: { productId } });
  const before = stored?.curtainType ?? null;
  if (curtain) {
    await tx.productCurtainSpec.upsert({
      where: { productId },
      create: { productId, curtainType: curtain.curtainType },
      update: { curtainType: curtain.curtainType },
    });
    return { before, after: curtain.curtainType };
  }
  if (stored) {
    await tx.productCurtainSpec.delete({ where: { productId } });
    await tx.$executeRaw`UPDATE products SET content_updated_at = CURRENT_TIMESTAMP, content_version = content_version + 1 WHERE id = ${productId}`;
  }
  return { before, after: null };
}
