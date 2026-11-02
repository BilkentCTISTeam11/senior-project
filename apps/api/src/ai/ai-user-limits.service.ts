import { Injectable } from '@nestjs/common';
import { AiHttpException } from './ai-http';
import { AiUsageService } from './ai-usage.service';
import type { AiFeature } from './ai.types';

/** A plan's `aiMonthlyCostCapCents` as micro-USD (1 cent = 10 000 micro-USD). */
export const centsToMicroUsd = (cents: number): bigint => BigInt(cents) * 10_000n;

/**
 * Per-user spend bounds, enforced from the ledger (`ai_calls`) because failed attempts cost money without debiting any
 * allowance. Call both methods UNDER the user's AI lease and BEFORE the first provider call, so two parallel requests cannot
 * both pass. Both throw `AiHttpException` (429), which `AiErrorFilter` renders with `Retry-After`.
 *
 *  - {@link assertDailyOperations}: distinct operations per UTC day (AI-04: `AI_DAILY_LIMIT`, AI-05: `AI_DRAFT_LIMIT`).
 *  - {@link assertUserMonthlyBudget}: the user's UTC-month spend (all features) plus a reserve for the call about to start
 *    must stay within the caller's cap (AI-12 F5: the plan's `aiMonthlyCostCapCents`); sits on top of the global
 *    `AI_MONTHLY_BUDGET_USD` the client enforces.
 */
@Injectable()
export class AiUserLimitsService {
  constructor(private readonly usage: AiUsageService) {}

  /**
   * `limit` distinct `operation_id`s with a row of one of `features` since the UTC day start is the most that may already
   * exist; the next one is refused with `429 <code>`, `details.limit`, and `Retry-After` = seconds to the next UTC midnight.
   */
  async assertDailyOperations(
    userId: string,
    features: readonly AiFeature[],
    limit: number,
    code: string,
    now: Date = new Date(),
  ): Promise<void> {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const used = await this.usage.countOperationsSince(userId, features, dayStart);
    if (used < limit) return;
    const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    throw new AiHttpException(
      429, code, 'The daily limit for this AI feature is reached. Try again tomorrow.',
      { limit }, Math.ceil((nextDay - now.getTime()) / 1000),
    );
  }

  /**
   * `429 AI_USER_BUDGET_EXCEEDED` (`details.resetsAt` = start of the next UTC month) when `spent + reserve` exceeds
   * `capMicroUsd` (the plan's `aiMonthlyCostCapCents × 10 000`, read under the lease).
   */
  async assertUserMonthlyBudget(
    userId: string, reserveMicroUsd: bigint | number, capMicroUsd: bigint | number, now: Date = new Date(),
  ): Promise<void> {
    const spent = await this.usage.userMonthlySpendMicroUsd(userId, now);
    if (spent + BigInt(reserveMicroUsd) <= BigInt(capMicroUsd)) return;
    const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    throw new AiHttpException(
      429, 'AI_USER_BUDGET_EXCEEDED', 'Your monthly AI allowance is used up. It renews next month.',
      { resetsAt: resetsAt.toISOString() }, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000),
    );
  }
}
