import { ConflictException, NotFoundException } from '@nestjs/common';
import { type CommerceOrderEventSource, type CommerceOrderState, type Prisma } from '../generated/prisma/client';

export const VERIFIED_CARRIER_DELIVERY_REASON = 'carrier-delivery-verified';
export const BUYER_REPORTED_RECEIPT = 'buyer-reported-receipt';
export const BUYER_CONFIRMED_FROM_SHIPMENT = 'buyer-confirmed-from-shipped';
export const BUYER_CONFIRMED_FROM_DELIVERY = 'buyer-confirmed-from-delivered';
export const VERIFIED_DELIVERY_TIMEOUT = 'verified-delivery-timeout';

const nextStates: Record<CommerceOrderState, readonly CommerceOrderState[]> = {
  CREATED: ['PAID_HELD', 'CANCELLED'],
  PAID_HELD: ['SHIPPED', 'DISPUTED', 'REFUNDED', 'REFUND_PENDING'],
  SHIPPED: ['DELIVERED', 'DISPUTED', 'REFUNDED'],
  DELIVERED: ['CONFIRMED', 'DISPUTED', 'REFUNDED'],
  CONFIRMED: ['DISPUTED', 'REFUNDED'],
  DISPUTED: ['REFUNDED'],
  REFUND_PENDING: ['DISPUTED', 'REFUNDED'],
  REFUNDED: [],
  CANCELLED: [],
};

type OrderEvent =
  | { state: 'PAID_HELD' | 'REFUNDED'; source: 'PROVIDER' }
  | { state: 'REFUND_PENDING'; source: 'SYSTEM' }
  | { state: 'SHIPPED'; source: 'VENDOR' }
  | { state: 'DELIVERED'; source: 'VENDOR' | 'PROVIDER' | 'BUYER' }
  | { state: 'CONFIRMED'; source: 'BUYER' | 'SYSTEM' | 'ADMIN' }
  | { state: 'DISPUTED'; source: 'BUYER' | 'ADMIN' }
  | { state: 'CANCELLED'; source: 'BUYER' | 'SYSTEM' }
  | { state: 'RESTORE_AFTER_DISPUTE'; source: 'ADMIN' };

/** Internal transition primitive. Call inside a transaction after verifying authority and evidence. */
export async function transitionOrder(
  tx: Pick<Prisma.TransactionClient, 'commerceOrder' | 'commerceOrderEvent'>,
  id: string,
  expectedRevision: number,
  event: OrderEvent & { reason: string },
) {
  const order = await tx.commerceOrder.findUnique({ where: { id } });
  if (!order) throw new NotFoundException('Order not found.');
  const state = event.state === 'RESTORE_AFTER_DISPUTE'
    ? (order.state === 'DISPUTED' ? order.preDisputeState : null)
    : (nextStates[order.state].includes(event.state) ? event.state : null);
  if (order.stateRevision !== expectedRevision || !state) {
    throw new ConflictException({ code: 'COMMERCE_ORDER_STATE_CONFLICT' });
  }
  const { count } = await tx.commerceOrder.updateMany({
    where: { id, stateRevision: expectedRevision },
    data: { state, stateRevision: { increment: 1 }, preDisputeState: state === 'DISPUTED' ? order.state : null },
  });
  if (!count) throw new ConflictException({ code: 'COMMERCE_ORDER_STATE_CONFLICT' });
  const source: CommerceOrderEventSource = event.source;
  return tx.commerceOrderEvent.create({
    data: { orderId: id, sequence: expectedRevision + 1, state, source, reason: event.reason },
  });
}
