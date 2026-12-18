import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOrderPhotos } from './order-photos';
import { claimScopeWhere, lockClaimForWrite, sellerClaimWritable, type ClaimScope, type ClaimViewer, type ClaimWriter } from './claim-access';

const slots = [1, 2];

const batchSelect = {
  id: true, side: true, createdAt: true, photos: { orderBy: { position: 'asc' }, select: { id: true } },
} as const satisfies Prisma.CommerceClaimEvidenceSelect;
const replaySelect = { ...batchSelect, fingerprint: true };
type StoredBatch = Prisma.CommerceClaimEvidenceGetPayload<{ select: typeof replaySelect }>;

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

  async evidence(scope: ClaimScope, viewer: ClaimViewer) {
    const writable = 'buyerId' in viewer || await sellerClaimWritable(this.prisma, viewer.vendorId);
    const claim = await this.prisma.commerceOrderClaim.findFirst({
      where: claimScopeWhere(scope, viewer), select: {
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
    if ('vendorId' in viewer) await sellerClaimWritable(this.prisma, viewer.vendorId);
    const photo = await this.prisma.commerceClaimEvidencePhoto.findFirst({
      where: { id: photoId, evidence: { claim: claimScopeWhere(scope, viewer) } }, select: { bytes: true },
    });
    if (!photo) throw new NotFoundException('Claim photo not found.');
    return Buffer.from(photo.bytes);
  }

  async upload(scope: ClaimScope, actor: ClaimWriter, requestKey: string, files: Express.Multer.File[]) {
    const { claimId } = scope;
    const side = 'buyerId' in actor ? 'BUYER' : 'VENDOR';
    const where = { claimId_side_requestKey: { claimId, side, requestKey } } as const;
    const claim = await this.prisma.commerceOrderClaim.findFirst({
      where: claimScopeWhere(scope, actor), select: { closedAt: true, _count: { select: { evidence: { where: { side } } } } },
    });
    if (!claim) throw new NotFoundException('Claim not found.');
    if ('vendorId' in actor && !await sellerClaimWritable(this.prisma, actor.vendorId)) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });

    const digest = createHash('sha256').update(JSON.stringify(files.map(({ buffer }) => createHash('sha256').update(buffer).digest('hex')))).digest('hex');
    const existing = await this.prisma.commerceClaimEvidence.findUnique({ where, select: replaySelect });
    if (existing) replay(existing, digest);
    else requireCapacity(claim.closedAt, claim._count.evidence);
    const photos = existing ? null : await normalizeOrderPhotos(files, 'CLAIM');

    return this.prisma.$transaction(async (tx) => {
      const locked = await lockClaimForWrite(tx, scope, actor);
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
