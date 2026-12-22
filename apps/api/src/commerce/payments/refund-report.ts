import { type PaymentReport } from './marketplace-provider';

export interface FrozenRefundLine {
  orderLineId: string;
  transactionId: string;
  amountMinor: bigint;
  orderId?: string;
}

export interface PlannedRefundItem extends FrozenRefundLine {
  conversationId: string;
  state: string;
  providerRefundId: string | null;
  claimId?: string;
}

export interface ClaimRefundAuthorization {
  claimId: string;
  orderId: string;
  kind: 'FULL' | 'PARTIAL';
  amountMinor: bigint;
  limitMinor: bigint;
}

interface RefundScope {
  checkoutId: string;
  paymentId: string;
  basket: FrozenRefundLine[];
  operations: PlannedRefundItem[];
  authorizations?: readonly ClaimRefundAuthorization[];
}

type Unverified = { kind: 'pending' | 'review'; reason: 'refund-report-incomplete' | 'refund-report-conflict' };
type Confirmation = { orderLineId: string; refundId: string };
export type RefundReport = { kind: 'correlated'; confirmed: Confirmation[]; next: PlannedRefundItem | null } | Unverified;

type BasketEvidence = {
  kind: 'correlated';
  confirmed: (Confirmation & { amountMinor: bigint })[];
  lines: Map<string, PaymentReport['payments'][number]['items'][number]>;
} | Unverified;

const pending = { kind: 'pending', reason: 'refund-report-incomplete' } as const;
const review = { kind: 'review', reason: 'refund-report-conflict' } as const;

function verifyProvenance(basket: FrozenRefundLine[], operations: PlannedRefundItem[], authorizations: readonly ClaimRefundAuthorization[], activeClaimId?: string) {
  const byLine = new Map(basket.map((line) => [line.orderLineId, line]));
  const claims = new Map(authorizations.map((claim) => [claim.claimId, claim]));
  if (claims.size !== authorizations.length || (activeClaimId && !claims.has(activeClaimId))) return false;
  const totals = new Map<string, bigint>();
  for (const item of operations) {
    const line = byLine.get(item.orderLineId);
    if (!line || line.transactionId !== item.transactionId || item.amountMinor <= 0n || item.amountMinor > line.amountMinor) return false;
    if (item.claimId === undefined) {
      if (item.amountMinor !== line.amountMinor) return false;
      continue;
    }
    const claim = claims.get(item.claimId);
    if (!claim || claim.orderId !== line.orderId || (claim.kind === 'FULL' && item.amountMinor !== line.amountMinor) ||
      !['PREPARED', 'DISPATCHING', 'CONFIRMED'].includes(item.state) || (item.state === 'CONFIRMED') !== (item.providerRefundId !== null)) return false;
    totals.set(claim.claimId, (totals.get(claim.claimId) ?? 0n) + item.amountMinor);
  }
  return authorizations.every(({ claimId, orderId, kind, amountMinor, limitMinor }) => {
    const gross = basket.filter((line) => line.orderId === orderId).reduce((sum, line) => sum + line.amountMinor, 0n);
    return gross === limitMinor && amountMinor > 0n && (kind === 'FULL' ? amountMinor === gross : amountMinor < gross) &&
      totals.get(claimId) === amountMinor;
  });
}

