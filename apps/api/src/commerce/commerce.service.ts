import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { Prisma, type CommerceCartLine } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { commerceListings, lineQuote, requireLineQuote } from './listing';
import { MADE_TO_ORDER_CONSENT_VERSION, lockCommerceApprovals, requiresMadeToOrderConsent } from './made-to-order';
import { commissionRates } from './commission';
import { isCommerceSerializationConflict } from './payments/payment-transactions';
import { isDisplayOnly } from '../catalog/display-only';
import { buyerCanConfirmDelivery } from './buyer-delivery.service';
import { eligibleClaimKinds } from './order-claims.service';
import { claimOutcomeDetail, claimOutcomeReceipt } from './claim-outcome.dto';

type Transaction = Prisma.TransactionClient;
type QuotedLine = ReturnType<typeof requireLineQuote>;
const MAX_LINES = 50;
const currency = 'TRY';

const orderInclude = {
  shipment: { select: { orderId: true } },
  claims: { where: { closedAt: null }, select: { id: true }, take: 1 },
  claimSettlementOutcomes: claimOutcomeDetail,
  lines: {
    orderBy: { id: 'asc' },
    select: {
      id: true, productId: true, productName: true, variantId: true, variantName: true, categoryId: true,
      sku: true, quantity: true, unitMinor: true, subtotalMinor: true, fulfillmentMode: true,
    },
  },
} as const satisfies Prisma.CommerceOrderInclude;
const checkoutInclude = {
  orders: { orderBy: { id: 'asc' }, include: orderInclude },
} as const satisfies Prisma.CommerceCheckoutInclude;

function checkoutResponse(checkout: Prisma.CommerceCheckoutGetPayload<{ include: typeof checkoutInclude }>) {
  return { id: checkout.id, orders: checkout.orders.map(orderResponse) };
}

function orderResponse(order: Prisma.CommerceOrderGetPayload<{ include: typeof orderInclude }>) {
  const { id, vendorId, state, stateRevision, currency, createdAt, subtotalMinor, lines, shipment, claims, claimSettlementOutcomes } = order;
  const hasOpenClaim = claims.length > 0;
  return {
    id, vendorId, state, stateRevision, currency, createdAt,
    canConfirmDelivery: Boolean(shipment) && buyerCanConfirmDelivery(state),
    hasOpenClaim, eligibleClaimKinds: eligibleClaimKinds(state, stateRevision, Boolean(shipment), hasOpenClaim),
    verifiedClaimRefund: claimOutcomeReceipt(claimSettlementOutcomes),
    subtotalMinor: subtotalMinor.toString(),
    lines: lines.map(({ unitMinor, subtotalMinor, ...line }) => ({
      ...line, unitMinor: unitMinor.toString(), subtotalMinor: subtotalMinor.toString(),
    })),
  };
}

function serializeLine(quote: QuotedLine) {
  return { ...quote, unitMinor: quote.unitMinor.toString(), subtotalMinor: (quote.unitMinor * BigInt(quote.quantity)).toString() };
}

@Injectable()
export class CommerceService {
  constructor(private readonly prisma: PrismaService, private readonly config: AppConfigService) {}

