import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { transitionOrder } from '../order-state';
import { restoreHeldOrderStock, verifyHeldRefundScope } from './held-order-refund';
import { changeReservedInventory, inventoryOrder } from './inventory-counters';
import { type PaymentReport } from './marketplace-provider';
import { NON_SHIPMENT_REFUND, NonShipmentRefundPreparation } from './non-shipment-refund';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { paymentTransaction } from './payment-transactions';
import { inspectRefundReport, type PlannedRefundItem, type RefundReport } from './refund-report';

const POLL_MS = 30_000;
const MAX_CHECKS = 48;
const MAX_RETRY_MS = 30 * 60_000;
const planSelect = {
  attemptId: true, accountId: true, reason: true, checks: true, activeOrderId: true,
  activeOrder: { select: { state: true, preDisputeState: true } },
  operations: { orderBy: { orderLineId: 'asc' }, select: {
    orderLineId: true, transactionId: true, conversationId: true, amountMinor: true, state: true, providerRefundId: true,
  } },
  attempt: { select: { providerPaymentId: true, conversationId: true, checkoutId: true } },
} satisfies Prisma.CommerceRefundPlanSelect;
type Plan = Prisma.CommerceRefundPlanGetPayload<{ select: typeof planSelect }>;
type ApplyResult = { kind: 'completed' | 'lease-lost' | 'awaiting-evidence' | 'paused' }
  | { kind: 'pending'; issue: string }
  | { kind: 'review'; issue: string }
  | { kind: 'send'; item: PlannedRefundItem };