function inspectRefundBasket(scope: RefundScope, report: PaymentReport, reason: string, activeClaimId?: string): BasketEvidence {
  const { checkoutId, paymentId, basket, operations, authorizations = [] } = scope;
  const [payment] = report.payments;
  if (!payment) return pending;
  if (report.payments.length !== 1 || payment.basketId !== checkoutId || payment.paymentId !== paymentId || payment.cancellations.length) return review;
  if (payment.chargedMinor === null || payment.priceMinor === null || payment.refundStatus === null || payment.items.length < basket.length) return pending;
  const gross = basket.reduce((sum, item) => sum + item.amountMinor, 0n);
  const lines = new Map(payment.items.map((item) => [item.transactionId, item]));
  const booked = new Map(operations.map((item) => [item.orderLineId, item]));
  if (!basket.length || basket.some((line) => line.amountMinor <= 0n) || new Set(basket.map((item) => item.orderLineId)).size !== basket.length ||
    new Set(basket.map((item) => item.transactionId)).size !== basket.length || booked.size !== operations.length ||
    payment.chargedMinor !== gross || payment.priceMinor !== gross || payment.items.length !== basket.length || lines.size !== basket.length ||
    !verifyProvenance(basket, operations, authorizations, activeClaimId)) return review;
  if (activeClaimId && (payment.cancellationsObserved !== true || payment.items.some((line) => line.refundsObserved !== true))) return pending;

  const confirmed: Extract<BasketEvidence, { kind: 'correlated' }>['confirmed'] = [];
  const refundIds = new Set<string>();
  let refundedMinor = 0n;
  for (const line of basket) {
    const item = booked.get(line.orderLineId);
    const original = lines.get(line.transactionId);
    if (!original) return review;
    if (original.chargedMinor === null || original.priceMinor === null) return pending;
    if (original.chargedMinor !== line.amountMinor || original.priceMinor !== line.amountMinor || original.refunds.length > 1) return review;
    const [refund] = original.refunds;
    if (!refund) {
      if (item?.state === 'CONFIRMED') return pending;
      if (item && item.claimId === undefined && reason !== 'non-shipment' && reason !== 'claim-settlement' && original.status !== '1') return review;
      continue;
    }
    if (!item || item.state === 'PREPARED' || refund.conversationId !== item.conversationId || refund.amountMinor !== item.amountMinor ||
      (item.providerRefundId !== null && item.providerRefundId !== refund.id) || refundIds.has(refund.id)) return review;
    if (item.claimId !== undefined) {
      if (refund.currency != null && refund.currency !== 'TRY') return review;
      if (refund.afterSettlement != null && refund.afterSettlement !== false) return review;
      if (refund.currency == null || refund.afterSettlement == null) return pending;
      if (item.claimId !== activeClaimId && item.state !== 'CONFIRMED') return pending;
    }
    if (refund.status !== '1') return pending;
    refundIds.add(refund.id);
    refundedMinor += refund.amountMinor;
    confirmed.push({ orderLineId: item.orderLineId, refundId: refund.id, amountMinor: refund.amountMinor });
  }

  const aggregate = refundedMinor === 0n ? 'NOT_REFUNDED' : refundedMinor === gross ? 'TOTALLY_REFUNDED' : 'PARTIALLY_REFUNDED';
  if (payment.refundStatus !== aggregate) return pending;
  return { kind: 'correlated', confirmed, lines };
}

function unresolvedDispatch(operations: PlannedRefundItem[], confirmed: Confirmation[]) {
  return operations.some((item) => item.state === 'DISPATCHING' && !confirmed.some((row) => row.orderLineId === item.orderLineId));
}

export function inspectRefundReport(
  checkoutId: string, paymentId: string, reason: string, items: PlannedRefundItem[], report: PaymentReport,
  basket: FrozenRefundLine[] = items, mayDispatch = true,
): RefundReport {
  // Only the legacy modes may reach the existing refund dispatcher.
  if (!['late-charge', 'non-3ds', 'non-shipment'].includes(reason) || (mayDispatch && !items.length) ||
    items.some(({ claimId }) => claimId !== undefined)) return review;
  const evidence = inspectRefundBasket({ checkoutId, paymentId, basket, operations: items }, report, reason);
  if (evidence.kind !== 'correlated') return evidence;
  const { confirmed, lines } = evidence;
  const [payment] = report.payments;
  const next = mayDispatch && !unresolvedDispatch(items, confirmed) ? items.find((item) => item.state === 'PREPARED') ?? null : null;
  if (next && (payment!.paymentStatus !== '1' || payment!.fraudStatus !== '1')) return review;
  if (next && reason === 'non-3ds' && payment!.threeDS !== false) return payment!.threeDS === null ? pending : review;
  if (next && reason === 'non-shipment') {
    if (payment!.threeDS === null) return pending;
    if (!payment!.threeDS || lines.get(next.transactionId)?.status !== '1') return review;
  }
  return { kind: 'correlated', confirmed: confirmed.map(({ orderLineId, refundId }) => ({ orderLineId, refundId })), next };
}

