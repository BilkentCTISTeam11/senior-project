import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { claimRefundCaseSelect, eligibleClaimRefund } from '../claim-refund-proposal.service';
import { NON_SHIPMENT_REFUND } from './non-shipment-refund';
import { paymentTransaction } from './payment-transactions';

export const CLAIM_SETTLEMENT_REFUND = 'claim-settlement';
const receiptSelect = { claimId: true, orderId: true, attemptId: true, accountId: true, disputeRevision: true, kind: true, amountMinor: true, limitMinor: true } as const;

type GrossLine = { orderLineId: string; transactionId: string; grossMinor: bigint };

export function allocateClaimRefund(lines: readonly GrossLine[], total: bigint) {
  const gross = lines.reduce((sum, line) => sum + line.grossMinor, 0n);
  if (total <= 0n || total > gross || lines.some((line) => line.grossMinor <= 0n) ||
    new Set(lines.map(({ orderLineId }) => orderLineId)).size !== lines.length ||
    new Set(lines.map(({ transactionId }) => transactionId)).size !== lines.length) return null;
  const shares = lines.map(({ grossMinor, ...line }) => ({ ...line, amountMinor: grossMinor * total / gross, remainder: grossMinor * total % gross }));
  shares.sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.orderLineId < b.orderLineId ? -1 : 1;
  });
  const remaining = Number(total - shares.reduce((sum, share) => sum + share.amountMinor, 0n));
  return shares.map(({ orderLineId, transactionId, amountMinor }, index) => ({
    orderLineId, transactionId, amountMinor: amountMinor + (index < remaining ? 1n : 0n),
  })).filter(({ amountMinor }) => amountMinor > 0n);
}

async function completedSiblings(tx: Prisma.TransactionClient, attemptId: string, accountId: string, checkoutId: string, orderId: string, activeOrderId: string) {
  const prior = await tx.commerceRefundOperation.findMany({
    where: { attemptId, accountId }, select: { orderLineId: true, transactionId: true, originReason: true, amountMinor: true, state: true, providerRefundId: true,
      orderLine: { select: { subtotalMinor: true, paymentSplit: { select: { attemptId: true, accountId: true, transactionId: true, grossMinor: true } },
        order: { select: { id: true, checkoutId: true, state: true, subtotalMinor: true, _count: { select: { lines: true } } } },
      } },
    },
  });
  if (!prior.length) return false;
  const totals = new Map<string, { lines: number; gross: bigint }>();
  for (const operation of prior) {
    const { order, subtotalMinor, paymentSplit: split } = operation.orderLine;
    if (order.checkoutId !== checkoutId || order.id === orderId || order.state !== 'REFUNDED' ||
      operation.originReason !== NON_SHIPMENT_REFUND || operation.state !== 'CONFIRMED' || !operation.providerRefundId ||
      !split || split.attemptId !== attemptId || split.accountId !== accountId || split.transactionId !== operation.transactionId ||
      split.grossMinor !== subtotalMinor || operation.amountMinor !== subtotalMinor) return false;
    const total = totals.get(order.id) ?? { lines: 0, gross: 0n };
    totals.set(order.id, { lines: total.lines + 1, gross: total.gross + subtotalMinor });
  }
  if (!totals.has(activeOrderId) || prior.some(({ orderLine: { order } }) => {
    const total = totals.get(order.id);
    return total?.lines !== order._count.lines || total.gross !== order.subtotalMinor;
  })) return false;
  return await tx.commerceProviderTransaction.count({
    where: { accountId, attemptId, transactionId: { in: prior.map(({ transactionId }) => transactionId) } },
  }) === prior.length;
}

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
    const [plan] = await tx.$queryRaw<{ reason: string; completed: boolean; activeOrderId: string | null }[]>`
      SELECT reason, completed_at IS NOT NULL AND process_after IS NULL AND lease_id IS NULL AND lease_until IS NULL AS completed,
        active_order_id AS "activeOrderId"
      FROM commerce_refund_plans WHERE attempt_id = ${attemptId} AND account_id = ${accountId} FOR UPDATE
    `;
    await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${orderId} AND checkout_id = ${checkoutId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM commerce_order_claims WHERE id = ${claimId} AND order_id = ${orderId} FOR UPDATE`;
    const replay = await tx.commerceClaimSettlement.findUnique({ where: { claimId }, select: receiptSelect });
    if (replay) return replay.accountId === accountId ? replay : null;
    if (plan && (plan.reason !== NON_SHIPMENT_REFUND || !plan.completed || !plan.activeOrderId || plan.activeOrderId === orderId)) return null;

    const claim = await tx.commerceOrderClaim.findUnique({ where: { id: claimId }, select: claimRefundCaseSelect });
    const proposal = claim?.refundProposal;
    if (!claim || claim.order.id !== orderId || claim.order.checkoutId !== checkoutId || proposal?.response?.decision !== 'ACCEPTED') return null;
    const eligible = await eligibleClaimRefund(tx, claim);
    if (!eligible || eligible.attemptId !== attemptId || eligible.accountId !== accountId || eligible.limitMinor !== proposal.limitMinor) return null;
    if (plan?.activeOrderId && !await completedSiblings(tx, attemptId, accountId, checkoutId, orderId, plan.activeOrderId)) return null;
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