@Injectable()
export class SandboxPaymentRefundWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SandboxPaymentRefundWorker.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    @Inject(MARKETPLACE_PAYMENT) private readonly runtime: MarketplaceRuntime | null,
    private readonly nonShipment: NonShipmentRefundPreparation,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.runtime?.checkoutReady) return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }

  tick(): Promise<void> {
    if (!this.runtime?.checkoutReady || this.stopping) return Promise.resolve();
    this.running ??= this.run(this.runtime).catch(() => {
      this.log.error('Sandbox refund processing could not access its work records.');
    }).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async run(runtime: MarketplaceRuntime) {
    await this.nonShipment.prepareNext(runtime.accountId, true).catch(() => {
      this.log.error('Overdue order refund booking could not check eligible orders.');
    });
    for (let i = 0; i < 4 && !this.stopping; i++) {
      const leaseId = randomUUID();
      const attemptId = await this.claim(runtime.accountId, leaseId);
      if (!attemptId) break;
      const plan = await this.prisma.commerceRefundPlan.findFirst({
        where: { attemptId, accountId: runtime.accountId, leaseId }, select: planSelect,
      });
      if (plan) await this.process(plan, leaseId, runtime.provider);
    }
  }

  private async claim(accountId: string, leaseId: string) {
    const [row] = await this.prisma.$queryRaw<{ attemptId: string }[]>`
      WITH candidate AS (
        SELECT attempt_id FROM commerce_refund_plans
        WHERE account_id = ${accountId} AND reason IN ('late-charge', 'non-3ds', ${NON_SHIPMENT_REFUND})
          AND completed_at IS NULL AND process_after <= statement_timestamp() AT TIME ZONE 'UTC'
          AND (lease_until IS NULL OR lease_until <= statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY process_after, attempt_id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE commerce_refund_plans p SET lease_id = ${leaseId}, lease_until = (statement_timestamp() AT TIME ZONE 'UTC') + INTERVAL '2 minutes',
        checks = p.checks + 1 FROM candidate WHERE p.attempt_id = candidate.attempt_id
      RETURNING p.attempt_id AS "attemptId"
    `;
    return row?.attemptId;
  }

  private async process(plan: Plan, leaseId: string, provider: MarketplaceRuntime['provider']) {
    const { providerPaymentId: paymentId, conversationId } = plan.attempt;
    if (!paymentId) return this.finish(plan, leaseId, 'refund-payment-reference-missing', null);
    if (plan.activeOrder?.state === 'DISPUTED' && plan.activeOrder.preDisputeState === 'REFUND_PENDING' &&
      !plan.operations.some(({ state }) => state === 'DISPATCHING')) {
      return this.finish(plan, leaseId, 'refund-order-disputed', POLL_MS, true);
    }
    if (plan.checks > MAX_CHECKS) return this.finish(plan, leaseId, 'refund-verification-exhausted', null);
    const delay = Math.min(MAX_RETRY_MS, POLL_MS * 2 ** Math.min(6, plan.checks - 1));
    const report = await provider.report({ paymentId, conversationId }).catch(() => null);
    if (report?.kind !== 'ok') return this.finish(plan, leaseId, 'refund-report-unavailable', delay);
    let result: ApplyResult;
    try {
      result = await paymentTransaction(this.prisma, (tx) => this.applyReport(tx, plan, paymentId, leaseId, report.value));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.finish(plan, leaseId, 'refund-reference-conflict', null);
      }
      return this.finish(plan, leaseId, 'refund-storage-retry', delay);
    }
    if (result.kind === 'review') return this.finish(plan, leaseId, result.issue, null);
    if (result.kind === 'pending') return this.finish(plan, leaseId, result.issue, delay);
    if (result.kind === 'paused') return this.finish(plan, leaseId, 'refund-order-disputed', POLL_MS, true);
    if (result.kind === 'awaiting-evidence') return this.finish(plan, leaseId, 'refund-result-unconfirmed', delay);
    if (result.kind !== 'send' || !await this.ownsLease(this.prisma, plan, leaseId)) return;

    // DISPATCHING was committed before this call. A crash or ambiguous reply is read-only work from this point onward.
    const { item } = result;
    const sent = await provider.refund({ paymentId, transactionId: item.transactionId, conversationId: item.conversationId, amountMinor: item.amountMinor }).catch(() => null);
    await this.finish(plan, leaseId, sent?.kind === 'ok' ? 'refund-acknowledged' : 'refund-result-unconfirmed', POLL_MS);
  }

  private async ownsLease(db: Pick<Prisma.TransactionClient, '$queryRaw'>, plan: Plan, leaseId: string) {
    const [row] = await db.$queryRaw<{ id: string }[]>`
      SELECT attempt_id AS id FROM commerce_refund_plans WHERE attempt_id = ${plan.attemptId} AND account_id = ${plan.accountId}
        AND lease_id = ${leaseId} AND lease_until > clock_timestamp() AT TIME ZONE 'UTC'
        AND process_after IS NOT NULL AND completed_at IS NULL
    `;
    return Boolean(row);
  }

  private async applyReport(tx: Prisma.TransactionClient, plan: Plan, paymentId: string, leaseId: string, report: PaymentReport): Promise<ApplyResult> {
    const { attemptId, accountId, attempt: { checkoutId, conversationId } } = plan;
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const [attempt] = await tx.$queryRaw<{ state: string }[]>`
      SELECT state FROM commerce_payment_attempts WHERE id = ${attemptId} AND account_id = ${accountId}
        AND checkout_id = ${checkoutId} AND conversation_id = ${conversationId} AND provider_payment_id = ${paymentId} FOR UPDATE
    `;
    const [current] = await tx.$queryRaw<{ attemptId: string }[]>`
      SELECT attempt_id AS "attemptId" FROM commerce_refund_plans WHERE attempt_id = ${attemptId} AND account_id = ${accountId}
        AND reason = ${plan.reason} AND active_order_id IS NOT DISTINCT FROM ${plan.activeOrderId}::text FOR UPDATE
    `;
    if (!current || !await this.ownsLease(tx, plan, leaseId)) return { kind: 'lease-lost' };
    if (plan.reason === NON_SHIPMENT_REFUND) {
      if (attempt?.state !== 'HELD' || !plan.activeOrderId) return { kind: 'review', issue: 'refund-attempt-changed' };
      return this.applyHeldReport(tx, plan, plan.activeOrderId, paymentId, leaseId, report);
    }
    const evidence = inspectRefundReport(checkoutId, paymentId, plan.reason, plan.operations, report);
    if (evidence.kind !== 'correlated') return { kind: evidence.kind, issue: evidence.reason };
    const late = plan.reason === 'late-charge';
    if (!attempt || attempt.state !== (late ? 'NO_CHARGE' : 'RECONCILING')) return { kind: 'review', issue: 'refund-attempt-changed' };
    const transactionIds = plan.operations.map((item) => item.transactionId);
    const owner = await tx.commerceProviderTransaction.count({ where: { accountId, attemptId, transactionId: { in: transactionIds } } });
    const held = await tx.commercePaymentSplit.findFirst({ where: { accountId, transactionId: { in: transactionIds } }, select: { orderLineId: true } });
    if (owner !== transactionIds.length || held) return { kind: 'review', issue: 'refund-reference-conflict' };
    const lines = await tx.commerceOrderLine.findMany({ where: { order: { checkoutId } }, select: {
      id: true, subtotalMinor: true, productId: true, variantId: true, quantity: true, order: { select: { state: true } },
    } });
    const frozen = new Map(lines.map((line) => [line.id, line]));
    if (plan.operations.length !== lines.length || plan.operations.some((item) => frozen.get(item.orderLineId)?.subtotalMinor !== item.amountMinor) ||
      (!late && lines.some(({ order }) => order.state !== 'CREATED' && order.state !== 'CANCELLED'))) {
      return { kind: 'review', issue: 'refund-checkout-changed' };
    }

    const { confirmed, next } = evidence;
    const complete = confirmed.length === lines.length;
    const reservations = complete ? (await tx.commerceStockReservation.findMany({ where: { attemptId } })).sort(inventoryOrder) : [];
    if (complete && (reservations.length !== lines.length || reservations.some((reservation) => {
      const line = frozen.get(reservation.orderLineId);
      return !line || reservation.state !== (late ? 'RELEASED' : 'ACTIVE') || line.productId !== reservation.productId ||
        line.variantId !== reservation.variantId || reservation.quantity !== line.quantity;
    }))) return { kind: 'review', issue: 'refund-reservation-changed' };

    if (!await this.ownsLease(tx, plan, leaseId)) return { kind: 'lease-lost' };
    await this.recordConfirmations(tx, plan, confirmed);
    if (complete) {
      if (!late) {
        for (const reservation of reservations) await changeReservedInventory(tx, reservation, -1);
        const released = await tx.commerceStockReservation.updateMany({ where: { attemptId, state: 'ACTIVE' }, data: { state: 'RELEASED' } });
        if (released.count !== reservations.length) throw new Error('Refund reservations changed during completion');
      }
      await tx.commercePaymentAttempt.update({ where: { id: attemptId }, data: {
        state: late ? 'NO_CHARGE' : 'COMPENSATED', reconcileIssue: 'refund-confirmed',
      } });
      await this.complete(tx, attemptId);
      return { kind: 'completed' };
    }
    if (!next) return { kind: 'awaiting-evidence' };
    return this.claimItem(tx, plan, next);
  }

  private async applyHeldReport(tx: Prisma.TransactionClient, plan: Plan, orderId: string, paymentId: string, leaseId: string,
    report: PaymentReport): Promise<ApplyResult> {
    const { attemptId, accountId, operations, attempt: { checkoutId } } = plan;
    const scope = await verifyHeldRefundScope(tx, { attemptId, accountId, checkoutId, orderId, operations });
    if (!scope) return { kind: 'review', issue: 'refund-checkout-changed' };
    const { order, lines, basket } = scope;
    const evidence = inspectRefundReport(checkoutId, paymentId, plan.reason, operations, report, basket, order.state === 'REFUND_PENDING');
    if (evidence.kind !== 'correlated') return { kind: evidence.kind, issue: evidence.reason };
    const { confirmed, next } = evidence;
    if (!await this.ownsLease(tx, plan, leaseId)) return { kind: 'lease-lost' };
    await this.recordConfirmations(tx, plan, confirmed);
    if (confirmed.length === operations.length) {
      const restored = await restoreHeldOrderStock(tx, attemptId, order.vendorId, lines);
      await transitionOrder(tx, orderId, order.stateRevision, { state: 'REFUNDED', source: 'PROVIDER',
        reason: restored ? 'shipment-deadline-refund-verified' : 'shipment-deadline-refund-inventory-review' });
      await this.complete(tx, attemptId, restored ? null : 'refund-inventory-review');
      return { kind: 'completed' };
    }
    if (next) {
      if (order.stateRevision >= 2_147_483_646) return { kind: 'review', issue: 'refund-order-revision-exhausted' };
      return this.claimItem(tx, plan, next);
    }
    const stillInFlight = operations.some(({ state, orderLineId }) =>
      state === 'DISPATCHING' && !confirmed.some((item) => item.orderLineId === orderLineId));
    return { kind: order.state === 'DISPUTED' && !stillInFlight ? 'paused' : 'awaiting-evidence' };
  }

  private async recordConfirmations(tx: Prisma.TransactionClient, { attemptId, accountId }: Plan,
    confirmed: Extract<RefundReport, { kind: 'correlated' }>['confirmed']) {
    for (const { orderLineId, refundId } of confirmed) {
      const updated = await tx.commerceRefundOperation.updateMany({ where: { attemptId, accountId, orderLineId,
        OR: [{ state: 'DISPATCHING' }, { state: 'CONFIRMED', providerRefundId: refundId }] },
        data: { state: 'CONFIRMED', providerRefundId: refundId } });
      if (updated.count !== 1) throw new Error('Refund operation changed during confirmation');
    }
  }

  private async complete(tx: Prisma.TransactionClient, attemptId: string, issue: string | null = null) {
    await tx.commerceRefundPlan.update({ where: { attemptId }, data: {
      completedAt: new Date(), processAfter: null, leaseId: null, leaseUntil: null, issue,
    } });
  }

  private async claimItem(tx: Prisma.TransactionClient, { attemptId, accountId }: Plan, next: PlannedRefundItem): Promise<ApplyResult> {
    const claimed = await tx.commerceRefundOperation.updateMany({ where: { attemptId, accountId, orderLineId: next.orderLineId, state: 'PREPARED' },
      data: { state: 'DISPATCHING' } });
    if (!claimed.count) return { kind: 'awaiting-evidence' };
    await tx.commerceRefundPlan.update({ where: { attemptId }, data: { checks: 0 } });
    return { kind: 'send', item: next };
  }

  private async finish(plan: Plan, leaseId: string, issue: string, delay: number | null, preserveChecks = false) {
    const changed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT attempt_id FROM commerce_refund_plans WHERE attempt_id = ${plan.attemptId} AND account_id = ${plan.accountId}
        AND lease_id = ${leaseId} FOR UPDATE`;
      return tx.$executeRaw`
        UPDATE commerce_refund_plans SET lease_id = NULL, lease_until = NULL, issue = ${issue},
          checks = CASE WHEN ${preserveChecks} THEN GREATEST(0, checks - 1) ELSE checks END,
          process_after = (clock_timestamp() AT TIME ZONE 'UTC') + ${delay}::integer * INTERVAL '1 millisecond'
        WHERE attempt_id = ${plan.attemptId} AND account_id = ${plan.accountId} AND lease_id = ${leaseId}
          AND lease_until > clock_timestamp() AT TIME ZONE 'UTC' AND completed_at IS NULL
      `;
    });
    if (changed && delay === null) this.log.warn({ accountId: plan.accountId, attemptId: plan.attemptId, reason: issue }, 'Sandbox refund requires review.');
  }
}
