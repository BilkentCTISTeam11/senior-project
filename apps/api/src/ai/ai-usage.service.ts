import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AI_PRICING_VERSION, aiCostMicroUsd } from './ai-pricing';
import { AiError } from './ai.errors';
import type { AiCallRecord, AiFeature, AiOperationUsage, AiSpendScope } from './ai.types';

/** The UTC calendar month containing `now`, as a `createdAt` range. */
function monthOf(now: Date): { gte: Date; lt: Date } {
  return { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Sum of billed cost in the UTC calendar month containing `now`. Rows with unknown usage carry a conservative estimate when the
   * call may have been billed (aborts, timeouts). Without a scope it sums every row (the whole-app figure of the admin costs page);
   * OC-04: `{ features }` sums only those features, `{ exceptFeatures }` every other feature (D2: the existing features are
   * checked against `{ exceptFeatures: AI_CAPTURE_FEATURES }`, which equals the unscoped sum while the ledger holds no capture row).
   */
  async monthlySpendMicroUsd(now?: Date): Promise<bigint>;
  async monthlySpendMicroUsd(scope: AiSpendScope, now?: Date): Promise<bigint>;
  async monthlySpendMicroUsd(scopeOrNow?: AiSpendScope | Date, at?: Date): Promise<bigint> {
    const scope = scopeOrNow instanceof Date ? undefined : scopeOrNow;
    const now = (scopeOrNow instanceof Date ? scopeOrNow : at) ?? new Date();
    try {
      const feature = !scope ? undefined : 'features' in scope ? { in: [...scope.features] } : { notIn: [...scope.exceptFeatures] };
      const sum = await this.prisma.aiCall.aggregate({
        _sum: { costMicroUsd: true },
        where: { ...(feature ? { feature } : {}), createdAt: monthOf(now) },
      });
      return sum._sum.costMicroUsd ?? 0n;
    } catch {
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', reason: 'monthly_spend_read' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  /**
   * OC-04: one vendor's billed cost over the given features in the UTC calendar month containing `now` (the per-vendor capture
   * ceiling). Rows recorded detached (a vendor that no longer exists) are not seen here, only in the feature-wide sum.
   */
  async vendorMonthlySpendMicroUsd(vendorId: string, features: readonly AiFeature[], now: Date = new Date()): Promise<bigint> {
    try {
      const sum = await this.prisma.aiCall.aggregate({
        _sum: { costMicroUsd: true },
        where: { vendorId, feature: { in: [...features] }, createdAt: monthOf(now) },
      });
      return sum._sum.costMicroUsd ?? 0n;
    } catch {
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', reason: 'vendor_monthly_spend_read' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  /** The ledger rows of one operation (a whole proposal), oldest first, and their summed cost. Unknown usage stays null. */
  async operationUsage(operationId: string): Promise<AiOperationUsage> {
    try {
      const rows = await this.prisma.aiCall.findMany({
        where: { operationId },
        orderBy: { createdAt: 'asc' },
        select: {
          feature: true, outcome: true, inputTokens: true, outputTokens: true,
          cacheReadTokens: true, cacheWriteTokens: true, costMicroUsd: true, durationMs: true,
        },
      });
      const sum = (pick: (r: (typeof rows)[number]) => number | null) => rows.reduce((total, r) => total + (pick(r) ?? 0), 0);
      return {
        rows,
        calls: rows.length,
        inputTokens: sum((r) => r.inputTokens),
        outputTokens: sum((r) => r.outputTokens),
        cacheReadTokens: sum((r) => r.cacheReadTokens),
        cacheWriteTokens: sum((r) => r.cacheWriteTokens),
        costMicroUsd: rows.reduce((total, r) => total + (r.costMicroUsd ?? 0n), 0n),
        durationMs: sum((r) => r.durationMs),
      };
    } catch {
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', reason: 'operation_usage_read' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  /** Number of distinct operations (proposals, drafts) of one user with a ledger row of the given features since `since`. */
  async countOperationsSince(userId: string, features: readonly AiFeature[], since: Date): Promise<number> {
    try {
      const groups = await this.prisma.aiCall.groupBy({
        by: ['operationId'],
        where: { userId, feature: { in: [...features] }, createdAt: { gte: since } },
      });
      return groups.length;
    } catch {
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', reason: 'operation_count_read' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  /** Sum of one user's billed cost, all features, in the UTC calendar month containing `now`. Aborted and timed-out calls count at their conservative estimate. */
  async userMonthlySpendMicroUsd(userId: string, now: Date = new Date()): Promise<bigint> {
    try {
      const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const sum = await this.prisma.aiCall.aggregate({
        _sum: { costMicroUsd: true },
        where: { userId, createdAt: { gte: from, lt: to } },
      });
      return sum._sum.costMicroUsd ?? 0n;
    } catch {
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', reason: 'user_monthly_spend_read' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  async record(call: AiCallRecord): Promise<string> {
    try {
      return await this.insert(call, call.userId, call.vendorId);
    } catch (error) {
      // N-5: the user/vendor was deleted between the paid call and its accounting row. Both FKs are SET NULL, so keep the
      // cost row, detached, rather than losing the spend.
      if (this.isForeignKeyViolation(error) && (call.userId || call.vendorId)) {
        try {
          return await this.insert(call, undefined, undefined);
        } catch {
          // fall through to the sanitized failure
        }
      }
      // Never serialize a Prisma/provider error: it can contain input or credentials.
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', operationId: call.operationId });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  private isForeignKeyViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2003';
  }

  private async insert(call: AiCallRecord, userId: string | undefined, vendorId: string | undefined): Promise<string> {
    const row = await this.prisma.aiCall.create({
      data: {
        operationId: call.operationId, userId, vendorId,
        feature: call.feature, model: call.model,
        inputTokens: call.usage?.inputTokens ?? null,
        outputTokens: call.usage?.outputTokens ?? null,
        cacheReadTokens: call.usage?.cacheReadTokens ?? null,
        cacheWriteTokens: call.usage?.cacheWriteTokens ?? null,
        costMicroUsd: call.usage ? aiCostMicroUsd(call.model, call.usage) : (call.estimatedCostMicroUsd ?? null),
        stopReason: call.stopReason, outcome: call.outcome, durationMs: call.durationMs,
        pricingVersion: AI_PRICING_VERSION,
      },
      select: { id: true },
    });
    return row.id;
  }
}
