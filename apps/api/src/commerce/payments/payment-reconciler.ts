import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CommercePaymentHoldService } from './payment-hold.service';
import { PaymentRefundPreparationService } from './payment-refund-preparation.service';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { type PaymentReconciliationLease } from './payment-transactions';

const POLL_MS = 30_000;
const LEASE_SECONDS = 120;
const MAX_PER_TICK = 4;
const INITIAL_GRACE_MINUTES = 15;
const MAX_CHECKS = 48;
const MAX_AGE_HOURS = 24;
const MAX_RETRY_MS = 30 * 60_000;

interface ClaimedAttempt {
  id: string;
  checks: number;
  wakeVersion: number;
  pastDeadline: boolean;
  lateCharge: boolean;
}

@Injectable()
export class SandboxPaymentReconciler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SandboxPaymentReconciler.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly holds: CommercePaymentHoldService,
    private readonly refunds: PaymentRefundPreparationService,
    private readonly config: AppConfigService,
    @Inject(MARKETPLACE_PAYMENT) private readonly runtime: MarketplaceRuntime | null,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.runtime) return;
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
    if (!this.runtime || this.stopping) return Promise.resolve();
    this.running ??= this.reconcile(this.runtime.accountId).catch(() => {
      this.log.error('Sandbox payment reconciliation could not access its work records.');
    }).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async reconcile(accountId: string) {
    for (let index = 0; index < MAX_PER_TICK && !this.stopping; index++) {
      const leaseId = randomUUID();
      const job = await this.claim(accountId, leaseId);
      if (!job) break;
      if (job.checks > MAX_CHECKS || (job.checks > 1 && job.pastDeadline)) {
        await this.finish(accountId, job, leaseId, 'retry-exhausted', null);
        continue;
      }
      const result = await this.checkPayment(job, { id: leaseId, wakeVersion: job.wakeVersion }).catch(() => null);
      if (result?.kind === 'held' || result?.kind === 'prepared') continue;
      if (result?.kind === 'review') {
        await this.finish(accountId, job, leaseId, result.reason, null);
      } else if (job.checks >= MAX_CHECKS || job.pastDeadline) {
        await this.finish(accountId, job, leaseId, 'retry-exhausted', null);
      } else {
        const delay = Math.min(MAX_RETRY_MS, POLL_MS * 2 ** Math.min(6, job.checks - 1));
        await this.finish(accountId, job, leaseId, result?.reason ?? 'worker-error', delay);
      }
    }
  }

  private async checkPayment(job: ClaimedAttempt, lease: PaymentReconciliationLease) {
    if (job.lateCharge) return this.refunds.prepare(job.id, 'late-charge', lease);
    const hold = await this.holds.accept(job.id, lease);
    if (hold.kind === 'review' && hold.reason === 'non-3ds') return this.refunds.prepare(job.id, 'non-3ds', lease);
    return hold;
  }

  private async claim(accountId: string, leaseId: string) {
    const [job] = await this.prisma.$queryRaw<ClaimedAttempt[]>`
      WITH candidate AS (
        SELECT id FROM commerce_payment_attempts
        WHERE account_id = ${accountId} AND provider_payment_id IS NULL
          AND (state IN ('DISPATCHING', 'AWAITING_BUYER', 'RECONCILING') OR (state = 'NO_CHARGE' AND dispatch_claimed_at IS NOT NULL))
          AND reconcile_after <= statement_timestamp() AT TIME ZONE 'UTC'
          AND (reconcile_lease_until IS NULL OR reconcile_lease_until <= statement_timestamp() AT TIME ZONE 'UTC')
          AND (state IN ('RECONCILING', 'NO_CHARGE') OR reconcile_checks > 0 OR reconcile_wake_version > 0
            OR created_at <= (statement_timestamp() AT TIME ZONE 'UTC') - ${INITIAL_GRACE_MINUTES}::integer * INTERVAL '1 minute')
        ORDER BY reconcile_after, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE commerce_payment_attempts a SET reconcile_lease_id = ${leaseId},
        reconcile_lease_until = (statement_timestamp() AT TIME ZONE 'UTC') + ${LEASE_SECONDS}::integer * INTERVAL '1 second',
        reconcile_checks = a.reconcile_checks + 1
      FROM candidate WHERE a.id = candidate.id
      RETURNING a.id, a.reconcile_wake_version AS "wakeVersion", a.reconcile_checks AS checks,
        a.state = 'NO_CHARGE' AS "lateCharge",
        a.created_at <= (statement_timestamp() AT TIME ZONE 'UTC') - ${MAX_AGE_HOURS}::integer * INTERVAL '1 hour' AS "pastDeadline"
    `;
    return job;
  }

  private async finish(accountId: string, job: ClaimedAttempt, leaseId: string, issue: string, delay: number | null) {
    const parked = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM commerce_payment_attempts
        WHERE id = ${job.id} AND account_id = ${accountId} AND reconcile_lease_id = ${leaseId} FOR UPDATE
      `;
      if (!locked) return false;
      // Check wall time after acquiring the lock, including time spent waiting for an inbox write.
      const [result] = await tx.$queryRaw<{ parked: boolean }[]>`
        UPDATE commerce_payment_attempts SET
          reconcile_lease_id = NULL, reconcile_lease_until = NULL,
          reconcile_after = CASE
            WHEN reconcile_wake_version <> ${job.wakeVersion}::integer THEN reconcile_after
            ELSE (clock_timestamp() AT TIME ZONE 'UTC') + ${delay}::integer * INTERVAL '1 millisecond'
          END,
          reconcile_issue = CASE WHEN reconcile_wake_version = ${job.wakeVersion}::integer THEN ${issue} ELSE NULL END,
          state = CASE WHEN state <> 'NO_CHARGE' AND reconcile_wake_version = ${job.wakeVersion}::integer AND ${delay}::integer IS NULL
            THEN 'RECONCILING'::"CommercePaymentAttemptState" ELSE state END
        WHERE id = ${job.id} AND account_id = ${accountId} AND reconcile_lease_id = ${leaseId}
          AND reconcile_lease_until > clock_timestamp() AT TIME ZONE 'UTC'
          AND provider_payment_id IS NULL AND state IN ('DISPATCHING', 'AWAITING_BUYER', 'RECONCILING', 'NO_CHARGE')
        RETURNING reconcile_after IS NULL AS parked
      `;
      return result?.parked ?? false;
    });
    if (parked) this.log.warn({ accountId, attemptId: job.id, reason: issue }, 'Sandbox payment requires reconciliation review.');
  }
}
