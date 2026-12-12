import { type Prisma } from '../../generated/prisma/client';
import { allocateClaimRefund, CLAIM_SETTLEMENT_REFUND } from './claim-settlement-preparation';
import { NON_SHIPMENT_REFUND } from './non-shipment-refund';
import { type PlannedRefundItem } from './refund-report';

interface SettlementScope {
  attemptId: string;
  accountId: string;
  checkoutId: string;
  orderId: string;
  claimId: string;
}

/** Call after locking the checkout, held attempt and active refund plan. */
export async function readClaimSettlementScope(tx: Prisma.TransactionClient, scope: SettlementScope) {
  const { attemptId, accountId, checkoutId, orderId, claimId } = scope;
  const [orderRow] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM commerce_orders WHERE id = ${orderId} AND checkout_id = ${checkoutId} FOR UPDATE
  `;
  if (!orderRow) return null;
  const [caseRow] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM commerce_order_claims WHERE id = ${claimId} AND order_id = ${orderId} FOR UPDATE
  `;
  if (!caseRow) return null;
  if (await tx.commercePaymentAttempt.count({ where: { checkoutId, state: 'HELD' } }) !== 1) return null;

  const settlement = await tx.commerceClaimSettlement.findUnique({ where: { claimId }, select: {
    claimId: true, orderId: true, attemptId: true, accountId: true, disputeRevision: true, kind: true, amountMinor: true, limitMinor: true, createdAt: true,
    claim: { select: { kind: true, closedAt: true, inspection: { select: { claimId: true } } } },
    response: { select: { decision: true, proposal: { select: { kind: true, amountMinor: true, limitMinor: true } } } },
  } });
  const proposal = settlement?.response.proposal;
  if (!settlement || !proposal || settlement.orderId !== orderId || settlement.attemptId !== attemptId || settlement.accountId !== accountId ||
    settlement.response.decision !== 'ACCEPTED' || settlement.kind !== proposal.kind || settlement.amountMinor !== proposal.amountMinor ||
    settlement.limitMinor !== proposal.limitMinor) return null;

  const orders = await tx.commerceOrder.findMany({ where: { checkoutId }, select: {
    id: true, currency: true, state: true, stateRevision: true, preDisputeState: true, subtotalMinor: true,
    lines: { select: { id: true, subtotalMinor: true, paymentSplit: { select: { attemptId: true, accountId: true, transactionId: true, grossMinor: true } } } },
  } });
  const target = orders.find(({ id }) => id === orderId);
  if (!target || target.subtotalMinor !== settlement.limitMinor) return null;
  const ordersById = new Map(orders.map((order) => [order.id, order]));
  const basket = [];
  for (const order of orders) {
    if (order.currency !== 'TRY' || !order.lines.length || order.lines.reduce((sum, line) => sum + line.subtotalMinor, 0n) !== order.subtotalMinor) return null;
    for (const { id, subtotalMinor, paymentSplit } of order.lines) {
      if (!paymentSplit || paymentSplit.attemptId !== attemptId || paymentSplit.accountId !== accountId ||
        subtotalMinor <= 0n || paymentSplit.grossMinor !== subtotalMinor) return null;
      basket.push({ orderId: order.id, orderLineId: id, transactionId: paymentSplit.transactionId, amountMinor: subtotalMinor });
    }
  }
  const owned = await tx.commerceProviderTransaction.count({ where: { accountId, attemptId, transactionId: { in: basket.map(({ transactionId }) => transactionId) } } });
  if (owned !== basket.length) return null;
  const allocation = allocateClaimRefund(basket.filter((line) => line.orderId === orderId)
    .map(({ amountMinor, ...line }) => ({ ...line, grossMinor: amountMinor })), settlement.amountMinor);
  if (!allocation) return null;

  const original = new Map(basket.map((line) => [line.orderLineId, line]));
  const expected = new Map(allocation.map((item) => [item.orderLineId, item.amountMinor]));
  const history = new Map<string, number>();
  const active: PlannedRefundItem[] = [];
  const operations: PlannedRefundItem[] = [];
  const stored = await tx.commerceRefundOperation.findMany({ where: { attemptId, accountId }, orderBy: { orderLineId: 'asc' }, select: {
    orderLineId: true, transactionId: true, amountMinor: true, state: true, providerRefundId: true, conversationId: true,
    originReason: true, claimSettlementId: true,
  } });
  for (const { originReason, claimSettlementId, ...item } of stored) {
    const line = original.get(item.orderLineId);
    if (!line || line.transactionId !== item.transactionId) return null;
    if (line.orderId === orderId) {
      if (originReason !== CLAIM_SETTLEMENT_REFUND || claimSettlementId !== claimId || expected.get(item.orderLineId) !== item.amountMinor) return null;
      const operation = { ...item, claimId };
      active.push(operation);
      operations.push(operation);
      continue;
    }
    // A claim plan currently inherits only confirmed legacy non-shipment operations from sibling orders.
    if (originReason !== NON_SHIPMENT_REFUND || claimSettlementId || item.state !== 'CONFIRMED' || !item.providerRefundId ||
      item.amountMinor !== line.amountMinor || ordersById.get(line.orderId)?.state !== 'REFUNDED') return null;
    history.set(line.orderId, (history.get(line.orderId) ?? 0) + 1);
    operations.push(item);
  }
  if (active.length !== expected.size || [...history].some(([id, count]) => count !== ordersById.get(id)?.lines.length)) return null;

  const payout = await tx.commercePayoutOperation.findFirst({ where: { orderId, state: { in: ['APPROVAL_DISPATCHING', 'APPROVED', 'REVOCATION_DISPATCHING'] } }, select: { orderLineId: true } });
  const { claim } = settlement;
  const canSend = !payout && !claim.closedAt && Boolean(claim.inspection) && (claim.kind === 'DAMAGE' || claim.kind === 'WITHDRAWAL') &&
    target.state === 'DISPUTED' && target.stateRevision === settlement.disputeRevision && target.preDisputeState !== 'REFUND_PENDING';
  const authorization = { claimId, orderId, kind: settlement.kind, amountMinor: settlement.amountMinor, limitMinor: settlement.limitMinor };
  return { basket, active, operations, authorization, authorizedAt: settlement.createdAt, canSend, stateRevision: target.stateRevision };
}
