import { type CheckoutResult, type PaymentReport } from './marketplace-provider';

export interface ExpectedPaymentLine {
  orderLineId: string;
  vendorId: string;
  grossMinor: bigint;
  sellerMinor: bigint;
  submerchantKey: string;
}

export interface ExpectedPayment {
  checkoutId: string;
  grossMinor: bigint;
  lines: ExpectedPaymentLine[];
}

export interface HeldPaymentEvidence {
  paymentId: string;
  grossMinor: bigint;
  lines: {
    orderLineId: string;
    vendorId: string;
    transactionId: string;
    grossMinor: bigint;
    sellerMinor: bigint;
    sellerPayout: string | null;
    processingFee: string | null;
    processingCommission: string | null;
  }[];
}

export type PaymentEvidence =
  | { kind: 'verified-hold'; value: HeldPaymentEvidence }
  | { kind: 'pending'; reason: 'provider-pending' | 'fraud-review' | 'missing-evidence' }
  | { kind: 'review'; reason: 'correlation' | 'fraud-rejected' | 'non-3ds' | 'installment' | 'already-reversed' | 'amount' | 'splits' | 'seller' | 'not-held' };

/** Both provider reads must support the same pre-approval hold. Non-success never proves no charge here. */
export function verifyPaymentEvidence(expected: ExpectedPayment, checkout: CheckoutResult, report: PaymentReport): PaymentEvidence {
  const [payment] = report.payments;
  if (!payment) return { kind: 'pending', reason: 'missing-evidence' };
  if (report.payments.length !== 1 || payment.paymentId !== checkout.paymentId || payment.basketId !== expected.checkoutId) {
    return { kind: 'review', reason: 'correlation' };
  }
  if (checkout.fraudStatus === 'rejected' || payment.fraudStatus === '-1') return { kind: 'review', reason: 'fraud-rejected' };
  if (checkout.fraudStatus === 'review' || payment.fraudStatus === '0') return { kind: 'pending', reason: 'fraud-review' };
  if (checkout.paymentStatus !== 'SUCCESS' || payment.paymentStatus !== '1') return { kind: 'pending', reason: 'provider-pending' };
  if (payment.threeDS === false) return { kind: 'review', reason: 'non-3ds' };
  if (checkout.installment !== 1) return { kind: 'review', reason: 'installment' };
  if (payment.cancellations.length || payment.items.some((line) => line.refunds.length) ||
    (payment.refundStatus !== null && payment.refundStatus !== 'NOT_REFUNDED')) {
    return { kind: 'review', reason: 'already-reversed' };
  }
  if (payment.threeDS !== true || payment.refundStatus === null || payment.priceMinor === null || payment.chargedMinor === null) {
    return { kind: 'pending', reason: 'missing-evidence' };
  }
  if ([checkout.priceMinor, checkout.chargedMinor, payment.priceMinor, payment.chargedMinor].some((value) => value !== expected.grossMinor)) {
    return { kind: 'review', reason: 'amount' };
  }

  const checkoutLines = new Map(checkout.items.map((line) => [line.id, line]));
  const reportedLines = new Map(payment.items.map((line) => [line.transactionId, line]));
  const uniqueCheckoutTransactions = new Set(checkout.items.map((line) => line.transactionId));
  const count = expected.lines.length;
  if (!count || new Set(expected.lines.map((line) => line.orderLineId)).size !== count ||
    checkout.items.length !== count || checkoutLines.size !== count || uniqueCheckoutTransactions.size !== count ||
    payment.items.length > count || reportedLines.size !== payment.items.length ||
    [...reportedLines.keys()].some((id) => !uniqueCheckoutTransactions.has(id))) {
    return { kind: 'review', reason: 'splits' };
  }
  if (payment.items.length !== count) return { kind: 'pending', reason: 'missing-evidence' };

  const lines: HeldPaymentEvidence['lines'] = [];
  for (const frozen of expected.lines) {
    const retrieved = checkoutLines.get(frozen.orderLineId);
    const reported = retrieved && reportedLines.get(retrieved.transactionId);
    if (!retrieved || !reported) return { kind: 'review', reason: 'splits' };
    if (retrieved.status !== '1' || reported.status !== '1') return { kind: 'review', reason: 'not-held' };
    if (retrieved.submerchantKey === null || retrieved.sellerMinor === null || reported.sellerMinor === null ||
      reported.priceMinor === null || reported.chargedMinor === null) return { kind: 'pending', reason: 'missing-evidence' };
    if ([retrieved.priceMinor, retrieved.chargedMinor, reported.priceMinor, reported.chargedMinor].some((value) => value !== frozen.grossMinor)) {
      return { kind: 'review', reason: 'amount' };
    }
    if (retrieved.submerchantKey !== frozen.submerchantKey || retrieved.sellerMinor !== frozen.sellerMinor || reported.sellerMinor !== frozen.sellerMinor) {
      return { kind: 'review', reason: 'seller' };
    }
    lines.push({
      orderLineId: frozen.orderLineId, vendorId: frozen.vendorId, transactionId: retrieved.transactionId, grossMinor: frozen.grossMinor, sellerMinor: frozen.sellerMinor,
      sellerPayout: reported.sellerPayout, processingFee: reported.processingFee, processingCommission: reported.processingCommission,
    });
  }
  return { kind: 'verified-hold', value: { paymentId: payment.paymentId, grossMinor: expected.grossMinor, lines } };
}
