import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type CommerceClaimRefundDecision, type CommerceClaimRefundProposal, type CommerceClaimRefundProposalKind,
  type CommerceClaimRefundProposalResponse } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { claimScopeWhere, lockClaimForWrite, sellerClaimWritable, type ClaimScope, type ClaimViewer, type SellerClaimWriter } from './claim-access';

export type RefundProposalInput = { kind: 'FULL'; limitMinor: string } | { kind: 'PARTIAL'; limitMinor: string; amountMinor: string };
type DecisionInput = { decision: CommerceClaimRefundDecision; kind: CommerceClaimRefundProposalKind; amountMinor: string };
const responseSelect = { claimId: true, decision: true, recordedAt: true } as const;
const proposalSelect = { claimId: true, kind: true, amountMinor: true, limitMinor: true, createdAt: true, requestKey: true } as const;
export const claimRefundCaseSelect = {
  kind: true, closedAt: true, disputeRevision: true, inspection: { select: { claimId: true } },
  refundProposal: { select: { ...proposalSelect, response: { select: { ...responseSelect, requestKey: true } } } },
  order: { select: { id: true, checkoutId: true, currency: true, state: true, stateRevision: true, preDisputeState: true, subtotalMinor: true,
    lines: { select: { id: true, subtotalMinor: true, paymentSplit: { select: { accountId: true, attemptId: true, transactionId: true, grossMinor: true } } } },
  } },
} as const satisfies Prisma.CommerceOrderClaimSelect;
type ProposalCase = Prisma.CommerceOrderClaimGetPayload<{ select: typeof claimRefundCaseSelect }>;
type DecisionReceipt = Pick<CommerceClaimRefundProposalResponse, keyof typeof responseSelect>;

function receipt({ claimId, kind, amountMinor, limitMinor, createdAt }: Pick<CommerceClaimRefundProposal, Exclude<keyof typeof proposalSelect, 'requestKey'>>) {
  return { claimId, kind, amountMinor: amountMinor.toString(), limitMinor: limitMinor.toString(), currency: 'TRY' as const, createdAt };
}

function decisionReceipt({ claimId, decision, recordedAt }: DecisionReceipt) {
  return { claimId, decision, recordedAt };
}

function activeDispute({ closedAt, disputeRevision, order }: ProposalCase) {
  return !closedAt && order.state === 'DISPUTED' && order.stateRevision === disputeRevision;
}

export async function eligibleClaimRefund(tx: Prisma.TransactionClient, claim: ProposalCase) {
  const { kind, inspection, order } = claim;
  if (!activeDispute(claim) || !inspection || (kind !== 'DAMAGE' && kind !== 'WITHDRAWAL') ||
    order.preDisputeState === 'REFUND_PENDING' || order.currency !== 'TRY') return null;
  const first = order.lines[0]?.paymentSplit;
  if (!first || order.lines.some(({ subtotalMinor, paymentSplit }) => subtotalMinor <= 0n || !paymentSplit ||
    paymentSplit.attemptId !== first.attemptId || paymentSplit.accountId !== first.accountId || paymentSplit.grossMinor !== subtotalMinor)) return null;
  if (order.lines.reduce((sum, line) => sum + line.subtotalMinor, 0n) !== order.subtotalMinor) return null;

  const { accountId, attemptId } = first;
  const held = await tx.commercePaymentAttempt.findMany({
    where: { checkoutId: order.checkoutId, state: 'HELD' }, select: { id: true, accountId: true, providerPaymentId: true }, take: 2,
  });
  if (held.length !== 1 || held[0]?.id !== attemptId || held[0].accountId !== accountId || !held[0].providerPaymentId) return null;
  const lines = order.lines.map(({ id, subtotalMinor, paymentSplit }) => ({
    orderLineId: id, grossMinor: subtotalMinor, transactionId: paymentSplit!.transactionId,
  }));
  const transactionIds = lines.map(({ transactionId }) => transactionId);
  const owners = await tx.commerceProviderTransaction.count({ where: { accountId, attemptId, transactionId: { in: transactionIds } } });
  if (owners !== order.lines.length) return null;
  const refund = await tx.commerceRefundOperation.findFirst({
    where: { attemptId, accountId, OR: [{ orderLineId: { in: order.lines.map(({ id }) => id) } }, { transactionId: { in: transactionIds } }] },
    select: { orderLineId: true },
  });
  if (refund) return null;
  const payout = await tx.commercePayoutOperation.findFirst({
    where: { orderId: order.id, state: { in: ['APPROVAL_DISPATCHING', 'APPROVED', 'REVOCATION_DISPATCHING'] } }, select: { orderLineId: true },
  });
  return payout ? null : { attemptId, accountId, limitMinor: order.subtotalMinor, lines };
}

