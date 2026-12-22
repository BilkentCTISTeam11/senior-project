import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type CommerceClaimInspectionOutcome } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { claimScopeWhere, lockClaimForWrite, sellerClaimWritable, type ClaimScope, type ClaimViewer, type SellerClaimWriter } from './claim-access';

const receiptSelect = { claimId: true, outcome: true, recordedAt: true } as const;
const inspectionSelect = { ...receiptSelect, requestKey: true } as const;
const caseSelect = {
  closedAt: true, kind: true, disputeRevision: true,
  evidence: { select: { side: true } },
  order: { select: { state: true, stateRevision: true, shipment: { select: { orderId: true } } } },
} as const satisfies Prisma.CommerceOrderClaimSelect;
type InspectionCase = Prisma.CommerceOrderClaimGetPayload<{ select: typeof caseSelect }>;

function eligible({ closedAt, kind, disputeRevision, evidence, order }: InspectionCase) {
  return !closedAt && (kind === 'DAMAGE' || kind === 'WITHDRAWAL') && Boolean(order.shipment)
    && (order.state === 'REFUNDED' || (order.state === 'DISPUTED' && disputeRevision === order.stateRevision))
    && evidence.some(({ side }) => side === 'BUYER') && evidence.some(({ side }) => side === 'VENDOR');
}

@Injectable()
export class ClaimInspectionService {
  constructor(private readonly prisma: PrismaService) {}

  async read(scope: ClaimScope, viewer: ClaimViewer) {
    const writable = 'vendorId' in viewer && await sellerClaimWritable(this.prisma, viewer.vendorId);
    const claim = await this.prisma.commerceOrderClaim.findFirst({
      where: claimScopeWhere(scope, viewer), select: { ...caseSelect, inspection: { select: receiptSelect } },
    });
    if (!claim) throw new NotFoundException('Claim not found.');
    return { inspection: claim.inspection, canRecord: writable && !claim.inspection && eligible(claim) };
  }

  async record(scope: ClaimScope, actor: SellerClaimWriter, requestKey: string, outcome: CommerceClaimInspectionOutcome) {
    return this.prisma.$transaction(async (tx) => {
      await lockClaimForWrite(tx, scope, actor);
      const claim = await tx.commerceOrderClaim.findUniqueOrThrow({
        where: { id: scope.claimId }, select: { ...caseSelect, inspection: { select: inspectionSelect } },
      });
      if (claim.inspection) {
        const { requestKey: originalKey, ...receipt } = claim.inspection;
        if (originalKey !== requestKey) throw new ConflictException({ code: 'COMMERCE_CLAIM_INSPECTION_RECORDED' });
        if (receipt.outcome !== outcome) throw new ConflictException({ code: 'COMMERCE_CLAIM_INSPECTION_REPLAY_CONFLICT' });
        return receipt;
      }
      if (!eligible(claim)) throw new ConflictException({ code: 'COMMERCE_CLAIM_INSPECTION_INELIGIBLE' });
      return tx.commerceClaimInspection.create({
        data: { claimId: scope.claimId, requestKey, outcome, recordedById: actor.ownerId }, select: receiptSelect,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
