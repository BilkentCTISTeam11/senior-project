import { type PaymentReport } from './marketplace-provider';

export interface FrozenRefundLine {
  orderLineId: string;
  transactionId: string;
  amountMinor: bigint;
}

export interface PlannedRefundItem extends FrozenRefundLine {
  conversationId: string;
  state: string;
  providerRefundId: string | null;
}

export type RefundReport =
  | { kind: 'correlated'; confirmed: { orderLineId: string; refundId: string }[]; next: PlannedRefundItem | null }
  | { kind: 'pending' | 'review'; reason: 'refund-report-incomplete' | 'refund-report-conflict' };

export function inspectRefundReport(
  checkoutId: string, paymentId: string, reason: string, items: PlannedRefundItem[], report: PaymentReport,
  basket: FrozenRefundLine[] = items, mayDispatch = true,
): RefundReport {
  const [payment] = report.payments;
  if (!payment) return { kind: 'pending', reason: 'refund-report-incomplete' };
  if (report.payments.length !== 1 || payment.basketId !== checkoutId || payment.paymentId !== paymentId || payment.cancellations.length) {
    return { kind: 'review', reason: 'refund-report-conflict' };
  }
  const gross = basket.reduce((sum, item) => sum + item.amountMinor, 0n);
  if (payment.chargedMinor === null || payment.priceMinor === null || payment.refundStatus === null || payment.items.length < basket.length) {
    return { kind: 'pending', reason: 'refund-report-incomplete' };
  }
  const byTransaction = new Map(payment.items.map((item) => [item.transactionId, item]));
  const byLine = new Map(basket.map((line) => [line.orderLineId, line]));
  const booked = new Map(items.map((item) => [item.orderLineId, item]));
  if (!basket.length || (mayDispatch && !items.length) || byLine.size !== basket.length || booked.size !== items.length ||
    items.some((item) => byLine.get(item.orderLineId)?.transactionId !== item.transactionId || byLine.get(item.orderLineId)?.amountMinor !== item.amountMinor) ||
    new Set(basket.map((item) => item.transactionId)).size !== basket.length ||
    payment.chargedMinor !== gross || payment.priceMinor !== gross || payment.items.length !== basket.length || byTransaction.size !== basket.length) {
    return { kind: 'review', reason: 'refund-report-conflict' };
  }

  const confirmed: Extract<RefundReport, { kind: 'correlated' }>['confirmed'] = [];
  const refundIds = new Set<string>();
  for (const line of basket) {
    const item = booked.get(line.orderLineId);
    const original = byTransaction.get(line.transactionId);
    if (!original) return { kind: 'review', reason: 'refund-report-conflict' };
    if (original.chargedMinor === null || original.priceMinor === null) return { kind: 'pending', reason: 'refund-report-incomplete' };
    if (original.chargedMinor !== line.amountMinor || original.priceMinor !== line.amountMinor || original.refunds.length > 1) {
      return { kind: 'review', reason: 'refund-report-conflict' };
    }
    const [refund] = original.refunds;
    if (!refund) {
      if (item?.state === 'CONFIRMED') return { kind: 'pending', reason: 'refund-report-incomplete' };
      if (item && reason !== 'non-shipment' && original.status !== '1') return { kind: 'review', reason: 'refund-report-conflict' };
      continue;
    }
    if (!item || item.state === 'PREPARED' || refund.conversationId !== item.conversationId || refund.amountMinor !== item.amountMinor ||
      (item.providerRefundId !== null && item.providerRefundId !== refund.id) || refundIds.has(refund.id)) {
      return { kind: 'review', reason: 'refund-report-conflict' };
    }
    if (refund.status !== '1') return { kind: 'pending', reason: 'refund-report-incomplete' };
    refundIds.add(refund.id);
    confirmed.push({ orderLineId: item.orderLineId, refundId: refund.id });
  }

  const aggregate = confirmed.length === 0 ? 'NOT_REFUNDED' : confirmed.length === basket.length ? 'TOTALLY_REFUNDED' : 'PARTIALLY_REFUNDED';
  if (payment.refundStatus !== aggregate) return { kind: 'pending', reason: 'refund-report-incomplete' };
  const outstandingDispatch = items.some((item) => item.state === 'DISPATCHING' && !confirmed.some((row) => row.orderLineId === item.orderLineId));
  const next = mayDispatch && !outstandingDispatch ? items.find((item) => item.state === 'PREPARED') ?? null : null;
  if (next && (payment.paymentStatus !== '1' || payment.fraudStatus !== '1')) return { kind: 'review', reason: 'refund-report-conflict' };
  if (next && reason === 'non-3ds' && payment.threeDS !== false) {
    return payment.threeDS === null ? { kind: 'pending', reason: 'refund-report-incomplete' } : { kind: 'review', reason: 'refund-report-conflict' };
  }
  if (next && reason === 'non-shipment') {
    if (payment.threeDS === null) return { kind: 'pending', reason: 'refund-report-incomplete' };
    if (!payment.threeDS || byTransaction.get(next.transactionId)?.status !== '1') return { kind: 'review', reason: 'refund-report-conflict' };
  }
  return { kind: 'correlated', confirmed, next };
}