@Injectable()
export class ClaimRefundProposalService {
  constructor(private readonly prisma: PrismaService) {}

  async read(scope: ClaimScope, viewer: ClaimViewer) {
    const writable = 'vendorId' in viewer && await sellerClaimWritable(this.prisma, viewer.vendorId);
    const claim = await this.prisma.commerceOrderClaim.findFirst({ where: claimScopeWhere(scope, viewer), select: claimRefundCaseSelect });
    if (!claim) throw new NotFoundException('Claim not found.');
    const proposal = claim.refundProposal;
    const response = proposal?.response;
    const limit = writable && !proposal ? (await eligibleClaimRefund(this.prisma, claim))?.limitMinor ?? null : null;
    const canDecline = 'buyerId' in viewer && Boolean(proposal) && !response && activeDispute(claim);
    const canAccept = canDecline && (await eligibleClaimRefund(this.prisma, claim))?.limitMinor === proposal?.limitMinor;
    return { proposal: proposal ? receipt(proposal) : null, response: response ? decisionReceipt(response) : null,
      canPropose: limit !== null, limitMinor: limit?.toString() ?? null, canAccept, canDecline };
  }

  async propose(scope: ClaimScope, actor: SellerClaimWriter, requestKey: string, input: RefundProposalInput) {
    const limit = BigInt(input.limitMinor);
    const amount = input.kind === 'FULL' ? limit : BigInt(input.amountMinor);
    return this.prisma.$transaction(async (tx) => {
      await lockClaimForWrite(tx, scope, actor);
      const claim = await tx.commerceOrderClaim.findUniqueOrThrow({ where: { id: scope.claimId }, select: claimRefundCaseSelect });
      const previous = claim.refundProposal;
      if (previous) {
        if (previous.requestKey !== requestKey) throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_EXISTS' });
        if (previous.kind !== input.kind || previous.limitMinor !== limit || previous.amountMinor !== amount) {
          throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_REPLAY_CONFLICT' });
        }
        return receipt(previous);
      }
      // Financial workers lock their own plans before the order. Read their ledger here without taking those locks.
      const current = (await eligibleClaimRefund(tx, claim))?.limitMinor ?? null;
      if (current === null || current !== limit) throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_LIMIT_CHANGED' });
      if (input.kind === 'PARTIAL' && amount >= current) throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_AMOUNT_INVALID' });
      return receipt(await tx.commerceClaimRefundProposal.create({
        data: { claimId: scope.claimId, kind: input.kind, amountMinor: amount, limitMinor: current, requestKey }, select: proposalSelect,
      }));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async respond(scope: ClaimScope, buyerId: string, requestKey: string, input: DecisionInput) {
    return this.prisma.$transaction(async (tx) => {
      await lockClaimForWrite(tx, scope, { buyerId });
      const claim = await tx.commerceOrderClaim.findUniqueOrThrow({ where: { id: scope.claimId }, select: claimRefundCaseSelect });
      const proposal = claim.refundProposal;
      if (!proposal) throw new NotFoundException('Refund proposal not found.');
      if (proposal.kind !== input.kind || proposal.amountMinor.toString() !== input.amountMinor) {
        throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_TERMS_CHANGED' });
      }
      const previous = proposal.response;
      if (previous) {
        if (previous.requestKey !== requestKey || previous.decision !== input.decision) {
          throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_RESPONSE_EXISTS' });
        }
        return decisionReceipt(previous);
      }
      if (!activeDispute(claim)) throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_RESPONSE_INELIGIBLE' });
      if (input.decision === 'ACCEPTED' && (await eligibleClaimRefund(tx, claim))?.limitMinor !== proposal.limitMinor) {
        throw new ConflictException({ code: 'COMMERCE_CLAIM_PROPOSAL_ACCEPTANCE_INELIGIBLE' });
      }
      return tx.commerceClaimRefundProposalResponse.create({
        data: { claimId: scope.claimId, requestKey, decision: input.decision }, select: responseSelect,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
