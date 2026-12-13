import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { transitionOrder } from '../order-state';
import { claimOutcomeSelect, recordClaimOutcome } from './claim-settlement-outcome';
import { CLAIM_SETTLEMENT_REFUND } from './claim-settlement-preparation';
import { readClaimSettlementScope } from './claim-settlement-scope';
import { restoreHeldOrderStock, verifyHeldRefundScope } from './held-order-refund';
import { changeReservedInventory, inventoryOrder } from './inventory-counters';
import { type PaymentReport } from './marketplace-provider';
import { NON_SHIPMENT_REFUND, NonShipmentRefundPreparation } from './non-shipment-refund';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { paymentTransaction } from './payment-transactions';
import { inspectClaimRefundReport, inspectHeldNonShipmentReport, inspectRefundReport, type PlannedRefundItem, type RefundReport } from './refund-report';

const POLL_MS = 30_000;
const MAX_CHECKS = 48;
const MAX_RETRY_MS = 30 * 60_000;
const CLAIM_PAUSED = 'claim-refund-paused';
const planSelect = {
  attemptId: true, accountId: true, reason: true, checks: true, activeOrderId: true, activeClaimId: true,
  activeOrder: { select: { state: true, preDisputeState: true } },
  operations: { orderBy: { orderLineId: 'asc' }, select: {
    orderLineId: true, transactionId: true, conversationId: true, amountMinor: true, state: true, providerRefundId: true,
  } },
  attempt: { select: { providerPaymentId: true, conversationId: true, checkoutId: true } },
} satisfies Prisma.CommerceRefundPlanSelect;
type Plan = Prisma.CommerceRefundPlanGetPayload<{ select: typeof planSelect }>;
type ApplyResult = { kind: 'completed' | 'lease-lost' | 'awaiting-evidence' | 'paused' | 'parked' }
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

  async scheduleClaim(claimId: string) {
    const runtime = this.runtime;
    if (!runtime?.checkoutReady || !this.config.sandboxClaimRefundsEnabled || this.stopping) return false;
    const plan = await this.prisma.commerceRefundPlan.findFirst({
      where: { accountId: runtime.accountId, reason: CLAIM_SETTLEMENT_REFUND, activeClaimId: claimId }, select: planSelect,
    });
    if (!plan?.activeOrderId || !plan.attempt.providerPaymentId) return false;
    const orderId = plan.activeOrderId;
    const paymentId = plan.attempt.providerPaymentId;
    return paymentTransaction(this.prisma, async (tx) => {
      const locked = await this.lockPlan(tx, plan, paymentId);
      if (!locked || locked.state !== 'HELD' || locked.completedAt || (locked.issue && locked.issue !== CLAIM_PAUSED)) return false;
      const scope = await readClaimSettlementScope(tx, { attemptId: plan.attemptId, accountId: plan.accountId,
        checkoutId: plan.attempt.checkoutId, orderId, claimId });
      if (!scope?.canSend || !this.config.sandboxClaimRefundsEnabled || this.stopping ||
        scope.active.some(({ state }) => state === 'DISPATCHING') || !scope.active.some(({ state }) => state === 'PREPARED')) return false;
      if (!locked.processAfter) await tx.commerceRefundPlan.update({ where: { attemptId: plan.attemptId }, data: {
        processAfter: new Date(), issue: null, checks: 0,
      } });
      return true;
    });
  }

  async recoverClaimOutcome(claimId: string) {
    const accountId = this.runtime?.accountId;
    if (!accountId) return null;
    return paymentTransaction(this.prisma, async (tx) => {
      const outcome = await tx.commerceClaimSettlementOutcome.findFirst({ where: { claimId, accountId }, select: claimOutcomeSelect });
      if (outcome) return outcome;
      const plan = await tx.commerceRefundPlan.findFirst({
        where: { accountId, reason: CLAIM_SETTLEMENT_REFUND, activeClaimId: claimId }, select: planSelect,
      });
      if (!plan?.activeOrderId || !plan.attempt.providerPaymentId) return null;
      const locked = await this.lockPlan(tx, plan, plan.attempt.providerPaymentId);
      if (locked?.state !== 'HELD' || !locked.completedAt || locked.processAfter || locked.leaseId || locked.leaseUntil) return null;
      const scope = await readClaimSettlementScope(tx, { attemptId: plan.attemptId, accountId,
        checkoutId: plan.attempt.checkoutId, orderId: plan.activeOrderId, claimId });
      return scope ? recordClaimOutcome(tx, scope, plan.attemptId, accountId, locked.completedAt) : null;
    }, true);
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
        SELECT p.attempt_id FROM commerce_refund_plans p
        WHERE p.account_id = ${accountId} AND (p.reason IN ('late-charge', 'non-3ds', ${NON_SHIPMENT_REFUND})
          OR (p.reason = ${CLAIM_SETTLEMENT_REFUND} AND p.active_claim_id IS NOT NULL AND
            (${this.config.sandboxClaimRefundsEnabled} OR EXISTS (
              SELECT 1 FROM commerce_refund_operations o WHERE o.attempt_id = p.attempt_id AND o.account_id = p.account_id
                AND o.claim_settlement_id = p.active_claim_id AND o.state = 'DISPATCHING'
            ))))
          AND p.completed_at IS NULL AND p.process_after <= statement_timestamp() AT TIME ZONE 'UTC'
          AND (p.lease_until IS NULL OR p.lease_until <= statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY p.process_after, p.attempt_id LIMIT 1 FOR UPDATE OF p SKIP LOCKED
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
    if (plan.reason === CLAIM_SETTLEMENT_REFUND && !this.config.sandboxClaimRefundsEnabled &&
      !plan.operations.some(({ state }) => state === 'DISPATCHING')) return this.finish(plan, leaseId, CLAIM_PAUSED, null, true);
    if (plan.reason === NON_SHIPMENT_REFUND && plan.activeOrder?.state === 'DISPUTED' && plan.activeOrder.preDisputeState === 'REFUND_PENDING' &&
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
    if (plan.reason === CLAIM_SETTLEMENT_REFUND && !this.config.sandboxClaimRefundsEnabled) {
      return this.finish(plan, leaseId, 'refund-result-unconfirmed', POLL_MS);
    }
    const sent = await provider.refund({ paymentId, transactionId: item.transactionId, conversationId: item.conversationId, amountMinor: item.amountMinor }).catch(() => null);
    await this.finish(plan, leaseId, sent?.kind === 'ok' ? 'refund-acknowledged' : 'refund-result-unconfirmed', POLL_MS);
  }

  private async ownsLease(db: Pick<Prisma.TransactionClient, '$queryRaw'>, plan: Plan, leaseId: string) {
    const [row] = await db.$queryRaw<{ id: string }[]>`
      SELECT attempt_id AS id FROM commerce_refund_plans WHERE attempt_id = ${plan.attemptId} AND account_id = ${plan.accountId}
        AND reason = ${plan.reason} AND active_order_id IS NOT DISTINCT FROM ${plan.activeOrderId}::text
        AND active_claim_id IS NOT DISTINCT FROM ${plan.activeClaimId}::text
        AND lease_id = ${leaseId} AND lease_until > clock_timestamp() AT TIME ZONE 'UTC'
        AND process_after IS NOT NULL AND completed_at IS NULL
    `;
    return Boolean(row);
  }

  private async lockPlan(tx: Prisma.TransactionClient, plan: Plan, paymentId: string) {
    const { attemptId, accountId, attempt: { checkoutId, conversationId } } = plan;
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const [attempt] = await tx.$queryRaw<{ state: string }[]>`
      SELECT state FROM commerce_payment_attempts WHERE id = ${attemptId} AND account_id = ${accountId}
        AND checkout_id = ${checkoutId} AND conversation_id = ${conversationId} AND provider_payment_id = ${paymentId} FOR UPDATE
    `;
    const [current] = await tx.$queryRaw<{ completedAt: Date | null; processAfter: Date | null; issue: string | null; leaseId: string | null; leaseUntil: Date | null }[]>`
      SELECT completed_at AS "completedAt", process_after AS "processAfter", issue, lease_id AS "leaseId", lease_until AS "leaseUntil" FROM commerce_refund_plans
      WHERE attempt_id = ${attemptId} AND account_id = ${accountId} AND reason = ${plan.reason}
        AND active_order_id IS NOT DISTINCT FROM ${plan.activeOrderId}::text
        AND active_claim_id IS NOT DISTINCT FROM ${plan.activeClaimId}::text FOR UPDATE
    `;
    return current ? { ...current, state: attempt?.state } : null;
  }

  private async applyReport(tx: Prisma.TransactionClient, plan: Plan, paymentId: string, leaseId: string, report: PaymentReport): Promise<ApplyResult> {
    const { attemptId, accountId, attempt: { checkoutId } } = plan;
    const current = await this.lockPlan(tx, plan, paymentId);
    if (!current || !await this.ownsLease(tx, plan, leaseId)) return { kind: 'lease-lost' };
    if (plan.reason === CLAIM_SETTLEMENT_REFUND) {
      if (current.state !== 'HELD' || !plan.activeClaimId || !plan.activeOrderId) return { kind: 'review', issue: 'refund-attempt-changed' };
      return this.applyClaimReport(tx, plan, plan.activeOrderId, plan.activeClaimId, paymentId, leaseId, report);
    }
    if (plan.reason === NON_SHIPMENT_REFUND) {
      if (current.state !== 'HELD' || !plan.activeOrderId) return { kind: 'review', issue: 'refund-attempt-changed' };
      return this.applyHeldReport(tx, plan, plan.activeOrderId, paymentId, leaseId, report);
    }
    const evidence = inspectRefundReport(checkoutId, paymentId, plan.reason, plan.operations, report);
    if (evidence.kind !== 'correlated') return { kind: evidence.kind, issue: evidence.reason };
    const late = plan.reason === 'late-charge';
    if (current.state !== (late ? 'NO_CHARGE' : 'RECONCILING')) return { kind: 'review', issue: 'refund-attempt-changed' };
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
    const { attemptId, accountId, attempt: { checkoutId } } = plan;
    const scope = await verifyHeldRefundScope(tx, { attemptId, accountId, checkoutId, orderId });
    if (!scope) return { kind: 'review', issue: 'refund-checkout-changed' };
    const { order, lines, basket, operations, authorizations, active, historyCompatible } = scope;
    const evidence = inspectHeldNonShipmentReport({ checkoutId, paymentId, basket, operations, authorizations }, report, orderId,
      historyCompatible && order.state === 'REFUND_PENDING');
    if (evidence.kind !== 'correlated') return { kind: evidence.kind, issue: evidence.reason };
    const { confirmed, next } = evidence;
    if (!await this.ownsLease(tx, plan, leaseId)) return { kind: 'lease-lost' };
    await this.recordConfirmations(tx, plan, confirmed);
    if (confirmed.length === active.length) {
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
    const stillInFlight = active.some(({ state, orderLineId }) =>
      state === 'DISPATCHING' && !confirmed.some((item) => item.orderLineId === orderLineId));
    if (!historyCompatible && !stillInFlight) return { kind: 'review', issue: 'refund-sibling-lifecycle-changed' };
    return { kind: order.state === 'DISPUTED' && !stillInFlight ? 'paused' : 'awaiting-evidence' };
  }

  private async applyClaimReport(tx: Prisma.TransactionClient, plan: Plan, orderId: string, claimId: string,
    paymentId: string, leaseId: string, report: PaymentReport): Promise<ApplyResult> {
    const { attemptId, accountId, attempt: { checkoutId } } = plan;
    const scope = await readClaimSettlementScope(tx, { attemptId, accountId, checkoutId, orderId, claimId });
    if (!scope) return { kind: 'review', issue: 'refund-checkout-changed' };
    if (!await this.ownsLease(tx, plan, leaseId)) return { kind: 'lease-lost' };
    const evidence = inspectClaimRefundReport({ checkoutId, paymentId, basket: scope.basket,
      operations: scope.operations, authorizations: [...scope.history, scope.authorization] }, report, claimId);
    if (evidence.kind !== 'correlated') return { kind: evidence.kind, issue: evidence.reason };

    await this.recordConfirmations(tx, plan, evidence.confirmed);
    const verified = new Set(evidence.confirmed.map(({ orderLineId }) => orderLineId));
    if (verified.size === scope.active.length && scope.active.reduce((sum, line) => sum + line.amountMinor, 0n) === scope.authorization.amountMinor) {
      const verifiedAt = new Date();
      if (!await recordClaimOutcome(tx, scope, attemptId, accountId, verifiedAt)) throw new Error('Verified refund outcome is inconsistent');
      await this.complete(tx, attemptId, null, verifiedAt);
      return { kind: 'completed' };
    }
    if (scope.active.some(({ state, orderLineId }) => state === 'DISPATCHING' && !verified.has(orderLineId))) return { kind: 'awaiting-evidence' };
    if (scope.canSend && evidence.next) {
      const leaseLive = await this.ownsLease(tx, plan, leaseId);
      if (this.config.sandboxClaimRefundsEnabled) return leaseLive ? this.claimItem(tx, plan, evidence.next) : { kind: 'awaiting-evidence' };
    }
    if (!scope.canSend || !this.config.sandboxClaimRefundsEnabled) {
      // Clear the schedule with the confirmation. A restart must not reactivate an unsent remainder.
      await tx.commerceRefundPlan.update({ where: { attemptId }, data: {
        issue: CLAIM_PAUSED, processAfter: null, leaseId: null, leaseUntil: null, checks: { decrement: 1 },
      } });
      return { kind: 'parked' };
    }
    return { kind: 'awaiting-evidence' };
  }

  private async recordConfirmations(tx: Prisma.TransactionClient, { attemptId, accountId, activeClaimId }: Plan,
    confirmed: Extract<RefundReport, { kind: 'correlated' }>['confirmed']) {
    for (const { orderLineId, refundId } of confirmed) {
      const updated = await tx.commerceRefundOperation.updateMany({ where: { attemptId, accountId, orderLineId, claimSettlementId: activeClaimId,
        OR: [{ state: 'DISPATCHING' }, { state: 'CONFIRMED', providerRefundId: refundId }] },
        data: { state: 'CONFIRMED', providerRefundId: refundId } });
      if (updated.count !== 1) throw new Error('Refund operation changed during confirmation');
    }
  }

  private async complete(tx: Prisma.TransactionClient, attemptId: string, issue: string | null = null, completedAt = new Date()) {
    await tx.commerceRefundPlan.update({ where: { attemptId }, data: {
      completedAt, processAfter: null, leaseId: null, leaseUntil: null, issue,
    } });
  }

  private async claimItem(tx: Prisma.TransactionClient, { attemptId, accountId, activeClaimId }: Plan, next: PlannedRefundItem): Promise<ApplyResult> {
    const claimed = await tx.commerceRefundOperation.updateMany({ where: { attemptId, accountId, orderLineId: next.orderLineId,
      claimSettlementId: activeClaimId, transactionId: next.transactionId, conversationId: next.conversationId, amountMinor: next.amountMinor, state: 'PREPARED' },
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
