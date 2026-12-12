import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { claimRefundCaseSelect, eligibleClaimRefund } from '../claim-refund-proposal.service';
import { allocateClaimRefund } from './claim-refund-allocation';
import { canHandOffRefundSlot, CLAIM_SETTLEMENT_REFUND, lockHeldRefundOrders, readHeldRefundBasket, readHeldRefundLedger } from './held-refund-history';
import { paymentTransaction } from './payment-transactions';

export { CLAIM_SETTLEMENT_REFUND } from './held-refund-history';
const receiptSelect = { claimId: true, orderId: true, attemptId: true, accountId: true, disputeRevision: true, kind: true, amountMinor: true, limitMinor: true } as const;

@Injectable()
export class ClaimSettlementPreparation {
  constructor(private readonly prisma: PrismaService) {}

  prepare(claimId: string, accountId: string) {
    return paymentTransaction(this.prisma, (tx) => this.book(tx, claimId, accountId), true);
  }

  private async book(tx: Prisma.TransactionClient, claimId: string, accountId: string) {
    const stored = await tx.commerceClaimSettlement.findUnique({ where: { claimId }, select: receiptSelect });
    if (stored) return stored.accountId === accountId ? stored : null;
    const candidate = await tx.commerceOrderClaim.findUnique({ where: { id: claimId }, select: { orderId: true, order: { select: { checkoutId: true } } } });
    if (!candidate) return null;
    const { orderId, order: { checkoutId } } = candidate;
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const attempts = await tx.$queryRaw<{ id: string; accountId: string }[]>`
      SELECT id, account_id AS "accountId" FROM commerce_payment_attempts WHERE checkout_id = ${checkoutId}
        AND state = 'HELD' AND provider_payment_id IS NOT NULL ORDER BY id LIMIT 2 FOR UPDATE
    `;
    if (attempts.length !== 1 || attempts[0]?.accountId !== accountId) return null;
    const attemptId = attempts[0].id;
    const [plan] = await tx.$queryRaw<{ reason: string; completedAt: Date | null; leaseId: string | null; leaseUntil: Date | null;
      processAfter: Date | null; activeOrderId: string | null; activeClaimId: string | null }[]>`
      SELECT reason, completed_at AS "completedAt", lease_id AS "leaseId", lease_until AS "leaseUntil", process_after AS "processAfter",
        active_order_id AS "activeOrderId", active_claim_id AS "activeClaimId"
      FROM commerce_refund_plans WHERE attempt_id = ${attemptId} AND account_id = ${accountId} FOR UPDATE
    `;
    await lockHeldRefundOrders(tx, checkoutId);
    const replay = await tx.commerceClaimSettlement.findUnique({ where: { claimId }, select: receiptSelect });
    if (replay) return replay.accountId === accountId ? replay : null;

    const claim = await tx.commerceOrderClaim.findUnique({ where: { id: claimId }, select: claimRefundCaseSelect });
    const proposal = claim?.refundProposal;
    if (!claim || claim.order.id !== orderId || claim.order.checkoutId !== checkoutId || proposal?.response?.decision !== 'ACCEPTED') return null;
    const eligible = await eligibleClaimRefund(tx, claim);
    if (!eligible || eligible.attemptId !== attemptId || eligible.accountId !== accountId || eligible.limitMinor !== proposal.limitMinor) return null;
    const basket = await readHeldRefundBasket(tx, { attemptId, accountId, checkoutId });
    const ledger = basket && await readHeldRefundLedger(tx, { attemptId, accountId, checkoutId, orderId }, basket);
    if (!ledger || !canHandOffRefundSlot(plan, ledger)) return null;
    const allocations = allocateClaimRefund(eligible.lines, proposal.amountMinor);
    if (!allocations) return null;

    const receipt = await tx.commerceClaimSettlement.create({ data: {
      claimId, orderId, attemptId, accountId, disputeRevision: claim.order.stateRevision,
      kind: proposal.kind, amountMinor: proposal.amountMinor, limitMinor: proposal.limitMinor,
    }, select: receiptSelect });
    const active = { reason: CLAIM_SETTLEMENT_REFUND, activeOrderId: orderId, activeClaimId: claimId, processAfter: null };
    if (plan) {
      await tx.commerceRefundPlan.update({ where: { attemptId }, data: { ...active, completedAt: null, leaseId: null, leaseUntil: null, checks: 0, issue: null } });
    } else {
      await tx.commerceRefundPlan.create({ data: { ...active, attemptId, accountId } });
    }
    await tx.commerceRefundOperation.createMany({ data: allocations.map((line) => ({
      ...line, accountId, attemptId, conversationId: randomUUID(), originReason: CLAIM_SETTLEMENT_REFUND, claimSettlementId: claimId,
    })) });
    return receipt;
  }
}
