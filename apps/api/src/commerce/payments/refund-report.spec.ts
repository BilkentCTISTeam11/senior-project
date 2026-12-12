import { expect, it } from 'vitest';
import { type PaymentReport } from './marketplace-provider';
import { inspectPayoutReport } from './payout-report';
import { inspectClaimRefundReport, inspectRefundReport, type ClaimRefundAuthorization, type PlannedRefundItem } from './refund-report';

const claimId = 'active-claim';
const checkoutId = 'checkout';
const paymentId = '910';
type Payment = PaymentReport['payments'][number];
type ReportedRefund = Payment['items'][number]['refunds'][number];

function fixture(wholeFirst = false) {
  const basket = [
    { orderId: 'active', orderLineId: 'line-a', transactionId: '100', amountMinor: 10_000n, sellerMinor: 8800n },
    { orderId: 'active', orderLineId: 'line-b', transactionId: '101', amountMinor: 10_000n, sellerMinor: 8800n },
    { orderId: 'sibling', orderLineId: 'line-c', transactionId: '102', amountMinor: 3000n, sellerMinor: 2640n },
  ];
  const operations: PlannedRefundItem[] = basket.slice(0, 2).map((line, index) => ({
    ...line, claimId, amountMinor: wholeFirst && index === 0 ? line.amountMinor : 2500n,
    conversationId: `refund-${line.transactionId}`, state: 'PREPARED', providerRefundId: null,
  }));
  const authorizations: ClaimRefundAuthorization[] = [{ claimId, orderId: 'active', kind: 'PARTIAL', limitMinor: 20_000n,
    amountMinor: wholeFirst ? 12_500n : 5000n }];
  const payment: Payment = { basketId: checkoutId, paymentId, threeDS: true, paymentStatus: '1', fraudStatus: '1',
    priceMinor: 23_000n, chargedMinor: 23_000n, refundStatus: 'NOT_REFUNDED', cancellations: [], cancellationsObserved: true,
    items: basket.map(({ transactionId, amountMinor, sellerMinor }) => ({ transactionId, status: '1', priceMinor: amountMinor,
      chargedMinor: amountMinor, sellerMinor, sellerPayout: null, processingFee: null, processingCommission: null, refunds: [], refundsObserved: true })),
  };
  const scope = { checkoutId, paymentId, basket, operations, authorizations };
  return { scope, payment, report: { payments: [payment] } };
}

function reported(item: PlannedRefundItem, overrides: Partial<ReportedRefund> = {}): ReportedRefund {
  return { id: `9${item.transactionId}`, conversationId: item.conversationId, amountMinor: item.amountMinor, status: '1',
    currency: 'TRY', afterSettlement: false, ...overrides };
}

it('recognizes a preflight candidate and verifies mixed full-item and partial-item refunds using original gross', () => {
  const { scope, payment, report } = fixture(true);
  const [first, second] = scope.operations as [PlannedRefundItem, PlannedRefundItem];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'correlated', next: first, confirmed: [] });
  first.state = 'DISPATCHING';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'correlated', next: null, confirmed: [] });
  payment.items[0]!.refunds = [reported(first)];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'pending' });
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'correlated', next: second,
    confirmed: [{ orderLineId: first.orderLineId, refundId: '9100' }] });
  first.state = 'CONFIRMED';
  first.providerRefundId = '9100';
  second.state = 'DISPATCHING';
  payment.items[1]!.refunds = [reported(second)];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'correlated', next: null,
    confirmed: [{ orderLineId: first.orderLineId }, { orderLineId: second.orderLineId }] });
});

it.each([false, true])('uses refunded money for a single-line or entire-basket partial (%s)', (single) => {
  const { scope, payment, report } = fixture();
  if (single) {
    scope.basket.splice(1);
    payment.items.splice(1);
    scope.operations.splice(1);
    scope.authorizations[0]!.limitMinor = 10_000n;
    scope.authorizations[0]!.amountMinor = 2500n;
    payment.chargedMinor = payment.priceMinor = 10_000n;
  } else {
    const sibling = scope.basket[2]!;
    scope.authorizations.push({ claimId: 'older', orderId: sibling.orderId, kind: 'PARTIAL', amountMinor: 1000n, limitMinor: sibling.amountMinor });
    scope.operations.push({ ...sibling, claimId: 'older', amountMinor: 1000n, conversationId: 'prior-refund', state: 'CONFIRMED', providerRefundId: '9102' });
  }
  for (const [index, item] of scope.operations.entries()) {
    if (item.claimId === claimId) item.state = 'DISPATCHING';
    payment.items[index]!.refunds = [reported(item)];
  }
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  const active = scope.operations.filter((item) => item.claimId === claimId);
  expect(inspectClaimRefundReport(scope, report, claimId)).toEqual({ kind: 'correlated', next: null,
    confirmed: active.map((item) => ({ orderLineId: item.orderLineId, refundId: `9${item.transactionId}` })) });
  payment.refundStatus = 'TOTALLY_REFUNDED';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'pending' });
});

it.each([
  ['amount', { amountMinor: 1n }, 'review'],
  ['conversation', { conversationId: 'other' }, 'review'],
  ['currency', { currency: 'USD' }, 'review'],
  ['malformed currency', { currency: 'invalid' }, 'review'],
  ['unknown currency', { currency: null }, 'pending'],
  ['post-settlement', { afterSettlement: true }, 'review'],
  ['malformed settlement flag', { afterSettlement: 'invalid' }, 'review'],
  ['unknown settlement flag', { afterSettlement: null }, 'pending'],
] as const)('fails closed on mismatched %s', (_name, fields, expected) => {
  const { scope, payment, report } = fixture();
  const item = scope.operations[0]!;
  item.state = 'DISPATCHING';
  payment.items[0]!.refunds = [reported(item, fields)];
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: expected });
});

