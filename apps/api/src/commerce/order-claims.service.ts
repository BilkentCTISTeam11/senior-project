import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type CommerceClaimKind, type CommerceOrderClaim, type CommerceOrderState } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { transitionOrder } from './order-state';

const maxRevision = 2_147_483_647;
const revisionConflict = { code: 'COMMERCE_ORDER_STATE_CONFLICT' };
const claimSelect = {
  id: true, orderId: true, kind: true, requestRevision: true, disputeRevision: true, openedAt: true,
} as const satisfies Prisma.CommerceOrderClaimSelect;

const kindsByState: Record<CommerceOrderState, readonly CommerceClaimKind[]> = {
  CREATED: [],
  PAID_HELD: ['WITHDRAWAL', 'NOT_RECEIVED'],
  SHIPPED: ['WITHDRAWAL', 'DAMAGE', 'NOT_RECEIVED'],
  DELIVERED: ['WITHDRAWAL', 'DAMAGE'],
  CONFIRMED: ['WITHDRAWAL', 'DAMAGE'],
  DISPUTED: [],
  REFUND_PENDING: ['DAMAGE', 'NOT_RECEIVED'],
  REFUNDED: ['DAMAGE'],
  CANCELLED: [],
};

export function eligibleClaimKinds(state: CommerceOrderState, revision: number, hasShipment: boolean, hasOpenClaim: boolean) {
  if (hasOpenClaim || (state !== 'REFUNDED' && revision >= maxRevision)) return [];
  return kindsByState[state].filter((kind) => kind !== 'DAMAGE' || hasShipment);
}

function receipt({ requestRevision, ...claim }: Pick<CommerceOrderClaim, keyof typeof claimSelect>) {
  return { ...claim, openedRevision: claim.disputeRevision ?? requestRevision };
}

@Injectable()
export class OrderClaimsService {
  constructor(private readonly prisma: PrismaService) {}

  async open(orderId: string, buyerId: string, key: string, input: { revision: number; kind: CommerceClaimKind }) {
    return this.prisma.$transaction(async (tx) => {
      const [order] = await tx.$queryRaw<{ state: CommerceOrderState; revision: number }[]>`
        SELECT state, state_revision AS revision FROM commerce_orders WHERE id = ${orderId} AND buyer_id = ${buyerId} FOR UPDATE
      `;
      if (!order) throw new NotFoundException('Order not found.');
      const previous = await tx.commerceOrderClaim.findUnique({
        where: { orderId_requestKey: { orderId, requestKey: key } }, select: claimSelect,
      });
      if (previous) {
        if (previous.requestRevision !== input.revision || previous.kind !== input.kind) {
          throw new ConflictException({ code: 'COMMERCE_CLAIM_REPLAY_CONFLICT' });
        }
        return receipt(previous);
      }
      if (order.revision !== input.revision) throw new ConflictException(revisionConflict);

      const active = await tx.commerceOrderClaim.findFirst({ where: { orderId, closedAt: null }, select: { id: true } });
      if (active) throw new ConflictException({ code: 'COMMERCE_CLAIM_ALREADY_OPEN' });
      const shipment = await tx.commerceShipment.findUnique({ where: { orderId }, select: { orderId: true } });
      if (!eligibleClaimKinds(order.state, order.revision, Boolean(shipment), false).includes(input.kind)) {
        throw new ConflictException({ code: 'COMMERCE_CLAIM_INELIGIBLE' });
      }

      const dispute = order.state === 'REFUNDED' ? null : await transitionOrder(tx, orderId, order.revision, {
        state: 'DISPUTED', source: 'BUYER', reason: 'buyer-claim-opened',
      });
      const claim = await tx.commerceOrderClaim.create({
        data: { orderId, kind: input.kind, requestKey: key, requestRevision: input.revision, disputeRevision: dispute?.sequence ?? null },
        select: claimSelect,
      });
      return receipt(claim);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async readOpen(orderId: string, viewer: { buyerId: string } | { vendorId: string }) {
    const claim = await this.prisma.commerceOrderClaim.findFirst({
      where: { orderId, closedAt: null, order: viewer }, select: claimSelect,
    });
    if (!claim) throw new NotFoundException('Open claim not found.');
    return receipt(claim);
  }
}
