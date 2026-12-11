import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { suspendedError, suspendedUntil } from '../auth/account-status';
import { Prisma, type Role, type UserStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOrderPhotos } from './order-photos';
import { vendorCanReadCommerce } from './panel-access';

type ClaimScope = { orderId: string; claimId: string };
type ClaimViewer = { buyerId: string } | { vendorId: string };
type ClaimWriter = { buyerId: string } | { vendorId: string; ownerId: string };
const slots = [1, 2];

const batchSelect = {
  id: true, side: true, createdAt: true, photos: { orderBy: { position: 'asc' }, select: { id: true } },
} as const satisfies Prisma.CommerceClaimEvidenceSelect;
const replaySelect = { ...batchSelect, fingerprint: true };
type StoredBatch = Prisma.CommerceClaimEvidenceGetPayload<{ select: typeof replaySelect }>;

function scopeWhere({ orderId, claimId }: ClaimScope, viewer: ClaimViewer): Prisma.CommerceOrderClaimWhereInput {
  return { id: claimId, orderId, order: 'buyerId' in viewer ? { buyerId: viewer.buyerId } : { vendorId: viewer.vendorId } };
}
function replay({ fingerprint, ...batch }: StoredBatch, digest: string) {
  if (fingerprint !== digest) throw new ConflictException({ code: 'COMMERCE_CLAIM_EVIDENCE_REPLAY_CONFLICT' });
  return batch;
}
function requireCapacity(closedAt: Date | null, used: number) {
  if (closedAt) throw new ConflictException({ code: 'COMMERCE_CLAIM_CLOSED' });
  if (used >= slots.length) throw new ConflictException({ code: 'COMMERCE_CLAIM_EVIDENCE_LIMIT' });
}

@Injectable()
export class ClaimEvidenceService {
  constructor(private readonly prisma: PrismaService) {}

  private async sellerCanRead(vendorId: string) {
    const seller = await this.prisma.vendorProfile.findUnique({ where: { id: vendorId }, select: { slug: true, status: true } });
    if (!seller || !vendorCanReadCommerce(seller.status, seller.slug)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
    return seller.status === 'APPROVED';
  }

  async evidence(scope: ClaimScope, viewer: ClaimViewer) {
    const writable = 'buyerId' in viewer || await this.sellerCanRead(viewer.vendorId);
    const claim = await this.prisma.commerceOrderClaim.findFirst({
      where: scopeWhere(scope, viewer), select: {
        id: true, closedAt: true,
        evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: batchSelect },
      },
    });
    if (!claim) throw new NotFoundException('Claim not found.');
    const side = 'buyerId' in viewer ? 'BUYER' : 'VENDOR';
    const canUpload = writable && !claim.closedAt && claim.evidence.filter((batch) => batch.side === side).length < slots.length;
    return { claimId: claim.id, canUpload, batches: claim.evidence };
  }

  async image(scope: ClaimScope, viewer: ClaimViewer, photoId: string) {
    if ('vendorId' in viewer) await this.sellerCanRead(viewer.vendorId);
    const photo = await this.prisma.commerceClaimEvidencePhoto.findFirst({
      where: { id: photoId, evidence: { claim: scopeWhere(scope, viewer) } }, select: { bytes: true },
    });
    if (!photo) throw new NotFoundException('Claim photo not found.');
    return Buffer.from(photo.bytes);
  }

  async upload(scope: ClaimScope, actor: ClaimWriter, requestKey: string, files: Express.Multer.File[]) {
    const { orderId, claimId } = scope;
    const side = 'buyerId' in actor ? 'BUYER' : 'VENDOR';
    const where = { claimId_side_requestKey: { claimId, side, requestKey } } as const;
    const claim = await this.prisma.commerceOrderClaim.findFirst({
      where: scopeWhere(scope, actor), select: { closedAt: true, _count: { select: { evidence: { where: { side } } } } },
    });
    if (!claim) throw new NotFoundException('Claim not found.');
    if ('vendorId' in actor && !await this.sellerCanRead(actor.vendorId)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });

    const digest = createHash('sha256').update(JSON.stringify(files.map(({ buffer }) => createHash('sha256').update(buffer).digest('hex')))).digest('hex');
    const existing = await this.prisma.commerceClaimEvidence.findUnique({ where, select: replaySelect });
    if (existing) replay(existing, digest);
    else requireCapacity(claim.closedAt, claim._count.evidence);
    const photos = existing ? null : await normalizeOrderPhotos(files, 'CLAIM');

    return this.prisma.$transaction(async (tx) => {
      const userId = 'buyerId' in actor ? actor.buyerId : actor.ownerId;
      const [user] = await tx.$queryRaw<{ role: Role; status: UserStatus; suspendedUntil: Date | null; deletedAt: Date | null }[]>`
        SELECT role, status, suspended_until AS "suspendedUntil", deleted_at AS "deletedAt"
        FROM users WHERE id = ${userId} FOR SHARE
      `;
      if (!user || user.deletedAt) throw new UnauthorizedException({ code: 'ACCOUNT_DELETED' });
      const until = suspendedUntil(user);
      if (until !== undefined) throw suspendedError(until);
      if (user.role !== (side === 'BUYER' ? 'END_USER' : 'VENDOR_USER')) throw new ForbiddenException({ code: 'COMMERCE_ACCOUNT_CHANGED' });
      if ('vendorId' in actor) {
        const [owner] = await tx.$queryRaw<{ slug: string }[]>`
          SELECT v.slug FROM vendor_profiles v JOIN vendor_members m ON m.vendor_id = v.id
          WHERE v.id = ${actor.vendorId} AND v.status = 'APPROVED' AND m.user_id = ${actor.ownerId} AND m.role = 'OWNER' FOR SHARE OF v, m
        `;
        if (!owner || !vendorCanReadCommerce('APPROVED', owner.slug)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
      }
      const actorScope = 'buyerId' in actor ? Prisma.sql`buyer_id = ${actor.buyerId}` : Prisma.sql`vendor_id = ${actor.vendorId}`;
      const [order] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM commerce_orders WHERE id = ${orderId} AND ${actorScope} FOR UPDATE
      `;
      if (!order) throw new NotFoundException('Claim not found.');
      const [locked] = await tx.$queryRaw<{ closedAt: Date | null }[]>`
        SELECT closed_at AS "closedAt" FROM commerce_order_claims WHERE id = ${claimId} AND order_id = ${orderId} FOR UPDATE
      `;
      if (!locked) throw new NotFoundException('Claim not found.');
      const previous = await tx.commerceClaimEvidence.findUnique({ where, select: replaySelect });
      if (previous) return replay(previous, digest);
      const used = await tx.commerceClaimEvidence.findMany({ where: { claimId, side }, select: { slot: true } });
      requireCapacity(locked.closedAt, used.length);
      const slot = slots.find((value) => !used.some((batch) => batch.slot === value));
      if (!slot || !photos) throw new ConflictException({ code: 'COMMERCE_CLAIM_EVIDENCE_CHANGED' });
      return tx.commerceClaimEvidence.create({
        data: { claimId, side, slot, requestKey, fingerprint: digest,
          photos: { create: photos.map((bytes, index) => ({ position: index + 1, bytes: new Uint8Array(bytes) })) } },
        select: batchSelect,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
