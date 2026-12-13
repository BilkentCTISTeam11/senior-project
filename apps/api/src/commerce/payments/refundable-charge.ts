import { type CheckoutResult, type PaymentReport } from './marketplace-provider';

interface FrozenCharge {
  checkoutId: string;
  grossMinor: bigint;
  lines: { id: string; subtotalMinor: bigint }[];
}

export type RefundableCharge =
  | { kind: 'proven-charge'; paymentId: string; lines: { orderLineId: string; transactionId: string; amountMinor: bigint }[] }
  | { kind: 'pending' | 'review'; reason: 'refund-evidence-incomplete' | 'refund-evidence-conflict' | 'already-reversed' };

/** Establish a whole held charge independently of whether the purchase can be fulfilled. */
export function verifyRefundableCharge(frozen: FrozenCharge, retrieved: CheckoutResult, report: PaymentReport): RefundableCharge {
  const [payment] = report.payments;
  if (!payment) return { kind: 'pending', reason: 'refund-evidence-incomplete' };
  if (report.payments.length !== 1 || payment.paymentId !== retrieved.paymentId || payment.basketId !== frozen.checkoutId) {
    return { kind: 'review', reason: 'refund-evidence-conflict' };
  }
  if (payment.cancellations.length || payment.items.some((line) => line.refunds.length) ||
    (payment.refundStatus !== null && payment.refundStatus !== 'NOT_REFUNDED')) return { kind: 'review', reason: 'already-reversed' };
  if (retrieved.paymentStatus !== 'SUCCESS' || payment.paymentStatus !== '1' || retrieved.fraudStatus !== 'approved' ||
    payment.fraudStatus !== '1' || payment.refundStatus === null || payment.chargedMinor === null || payment.priceMinor === null) {
    return { kind: 'pending', reason: 'refund-evidence-incomplete' };
  }
  if (retrieved.installment !== 1 || [retrieved.priceMinor, retrieved.chargedMinor, payment.priceMinor, payment.chargedMinor]
    .some((value) => value !== frozen.grossMinor)) return { kind: 'review', reason: 'refund-evidence-conflict' };

  const retrievedByLine = new Map(retrieved.items.map((line) => [line.id, line]));
  const reportedByTransaction = new Map(payment.items.map((line) => [line.transactionId, line]));
  const transactionIds = new Set(retrieved.items.map((line) => line.transactionId));
  const count = frozen.lines.length;
  if (!count || retrieved.items.length !== count || retrievedByLine.size !== count || transactionIds.size !== count ||
    new Set(frozen.lines.map(({ id }) => id)).size !== count || payment.items.length > count ||
    reportedByTransaction.size !== payment.items.length || [...reportedByTransaction.keys()].some((id) => !transactionIds.has(id))) {
    return { kind: 'review', reason: 'refund-evidence-conflict' };
  }
  if (payment.items.length < count) return { kind: 'pending', reason: 'refund-evidence-incomplete' };
  const lines: Extract<RefundableCharge, { kind: 'proven-charge' }>['lines'] = [];
  for (const { id, subtotalMinor } of frozen.lines) {
    const item = retrievedByLine.get(id);
    const reported = item && reportedByTransaction.get(item.transactionId);
    if (!item || !reported || item.status !== '1' || reported.status !== '1' || subtotalMinor <= 0n) {
      return { kind: 'review', reason: 'refund-evidence-conflict' };
    }
    if (reported.priceMinor === null || reported.chargedMinor === null) return { kind: 'pending', reason: 'refund-evidence-incomplete' };
    if ([item.priceMinor, item.chargedMinor, reported.priceMinor, reported.chargedMinor].some((value) => value !== subtotalMinor)) {
      return { kind: 'review', reason: 'refund-evidence-conflict' };
    }
    lines.push({ orderLineId: id, transactionId: item.transactionId, amountMinor: subtotalMinor });
  }
  return { kind: 'proven-charge', paymentId: payment.paymentId, lines };
}
