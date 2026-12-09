import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import {
  CreditBucket, CreditLedgerKind, CreditOperationStatus, PlanAudience, PlanPeriod, type CreditOperation, type PlanDefinition, type Prisma, Role,
  SubscriptionStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { nextUtcMonth, utcMonth, withUserLock } from '../entitlements/user-lock';
import { AI_MODES, CREDIT_COSTS, JOB_MODES, type AiMode, type CreditJob } from './catalogue';
import { annualRefundMinor, annualTermEnd, perCreditPriceE4, refundQuoteOnly, remainingAnnualMonths, spendSplit } from './rules';

/** S6 §4.3: the user's credit pool, computed from the ledger (no cached balance). */
export interface CreditBalance {
  /** The plan's monthly bucket for the current UTC calendar month; it never rolls over and a plan switch never refills it. */
  plan: { limit: number; used: number; remaining: number; periodStart: Date; periodEnd: Date };
  promo: number;
  addon: number;
  /** plan.remaining + promo + addon: what the user can spend now. */
  total: number;
}

/** What `assertCanSpend` needs from the entitlements (kept structural so a read entitlement object passes as is). */
export interface SpendCheck {
  modes: readonly string[];
  credits: { total: number };
}

export interface SpendRequest {
  job: CreditJob;
  mode: AiMode;
  /** Idempotency key, unique per user (`proposal:<requestKey>`, `chat:<operationId>`); a repeat never charges again. */
  operationKey: string;
}

/** Refund figure for a cancellation while payments are off: display and audit only, no money moves (S6 §4.6, §4.9). */
export interface RefundQuote {
  currency: 'USD';
  perCreditE4: number;
  unusedPlanCredits: number;
  refundMinor: number;
  moneyMoves: false;
}

export class CreditsExhaustedException extends ForbiddenException {
  constructor(needed: number, total: number) {
    super({ code: 'CREDITS_EXHAUSTED', needed, total, message: 'Your credits are used up. Compare plans to continue.' });
  }
}

type PlanRow = PlanDefinition;

/** `customer` = an END_USER account; `subscriptionId` = its active subscription (null: legacy account or not a customer). */
export interface ResolvedPlan {
  plan: PlanRow;
  customer: boolean;
  subscriptionId: string | null;
  subscriptionPeriod: { startedAt: Date; expiresAt: Date | null } | null;
}

/**
 * S6 §4.3 — end-user credits: one monthly pool spent per job and mode (billing/catalogue.ts), plus promo and add-on buckets.
 *
 * - Balance: plan remaining = plan.monthlyCredits − PLAN-bucket SPEND/REFUND deltas whose `period_start` is the current UTC
 *   month (summed by user, so across every subscription the user had this month: a plan switch never refills); promo / add-on
 *   = the sum of that bucket. Nothing is cached.
 * - Spend and refund run under the per-user lock (`entitlements/user-lock.ts`, see the lock order there), inside the caller's
 *   transaction when one is passed, so the charge commits or rolls back with the caller's own writes.
 * - Customers only: vendor and admin accounts read the default plan with a zero balance and can never spend.
 */
@Injectable()
export class CreditsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The user's balance; resolves the plan (active subscription, else the default END_USER plan) itself. */
  async balance(userId: string, db: Prisma.TransactionClient = this.prisma, now = new Date()): Promise<CreditBalance> {
    const { plan, customer } = await this.planOf(userId, db);
    return this.balanceFor(userId, customer ? plan.monthlyCredits : null, db, now);
  }

  /** `monthlyCredits` null = a non-customer account: an empty, unspendable balance. */
  async balanceFor(userId: string, monthlyCredits: number | null, db: Prisma.TransactionClient, now = new Date()): Promise<CreditBalance> {
    const periodStart = utcMonth(now);
    const periodEnd = nextUtcMonth(now);
    if (monthlyCredits === null) {
      return { plan: { limit: 0, used: 0, remaining: 0, periodStart, periodEnd }, promo: 0, addon: 0, total: 0 };
    }
    const [planSum, buckets] = await Promise.all([
      db.creditLedgerEntry.aggregate({
        where: { userId, bucket: CreditBucket.PLAN, kind: { in: [CreditLedgerKind.SPEND, CreditLedgerKind.REFUND] }, periodStart },
        _sum: { delta: true },
      }),
      db.creditLedgerEntry.groupBy({
        by: ['bucket'],
        where: { userId, bucket: { in: [CreditBucket.PROMO, CreditBucket.ADDON] } },
        _sum: { delta: true },
      }),
    ]);
    const used = Math.max(0, -(planSum._sum.delta ?? 0));
    const remaining = Math.max(0, monthlyCredits - used);
    const of = (bucket: CreditBucket) => Math.max(0, buckets.find((b) => b.bucket === bucket)?._sum.delta ?? 0);
    const promo = of(CreditBucket.PROMO);
    const addon = of(CreditBucket.ADDON);
    return { plan: { limit: monthlyCredits, used, remaining, periodStart, periodEnd }, promo, addon, total: remaining + promo + addon };
  }

  /**
   * The pre-check (before a paid job starts, and again under the lease). A mode no pipeline can run answers MODE_UNAVAILABLE
   * first (an upgrade would not help), then a mode outside the plan MODE_NOT_IN_PLAN, then a pool below the job's price
   * CREDITS_EXHAUSTED.
   */
  assertCanSpend(ent: SpendCheck, job: CreditJob, mode: AiMode): void {
    this.assertMode(ent.modes, job, mode);
    const needed = CREDIT_COSTS[job][mode];
    if (ent.credits.total < needed) throw new CreditsExhaustedException(needed, ent.credits.total);
  }

  /** The price of one job in a mode (owner's table). */
  cost(job: CreditJob, mode: AiMode): number {
    return CREDIT_COSTS[job][mode];
  }

  /**
   * Charge one job. Under the user lock: an operation already recorded under `operationKey` is returned with `charged: false`
   * (a retry never charges again, in any bucket); otherwise the header row is written first, then one ledger row per non-zero
   * bucket in the order PLAN → PROMO → ADDON. PLAN rows carry the current UTC month as `period_start`. Throws
   * CREDITS_EXHAUSTED (nothing written: the throw leaves the transaction) when the pool cannot pay.
   */
  async spend(userId: string, request: SpendRequest, db: Prisma.TransactionClient = this.prisma): Promise<{ operation: CreditOperation; charged: boolean }> {
    this.assertKey(request.operationKey);
    return withUserLock(this.prisma, userId, db, async (tx) => {
      const existing = await tx.creditOperation.findUnique({ where: { userId_operationKey: { userId, operationKey: request.operationKey } } });
      if (existing) return { operation: existing, charged: false };
      // One post-lock timestamp for the balance month and the PLAN rows' period.
      const now = new Date();
      const { plan, customer } = await this.planOf(userId, tx);
      if (!customer) throw new ForbiddenException({ code: 'FEATURE_NOT_IN_PLAN', action: request.job, message: 'This feature is available on paid plans.' });
      this.assertMode(plan.modes, request.job, request.mode);
      const cost = CREDIT_COSTS[request.job][request.mode];
      const balance = await this.balanceFor(userId, plan.monthlyCredits, tx, now);
      const split = spendSplit({ cost, plan: balance.plan.remaining, promo: balance.promo, addon: balance.addon });
      if (!split) throw new CreditsExhaustedException(cost, balance.total);
      // The header first: the unique (user_id, operation_key) is the replay guard; the user lock serialises every spend of
      // this user, so the lookup above cannot race another insert of the same key.
      const operation = await tx.creditOperation.create({
        data: { userId, operationKey: request.operationKey, job: request.job, mode: request.mode, cost, status: CreditOperationStatus.SPENT, createdAt: now },
      });
      const periodStart = utcMonth(now);
      const rows: Prisma.CreditLedgerEntryCreateManyInput[] = [
        { bucket: CreditBucket.PLAN, amount: split.plan, periodStart },
        { bucket: CreditBucket.PROMO, amount: split.promo, periodStart: null },
        { bucket: CreditBucket.ADDON, amount: split.addon, periodStart: null },
      ].filter((r) => r.amount > 0).map((r) => ({
        userId, operationId: operation.id, bucket: r.bucket, delta: -r.amount, kind: CreditLedgerKind.SPEND, periodStart: r.periodStart, createdAt: now,
      }));
      if (rows.length) await tx.creditLedgerEntry.createMany({ data: rows });
      return { operation, charged: true };
    });
  }

  /**
   * Undo one charge: the header goes SPENT → REFUNDED and every SPEND row gets a reversing REFUND row in the same bucket with
   * the ORIGINAL `period_start` (a refund lands in the month it was spent in, never in the current one). Idempotent: an
   * unknown key or an operation already refunded changes nothing (`refunded: false`).
   */
  async refund(userId: string, operationKey: string, db: Prisma.TransactionClient = this.prisma): Promise<{ refunded: boolean }> {
    this.assertKey(operationKey);
    return withUserLock(this.prisma, userId, db, async (tx) => {
      const operation = await tx.creditOperation.findUnique({ where: { userId_operationKey: { userId, operationKey } } });
      if (!operation || operation.status !== CreditOperationStatus.SPENT) return { refunded: false };
      const claimed = await tx.creditOperation.updateMany({
        where: { id: operation.id, status: CreditOperationStatus.SPENT },
        data: { status: CreditOperationStatus.REFUNDED },
      });
      if (claimed.count !== 1) return { refunded: false };
      const spent = await tx.creditLedgerEntry.findMany({ where: { operationId: operation.id, kind: CreditLedgerKind.SPEND } });
      const now = new Date();
      if (spent.length) {
        await tx.creditLedgerEntry.createMany({
          data: spent.map((row) => ({
            userId, operationId: operation.id, bucket: row.bucket, delta: -row.delta, kind: CreditLedgerKind.REFUND, periodStart: row.periodStart, createdAt: now,
          })),
        });
      }
      return { refunded: true };
    });
  }

  /**
   * S6 §4.6 / §4.9: a display-only quote for unused PLAN credits and prepaid full months of an annual term.
   */
  refundQuote(
    plan: Pick<PlanRow, 'priceUsdCents' | 'monthlyCredits' | 'period'>,
    unusedPlanCredits: number,
    term: ResolvedPlan['subscriptionPeriod'],
    now: Date,
  ): RefundQuote | null {
    const price = plan.priceUsdCents;
    if (!price || price <= 0 || plan.period === PlanPeriod.NONE) return null;
    if (plan.period === PlanPeriod.MONTHLY && plan.monthlyCredits <= 0) return null;
    const perCreditE4 = plan.monthlyCredits > 0 ? perCreditPriceE4({
      priceMinor: price, monthlyCredits: plan.monthlyCredits, period: plan.period,
    }) : 0;
    const expiry = plan.period === PlanPeriod.ANNUAL && term ? term.expiresAt ?? annualTermEnd(term.startedAt) : null;
    const creditMonthCovered = !expiry || (term && term.startedAt <= now && expiry > utcMonth(now));
    const credits = creditMonthCovered ? Math.max(0, unusedPlanCredits) : 0;
    const quote = refundQuoteOnly({ perCreditE4, unusedPlanCredits: credits });
    if (!expiry || !term) return { currency: 'USD', ...quote };
    const remainingMonths = term.startedAt <= now ? remainingAnnualMonths(now, expiry) : 0;
    return {
      currency: 'USD',
      ...quote,
      refundMinor: annualRefundMinor({ priceMinor: price, remainingMonths, currentMonthMinor: quote.refundMinor }),
    };
  }

  /**
   * The one plan resolution for entitlements, credits and chat: the active subscription's END_USER plan, else the default
   * END_USER plan (legacy accounts without a subscription, and vendor/admin accounts, which are never customers).
   */
  async planOf(userId: string, db: Prisma.TransactionClient): Promise<ResolvedPlan> {
    const [user, sub] = await Promise.all([
      db.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } }),
      db.userSubscription.findFirst({
        where: { userId, status: SubscriptionStatus.ACTIVE },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        include: { plan: true },
      }),
    ]);
    const customer = user.role === Role.END_USER;
    if (customer && sub && sub.plan.audience === PlanAudience.END_USER) {
      return {
        plan: sub.plan, customer, subscriptionId: sub.id,
        subscriptionPeriod: { startedAt: sub.startedAt, expiresAt: sub.expiresAt },
      };
    }
    const plan = await db.planDefinition.findFirstOrThrow({
      where: { audience: PlanAudience.END_USER, isDefault: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { plan, customer, subscriptionId: null, subscriptionPeriod: null };
  }

  private assertMode(planModes: readonly string[], job: CreditJob, mode: AiMode): void {
    if (!(AI_MODES as readonly string[]).includes(mode) || !JOB_MODES[job].includes(mode)) {
      throw new BadRequestException({ code: 'MODE_UNAVAILABLE', job, mode, message: 'This mode is not available for this job yet.' });
    }
    if (!planModes.includes(mode)) {
      throw new ForbiddenException({ code: 'MODE_NOT_IN_PLAN', job, mode, message: 'This mode is available on paid plans.' });
    }
  }

  private assertKey(operationKey: string): void {
    if (typeof operationKey !== 'string' || operationKey.length < 1 || operationKey.length > 200) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Invalid credit operation key.' });
    }
  }
}
