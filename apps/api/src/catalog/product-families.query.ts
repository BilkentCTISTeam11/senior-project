import { ConflictException } from '@nestjs/common';
import { type Prisma } from '../generated/prisma/client';
import { FAMILY_ERROR_CODES, FAMILY_MEMBER_NOT_BUNDLE_MESSAGE } from './product-families';

/** The only Prisma surface the preflight needs; satisfied by PrismaService and by a transaction client. */
export type ProductFamilyDb = Pick<Prisma.TransactionClient, 'productFamilyMember'>;

/**
 * CV2-05v-2c: vendor PATCH preflight. A family member must stay an ordinary object product, so turning one into a bundle
 * is refused with 409 `FAMILY_MEMBER_NOT_BUNDLE` before any bundle validation or write (the deferred database trigger
 * `product_family_members_not_bundle` is the backstop for a race, and the exception filter maps it to the same 409).
 * `prospectiveIsBundle` is the flag the product would have after the PATCH (`dto.isBundle ?? product.isBundle`).
 */
export async function assertFamilyMemberNotBundle(db: ProductFamilyDb, productId: string, prospectiveIsBundle: boolean): Promise<void> {
  if (!prospectiveIsBundle) return;
  const member = await db.productFamilyMember.findUnique({ where: { productId }, select: { productId: true } });
  if (member) throw new ConflictException({ code: FAMILY_ERROR_CODES.memberNotBundle, message: FAMILY_MEMBER_NOT_BUNDLE_MESSAGE });
}
