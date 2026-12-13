import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { type CommerceOrderEvent, type CommerceOrderState, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BUYER_CONFIRMED_FROM_DELIVERY, BUYER_CONFIRMED_FROM_SHIPMENT, BUYER_REPORTED_RECEIPT, transitionOrder } from './order-state';

const maxRevision = 2_147_483_647;

export function buyerCanConfirmDelivery(state: CommerceOrderState) {
  return state === 'SHIPPED' || state === 'DELIVERED';
}

function receipt(event: Pick<CommerceOrderEvent, 'orderId' | 'sequence' | 'createdAt'>) {
  return { orderId: event.orderId, confirmedRevision: event.sequence, confirmedAt: event.createdAt };
}

@Injectable()
export class BuyerDeliveryService {
  constructor(private readonly prisma: PrismaService) {}

  async confirm(orderId: string, buyerId: string, revision: number) {
    return this.prisma.$transaction(async (tx) => {
      const [order] = await tx.$queryRaw<{ state: CommerceOrderState; stateRevision: number }[]>`
        SELECT state, state_revision AS "stateRevision" FROM commerce_orders
        WHERE id = ${orderId} AND buyer_id = ${buyerId} FOR UPDATE
      `;
      if (!order) throw new NotFoundException('Order not found.');

      const previous = await tx.commerceOrderEvent.findFirst({
        where: { orderId, state: 'CONFIRMED', source: 'BUYER', reason: { in: [BUYER_CONFIRMED_FROM_SHIPMENT, BUYER_CONFIRMED_FROM_DELIVERY] } },
        select: { orderId: true, sequence: true, createdAt: true, reason: true },
        orderBy: { sequence: 'asc' },
      });
      if (previous) {
        const originalRevision = previous.sequence - (previous.reason === BUYER_CONFIRMED_FROM_SHIPMENT ? 2 : 1);
        if (revision === originalRevision) return receipt(previous);
        throw new ConflictException({ code: 'COMMERCE_ORDER_STATE_CONFLICT' });
      }

      const fromShipment = order.state === 'SHIPPED';
      if (order.stateRevision !== revision || !buyerCanConfirmDelivery(order.state) || revision > maxRevision - (fromShipment ? 2 : 1)) {
        throw new ConflictException({ code: 'COMMERCE_ORDER_STATE_CONFLICT' });
      }
      const shipment = await tx.commerceShipment.findUnique({ where: { orderId }, select: { orderId: true } });
      if (!shipment) throw new ConflictException({ code: 'COMMERCE_ORDER_STATE_CONFLICT' });

      if (fromShipment) {
        await transitionOrder(tx, orderId, revision, { state: 'DELIVERED', source: 'BUYER', reason: BUYER_REPORTED_RECEIPT });
      }
      const confirmed = await transitionOrder(tx, orderId, revision + Number(fromShipment), {
        state: 'CONFIRMED', source: 'BUYER', reason: fromShipment ? BUYER_CONFIRMED_FROM_SHIPMENT : BUYER_CONFIRMED_FROM_DELIVERY,
      });
      return receipt(confirmed);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
