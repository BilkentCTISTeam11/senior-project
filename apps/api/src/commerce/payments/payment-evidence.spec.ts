import { expect, it } from 'vitest';
import { type CheckoutResult, type PaymentReport } from './marketplace-provider';
import { type ExpectedPayment, verifyPaymentEvidence } from './payment-evidence';

function fixture() {
  const expected: ExpectedPayment = {
    checkoutId: 'checkout', grossMinor: 3000n, lines: [
      { orderLineId: 'chair', vendorId: 'a', grossMinor: 1000n, sellerMinor: 880n, submerchantKey: 'seller-a' },
      { orderLineId: 'lamp', vendorId: 'b', grossMinor: 2000n, sellerMinor: 1800n, submerchantKey: 'seller-b' },
    ],
  };
  const checkout: CheckoutResult = {
    paymentId: '9007199254740993', paymentStatus: 'SUCCESS', fraudStatus: 'approved', installment: 1, priceMinor: 3000n, chargedMinor: 3000n,
    items: expected.lines.map((line, index) => ({
      id: line.orderLineId, transactionId: String(100 + index), status: '1', priceMinor: line.grossMinor, chargedMinor: line.grossMinor,
      sellerMinor: line.sellerMinor, submerchantKey: line.submerchantKey, sellerPayout: null,
    })),
  };
  const payment: PaymentReport['payments'][number] = {
    paymentId: checkout.paymentId, basketId: expected.checkoutId, threeDS: true, paymentStatus: '1', fraudStatus: '1',
    priceMinor: 3000n, chargedMinor: 3000n, refundStatus: 'NOT_REFUNDED', cancellations: [],
    items: checkout.items.map((line) => ({
      transactionId: line.transactionId, status: '1' as const, priceMinor: line.priceMinor, chargedMinor: line.chargedMinor,
      sellerMinor: line.sellerMinor, sellerPayout: '8.79999999', processingFee: '0.09999999', processingCommission: null, refunds: [],
    })).reverse(),
  };
  return { expected, checkout, payment, report: { payments: [payment] } };
}

it('verifies a mixed-vendor hold by identity and amount regardless of reporting item order', () => {
  const { expected, checkout, report } = fixture();
  const proof = verifyPaymentEvidence(expected, checkout, report);
  expect(proof).toEqual({ kind: 'verified-hold', value: { paymentId: checkout.paymentId, grossMinor: 3000n, lines: [
    { orderLineId: 'chair', vendorId: 'a', transactionId: '100', grossMinor: 1000n, sellerMinor: 880n, sellerPayout: '8.79999999', processingFee: '0.09999999', processingCommission: null },
    { orderLineId: 'lamp', vendorId: 'b', transactionId: '101', grossMinor: 2000n, sellerMinor: 1800n, sellerPayout: '8.79999999', processingFee: '0.09999999', processingCommission: null },
  ] } });
});

it.each<{ scenario: string; edit: (data: ReturnType<typeof fixture>) => void; kind: string; reason: string }>([
  { scenario: 'missing report', edit: ({ report }) => { report.payments = []; }, kind: 'pending', reason: 'missing-evidence' },
  { scenario: 'missing 3DS', edit: ({ payment }) => { payment.threeDS = null; }, kind: 'pending', reason: 'missing-evidence' },
  { scenario: 'missing refund state', edit: ({ payment }) => { payment.refundStatus = null; }, kind: 'pending', reason: 'missing-evidence' },
  { scenario: 'partial line reporting', edit: ({ payment }) => { payment.items.pop(); }, kind: 'pending', reason: 'missing-evidence' },
  { scenario: 'absent seller allocation', edit: ({ payment }) => { payment.items[0]!.sellerMinor = null; }, kind: 'pending', reason: 'missing-evidence' },
  { scenario: 'fraud review', edit: ({ payment }) => { payment.fraudStatus = '0'; }, kind: 'pending', reason: 'fraud-review' },
  { scenario: 'fraud rejection', edit: ({ checkout }) => { checkout.fraudStatus = 'rejected'; }, kind: 'review', reason: 'fraud-rejected' },
  { scenario: 'payment failure or unfinished 3DS', edit: ({ payment }) => { payment.paymentStatus = '2'; }, kind: 'pending', reason: 'provider-pending' },
  { scenario: 'correlated retrieve failure', edit: ({ checkout }) => { checkout.paymentStatus = 'FAILURE'; }, kind: 'pending', reason: 'provider-pending' },
  { scenario: 'non-3DS', edit: ({ payment }) => { payment.threeDS = false; }, kind: 'review', reason: 'non-3ds' },
  { scenario: 'installments', edit: ({ checkout }) => { checkout.installment = 2; }, kind: 'review', reason: 'installment' },
  { scenario: 'other checkout', edit: ({ payment }) => { payment.basketId = 'foreign'; }, kind: 'review', reason: 'correlation' },
  { scenario: 'other payment', edit: ({ payment }) => { payment.paymentId = '9007199254740992'; }, kind: 'review', reason: 'correlation' },
  { scenario: 'duplicate payment report', edit: ({ report, payment }) => { report.payments.push(payment); }, kind: 'review', reason: 'correlation' },
  { scenario: 'duplicate reported transaction', edit: ({ payment }) => { payment.items[1] = payment.items[0]!; }, kind: 'review', reason: 'splits' },
  { scenario: 'duplicate retrieved transaction', edit: ({ checkout }) => { checkout.items[1]!.transactionId = checkout.items[0]!.transactionId; }, kind: 'review', reason: 'splits' },
  { scenario: 'wrong frozen line', edit: ({ checkout }) => { checkout.items[0]!.id = 'foreign'; }, kind: 'review', reason: 'splits' },
  { scenario: 'wrong total', edit: ({ payment }) => { payment.chargedMinor = 3001n; }, kind: 'review', reason: 'amount' },
  { scenario: 'wrong line amount', edit: ({ checkout }) => { checkout.items[1]!.chargedMinor += 1n; }, kind: 'review', reason: 'amount' },
  { scenario: 'wrong seller allocation', edit: ({ payment }) => { payment.items[0]!.sellerMinor = 1799n; }, kind: 'review', reason: 'seller' },
  { scenario: 'wrong seller key', edit: ({ checkout }) => { checkout.items[1]!.submerchantKey = 'seller-a'; }, kind: 'review', reason: 'seller' },
  { scenario: 'released split', edit: ({ payment }) => { payment.items[0]!.status = '2'; }, kind: 'review', reason: 'not-held' },
  { scenario: 'refunded payment', edit: ({ payment }) => { payment.refundStatus = 'PARTIALLY_REFUNDED'; }, kind: 'review', reason: 'already-reversed' },
  { scenario: 'refunded split', edit: ({ payment }) => { payment.items[0]!.refunds.push({ id: '1', conversationId: 'refund', amountMinor: 1n, status: '1' }); }, kind: 'review', reason: 'already-reversed' },
])('keeps $scenario out of fulfillment evidence', ({ edit, kind, reason }) => {
  const data = fixture();
  edit(data);
  expect(verifyPaymentEvidence(data.expected, data.checkout, data.report)).toEqual({ kind, reason });
});
