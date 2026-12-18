import { type CommerceClaimSettlementDisposition, type Prisma } from '../../generated/prisma/client';
import { transitionOrder } from '../order-state';
import { type readClaimSettlementScope } from './claim-settlement-scope';

type Settlement = NonNullable<Awaited<ReturnType<typeof readClaimSettlementScope>>>;
export const claimOutcomeSelect = {
  claimId: true, orderId: true, attemptId: true, accountId: true, kind: true, amountMinor: true,
  verifiedAt: true, disposition: true, eventRevision: true,
} as const;

/** Checkout, attempt, plan, order and claim remain locked until the outcome commits. */
export async function recordClaimOutcome(tx: Prisma.TransactionClient, scope: Settlement, attemptId: string, accountId: string, verifiedAt: Date) {
  const { claimId, orderId, kind, amountMinor } = scope.authorization;
  const previous = await tx.commerceClaimSettlementOutcome.findUnique({ where: { claimId }, select: claimOutcomeSelect });
  if (previous) return previous;
  if (verifiedAt < scope.authorizedAt) return null;
  const operations = await tx.commerceRefundOperation.findMany({ where: { claimSettlementId: claimId, attemptId, accountId }, select: {
    orderLineId: true, amountMinor: true, transactionId: true, state: true, providerRefundId: true,
  } });
  const expected = new Map(scope.active.map((line) => [line.orderLineId, line]));
  if (!operations.length || operations.length !== expected.size || operations.some((line) => {
    const original = expected.get(line.orderLineId);
    return !original || original.transactionId !== line.transactionId || original.amountMinor !== line.amountMinor ||
      line.state !== 'CONFIRMED' || !line.providerRefundId;
  }) || new Set(operations.map(({ providerRefundId }) => providerRefundId)).size !== operations.length ||
    operations.reduce((sum, line) => sum + line.amountMinor, 0n) !== amountMinor) return null;

  let disposition: CommerceClaimSettlementDisposition = 'ORDER_REVIEW';
  let eventRevision: number | null = null;
  if (scope.canDispose && kind === 'PARTIAL') disposition = 'PARTIAL_REVIEW';
  if (scope.canDispose && kind === 'FULL' && scope.stateRevision < 2_147_483_647) {
    const event = await transitionOrder(tx, orderId, scope.stateRevision, {
      state: 'REFUNDED', source: 'PROVIDER', reason: 'claim-full-refund-verified',
    });
    const closed = await tx.commerceOrderClaim.updateMany({ where: { id: claimId, orderId, closedAt: null }, data: { closedAt: event.createdAt } });
    if (closed.count !== 1) throw new Error('Claim changed during verified refund outcome');
    eventRevision = event.sequence;
    disposition = 'FULL_CLOSED';
  }
  return tx.commerceClaimSettlementOutcome.create({
    data: { claimId, orderId, attemptId, accountId, kind, amountMinor, verifiedAt, disposition, eventRevision }, select: claimOutcomeSelect,
  });
}
