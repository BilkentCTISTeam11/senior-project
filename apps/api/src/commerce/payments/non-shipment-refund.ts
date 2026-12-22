import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { transitionOrder } from '../order-state';
import { canHandOffRefundSlot, CLAIM_SETTLEMENT_REFUND, lockHeldRefundOrders, NON_SHIPMENT_REFUND, readHeldRefundBasket, readHeldRefundLedger } from './held-refund-history';
import { paymentTransaction } from './payment-transactions';

export { NON_SHIPMENT_REFUND } from './held-refund-history';
const holdEvent = 'payment-hold-verified';

type Cursor = { heldAt: Date; orderId: string; attemptId: string };
type Candidate = Cursor & { checkoutId: string };

function overdueOrder(hours: number) {
  return Prisma.sql`
    o.state = 'PAID_HELD' AND o.state_revision < 2147483645
    AND e.state = 'PAID_HELD' AND e.source = 'PROVIDER' AND e.reason = ${holdEvent}
    AND (statement_timestamp() AT TIME ZONE 'UTC') - e.created_at >= ${hours}::integer * INTERVAL '1 hour'
    AND NOT EXISTS (SELECT 1 FROM commerce_shipments s WHERE s.order_id = o.id)
  `;
}

@Injectable()
export class NonShipmentRefundPreparation {
  private cursor?: Cursor;

  constructor(private readonly prisma: PrismaService, private readonly config: AppConfigService) {}

  async prepareNext(accountId: string, schedule = false) {
    const hours = this.config.commerceShipmentTimeoutHours;
    if (!hours) return null;
    const cursor = schedule ? this.cursor : undefined;
    const candidates = await this.prisma.$queryRaw<Candidate[]>`
      SELECT o.id AS "orderId", o.checkout_id AS "checkoutId", a.id AS "attemptId", e.created_at AS "heldAt"
      FROM commerce_orders o
      JOIN commerce_order_events e ON e.order_id = o.id AND e.sequence = o.state_revision
      JOIN commerce_payment_attempts a ON a.checkout_id = o.checkout_id
      LEFT JOIN commerce_refund_plans p ON p.attempt_id = a.id
      WHERE a.account_id = ${accountId} AND a.state = 'HELD' AND a.provider_payment_id IS NOT NULL
        AND (p.attempt_id IS NULL OR (p.reason IN (${NON_SHIPMENT_REFUND}, ${CLAIM_SETTLEMENT_REFUND}) AND p.completed_at IS NOT NULL))
        AND ${overdueOrder(hours)}
        ${cursor ? Prisma.sql`AND (e.created_at, o.id, a.id) > (${cursor.heldAt.toISOString().slice(0, -1)}::timestamp, ${cursor.orderId}, ${cursor.attemptId})` : Prisma.empty}
      ORDER BY e.created_at, o.id, a.id LIMIT 20
    `;
    for (const candidate of candidates) {
      if (schedule) this.cursor = candidate;
      const booked = await paymentTransaction(this.prisma, (tx) => this.book(tx, accountId, candidate, hours, schedule), true);
      if (booked) return booked;
    }
    if (schedule && candidates.length < 20) this.cursor = undefined;
    return null;
  }

  private async book(tx: Prisma.TransactionClient, accountId: string, { orderId, checkoutId, attemptId }: Candidate, hours: number, schedule: boolean) {
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const [attempt] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM commerce_payment_attempts WHERE id = ${attemptId} AND account_id = ${accountId}
        AND checkout_id = ${checkoutId} AND state = 'HELD' AND provider_payment_id IS NOT NULL FOR UPDATE
    `;
    if (!attempt) return null;

    const [plan] = await tx.$queryRaw<{ reason: string; completedAt: Date | null; leaseId: string | null; leaseUntil: Date | null;
      processAfter: Date | null; activeOrderId: string | null; activeClaimId: string | null }[]>`
      SELECT reason, completed_at AS "completedAt", lease_id AS "leaseId", lease_until AS "leaseUntil", process_after AS "processAfter",
        active_order_id AS "activeOrderId", active_claim_id AS "activeClaimId"
      FROM commerce_refund_plans WHERE attempt_id = ${attemptId} AND account_id = ${accountId} FOR UPDATE
    `;
    await lockHeldRefundOrders(tx, checkoutId);

    const [order] = await tx.$queryRaw<{ revision: number; subtotal: bigint }[]>`
      SELECT o.state_revision AS revision, o.subtotal_minor AS subtotal
      FROM commerce_orders o JOIN commerce_order_events e ON e.order_id = o.id AND e.sequence = o.state_revision
      WHERE o.id = ${orderId} AND o.checkout_id = ${checkoutId} AND o.currency = 'TRY' AND ${overdueOrder(hours)}
      FOR UPDATE OF o
    `;
    if (!order) return null;

    const basket = await readHeldRefundBasket(tx, { attemptId, accountId, checkoutId });
    const ledger = basket && await readHeldRefundLedger(tx, { attemptId, accountId, checkoutId, orderId }, basket);
    if (!ledger || !canHandOffRefundSlot(plan, ledger)) return null;

    const lines = await tx.commerceOrderLine.findMany({
      where: { orderId }, orderBy: { id: 'asc' }, select: {
        id: true, subtotalMinor: true, productId: true, variantId: true, quantity: true,
        paymentSplit: { select: { accountId: true, attemptId: true, transactionId: true, grossMinor: true } },
        reservations: { where: { attemptId }, select: { state: true, productId: true, variantId: true, quantity: true } },
      },
    });
    if (!lines.length || lines.reduce((sum, line) => sum + line.subtotalMinor, 0n) !== order.subtotal) return null;
    const operations = [];
    for (const line of lines) {
      const { paymentSplit: split, reservations: [reservation] } = line;
      if (line.subtotalMinor <= 0n || !split || split.attemptId !== attemptId || split.accountId !== accountId ||
        split.grossMinor !== line.subtotalMinor || reservation?.state !== 'CONSUMED' ||
        reservation.productId !== line.productId || reservation.variantId !== line.variantId || reservation.quantity !== line.quantity) return null;
      operations.push({ attemptId, accountId, orderLineId: line.id, amountMinor: line.subtotalMinor, originReason: NON_SHIPMENT_REFUND,
        transactionId: split.transactionId, conversationId: randomUUID(),
      });
    }
    const owned = await tx.commerceProviderTransaction.count({
      where: { accountId, attemptId, transactionId: { in: operations.map(({ transactionId }) => transactionId) } },
    });
    if (owned !== operations.length) return null;

    const processAfter = schedule ? new Date() : null;
    if (plan) {
      await tx.commerceRefundPlan.update({ where: { attemptId }, data: { reason: NON_SHIPMENT_REFUND, activeOrderId: orderId, activeClaimId: null, completedAt: null, checks: 0, issue: null, processAfter } });
    } else {
      await tx.commerceRefundPlan.create({ data: { attemptId, accountId, reason: NON_SHIPMENT_REFUND, activeOrderId: orderId, processAfter } });
    }
    await tx.commerceRefundOperation.createMany({ data: operations });
    await transitionOrder(tx, orderId, order.revision, { state: 'REFUND_PENDING', source: 'SYSTEM', reason: 'shipment-deadline-expired' });
    return { orderId, attemptId };
  }
}