export function inspectClaimRefundReport(scope: RefundScope, report: PaymentReport, activeClaimId: string): RefundReport {
  const active = scope.authorizations?.find(({ claimId }) => claimId === activeClaimId);
  if (!active || scope.operations.some(({ claimId, state }) => claimId !== activeClaimId && state !== 'CONFIRMED')) return review;
  const evidence = inspectRefundBasket(scope, report, 'claim-settlement', activeClaimId);
  if (evidence.kind !== 'correlated') return evidence;
  const [payment] = report.payments;
  if (payment!.threeDS === null || payment!.fraudStatus === '0' || payment!.paymentStatus === '3') return pending;
  if (!payment!.threeDS || payment!.fraudStatus !== '1' || payment!.paymentStatus !== '1') return review;
  const targetStatuses = scope.basket.filter(({ orderId }) => orderId === active.orderId)
    .map(({ transactionId }) => evidence.lines.get(transactionId)?.status);
  if (targetStatuses.some((status) => status !== '1' && status !== '0')) return review;
  if (targetStatuses.includes('0')) return pending;
  const confirmed = evidence.confirmed.filter(({ orderLineId }) => scope.operations.some((item) => item.orderLineId === orderLineId && item.claimId === activeClaimId));
  const next = unresolvedDispatch(scope.operations, evidence.confirmed) ? null
    : scope.operations.find(({ claimId, state }) => claimId === activeClaimId && state === 'PREPARED') ?? null;
  return { kind: 'correlated', confirmed: confirmed.map(({ orderLineId, refundId }) => ({ orderLineId, refundId })), next };
}

export function inspectHeldNonShipmentReport(scope: RefundScope, report: PaymentReport, activeOrderId: string, mayDispatch: boolean): RefundReport {
  const target = new Set(scope.basket.filter(({ orderId }) => orderId === activeOrderId).map(({ orderLineId }) => orderLineId));
  const active = scope.operations.filter(({ orderLineId }) => target.has(orderLineId));
  if (!target.size || active.length !== target.size || active.some(({ claimId }) => claimId !== undefined) ||
    scope.operations.some(({ orderLineId, state }) => !target.has(orderLineId) && state !== 'CONFIRMED')) return review;
  const evidence = inspectRefundBasket(scope, report, 'non-shipment');
  if (evidence.kind !== 'correlated') return evidence;
  const [payment] = report.payments;
  const confirmed = evidence.confirmed.filter(({ orderLineId }) => target.has(orderLineId));
  const next = mayDispatch && !unresolvedDispatch(active, confirmed) ? active.find(({ state }) => state === 'PREPARED') ?? null : null;
  if (next && (payment!.paymentStatus !== '1' || payment!.fraudStatus !== '1')) return review;
  if (next && payment!.threeDS === null) return pending;
  if (next && (!payment!.threeDS || evidence.lines.get(next.transactionId)?.status !== '1')) return review;
  return { kind: 'correlated', confirmed: confirmed.map(({ orderLineId, refundId }) => ({ orderLineId, refundId })), next };
}

export function inspectPayoutRefundEvidence(scope: RefundScope, report: PaymentReport) {
  const evidence = inspectRefundBasket(scope, report, 'non-shipment');
  if (evidence.kind !== 'correlated') return evidence;
  if (unresolvedDispatch(scope.operations.filter(({ claimId }) => claimId !== undefined), evidence.confirmed)) return pending;
  const grossByLine = new Map(scope.basket.map(({ orderLineId, amountMinor }) => [orderLineId, amountMinor]));
  return { kind: 'correlated' as const, fullyRefunded: new Set(evidence.confirmed
    .filter(({ orderLineId, amountMinor }) => grossByLine.get(orderLineId) === amountMinor).map(({ orderLineId }) => orderLineId)) };
}
