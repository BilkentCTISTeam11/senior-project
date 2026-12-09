import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { commerceListings, lineQuote, requireLineQuote } from '../listing';
import { changeReservedInventory } from './inventory-counters';

type Tx = Prisma.TransactionClient;
type InventoryLine = { productId: string; variantId: string | null; quantity: number };

function inventoryOrder(a: InventoryLine, b: InventoryLine) {
  const left = a.productId + ':' + (a.variantId ?? '');
  const right = b.productId + ':' + (b.variantId ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

export interface PreparePaymentInput {
  checkoutId: string;
  buyerId: string;
  accountId: string;
  idempotencyKey: string;
  fingerprint: string;
}

@Injectable()
export class CommercePaymentReservations {
  constructor(private readonly prisma: PrismaService) {}

  private async transaction<T>(run: (tx: Tx) => Promise<T>, retryUnique = false): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
        // The pg adapter can put a raw statement's SQLSTATE in the formatted P2010 error instead of meta.code.
        const rawSerializationFailure = error.code === 'P2010'
          && (error.meta?.code === '40001' || /Raw query failed\. Code: `40001`\./.test(error.message));
        const retryable = error.code === 'P2034' || (retryUnique && error.code === 'P2002') || rawSerializationFailure;
        if (!retryable) throw error;
        if (attempt === 3) throw new ConflictException({ code: 'COMMERCE_RETRY', message: 'Retry the request.' });
      }
    }
  }

  /**
   * Internal boundary. The caller authenticates the buyer, resolves an approved sandbox provider account,
   * checks submerchant readiness and validates billing inputs before preparing an attempt.
   */
  prepare(input: PreparePaymentInput) {
    const { checkoutId, buyerId, accountId, idempotencyKey, fingerprint } = input;
    return this.transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} AND buyer_id = ${buyerId} FOR UPDATE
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
        where: { checkoutId, state: { not: 'NO_CHARGE' } }, select: { id: true },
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

      const lines = orders.flatMap((order) => order.lines.map((line) => ({ ...line, vendorId: order.vendorId }))).sort(inventoryOrder);
      const products = await commerceListings(tx, [...new Set(lines.map((line) => line.productId))]);
      for (const line of lines) {
        const quote = requireLineQuote(products.get(line.productId), line.variantId ?? '', line.quantity);
        if (quote.vendorId !== line.vendorId || quote.unitMinor !== line.unitMinor) {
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
    return this.transaction(async (tx) => {
      const where = { id: attemptId, accountId, state: 'INITIALIZING' } as const;
      const attempt = await tx.commercePaymentAttempt.findFirst({
        where,
        select: {
          checkout: { select: { buyerId: true } },
          reservations: {
            select: {
              state: true, productId: true, variantId: true, quantity: true,
              orderLine: { select: { unitMinor: true, order: { select: { vendorId: true, state: true } } } },
            },
          },
        },
      });
      if (!attempt?.checkout.buyerId || !attempt.reservations.length) return false;
      const products = await commerceListings(tx, [...new Set(attempt.reservations.map((line) => line.productId))]);
      for (const reservation of attempt.reservations) {
        if (reservation.state !== 'ACTIVE' || reservation.orderLine.order.state !== 'CREATED') return false;
        const { productId, variantId, quantity } = reservation;
        const quote = lineQuote(products.get(productId), variantId ?? '', quantity, quantity);
        if (quote?.vendorId !== reservation.orderLine.order.vendorId || quote?.unitMinor !== reservation.orderLine.unitMinor) return false;
      }
      const update = await tx.commercePaymentAttempt.updateMany({ where, data: { state: 'DISPATCHING' } });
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
    return this.transaction(async (tx) => {
      const changed = await tx.commercePaymentAttempt.updateMany({
        where: { id: attemptId, accountId, state: { in: states } },
        data: { state: 'NO_CHARGE' },
      });
      if (!changed.count) return false;

      const reservations = (await tx.commerceStockReservation.findMany({
        where: { attemptId, state: 'ACTIVE' },
      })).sort(inventoryOrder);
      for (const line of reservations) await changeReservedInventory(tx, line, -1);
      await tx.commerceStockReservation.updateMany({ where: { attemptId, state: 'ACTIVE' }, data: { state: 'RELEASED' } });
      return true;
    });
  }
}