  private async transaction<T>(
    run: (tx: Transaction) => Promise<T>,
    isolationLevel: Prisma.TransactionIsolationLevel = Prisma.TransactionIsolationLevel.Serializable,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(run, { isolationLevel });
      } catch (error) {
        if (!isCommerceSerializationConflict(error)) throw error;
        if (attempt === 3) throw new ConflictException({ code: 'COMMERCE_RETRY', message: 'Retry the request.' });
      }
    }
  }

  private async lockCart(tx: Transaction, buyerId: string) {
    // A nonempty update makes upsert a native ON CONFLICT operation. Both insertion and conflict take the cart row lock.
    return tx.commerceCart.upsert({ where: { buyerId }, create: { buyerId }, update: { buyerId } });
  }

  private cartLines(tx: Transaction, cartId: string) {
    return tx.commerceCartLine.findMany({
      where: { cartId },
      orderBy: [{ productId: 'asc' }, { selection: 'asc' }],
    });
  }

  private signQuote(buyerId: string, revision: number, lines: QuotedLine[]) {
    const amounts = lines.map((line) => [
      line.productId, line.variantId, line.vendorId, line.quantity, line.unitMinor.toString(),
    ]);
    const madeToOrder = requiresMadeToOrderConsent(lines);
    const payload = madeToOrder
      ? [buyerId, revision, currency, amounts.map((amount, index) => [...amount, lines[index]!.fulfillmentMode]), MADE_TO_ORDER_CONSENT_VERSION]
      : [buyerId, revision, currency, amounts];
    return createHmac('sha256', this.config.jwt.accessSecret)
      .update(madeToOrder ? 'renoda/commerce/cart-quote/v2\0' : 'renoda/commerce/cart-quote/v1\0')
      .update(JSON.stringify(payload))
      .digest('hex');
  }

  /** A line whose product became display-only (S5) leaves the cart for good: it is deleted, never shown again. */
  private async dropDisplayOnlyLines(tx: Transaction, lines: CommerceCartLine[]) {
    if (!lines.length) return lines;
    const products = await commerceListings(tx, lines.map(({ productId }) => productId));
    const stale = new Set(
      lines.filter((line) => {
        const product = products.get(line.productId);
        return product !== undefined && isDisplayOnly(product);
      }).map((line) => line.id),
    );
    if (!stale.size) return lines;
    await tx.commerceCartLine.deleteMany({ where: { id: { in: [...stale] } } });
    return lines.filter((line) => !stale.has(line.id));
  }

  private async cartResponse(tx: Transaction, buyerId: string, revision: number, lines: CommerceCartLine[]) {
    const products = await commerceListings(tx, lines.map(({ productId }) => productId));
    const visible = lines.filter((line) => {
      const product = products.get(line.productId);
      return !(product && isDisplayOnly(product));
    });
    const quotes = visible.map((line) => lineQuote(products.get(line.productId), line.selection, line.quantity));
    const valid = quotes.filter((line) => line !== null);
    const quoteToken = visible.length > 0 && valid.length === visible.length ? this.signQuote(buyerId, revision, valid) : null;
    return {
      revision,
      currency,
      lines: visible.map(({ id, productId, selection, quantity }, index) => ({
        id, productId, variantId: selection || null, quantity,
        quote: quotes[index] ? serializeLine(quotes[index]) : null,
      })),
      quoteToken,
      ...(quoteToken && requiresMadeToOrderConsent(valid) ? { madeToOrderConsentVersion: MADE_TO_ORDER_CONSENT_VERSION } : {}),
    };
  }

  getCart(buyerId: string) {
    return this.transaction(async (tx) => {
      const cart = await tx.commerceCart.findUnique({ where: { buyerId } });
      const lines = cart ? await this.dropDisplayOnlyLines(tx, await this.cartLines(tx, cart.id)) : [];
      return this.cartResponse(tx, buyerId, cart?.revision ?? 0, lines);
    }, Prisma.TransactionIsolationLevel.RepeatableRead);
  }

  putLine(buyerId: string, input: { productId: string; variantId?: string; quantity: number; revision: number }) {
    return this.transaction(async (tx) => {
      const cart = await this.lockCart(tx, buyerId);
      this.assertRevision(cart.revision, input.revision);
      const { productId, quantity } = input;
      const selection = input.variantId ?? '';
      const product = (await commerceListings(tx, [productId])).get(productId);
      requireLineQuote(product, selection, quantity);

      const lines = await this.cartLines(tx, cart.id);
      const existing = lines.find((line) => line.productId === productId && line.selection === selection);
      if (!existing && lines.length >= MAX_LINES) throw new ConflictException({ code: 'COMMERCE_CART_LIMIT' });
      if (existing?.quantity === quantity) return this.cartResponse(tx, buyerId, cart.revision, lines);

      await tx.commerceCartLine.upsert({
        where: { cartId_productId_selection: { cartId: cart.id, productId, selection } },
        create: { cartId: cart.id, productId, selection, quantity },
        update: { quantity },
      });
      await tx.commerceCart.update({ where: { id: cart.id }, data: { revision: { increment: 1 } } });
      return this.cartResponse(tx, buyerId, cart.revision + 1, await this.cartLines(tx, cart.id));
    });
  }

  deleteLine(buyerId: string, lineId: string, revision: number) {
    return this.transaction(async (tx) => {
      const cart = await this.lockCart(tx, buyerId);
      const lines = await this.cartLines(tx, cart.id);
      const remaining = lines.filter((line) => line.id !== lineId);
      if (remaining.length === lines.length) return this.cartResponse(tx, buyerId, cart.revision, lines);

      this.assertRevision(cart.revision, revision);
      await tx.commerceCartLine.delete({ where: { id: lineId } });
      await tx.commerceCart.update({ where: { id: cart.id }, data: { revision: { increment: 1 } } });
      return this.cartResponse(tx, buyerId, cart.revision + 1, remaining);
    });
  }

  createCheckout(buyerId: string, requestKey: string, revision: number, quoteToken: string, madeToOrderConsentVersion?: number) {
    const intent = madeToOrderConsentVersion === undefined ? [revision, quoteToken] : [revision, quoteToken, madeToOrderConsentVersion];
    const fingerprint = createHash('sha256').update(JSON.stringify(intent)).digest('hex');
    return this.transaction(async (tx) => {
      const cart = await this.lockCart(tx, buyerId);
      const existing = await tx.commerceCheckout.findUnique({
        where: { buyerId_requestKey: { buyerId, requestKey } }, include: checkoutInclude,
      });
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new ConflictException({ code: 'COMMERCE_IDEMPOTENCY_CONFLICT' });
        return checkoutResponse(existing);
      }

      this.assertRevision(cart.revision, revision);
      const lines = await this.dropDisplayOnlyLines(tx, await this.cartLines(tx, cart.id));
      if (!lines.length) throw new ConflictException({ code: 'COMMERCE_CART_EMPTY' });
      const productIds = lines.map(({ productId }) => productId);
      await lockCommerceApprovals(tx, productIds);
      const products = await commerceListings(tx, productIds);
      const quotes = lines.map((line) => requireLineQuote(products.get(line.productId), line.selection, line.quantity));
      const expected = this.signQuote(buyerId, revision, quotes);
      if (!timingSafeEqual(Buffer.from(quoteToken, 'hex'), Buffer.from(expected, 'hex'))) {
        throw new ConflictException({ code: 'COMMERCE_QUOTE_CHANGED', message: 'Review the current cart.', cart: await this.cartResponse(tx, buyerId, revision, lines) });
      }

      const expectedConsent = requiresMadeToOrderConsent(quotes) ? MADE_TO_ORDER_CONSENT_VERSION : undefined;
      if (madeToOrderConsentVersion !== expectedConsent) {
        throw new ConflictException({ code: 'COMMERCE_MADE_TO_ORDER_CONSENT_MISMATCH' });
      }

      const byVendor = new Map<string, QuotedLine[]>();
      for (const quote of quotes) {
        const group = byVendor.get(quote.vendorId);
        if (group) group.push(quote);
        else byVendor.set(quote.vendorId, [quote]);
      }
      const commissionOf = await commissionRates(tx, quotes);
      const checkout = await tx.commerceCheckout.create({
        data: {
          buyerId, requestKey, fingerprint, cartRevision: revision,
          madeToOrderConsentVersion, madeToOrderConsentedAt: expectedConsent === undefined ? undefined : new Date(),
          orders: {
            create: Array.from(byVendor, ([vendorId, group]) => {
              const orderLines = group.map(({ vendorId, ...line }) => {
                const subtotalMinor = line.unitMinor * BigInt(line.quantity);
                return { ...line, subtotalMinor, ...commissionOf({ vendorId, categoryId: line.categoryId }, subtotalMinor) };
              });
              const subtotalMinor = orderLines.reduce((total, line) => total + line.subtotalMinor, 0n);
              const commissionMinor = orderLines.reduce((total, line) => total + line.commissionMinor, 0n);
              return {
                buyerId, vendorId, currency, subtotalMinor, commissionMinor, vendorNetMinor: subtotalMinor - commissionMinor,
                lines: { create: orderLines },
                events: { create: { sequence: 0, state: 'CREATED', source: 'BUYER', reason: 'checkout_created' } },
              };
            }),
          },
        },
        include: checkoutInclude,
      });
      await tx.commerceCartLine.deleteMany({ where: { cartId: cart.id } });
      await tx.commerceCart.update({ where: { id: cart.id }, data: { revision: { increment: 1 } } });
      return checkoutResponse(checkout);
    });
  }

  async orders(buyerId: string, page: number) {
    const pageSize = 25;
    const orders = await this.prisma.commerceOrder.findMany({
      where: { buyerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: pageSize, skip: (page - 1) * pageSize,
      select: { id: true, vendorId: true, state: true, currency: true, subtotalMinor: true, createdAt: true },
    });
    return orders.map((order) => ({ ...order, subtotalMinor: order.subtotalMinor.toString() }));
  }

  async checkouts(buyerId: string, page: number) {
    const pageSize = 25;
    const rows = await this.prisma.commerceCheckout.findMany({
      where: { buyerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: pageSize + 1, skip: (page - 1) * pageSize,
      select: { id: true, createdAt: true, orders: { select: { subtotalMinor: true } } },
    });
    return { items: rows.slice(0, pageSize).map(({ id, createdAt, orders }) => ({
      id, createdAt, subtotalMinor: orders.reduce((total, order) => total + order.subtotalMinor, 0n).toString(),
    })), hasNext: rows.length > pageSize };
  }

  async checkout(buyerId: string, id: string) {
    const checkout = await this.prisma.commerceCheckout.findFirst({ where: { buyerId, id }, include: checkoutInclude });
    if (!checkout) throw new NotFoundException('Checkout not found.');
    return checkoutResponse(checkout);
  }

  async order(buyerId: string, id: string) {
    const order = await this.prisma.commerceOrder.findFirst({ where: { id, buyerId }, include: orderInclude });
    if (!order) throw new NotFoundException('Order not found.');
    return orderResponse(order);
  }

  private assertRevision(actual: number, expected: number) {
    if (actual !== expected) throw new ConflictException({ code: 'COMMERCE_CART_CHANGED', message: 'Reload the cart and try again.' });
  }
}
