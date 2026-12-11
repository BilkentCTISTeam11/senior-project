import { type CommerceOrderState, type Prisma } from '../../generated/prisma/client';
import { type FrozenRefundLine, type PlannedRefundItem } from './refund-report';

type RefundScope = {
  accountId: string;
  attemptId: string;
  checkoutId: string;
  orderId: string;
  operations: PlannedRefundItem[];
};

export async function verifyHeldRefundScope(tx: Prisma.TransactionClient, scope: RefundScope) {
  const { accountId, attemptId, checkoutId, orderId, operations } = scope;
  const [order] = await tx.$queryRaw<{
    state: CommerceOrderState; preDisputeState: CommerceOrderState | null; stateRevision: number; vendorId: string | null;
  }[]>`
    SELECT state, pre_dispute_state AS "preDisputeState", state_revision AS "stateRevision", vendor_id AS "vendorId"
    FROM commerce_orders WHERE id = ${orderId} AND checkout_id = ${checkoutId} FOR UPDATE
  `;
  if (!order || (order.state !== 'REFUND_PENDING' && !(order.state === 'DISPUTED' && order.preDisputeState === 'REFUND_PENDING'))) return null;

  const orders = await tx.commerceOrder.findMany({
    where: { checkoutId }, select: { id: true, currency: true, state: true, subtotalMinor: true, lines: { select: {
      id: true, subtotalMinor: true, productId: true, variantId: true, quantity: true,
      paymentSplit: { select: { transactionId: true, accountId: true, attemptId: true, grossMinor: true } },
    } } },
  });
  const current = orders.find(({ id }) => id === orderId);
  if (!current) return null;

  const booked = new Map(operations.map((item) => [item.orderLineId, item]));
  const basket: FrozenRefundLine[] = [];
  for (const { id, state, currency, subtotalMinor, lines } of orders) {
    if (currency !== 'TRY' || !lines.length || lines.reduce((sum, line) => sum + line.subtotalMinor, 0n) !== subtotalMinor) return null;
    for (const line of lines) {
      const split = line.paymentSplit;
      const operation = booked.get(line.id);
      if (!split || split.accountId !== accountId || split.attemptId !== attemptId ||
        line.subtotalMinor <= 0n || split.grossMinor !== line.subtotalMinor ||
        (operation && (operation.transactionId !== split.transactionId || operation.amountMinor !== split.grossMinor)) ||
        (id === orderId ? !operation : operation && (operation.state !== 'CONFIRMED' || state !== 'REFUNDED'))) return null;
      booked.delete(line.id);
      basket.push({ orderLineId: line.id, transactionId: split.transactionId, amountMinor: split.grossMinor });
    }
  }
  if (booked.size) return null;
  const owner = await tx.commerceProviderTransaction.count({
    where: { accountId, attemptId, transactionId: { in: basket.map(({ transactionId }) => transactionId) } },
  });
  if (owner !== basket.length) return null;
  return { order, lines: current.lines, basket };
}

type StockLine = { id: string; productId: string; variantId: string | null; quantity: number };
type Stock = { id: string; stock: number | null };
const maxStock = 2_147_483_647;

export async function restoreHeldOrderStock(tx: Prisma.TransactionClient, attemptId: string, vendorId: string | null, lines: StockLine[]) {
  if (!vendorId) return false;
  const reservations = await tx.commerceStockReservation.findMany({ where: { attemptId, orderLineId: { in: lines.map(({ id }) => id) } } });
  const byLine = new Map(reservations.map((line) => [line.orderLineId, line]));
  const quantities = new Map<string, StockLine>();
  for (const line of lines) {
    const reservation = byLine.get(line.id);
    if (reservation?.state !== 'CONSUMED' || reservation.productId !== line.productId ||
      reservation.variantId !== line.variantId || reservation.quantity !== line.quantity) return false;
    const key = `${line.productId}:${line.variantId ?? ''}`;
    const previous = quantities.get(key);
    quantities.set(key, { ...line, quantity: line.quantity + (previous?.quantity ?? 0) });
  }

  // Lock parent products first, in the same order as hold acceptance. Check every target before changing any stock.
  const targets = [...quantities.values()];
  const productIds = [...new Set(targets.map(({ productId }) => productId))];
  const products = await tx.$queryRaw<Stock[]>`
    SELECT id, stock FROM products WHERE vendor_id = ${vendorId} AND id = ANY(${productIds}::text[]) ORDER BY id FOR UPDATE
  `;
  if (products.length !== productIds.length) return false;
  const variantIds = targets.flatMap(({ variantId }) => variantId ? [variantId] : []);
  const variants = variantIds.length ? await tx.$queryRaw<(Stock & { productId: string })[]>`
    SELECT id, stock, product_id AS "productId" FROM product_variants WHERE id = ANY(${variantIds}::text[]) ORDER BY id FOR UPDATE
  ` : [];
  for (const { productId, variantId, quantity } of targets) {
    const row = variantId
      ? variants.find((variant) => variant.id === variantId && variant.productId === productId)
      : products.find((product) => product.id === productId);
    if (row?.stock == null || row.stock > maxStock - quantity) return false;
  }
  for (const { productId, variantId, quantity } of targets) {
    if (variantId) await tx.productVariant.update({ where: { id: variantId }, data: { stock: { increment: quantity } } });
    else await tx.product.update({ where: { id: productId }, data: { stock: { increment: quantity } } });
  }
  return true;
}