it('requires complete explicitly observed lists, held target and a correlated payment', () => {
  const { scope, payment, report } = fixture();
  payment.cancellationsObserved = false;
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'pending' });
  payment.cancellationsObserved = true;
  payment.items[2]!.refundsObserved = false;
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'pending' });
  payment.items[2]!.refundsObserved = true;
  payment.items[0]!.status = '2';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  payment.items[0]!.status = '1';
  payment.basketId = 'different-checkout';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
});

it('stops preflight if a zero-share line of the active order has an uncertain or approved payout', () => {
  const { scope, payment, report } = fixture();
  scope.operations.splice(1);
  scope.authorizations[0]!.amountMinor = scope.operations[0]!.amountMinor;
  payment.items[1]!.status = '0';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'pending' });
  payment.items[1]!.status = '2';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  payment.items[1]!.status = '1';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'correlated', next: scope.operations[0] });
});

it.each([
  [{ threeDS: null }, 'pending'], [{ threeDS: false }, 'review'],
  [{ fraudStatus: '-1' }, 'review'], [{ paymentStatus: '2' }, 'review'],
] as const)('requires verified payment evidence even when the final item is reported refunded', (fields, expected) => {
  const { scope, payment, report } = fixture();
  for (const [index, item] of scope.operations.entries()) {
    item.state = 'DISPATCHING';
    payment.items[index]!.refunds = [reported(item)];
  }
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  Object.assign(payment, fields);
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: expected });
});

it('rejects refunds on prepared or unrelated lines and duplicate refunds', () => {
  const { scope, payment, report } = fixture();
  const item = scope.operations[0]!;
  const refund = reported(item);
  payment.items[0]!.refunds = [refund];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  item.state = 'DISPATCHING';
  payment.items[0]!.refunds = [refund, { ...refund, id: 'duplicate' }];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  payment.items[0]!.refunds = [];
  payment.items[2]!.refunds = [refund];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  const other = scope.operations[1]!;
  other.state = 'DISPATCHING';
  payment.items[2]!.refunds = [];
  payment.items[0]!.refunds = [refund];
  payment.items[1]!.refunds = [reported(other, { id: refund.id })];
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
});

it('does not use unfinished older claim rows or unproven local allocations as candidates', () => {
  const { scope, payment, report } = fixture();
  const sibling = scope.basket[2]!;
  const prior = { ...sibling, claimId: 'older', amountMinor: 1000n, conversationId: 'prior', state: 'DISPATCHING', providerRefundId: null };
  scope.authorizations.push({ claimId: 'older', orderId: sibling.orderId, kind: 'PARTIAL', amountMinor: 1000n, limitMinor: sibling.amountMinor });
  scope.operations.unshift(prior);
  payment.items[2]!.refunds = [reported(prior)];
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  prior.state = 'CONFIRMED';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
  scope.operations[0] = { ...prior, providerRefundId: '9102' };
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'correlated', next: scope.operations[1], confirmed: [] });
  scope.authorizations[1]!.orderId = 'unrelated';
  expect(inspectClaimRefundReport(scope, report, claimId)).toMatchObject({ kind: 'review' });
});

it('correlates a sibling payout with historical partial evidence and checks seller gross on the partial lines', () => {
  const { scope, payment, report } = fixture();
  for (const [index, item] of scope.operations.entries()) {
    const refund = reported(item);
    item.state = 'CONFIRMED';
    item.providerRefundId = refund.id;
    payment.items[index]!.refunds = [refund];
  }
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  const payout = { ...scope, refunds: scope.operations, targetLineIds: ['line-c'],
    payoutOperations: [{ orderLineId: 'line-c', transactionId: '102', state: 'PREPARED' as const }] };
  expect(inspectPayoutReport(payout, report)).toMatchObject({ kind: 'correlated', lines: [{ orderLineId: 'line-c' }] });
  payment.items[0]!.sellerMinor = 1n;
  expect(inspectPayoutReport(payout, report)).toEqual({ kind: 'review' });
  payment.items[0]!.sellerMinor = scope.basket[0]!.sellerMinor;
  payment.items[0]!.refunds[0]!.id = 'different-refund';
  expect(inspectPayoutReport(payout, report)).toEqual({ kind: 'review' });
});

it('keeps legacy full-refund reconciliation compatible with missing or malformed new fields', () => {
  const { scope, payment, report } = fixture();
  const [line] = scope.basket;
  const operation = { ...line!, state: 'DISPATCHING', providerRefundId: null, conversationId: 'legacy' };
  payment.cancellationsObserved = false;
  payment.items[0]!.refundsObserved = false;
  payment.items[0]!.refunds = [reported(operation, { afterSettlement: 'invalid', currency: null })];
  payment.refundStatus = 'PARTIALLY_REFUNDED';
  expect(inspectRefundReport(checkoutId, paymentId, 'non-shipment', [operation], report, scope.basket)).toEqual({
    kind: 'correlated', confirmed: [{ orderLineId: operation.orderLineId, refundId: '9100' }], next: null,
  });
  expect(inspectRefundReport(checkoutId, paymentId, 'claim-settlement', [operation], report, scope.basket)).toMatchObject({ kind: 'review' });
});
