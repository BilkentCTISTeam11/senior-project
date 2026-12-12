import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { type CommerceOrderState, type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { type PaymentReport } from './marketplace-provider';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { paymentTransaction } from './payment-transactions';
import { readPayoutBasket } from './payout-execution-scope';
import { lockPayoutSeller, PayoutPreparationService } from './payout-preparation.service';
import { inspectPayoutReport } from './payout-report';

const pollMs = 30_000;
const maxChecks = 48;
type Job = { orderId: string; accountId: string; attemptId: string; leaseId: string; confirmedRevision: number;
  disputeRevision: number | null; checks: number; attempt: { checkoutId: string; providerPaymentId: string | null; conversationId: string } };
type Finish = { kind: 'finish'; status: 'APPROVED' | 'STOPPED' | 'REVOKED' | 'REVIEW'; issue?: string };
type Result = Finish | { kind: 'pending' | 'paused'; issue: string } | { kind: 'lost' }
  | { kind: 'send'; action: 'approve' | 'disapprove'; transactionId: string; conversationId: string };

@Injectable()
export class SandboxPayoutWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SandboxPayoutWorker.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;
  private scanAfter = '';

  constructor(private readonly prisma: PrismaService, private readonly config: AppConfigService,
    private readonly preparation: PayoutPreparationService,
    @Inject(MARKETPLACE_PAYMENT) private readonly runtime: MarketplaceRuntime | null) {}

  onApplicationBootstrap() {
    if (this.config.isTest || !this.runtime?.checkoutReady) return;
    this.timer = setInterval(() => void this.tick(), pollMs);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }

  tick(): Promise<void> {
    if (!this.runtime?.checkoutReady || this.stopping) return Promise.resolve();
    this.running ??= this.run(this.runtime).catch(() => {
      this.log.error('Sandbox payout processing could not access its work records.');
    }).finally(() => { this.running = undefined; });
    return this.running;
  }

  private get releasesEnabled() {
    return this.config.sandboxPayoutEnabled;
  }

  private async bookNext(runtime: MarketplaceRuntime) {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM commerce_orders o LEFT JOIN commerce_payout_plans p ON p.order_id = o.id
      WHERE o.state = 'CONFIRMED' AND o.id > ${this.scanAfter}
        AND EXISTS (SELECT 1 FROM commerce_payment_attempts a WHERE a.checkout_id = o.checkout_id
          AND a.account_id = ${runtime.accountId} AND a.state = 'HELD')
        AND (p.order_id IS NULL OR (p.account_id = ${runtime.accountId} AND p.confirmed_revision = o.state_revision
          AND p.process_after IS NULL AND p.finished_as IS NULL))
      ORDER BY o.id LIMIT 12
    `;
    for (const { id } of rows) {
      if (this.stopping || !this.releasesEnabled) return;
      this.scanAfter = id;
      if (await this.preparation.prepare(id, runtime, true)) return;
    }
    if (rows.length < 12) this.scanAfter = '';
  }

  private async run(runtime: MarketplaceRuntime) {
    if (this.releasesEnabled) await this.bookNext(runtime).catch(() => {
      this.log.warn('Sandbox payout booking could not check eligible orders.');
    });
    for (let count = 0; count < 4 && !this.stopping; count++) {
      const job = await this.claim(runtime.accountId);
      if (!job) break;
      await this.process(job, runtime);
    }
  }

  private async claim(accountId: string): Promise<Job | null> {
    const leaseId = randomUUID();
    const [claim] = await this.prisma.$queryRaw<{ orderId: string }[]>`
      WITH candidate AS (
        SELECT p.order_id, d.sequence AS dispute
        FROM commerce_payout_plans p
        LEFT JOIN LATERAL (
          SELECT e.sequence FROM commerce_order_events e
          WHERE e.order_id = p.order_id AND p.dispute_revision IS NULL AND e.sequence > p.confirmed_revision AND e.state = 'DISPUTED'
          ORDER BY e.sequence LIMIT 1
        ) d ON true
        WHERE p.account_id = ${accountId}
          AND (p.lease_until IS NULL OR p.lease_until <= statement_timestamp() AT TIME ZONE 'UTC')
          AND (p.process_after <= statement_timestamp() AT TIME ZONE 'UTC' OR (d.sequence IS NOT NULL AND EXISTS (
            SELECT 1 FROM commerce_payout_operations o WHERE o.order_id = p.order_id AND o.state <> 'PREPARED'
          )))
        ORDER BY (d.sequence IS NULL), p.process_after ASC NULLS LAST, p.order_id LIMIT 1 FOR UPDATE OF p SKIP LOCKED
      )
      UPDATE commerce_payout_plans p SET dispute_revision = COALESCE(p.dispute_revision, candidate.dispute),
        finished_as = NULL, process_after = (statement_timestamp() AT TIME ZONE 'UTC'),
        lease_id = ${leaseId}, lease_until = (statement_timestamp() AT TIME ZONE 'UTC') + INTERVAL '2 minutes',
        checks = CASE WHEN candidate.dispute IS NULL THEN p.checks + 1 ELSE 1 END
      FROM candidate WHERE p.order_id = candidate.order_id RETURNING p.order_id AS "orderId"
    `;
    if (!claim) return null;
    const plan = await this.prisma.commercePayoutPlan.findFirst({
      where: { orderId: claim.orderId, accountId, leaseId },
      select: { orderId: true, accountId: true, attemptId: true, confirmedRevision: true, disputeRevision: true, checks: true,
        attempt: { select: { checkoutId: true, providerPaymentId: true, conversationId: true } },
      },
    });
    return plan && { ...plan, leaseId };
  }

  private async process(job: Job, runtime: MarketplaceRuntime) {
    const { providerPaymentId: paymentId, conversationId } = job.attempt;
    if (!paymentId || job.checks > maxChecks) {
      return this.finish(job, 'REVIEW', paymentId ? 'report-retry-exhausted' : 'missing-payment-reference', null);
    }
    const response = await runtime.provider.report({ paymentId, conversationId }).catch(() => null);
    const delay = Math.min(30 * 60_000, pollMs * 2 ** Math.min(6, job.checks - 1));
    if (response?.kind !== 'ok') return this.finish(job, null, 'report-unavailable', delay);
    let result: Result;
    try {
      result = await paymentTransaction(this.prisma, (tx) => this.applyReport(tx, job, runtime, paymentId, response.value));
    } catch {
      return this.finish(job, null, 'payout-storage-retry', delay);
    }
    if (result.kind === 'finish') return this.finish(job, result.status, result.issue ?? null, null);
    if (result.kind === 'pending') return this.finish(job, null, result.issue, delay);
    if (result.kind === 'paused') return this.finish(job, null, result.issue, pollMs, true);
    if (result.kind !== 'send' || !await this.ownsLease(this.prisma, job)) return;
    const sent = await runtime.provider[result.action]({ transactionId: result.transactionId, conversationId: result.conversationId }).catch(() => null);
    await this.finish(job, null, sent?.kind === 'ok' ? 'action-acknowledged' : 'action-result-unconfirmed', pollMs);
  }

  private async ownsLease(db: Pick<Prisma.TransactionClient, '$queryRaw'>, job: Job) {
    const [row] = await db.$queryRaw<{ orderId: string }[]>`
      SELECT order_id AS "orderId" FROM commerce_payout_plans WHERE order_id = ${job.orderId} AND account_id = ${job.accountId}
        AND lease_id = ${job.leaseId} AND lease_until > clock_timestamp() AT TIME ZONE 'UTC' AND finished_as IS NULL
    `;
    return Boolean(row);
  }

  private async applyReport(tx: Prisma.TransactionClient, job: Job, runtime: MarketplaceRuntime, paymentId: string, report: PaymentReport): Promise<Result> {
    const { orderId, accountId, attemptId, confirmedRevision, attempt: { checkoutId, conversationId } } = job;
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const [attempt] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM commerce_payment_attempts WHERE id = ${attemptId} AND account_id = ${accountId} AND checkout_id = ${checkoutId}
        AND conversation_id = ${conversationId} AND provider_payment_id = ${paymentId} AND state = 'HELD' FOR UPDATE
    `;
    await tx.$queryRaw`SELECT order_id FROM commerce_payout_plans WHERE order_id = ${orderId} AND account_id = ${accountId} FOR UPDATE`;
    if (!await this.ownsLease(tx, job)) return { kind: 'lost' };
    if (!attempt) return { kind: 'finish', status: 'REVIEW', issue: 'held-attempt-changed' };
    const candidate = await tx.commerceOrder.findUnique({ where: { id: orderId }, select: { vendorId: true } });
    const digest = candidate?.vendorId && this.releasesEnabled ? await lockPayoutSeller(tx, candidate.vendorId, runtime) : null;
    const [order] = await tx.$queryRaw<{ state: CommerceOrderState; revision: number; vendorId: string | null }[]>`
      SELECT state, state_revision AS revision, vendor_id AS "vendorId" FROM commerce_orders
      WHERE id = ${orderId} AND checkout_id = ${checkoutId} FOR UPDATE
    `;
    if (!order) return { kind: 'finish', status: 'REVIEW', issue: 'payout-order-missing' };
    const dispute = await tx.commerceOrderEvent.findFirst({
      where: { orderId, sequence: { gt: confirmedRevision }, state: 'DISPUTED' }, orderBy: { sequence: 'asc' }, select: { sequence: true },
    });
    if (dispute && job.disputeRevision === null) {
      await tx.commercePayoutPlan.update({ where: { orderId }, data: { disputeRevision: dispute.sequence } });
    }
    const scope = await readPayoutBasket(tx, accountId, attemptId, checkoutId, orderId, order.vendorId === candidate?.vendorId ? digest : null);
    if (!scope) return { kind: 'finish', status: 'REVIEW', issue: 'payout-scope-changed' };
    const orderChanged = scope.claimFenced || Boolean(dispute || job.disputeRevision) || order.state !== 'CONFIRMED' || order.revision !== confirmedRevision;

    const evidence = inspectPayoutReport({ ...scope, checkoutId, paymentId }, report);
    if (evidence.kind !== 'correlated') {
      return evidence.kind === 'pending' ? { kind: 'pending', issue: 'report-incomplete' }
        : { kind: 'finish', status: 'REVIEW', issue: 'report-conflict' };
    }
    if (!await this.ownsLease(tx, job)) return { kind: 'lost' };
    const observations = new Map(evidence.lines.map((line) => [line.orderLineId, line.status]));
    const operations = scope.payoutOperations.filter((item) => item.orderId === orderId);
    for (const item of operations) {
      if (item.state === 'APPROVAL_DISPATCHING' && observations.get(item.orderLineId) === 'approved') {
        await tx.commercePayoutOperation.update({ where: { orderLineId: item.orderLineId }, data: { state: 'APPROVED', approvedAt: new Date() } });
        item.state = 'APPROVED';
      }
      if (item.state === 'REVOCATION_DISPATCHING' && observations.get(item.orderLineId) === 'held') {
        await tx.commercePayoutOperation.update({ where: { orderLineId: item.orderLineId }, data: { state: 'REVOKED', revokedAt: new Date() } });
        item.state = 'REVOKED';
      }
    }

    if (orderChanged) {
      const approved = operations.find((item) => item.state === 'APPROVED');
      if (approved && !operations.some((item) => item.state === 'REVOCATION_DISPATCHING')) {
        return this.markDispatch(tx, job, approved, 'disapprove');
      }
      if (operations.some((item) => item.state === 'APPROVAL_DISPATCHING' || item.state === 'REVOCATION_DISPATCHING')) {
        return { kind: 'pending', issue: 'disputed-action-unconfirmed' };
      }
      return { kind: 'finish', status: operations.some((item) => item.state === 'REVOKED') ? 'REVOKED' : 'STOPPED' };
    }
    if (operations.every((item) => item.state === 'APPROVED')) return { kind: 'finish', status: 'APPROVED' };
    if (operations.some((item) => item.state === 'APPROVAL_DISPATCHING')) return { kind: 'pending', issue: 'approval-unconfirmed' };
    const ready = operations.find((item) => item.state === 'PREPARED');
    if (!ready) return { kind: 'finish', status: 'REVIEW', issue: 'payout-operation-state' };
    if (!this.releasesEnabled) return { kind: 'paused', issue: 'payout-disabled' };
    if (!scope.sellerMatches) return { kind: 'finish', status: 'REVIEW', issue: 'seller-identity-changed' };
    return this.markDispatch(tx, job, ready, 'approve');
  }

  private async markDispatch(tx: Prisma.TransactionClient, job: Job,
    item: { orderLineId: string; transactionId: string; approvalKey: string; revocationKey: string }, action: 'approve' | 'disapprove'): Promise<Result> {
    const approval = action === 'approve';
    const updated = await tx.commercePayoutOperation.updateMany({
      where: { orderId: job.orderId, orderLineId: item.orderLineId, accountId: job.accountId, state: approval ? 'PREPARED' : 'APPROVED' },
      data: { state: approval ? 'APPROVAL_DISPATCHING' : 'REVOCATION_DISPATCHING' },
    });
    if (updated.count !== 1) return { kind: 'lost' };
    await tx.commercePayoutPlan.update({ where: { orderId: job.orderId }, data: { checks: 0 } });
    return { kind: 'send', action, transactionId: item.transactionId, conversationId: approval ? item.approvalKey : item.revocationKey };
  }

  private async finish(job: Job, status: Finish['status'] | null, issue: string | null, delay: number | null, preserveChecks = false) {
    const changed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT order_id FROM commerce_payout_plans WHERE order_id = ${job.orderId} AND account_id = ${job.accountId}
          AND lease_id = ${job.leaseId} FOR UPDATE
      `;
      return tx.$executeRaw`
        UPDATE commerce_payout_plans SET lease_id = NULL, lease_until = NULL, finished_as = ${status}, issue = ${issue},
          process_after = (clock_timestamp() AT TIME ZONE 'UTC') + ${delay}::integer * INTERVAL '1 millisecond',
          checks = CASE WHEN ${preserveChecks} THEN GREATEST(0, checks - 1) ELSE checks END
        WHERE order_id = ${job.orderId} AND account_id = ${job.accountId} AND lease_id = ${job.leaseId}
          AND lease_until > clock_timestamp() AT TIME ZONE 'UTC'
      `;
    });
    if (changed && status === 'REVIEW') this.log.warn({ orderId: job.orderId, reason: issue }, 'Sandbox payout requires review.');
  }
}
