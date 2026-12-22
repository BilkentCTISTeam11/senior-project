import { expect, it } from 'vitest';
import { type PaymentReport } from './marketplace-provider';
import { inspectPayoutReport } from './payout-report';

function fixture() {
  const basket = [
    { orderLineId: 'target', transactionId: '100', amountMinor: 1000n, sellerMinor: 880n },
    { orderLineId: 'refunded', transactionId: '101', amountMinor: 2000n, sellerMinor: 1760n },
    { orderLineId: 'approved', transactionId: '102', amountMinor: 3000n, sellerMinor: 2640n },
  ];
  const refunds = [{ ...basket[1]!, state: 'CONFIRMED', conversationId: 'refund-101', providerRefundId: '502' }];
  const payment: PaymentReport['payments'][number] = {
    basketId: 'checkout', paymentId: '9007199254740993', threeDS: true, paymentStatus: '1', fraudStatus: '1',
    priceMinor: 6000n, chargedMinor: 6000n, refundStatus: 'PARTIALLY_REFUNDED', cancellations: [],
    items: basket.map((line) => ({ transactionId: line.transactionId, status: line.transactionId === '102' ? '2' : '1',
      priceMinor: line.amountMinor, chargedMinor: line.amountMinor, sellerMinor: line.sellerMinor, sellerPayout: '8.70000001',
      processingFee: null, processingCommission: null,
      refunds: line.transactionId === '101' ? [{ id: '502', conversationId: 'refund-101', amountMinor: 2000n, status: '1' }] : [],
    })),
  };
  const scope: Parameters<typeof inspectPayoutReport>[0] = { checkoutId: payment.basketId, paymentId: payment.paymentId,
    basket, targetLineIds: ['target'], payoutOperations: [
      { orderLineId: 'target', transactionId: '100', state: 'PREPARED' },
      { orderLineId: 'approved', transactionId: '102', state: 'APPROVED' },
    ], refunds,
  };
  return { scope, payment, report: { payments: [payment] } };
}

it('correlates a held target alongside a previously refunded and a previously approved sibling', () => {
  const { scope, report } = fixture();
  expect(inspectPayoutReport(scope, report)).toEqual({ kind: 'correlated', lines: [
    { orderLineId: 'target', transactionId: '100', status: 'held', sellerPayout: '8.70000001' },
  ] });
});

it('observes approval and revocation independently of a mutation acknowledgement or bank settlement', () => {
  const { scope, payment, report } = fixture();
  const operation = scope.payoutOperations[0]!;
  const line = payment.items[0]!;
  line.status = '2';
  expect(inspectPayoutReport(scope, report)).toEqual({ kind: 'review' });
  operation.state = 'APPROVAL_DISPATCHING';
  expect(inspectPayoutReport(scope, report)).toMatchObject({ kind: 'correlated', lines: [{ status: 'approved' }] });
  operation.state = 'APPROVED';
  line.status = '1';
  expect(inspectPayoutReport(scope, report)).toEqual({ kind: 'pending' });
  operation.state = 'REVOCATION_DISPATCHING';
  expect(inspectPayoutReport(scope, report)).toMatchObject({ kind: 'correlated', lines: [{ status: 'held' }] });
});

it('correlates a payment with no prior refunds', () => {
  const { scope, payment, report } = fixture();
  scope.refunds = [];
  payment.items[1]!.refunds = [];
  payment.refundStatus = 'NOT_REFUNDED';
  expect(inspectPayoutReport(scope, report)).toMatchObject({ kind: 'correlated' });
});

it.each<{ scenario: string; corrupt: (input: ReturnType<typeof fixture>) => void; expected: 'review' | 'pending' }>([
  { scenario: 'unknown sibling approval', corrupt: ({ scope }) => { scope.payoutOperations.pop(); }, expected: 'review' },
  { scenario: 'unknown sibling refund', corrupt: ({ scope }) => { scope.refunds.pop(); }, expected: 'review' },
  { scenario: 'refund pending on the target', corrupt: ({ scope }) => {
    scope.refunds.push({ orderLineId: 'target', transactionId: '100', amountMinor: 1000n, state: 'PREPARED', conversationId: 'other', providerRefundId: null });
  }, expected: 'review' },
  { scenario: 'missing seller allocation', corrupt: ({ payment }) => { payment.items[0]!.sellerMinor = null; }, expected: 'pending' },
  { scenario: 'mismatched seller allocation', corrupt: ({ payment }) => { payment.items[0]!.sellerMinor = 881n; }, expected: 'review' },
  { scenario: 'mismatched approved sibling allocation', corrupt: ({ payment }) => { payment.items[2]!.sellerMinor = 2641n; }, expected: 'review' },
  { scenario: 'duplicate payment item', corrupt: ({ payment }) => { payment.items[2] = payment.items[0]!; }, expected: 'review' },
  { scenario: 'changed sibling total', corrupt: ({ payment }) => { payment.items[1]!.chargedMinor = 2001n; }, expected: 'review' },
  { scenario: 'lagged aggregate', corrupt: ({ payment }) => { payment.refundStatus = 'NOT_REFUNDED'; }, expected: 'pending' },
  { scenario: 'missing 3DS', corrupt: ({ payment }) => { payment.threeDS = null; }, expected: 'pending' },
  { scenario: 'failed 3DS', corrupt: ({ payment }) => { payment.threeDS = false; }, expected: 'review' },
])('fails closed for $scenario', ({ corrupt, expected }) => {
  const data = fixture();
  corrupt(data);
  expect(inspectPayoutReport(data.scope, data.report)).toEqual({ kind: expected });
});
