import { ApiProperty } from '@nestjs/swagger';
import { CommerceClaimRefundProposalKind, CommerceClaimSettlementDisposition, type Prisma } from '../generated/prisma/client';

export const claimOutcomeDetail = {
  orderBy: [{ verifiedAt: 'desc' }, { claimId: 'desc' }], take: 1,
  select: { claimId: true, kind: true, amountMinor: true, verifiedAt: true, disposition: true },
} as const satisfies Prisma.CommerceOrder$claimSettlementOutcomesArgs;

export function claimOutcomeReceipt(outcomes: Prisma.CommerceClaimSettlementOutcomeGetPayload<{ select: typeof claimOutcomeDetail.select }>[]) {
  const [outcome] = outcomes;
  return outcome ? { ...outcome, amountMinor: outcome.amountMinor.toString(), currency: 'TRY' as const } : null;
}

export class ClaimOutcomeReceipt {
  @ApiProperty({ type: String, format: 'uuid' }) claimId!: string;
  @ApiProperty({ enum: CommerceClaimRefundProposalKind, enumName: 'CommerceClaimRefundProposalKind' }) kind!: CommerceClaimRefundProposalKind;
  @ApiProperty({ type: String }) amountMinor!: string;
  @ApiProperty({ type: String, enum: ['TRY'] }) currency!: 'TRY';
  @ApiProperty({ type: String, format: 'date-time' }) verifiedAt!: Date;
  @ApiProperty({ enum: CommerceClaimSettlementDisposition, enumName: 'CommerceClaimSettlementDisposition' }) disposition!: CommerceClaimSettlementDisposition;
}
