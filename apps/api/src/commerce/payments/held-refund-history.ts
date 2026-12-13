import { type Prisma } from '../../generated/prisma/client';
import { allocateClaimRefund } from './claim-refund-allocation';
import { type ClaimRefundAuthorization, type PlannedRefundItem } from './refund-report';

export const CLAIM_SETTLEMENT_REFUND = 'claim-settlement';
export const NON_SHIPMENT_REFUND = 'non-shipment';

type CheckoutScope = { checkoutId: string; attemptId: string; accountId: string };
type HeldScope = CheckoutScope & { orderId: string };

/** Call after locking the shared checkout, attempt and refund slot. */
export async function lockHeldRefundOrders(tx: Prisma.TransactionClient, checkoutId: string) {
  await tx.$queryRaw`SELECT id FROM commerce_orders WHERE checkout_id = ${checkoutId} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`
    SELECT c.id FROM commerce_order_claims c JOIN commerce_orders o ON o.id = c.order_id
    WHERE o.checkout_id = ${checkoutId} ORDER BY c.id FOR UPDATE OF c
  `;
}

export async function readHeldRefundBasket(tx: Prisma.TransactionClient, { checkoutId, attemptId, accountId }: CheckoutScope) {
  const orders = await tx.commerceOrder.findMany({ where: { checkoutId }, select: {
    id: true, currency: true, state: true, stateRevision: true, preDisputeState: true, subtotalMinor: true, vendorId: true,
    lines: { select: { id: true, subtotalMinor: true, productId: true, variantId: true, quantity: true,
      paymentSplit: { select: { attemptId: true, accountId: true, transactionId: true, grossMinor: true } },
    } },
  } });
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
  if (!basket.length || owned !== basket.length) return null;
  return { ordersById, basket, linesById: new Map(basket.map((line) => [line.orderLineId, line])) };
}

type HeldBasket = NonNullable<Awaited<ReturnType<typeof readHeldRefundBasket>>>;
const refundableStates = ['APPROVAL_DISPATCHING', 'APPROVED', 'REVOCATION_DISPATCHING'] as const;

const refundLedgerSelect = {
  orderLineId: true, transactionId: true, amountMinor: true, state: true, providerRefundId: true, conversationId: true, originReason: true, claimSettlementId: true,
  claimSettlement: { select: { claimId: true, orderId: true, kind: true, amountMinor: true, limitMinor: true, createdAt: true, disputeRevision: true,
    claim: { select: { closedAt: true } },
    response: { select: { decision: true, proposal: { select: { kind: true, amountMinor: true, limitMinor: true } } } },
    outcome: { select: { kind: true, amountMinor: true, verifiedAt: true, disposition: true,
      event: { select: { state: true, source: true, reason: true, createdAt: true, sequence: true } },
    } },
  } },
} as const satisfies Prisma.CommerceRefundOperationSelect;
type LedgerRow = Prisma.CommerceRefundOperationGetPayload<{ select: typeof refundLedgerSelect }>;

export function ledgerMatchesAllocation(items: readonly PlannedRefundItem[], allocation: readonly Pick<PlannedRefundItem, 'orderLineId' | 'transactionId' | 'amountMinor'>[]) {
  const byLine = new Map(allocation.map((line) => [line.orderLineId, line]));
  return items.length === byLine.size && items.every(({ orderLineId, transactionId, amountMinor }) => {
    const line = byLine.get(orderLineId);
    return line?.transactionId === transactionId && line.amountMinor === amountMinor;
  });
}

function verifiedHistoryGroup(group: LedgerRow[], historicalOrderId: string, held: HeldBasket) {
  const first = group[0]!;
  const order = held.ordersById.get(historicalOrderId);
  if (!order || group.some(({ originReason, claimSettlementId, providerRefundId, state }) => originReason !== first.originReason ||
    claimSettlementId !== first.claimSettlementId || !providerRefundId || state !== 'CONFIRMED')) return null;
  const lines = held.basket.filter((line) => line.orderId === historicalOrderId);
  if (first.originReason === NON_SHIPMENT_REFUND && !first.claimSettlementId) {
    return ledgerMatchesAllocation(group, lines) ? { live: order.state === 'REFUNDED', authorization: null, verifiedAt: null } : null;
  }
  const settlement = first.claimSettlement;
  const outcome = settlement?.outcome;
  const proposal = settlement?.response.proposal;
  if (first.originReason !== CLAIM_SETTLEMENT_REFUND || !settlement || settlement.orderId !== order.id || !outcome || !proposal ||
    settlement.response.decision !== 'ACCEPTED' || proposal.kind !== settlement.kind || proposal.amountMinor !== settlement.amountMinor ||
    proposal.limitMinor !== settlement.limitMinor || settlement.limitMinor !== order.subtotalMinor || outcome.kind !== settlement.kind ||
    outcome.amountMinor !== settlement.amountMinor || outcome.verifiedAt < settlement.createdAt) return null;
  const allocation = allocateClaimRefund(lines.map(({ amountMinor, ...line }) => ({ ...line, grossMinor: amountMinor })), settlement.amountMinor);
  if (!allocation || !ledgerMatchesAllocation(group, allocation)) return null;
  let live = false;
  if (outcome.disposition === 'FULL_CLOSED') {
    const event = outcome.event;
    if (!event || event.state !== 'REFUNDED' || event.source !== 'PROVIDER' || event.reason !== 'claim-full-refund-verified' ||
      event.sequence !== settlement.disputeRevision + 1) return null;
    live = order.state === 'REFUNDED' && settlement.claim.closedAt?.getTime() === event.createdAt.getTime();
  }
  if (outcome.disposition === 'PARTIAL_REVIEW') {
    live = order.state === 'DISPUTED' && order.stateRevision === settlement.disputeRevision && !settlement.claim.closedAt;
  }
  const authorization: ClaimRefundAuthorization = { claimId: settlement.claimId, kind: settlement.kind, orderId: settlement.orderId,
    amountMinor: settlement.amountMinor, limitMinor: settlement.limitMinor };
  return { live, authorization, verifiedAt: outcome.verifiedAt };
}

/** Keep immutable provider history and mutable permission for another send separate. */
export async function readHeldRefundLedger(tx: Prisma.TransactionClient, { attemptId, accountId, orderId }: HeldScope, held: HeldBasket) {
  const rows = await tx.commerceRefundOperation.findMany({ where: { attemptId, accountId }, orderBy: { orderLineId: 'asc' }, select: refundLedgerSelect });
  const historical = new Map<string, LedgerRow[]>();
  const active: LedgerRow[] = [];
  const operations: PlannedRefundItem[] = [];
  for (const row of rows) {
    const line = held.linesById.get(row.orderLineId);
    if (!line || line.transactionId !== row.transactionId) return null;
    const { originReason: _originReason, claimSettlementId, claimSettlement: _claimSettlement, ...item } = row;
    operations.push({ ...item, ...(claimSettlementId ? { claimId: claimSettlementId } : {}) });
    if (line.orderId === orderId) active.push(row);
    else {
      const group = historical.get(line.orderId);
      if (group) group.push(row);
      else historical.set(line.orderId, [row]);
    }
  }
  const authorizations: ClaimRefundAuthorization[] = [];
  const verifiedGroups = new Map<string, NonNullable<ReturnType<typeof verifiedHistoryGroup>>>();
  let historyCompatible = true;
  for (const [previous, group] of historical) {
    const verified = verifiedHistoryGroup(group, previous, held);
    if (!verified) return null;
    verifiedGroups.set(previous, verified);
    if (verified.authorization) authorizations.push(verified.authorization);
    historyCompatible &&= verified.live;
  }
  const partialOrders = authorizations.filter(({ kind }) => kind === 'PARTIAL').map(({ orderId: id }) => id);
  if (partialOrders.length && await tx.commercePayoutOperation.findFirst({
    where: { orderId: { in: partialOrders }, state: { in: [...refundableStates] } }, select: { orderLineId: true },
  })) historyCompatible = false;
  return { active, operations, authorizations, verifiedGroups, historyCompatible };
}

export function canHandOffRefundSlot(
  plan: { reason: string; completedAt: Date | null; processAfter: Date | null; leaseId: string | null; leaseUntil: Date | null;
    activeOrderId: string | null; activeClaimId: string | null } | undefined,
  ledger: NonNullable<Awaited<ReturnType<typeof readHeldRefundLedger>>>,
) {
  if (ledger.active.length || !ledger.historyCompatible) return false;
  if (!plan) return ledger.operations.length === 0;
  if (!plan.completedAt || plan.processAfter || plan.leaseId || plan.leaseUntil || !plan.activeOrderId) return false;
  const previous = ledger.verifiedGroups.get(plan.activeOrderId);
  if (!previous) return false;
  if (plan.reason === NON_SHIPMENT_REFUND) return !plan.activeClaimId && !previous.authorization;
  return plan.reason === CLAIM_SETTLEMENT_REFUND && Boolean(plan.activeClaimId) && plan.activeClaimId === previous.authorization?.claimId &&
    plan.completedAt.getTime() === previous.verifiedAt?.getTime();
}
