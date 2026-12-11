import { type Prisma } from '../../generated/prisma/client';

export async function readPayoutBasket(tx: Prisma.TransactionClient, accountId: string, attemptId: string,
  checkoutId: string, orderId: string, sellerDigest: string | null) {
  const orders = await tx.commerceOrder.findMany({
    where: { checkoutId },
    select: { id: true, currency: true, subtotalMinor: true, commissionMinor: true, vendorNetMinor: true, lines: { select: {
      id: true, subtotalMinor: true, commissionMinor: true,
      paymentSplit: { select: { transactionId: true, accountId: true, attemptId: true, grossMinor: true, sellerMinor: true, sellerDigest: true } },
    } } },
  });
  const basket = [];
  const lineOrders = new Map<string, string>();
  const targetLineIds = [];
  let sellerMatches = sellerDigest !== null;
  for (const order of orders) {
    let gross = 0n;
    let commission = 0n;
    if (order.currency !== 'TRY' || !order.lines.length) return null;
    for (const line of order.lines) {
      const split = line.paymentSplit;
      const fee = line.commissionMinor;
      if (!split || split.accountId !== accountId || split.attemptId !== attemptId || fee === null || fee < 0n ||
        fee >= line.subtotalMinor || split.grossMinor !== line.subtotalMinor || split.sellerMinor !== split.grossMinor - fee) return null;
      gross += split.grossMinor;
      commission += fee;
      lineOrders.set(line.id, order.id);
      basket.push({ orderLineId: line.id, transactionId: split.transactionId, amountMinor: split.grossMinor, sellerMinor: split.sellerMinor });
      if (order.id === orderId) {
        targetLineIds.push(line.id);
        sellerMatches &&= split.sellerDigest === sellerDigest;
      }
    }
    if (gross !== order.subtotalMinor || commission !== order.commissionMinor || gross - commission !== order.vendorNetMinor) return null;
  }
  if (!targetLineIds.length) return null;
  const owned = await tx.commerceProviderTransaction.count({
    where: { accountId, attemptId, transactionId: { in: basket.map(({ transactionId }) => transactionId) } },
  });
  if (owned !== basket.length) return null;

  const payoutOperations = await tx.commercePayoutOperation.findMany({
    where: { accountId, plan: { attemptId } }, orderBy: { orderLineId: 'asc' },
    select: { orderId: true, orderLineId: true, transactionId: true, approvalKey: true, revocationKey: true, state: true },
  });
  if (payoutOperations.some((operation) => lineOrders.get(operation.orderLineId) !== operation.orderId)) return null;
  const refunds = await tx.commerceRefundOperation.findMany({
    where: { attemptId, accountId }, select: { orderLineId: true, transactionId: true,
      conversationId: true, amountMinor: true, state: true, providerRefundId: true },
  });
  return { basket, targetLineIds, payoutOperations, refunds, sellerMatches };
}
