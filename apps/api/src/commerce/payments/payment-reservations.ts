import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { commerceListings, lineQuote, requireLineQuote } from '../listing';
import { checkoutConsentMatches, lockCommerceApprovals } from '../made-to-order';
import { changeReservedInventory, inventoryOrder } from './inventory-counters';
import { checkNewBuyerPaymentLimit, qualifyingNewBuyer } from './new-buyer-payment-limit';
import { paymentTransaction } from './payment-transactions';

export interface PreparePaymentInput {
  checkoutId: string;
  buyerId: string;
  accountId: string;
  idempotencyKey: string;
  fingerprint: string;
}

@Injectable()
export class CommercePaymentReservations {
  constructor(private readonly prisma: PrismaService, private readonly config: AppConfigService) {}

  /**
   * Internal boundary. The caller authenticates the buyer, resolves an approved sandbox provider account,
   * checks submerchant readiness and validates billing inputs before preparing an attempt.
   */
  prepare(input: PreparePaymentInput) {
    const { checkoutId, buyerId, accountId, idempotencyKey, fingerprint } = input;
    const newBuyerAgeHours = this.config.get('COMMERCE_NEW_BUYER_AGE_HOURS');
    return paymentTransaction(this.prisma, async (tx) => {
      const newBuyer = newBuyerAgeHours > 0 && await qualifyingNewBuyer(tx, buyerId, newBuyerAgeHours);
      const [locked] = await tx.$queryRaw<{
        madeToOrderConsentVersion: number | null; madeToOrderConsentedAt: Date | null;
      }[]>`
        SELECT made_to_order_consent_version AS "madeToOrderConsentVersion", made_to_order_consented_at AS "madeToOrderConsentedAt"
        FROM commerce_checkouts WHERE id = ${checkoutId} AND buyer_id = ${buyerId} FOR UPDATE
      `;
      if (!locked) throw new NotFoundException('Checkout not found.');

      const prior = await tx.commercePaymentAttempt.findUnique({
        where: { checkoutId_idempotencyKey: { checkoutId, idempotencyKey } },
      });
      if (prior) {
        if (prior.fingerprint !== fingerprint || prior.accountId !== accountId) {
          throw new ConflictException({ code: 'COMMERCE_IDEMPOTENCY_CONFLICT' });
        }
        return prior;
      }
      const active = await tx.commercePaymentAttempt.findFirst({
        where: { checkoutId, OR: [{ state: { not: 'NO_CHARGE' } }, { providerPaymentId: { not: null }, state: 'NO_CHARGE' }] }, select: { id: true },
      });
      if (active) throw new ConflictException({ code: 'COMMERCE_PAYMENT_ALREADY_EXISTS' });

      const orders = await tx.commerceOrder.findMany({ where: { checkoutId }, include: { lines: true } });
      if (!orders.length || orders.some((order) => (
        order.state !== 'CREATED' || order.currency !== 'TRY' || order.vendorId === null || order.buyerId !== buyerId
        || order.commissionMinor === null || order.vendorNetMinor === null || order.lines.length === 0
        || order.lines.some((line) => line.commissionRateBps === null || line.commissionMinor === null)
        || order.lines.reduce((amount, line) => amount + line.subtotalMinor, 0n) !== order.subtotalMinor
        || order.lines.reduce((amount, line) => amount + (line.commissionMinor ?? 0n), 0n) !== order.commissionMinor
      ))) {
        throw new ConflictException({ code: 'COMMERCE_CHECKOUT_REQUIRES_REFRESH' });
      }

      const vendorIds = [...new Set(orders.flatMap(({ vendorId }) => vendorId ? [vendorId] : []))];
      await tx.$queryRaw`SELECT id FROM vendor_profiles WHERE id = ANY(${vendorIds}::text[]) ORDER BY id FOR SHARE`;
      const bankingChange = await tx.commerceSubmerchantBankChange.findFirst({
        where: { vendorId: { in: vendorIds }, state: 'DISPATCHING' }, select: { id: true },
      });
      if (bankingChange) throw new ConflictException({ code: 'COMMERCE_SUBMERCHANT_UNAVAILABLE' });

      if (newBuyer) {
        const grossMinor = orders.reduce((total, order) => total + order.subtotalMinor, 0n);
        await checkNewBuyerPaymentLimit(tx, buyerId, checkoutId, grossMinor, BigInt(this.config.get('COMMERCE_NEW_BUYER_LIMIT_MINOR')));
      }
      const lines = orders.flatMap((order) => order.lines.map((line) => ({ ...line, vendorId: order.vendorId }))).sort(inventoryOrder);
      if (!checkoutConsentMatches(lines, locked)) throw new ConflictException({ code: 'COMMERCE_CHECKOUT_REQUIRES_REFRESH' });
      const productIds = [...new Set(lines.map((line) => line.productId))];
      await tx.$queryRaw`SELECT id FROM products WHERE id = ANY(${productIds}::text[]) ORDER BY id FOR NO KEY UPDATE`;
      await lockCommerceApprovals(tx, productIds);
      const products = await commerceListings(tx, productIds);
      for (const line of lines) {
        const quote = requireLineQuote(products.get(line.productId), line.variantId ?? '', line.quantity);
        if (quote.vendorId !== line.vendorId || quote.unitMinor !== line.unitMinor || quote.fulfillmentMode !== line.fulfillmentMode) {
          throw new ConflictException({ code: 'COMMERCE_CHECKOUT_REQUIRES_REFRESH' });
        }
        await changeReservedInventory(tx, line, 1);
      }

      return tx.commercePaymentAttempt.create({
        data: {
          checkoutId, idempotencyKey, fingerprint, accountId, conversationId: randomUUID(),
          reservations: { create: lines.map(({ id, productId, variantId, quantity }) => ({ orderLineId: id, productId, variantId, quantity })) },
        },
      });
    }, true);
  }

