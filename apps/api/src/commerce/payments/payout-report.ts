import { type CommercePayoutOperationState } from '../../generated/prisma/client';
import { type PaymentReport } from './marketplace-provider';
import { inspectPayoutRefundEvidence, type ClaimRefundAuthorization, type FrozenRefundLine, type PlannedRefundItem } from './refund-report';

type PayoutLine = FrozenRefundLine & { sellerMinor: bigint };
type PayoutOperation = { orderLineId: string; transactionId: string; state: CommercePayoutOperationState };
type PayoutScope = {
  checkoutId: string;
  paymentId: string;
  basket: PayoutLine[];
  targetLineIds: string[];
  payoutOperations: PayoutOperation[];
  refunds: PlannedRefundItem[];
  authorizations?: ClaimRefundAuthorization[];
};

type Observation = {
  orderLineId: string;
  transactionId: string;
  status: 'held' | 'approved';
  sellerPayout: string | null;
};

type PayoutEvidence =
  | { kind: 'correlated'; lines: Observation[] }
  | { kind: 'pending' | 'review' };

export function inspectPayoutReport(scope: PayoutScope, report: PaymentReport): PayoutEvidence {
  const { checkoutId, paymentId, basket, targetLineIds, payoutOperations, refunds } = scope;
  const target = new Set(targetLineIds);
  const operations = new Map(payoutOperations.map((item) => [item.orderLineId, item]));
  const byLine = new Map(basket.map((item) => [item.orderLineId, item]));
  if (!target.size || target.size !== targetLineIds.length || operations.size !== payoutOperations.length ||
    basket.some((item) => item.sellerMinor <= 0n || item.sellerMinor > item.amountMinor) ||
    payoutOperations.some((item) => byLine.get(item.orderLineId)?.transactionId !== item.transactionId) ||
    [...target].some((id) => !operations.has(id)) || refunds.some(({ orderLineId }) => target.has(orderLineId))) return { kind: 'review' };

  const financial = inspectPayoutRefundEvidence({ checkoutId, paymentId, basket, operations: refunds, authorizations: scope.authorizations }, report);
  if (financial.kind !== 'correlated') return { kind: financial.kind };
  const payment = report.payments[0]!;
  if (payment.threeDS === null || payment.fraudStatus === '0' || payment.paymentStatus === '3') return { kind: 'pending' };
  if (!payment.threeDS || payment.fraudStatus !== '1' || payment.paymentStatus !== '1') return { kind: 'review' };

  const reported = new Map(payment.items.map((item) => [item.transactionId, item]));
  const observations: Observation[] = [];
  for (const { orderLineId, transactionId, sellerMinor } of basket) {
    const original = reported.get(transactionId)!;
    const operation = operations.get(orderLineId);
    // A refunded sibling stays on the original basket and is correlated by its refund identity above.
    if (financial.fullyRefunded.has(orderLineId)) continue;
    if (original.sellerMinor === null) return { kind: 'pending' };
    if (original.sellerMinor !== sellerMinor) return { kind: 'review' };
    if (original.status === '2' && (!operation || operation.state === 'PREPARED' || operation.state === 'REVOKED')) return { kind: 'review' };
    if (!target.has(orderLineId)) continue;
    if (original.status === '0') return { kind: 'pending' };
    if (original.status === '-1') return { kind: 'review' };
    if (original.status === '1' && operation?.state === 'APPROVED') return { kind: 'pending' };
    observations.push({ orderLineId, transactionId, status: original.status === '2' ? 'approved' : 'held', sellerPayout: original.sellerPayout });
  }
  return { kind: 'correlated', lines: observations };
}
