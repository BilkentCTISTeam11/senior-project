import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { commerceListings, lineQuote } from '../listing';
import { checkoutConsentMatches, lockCommerceApprovals } from '../made-to-order';
import { transitionOrder } from '../order-state';
import { consumeReservedInventory, inventoryOrder } from './inventory-counters';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime, type PaymentVault } from './payment-runtime';
import { ownsPaymentLease, type PaymentReconciliationLease, paymentTransaction } from './payment-transactions';
import { reconcilableStates, type SandboxPaymentEvidence, SandboxPaymentEvidenceService } from './sandbox-payment-evidence.service';

type HoldEvidence = Extract<SandboxPaymentEvidence, { kind: 'verified-hold' }>;
type HoldResult = Exclude<SandboxPaymentEvidence, HoldEvidence>
  | { kind: 'held'; paymentId: string }
  | { kind: 'pending'; reason: 'lease-lost' }
  | { kind: 'review'; reason: 'checkout-ineligible' | 'reservation-changed' | 'payment-reference-conflict' };

@Injectable()
export class CommercePaymentHoldService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: SandboxPaymentEvidenceService,
    @Inject(MARKETPLACE_PAYMENT) private readonly payment: MarketplaceRuntime | null,
  ) {}

  async accept(attemptId: string, lease?: PaymentReconciliationLease): Promise<HoldResult> {
    if (!this.payment) return { kind: 'pending', reason: 'attempt-unavailable' };
    const { accountId, vault } = this.payment;
    const previous = await this.acceptedPaymentId(attemptId, accountId);
    if (previous) return { kind: 'held', paymentId: previous };
    if (lease && !await ownsPaymentLease(this.prisma, attemptId, accountId, lease)) return { kind: 'pending', reason: 'lease-lost' };
    const evidence = await this.evidence.verify(attemptId);
    if (evidence.kind !== 'verified-hold') {
      const accepted = await this.acceptedPaymentId(attemptId, accountId);
      return accepted ? { kind: 'held', paymentId: accepted } : evidence;
    }
    if (evidence.accountId !== accountId || evidence.attemptId !== attemptId) return { kind: 'review', reason: 'correlation' };
    try {
      return await paymentTransaction(this.prisma, (tx) => this.commitHold(tx, evidence, vault, lease));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { kind: 'review', reason: 'payment-reference-conflict' };
      }
      throw error;
    }
  }

  private async acceptedPaymentId(id: string, accountId: string) {
    const held = await this.prisma.commercePaymentAttempt.findFirst({
      where: { id, accountId, state: 'HELD' }, select: { providerPaymentId: true },
    });
    return held?.providerPaymentId;
  }

  private async commitHold(tx: Prisma.TransactionClient, proof: HoldEvidence, vault: PaymentVault, lease?: PaymentReconciliationLease): Promise<HoldResult> {
    const { accountId, attemptId, checkoutId, conversationId, tokenDigest, tokenSource, value, sellerDigests } = proof;
    // An account deletion updates the buyer before detaching checkout and order references.
    const [buyer] = await tx.$queryRaw<{ id: string }[]>`
      SELECT u.id FROM users u JOIN commerce_checkouts c ON c.buyer_id = u.id
      WHERE c.id = ${checkoutId} AND u.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)
      FOR SHARE OF u
    `;
    const [checkout] = await tx.$queryRaw<{
      buyerId: string | null; madeToOrderConsentVersion: number | null; madeToOrderConsentedAt: Date | null;
    }[]>`
      SELECT buyer_id AS "buyerId", made_to_order_consent_version AS "madeToOrderConsentVersion",
        made_to_order_consented_at AS "madeToOrderConsentedAt" FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE
    `;
    const [attempt] = await tx.$queryRaw<{
      state: (typeof reconcilableStates)[number]; tokenDigest: string | null; providerPaymentId: string | null;
    }[]>`
      SELECT state, token_digest AS "tokenDigest", provider_payment_id AS "providerPaymentId"
      FROM commerce_payment_attempts WHERE id = ${attemptId} AND account_id = ${accountId}
        AND checkout_id = ${checkoutId} AND conversation_id = ${conversationId} FOR UPDATE
    `;
    if (attempt?.state === 'HELD' && attempt.providerPaymentId) return { kind: 'held', paymentId: attempt.providerPaymentId };
    if (!attempt || !reconcilableStates.includes(attempt.state)) return { kind: 'pending', reason: 'attempt-unavailable' };
    if (attempt.providerPaymentId) return { kind: 'review', reason: 'payment-reference-conflict' };
    if (lease && !await ownsPaymentLease(tx, attemptId, accountId, lease)) return { kind: 'pending', reason: 'lease-lost' };
    if (!buyer || checkout?.buyerId !== buyer.id) return { kind: 'review', reason: 'checkout-ineligible' };
    if (tokenSource === 'hosted' ? attempt.tokenDigest !== tokenDigest : attempt.tokenDigest && attempt.tokenDigest !== tokenDigest) {
      return { kind: 'review', reason: 'correlation' };
    }
    if (tokenSource === 'notification') {
      const scope = { accountId, conversationId };
      const matches = await tx.commercePaymentNotification.findFirst({
        where: { ...scope, tokenDigest, paymentId: value.paymentId }, select: { eventKey: true },
      });
      const conflicting = await tx.commercePaymentNotification.findFirst({
        where: { ...scope, tokenDigest: { not: tokenDigest } }, select: { eventKey: true },
      });
      if (conflicting) return { kind: 'review', reason: 'ambiguous-token' };
      if (!matches) return { kind: 'review', reason: 'correlation' };
    }
    const tokenUsed = await tx.commercePaymentAttempt.findFirst({
      where: { id: { not: attemptId }, accountId, OR: [{ tokenDigest }, { acceptedTokenDigest: tokenDigest }] }, select: { id: true },
    });
    if (tokenUsed) return { kind: 'review', reason: 'payment-reference-conflict' };

    const orders = await tx.commerceOrder.findMany({ where: { checkoutId }, include: { lines: true }, orderBy: { id: 'asc' } });
    const vendorIds = [...new Set(orders.flatMap((order) => order.vendorId ? [order.vendorId] : []))];
    // Lock sellers before their payment-account rows so a payout reset and hold cannot cross.
    await tx.$queryRaw`SELECT id FROM vendor_profiles WHERE id = ANY(${vendorIds}::text[]) ORDER BY id FOR SHARE`;
    const activeMerchants = await tx.$queryRaw<{ vendorId: string; providerKey: string | null }[]>`
      SELECT vendor_id AS "vendorId", provider_key AS "providerKey" FROM commerce_submerchants
      WHERE account_id = ${accountId} AND vendor_id = ANY(${vendorIds}::text[]) AND state = 'ACTIVE' ORDER BY vendor_id FOR SHARE
    `;
    try {
      if (activeMerchants.some(({ vendorId, providerKey }) => !providerKey ||
        vault.sellerDigest(accountId, vendorId, vault.open(['submerchant', accountId, vendorId], providerKey)) !== sellerDigests.get(vendorId))) {
        return { kind: 'review', reason: 'checkout-ineligible' };
      }
    } catch {
      return { kind: 'review', reason: 'checkout-ineligible' };
    }
    const vendors = new Set(activeMerchants.map(({ vendorId }) => vendorId));
    const { lines: splits, grossMinor } = value;
    if (!orders.length || orders.some((order) => order.state !== 'CREATED' || order.buyerId !== buyer.id || order.currency !== 'TRY' ||
      !order.vendorId || !vendors.has(order.vendorId) || !order.lines.length || order.commissionMinor === null || order.vendorNetMinor === null ||
      order.lines.reduce((total, line) => total + line.subtotalMinor, 0n) !== order.subtotalMinor ||
      order.lines.reduce((total, line) => total + (line.commissionMinor ?? 0n), 0n) !== order.commissionMinor) ||
      orders.reduce((total, order) => total + order.subtotalMinor, 0n) !== grossMinor) {
      return { kind: 'review', reason: 'checkout-ineligible' };
    }

    const lines = orders.flatMap((order) => order.lines.map((line) => ({ ...line, vendorId: order.vendorId })));
    if (!checkoutConsentMatches(lines, checkout)) return { kind: 'review', reason: 'checkout-ineligible' };
    const byLine = new Map(lines.map((line) => [line.id, line]));
    const splitIds = new Set(splits.map((split) => split.orderLineId));
    if (splits.length !== lines.length || splitIds.size !== lines.length || splits.some((split) => {
      const line = byLine.get(split.orderLineId);
      return !line || line.commissionMinor === null || line.vendorId !== split.vendorId || split.grossMinor !== line.subtotalMinor ||
        split.sellerMinor !== line.subtotalMinor - line.commissionMinor;
    })) return { kind: 'review', reason: 'correlation' };

    const reservations = (await tx.commerceStockReservation.findMany({ where: { attemptId } })).sort(inventoryOrder);
    if (reservations.length !== lines.length || reservations.some((reservation) => {
      const line = byLine.get(reservation.orderLineId);
      return !line || reservation.state !== 'ACTIVE' || reservation.productId !== line.productId ||
        reservation.variantId !== line.variantId || reservation.quantity !== line.quantity;
    })) return { kind: 'review', reason: 'reservation-changed' };
    const productIds = [...new Set(lines.map((line) => line.productId))];
    // Synchronize with takedowns, seller suspension and rights removal, including variant-only orders.
    await tx.$queryRaw`SELECT id FROM products WHERE id = ANY(${productIds}::text[]) ORDER BY id FOR UPDATE`;
    await lockCommerceApprovals(tx, productIds);
    const products = await commerceListings(tx, productIds);
    for (const line of lines) {
      const quote = lineQuote(products.get(line.productId), line.variantId ?? '', line.quantity, line.quantity);
      if (quote?.vendorId !== line.vendorId || quote?.unitMinor !== line.unitMinor || quote?.fulfillmentMode !== line.fulfillmentMode) {
        return { kind: 'review', reason: 'checkout-ineligible' };
      }
    }

    if (lease && !await ownsPaymentLease(tx, attemptId, accountId, lease)) return { kind: 'pending', reason: 'lease-lost' };
    const changed = await tx.commercePaymentAttempt.updateMany({
      where: { id: attemptId, accountId, state: attempt.state },
      data: { state: 'HELD', providerPaymentId: value.paymentId, acceptedTokenDigest: tokenDigest,
        reconcileAfter: null, reconcileLeaseId: null, reconcileLeaseUntil: null, reconcileIssue: null },
    });
    if (changed.count !== 1) throw new ConflictException({ code: 'COMMERCE_PAYMENT_STATE_CONFLICT' });
    for (const reservation of reservations) await consumeReservedInventory(tx, reservation);
    const consumed = await tx.commerceStockReservation.updateMany({ where: { attemptId, state: 'ACTIVE' }, data: { state: 'CONSUMED' } });
    if (consumed.count !== lines.length) throw new ConflictException({ code: 'COMMERCE_INVENTORY_CHANGED' });
    await tx.commerceProviderTransaction.createMany({
      data: splits.map(({ transactionId }) => ({ accountId, attemptId, transactionId })),
    });
    await tx.commercePaymentSplit.createMany({
      data: splits.map(({ vendorId, ...split }) => ({ ...split, attemptId, accountId, sellerDigest: sellerDigests.get(vendorId)! })),
    });
    for (const { id, stateRevision } of orders) await transitionOrder(tx, id, stateRevision, { state: 'PAID_HELD', source: 'PROVIDER', reason: 'payment-hold-verified' });
    return { kind: 'held', paymentId: value.paymentId };
  }
}
