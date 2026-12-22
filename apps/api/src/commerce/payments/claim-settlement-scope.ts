import { type Prisma } from '../../generated/prisma/client';
import { allocateClaimRefund } from './claim-refund-allocation';
import { CLAIM_SETTLEMENT_REFUND, ledgerMatchesAllocation, lockHeldRefundOrders, readHeldRefundBasket, readHeldRefundLedger } from './held-refund-history';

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
  await lockHeldRefundOrders(tx, checkoutId);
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

  const held = await readHeldRefundBasket(tx, scope);
  const target = held?.ordersById.get(orderId);
  if (!held || !target || target.subtotalMinor !== settlement.limitMinor) return null;
  const ledger = await readHeldRefundLedger(tx, scope, held);
  const allocation = allocateClaimRefund(held.basket.filter((line) => line.orderId === orderId)
    .map(({ amountMinor, ...line }) => ({ ...line, grossMinor: amountMinor })), settlement.amountMinor);
  if (!ledger || !allocation || !ledgerMatchesAllocation(ledger.active, allocation) || ledger.active.some((item) =>
    item.originReason !== CLAIM_SETTLEMENT_REFUND || item.claimSettlementId !== claimId)) return null;

  const payout = await tx.commercePayoutOperation.findFirst({ where: { orderId, state: { in: ['APPROVAL_DISPATCHING', 'APPROVED', 'REVOCATION_DISPATCHING'] } }, select: { orderLineId: true } });
  const { claim } = settlement;
  const canDispose = !payout && !claim.closedAt && Boolean(claim.inspection) && (claim.kind === 'DAMAGE' || claim.kind === 'WITHDRAWAL') &&
    target.state === 'DISPUTED' && target.stateRevision === settlement.disputeRevision && target.preDisputeState !== 'REFUND_PENDING';
  const authorization = { claimId, orderId, kind: settlement.kind, amountMinor: settlement.amountMinor, limitMinor: settlement.limitMinor };
  return { basket: held.basket, active: ledger.active, operations: ledger.operations, history: ledger.authorizations,
    authorization, authorizedAt: settlement.createdAt, canDispose, canSend: canDispose && ledger.historyCompatible, stateRevision: target.stateRevision };
}