  /** Compare-and-set before dispatch. A false result never authorizes a network call. */
  claimDispatch(attemptId: string, accountId: string) {
    return paymentTransaction(this.prisma, async (tx) => {
      const where = { id: attemptId, accountId, state: 'INITIALIZING' } as const;
      const attempt = await tx.commercePaymentAttempt.findFirst({
        where,
        select: {
          checkout: { select: { buyerId: true, madeToOrderConsentVersion: true, madeToOrderConsentedAt: true } },
          reservations: {
            select: {
              state: true, productId: true, variantId: true, quantity: true,
              orderLine: { select: { unitMinor: true, fulfillmentMode: true, order: { select: { vendorId: true, state: true } } } },
            },
          },
        },
      });
      if (!attempt?.checkout.buyerId || !attempt.reservations.length) return false;
      if (!checkoutConsentMatches(attempt.reservations.map(({ orderLine }) => orderLine), attempt.checkout)) return false;
      const productIds = [...new Set(attempt.reservations.map((line) => line.productId))];
      await lockCommerceApprovals(tx, productIds);
      const products = await commerceListings(tx, productIds);
      for (const reservation of attempt.reservations) {
        if (reservation.state !== 'ACTIVE' || reservation.orderLine.order.state !== 'CREATED') return false;
        const { productId, variantId, quantity } = reservation;
        const quote = lineQuote(products.get(productId), variantId ?? '', quantity, quantity);
        if (quote?.vendorId !== reservation.orderLine.order.vendorId || quote?.unitMinor !== reservation.orderLine.unitMinor
          || quote?.fulfillmentMode !== reservation.orderLine.fulfillmentMode) return false;
      }
      const update = await tx.commercePaymentAttempt.updateMany({ where, data: { state: 'DISPATCHING', dispatchClaimedAt: new Date() } });
      return update.count === 1;
    });
  }

  /** Once dispatch may have happened, only provider-verified no-charge evidence authorizes this internal operation. */
  releaseVerifiedNoCharge(attemptId: string, accountId: string) {
    return this.release(attemptId, accountId, ['DISPATCHING', 'RECONCILING', 'AWAITING_BUYER']);
  }

  /** A caller can cancel a prepared attempt only if it wins the race against the dispatch claim. */
  cancelBeforeDispatch(attemptId: string, accountId: string) {
    return this.release(attemptId, accountId, ['INITIALIZING']);
  }

  private release(attemptId: string, accountId: string, states: ('INITIALIZING' | 'DISPATCHING' | 'RECONCILING' | 'AWAITING_BUYER')[]) {
    return paymentTransaction(this.prisma, async (tx) => {
      const changed = await tx.commercePaymentAttempt.updateMany({
        where: { id: attemptId, accountId, providerPaymentId: null, state: { in: states } },
        data: { state: 'NO_CHARGE', reconcileAfter: null, reconcileLeaseId: null, reconcileLeaseUntil: null, reconcileIssue: null },
      });
      if (!changed.count) return false;

      const reservations = (await tx.commerceStockReservation.findMany({
        where: { attemptId, state: 'ACTIVE' },
      })).sort(inventoryOrder);
      for (const line of reservations) await changeReservedInventory(tx, line, -1);
      await tx.commerceStockReservation.updateMany({ where: { attemptId, state: 'ACTIVE' }, data: { state: 'RELEASED' } });
      // A signed success may already be in the inbox before the transition to NO_CHARGE.
      await tx.$executeRaw`
        UPDATE commerce_payment_attempts a SET reconcile_after = statement_timestamp() AT TIME ZONE 'UTC',
          reconcile_checks = 0, reconcile_wake_version = reconcile_wake_version + 1
        WHERE a.id = ${attemptId} AND a.account_id = ${accountId} AND a.dispatch_claimed_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM commerce_payment_notifications n WHERE n.account_id = a.account_id
            AND n.conversation_id = a.conversation_id AND n.status = 'SUCCESS'
            AND (a.token_digest IS NULL OR n.token_digest = a.token_digest)
        )
      `;
      return true;
    });
  }
}
