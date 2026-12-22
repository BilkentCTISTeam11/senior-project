import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { suspendedError, suspendedUntil } from '../auth/account-status';
import { Prisma, type Role, type UserStatus } from '../generated/prisma/client';
import { vendorCanReadCommerce } from './panel-access';

export type ClaimScope = { orderId: string; claimId: string };
export type ClaimViewer = { buyerId: string } | { vendorId: string };
export type SellerClaimWriter = { vendorId: string; ownerId: string };
export type ClaimWriter = { buyerId: string } | SellerClaimWriter;

export function claimScopeWhere({ orderId, claimId }: ClaimScope, viewer: ClaimViewer): Prisma.CommerceOrderClaimWhereInput {
  return { id: claimId, orderId, order: 'buyerId' in viewer ? { buyerId: viewer.buyerId } : { vendorId: viewer.vendorId } };
}

export function claimIdempotencyKey(key: string | undefined) {
  if (!key || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new BadRequestException({ code: 'COMMERCE_IDEMPOTENCY_KEY_INVALID' });
  return key;
}

export async function sellerClaimWritable(prisma: Prisma.TransactionClient, vendorId: string) {
  const seller = await prisma.vendorProfile.findUnique({ where: { id: vendorId }, select: { slug: true, status: true } });
  if (!seller || !vendorCanReadCommerce(seller.status, seller.slug)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
  return seller.status === 'APPROVED';
}

export async function lockClaimForWrite(tx: Prisma.TransactionClient, { orderId, claimId }: ClaimScope, actor: ClaimWriter) {
  const buyer = 'buyerId' in actor;
  const userId = buyer ? actor.buyerId : actor.ownerId;
  const [user] = await tx.$queryRaw<{ role: Role; status: UserStatus; suspendedUntil: Date | null; deletedAt: Date | null }[]>`
    SELECT role, status, suspended_until AS "suspendedUntil", deleted_at AS "deletedAt"
    FROM users WHERE id = ${userId} FOR SHARE
  `;
  if (!user || user.deletedAt) throw new UnauthorizedException({ code: 'ACCOUNT_DELETED' });
  const until = suspendedUntil(user);
  if (until !== undefined) throw suspendedError(until);
  if (user.role !== (buyer ? 'END_USER' : 'VENDOR_USER')) throw new ForbiddenException({ code: 'COMMERCE_ACCOUNT_CHANGED' });
  if (!buyer) {
    const [owner] = await tx.$queryRaw<{ slug: string }[]>`
      SELECT v.slug FROM vendor_profiles v JOIN vendor_members m ON m.vendor_id = v.id
      WHERE v.id = ${actor.vendorId} AND v.status = 'APPROVED' AND m.user_id = ${actor.ownerId} AND m.role = 'OWNER' FOR SHARE OF v, m
    `;
    if (!owner || !vendorCanReadCommerce('APPROVED', owner.slug)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
  }
  const actorScope = buyer ? Prisma.sql`buyer_id = ${actor.buyerId}` : Prisma.sql`vendor_id = ${actor.vendorId}`;
  const [order] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM commerce_orders WHERE id = ${orderId} AND ${actorScope} FOR UPDATE
  `;
  if (!order) throw new NotFoundException('Claim not found.');
  const [claim] = await tx.$queryRaw<{ closedAt: Date | null }[]>`
    SELECT closed_at AS "closedAt" FROM commerce_order_claims WHERE id = ${claimId} AND order_id = ${orderId} FOR UPDATE
  `;
  if (!claim) throw new NotFoundException('Claim not found.');
  return claim;
}
