import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AI_PRICING_VERSION, aiCostMicroUsd } from './ai-pricing';
import { AiError } from './ai.errors';
import type { AiCallRecord } from './ai.types';

@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);
  constructor(private readonly prisma: PrismaService) {}

  /** Sum of billed cost in the UTC calendar month containing `now`. Rows with unknown usage (null) add nothing. */
  async monthlySpendMicroUsd(now: Date = new Date()): Promise<bigint> {
    try {
      const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const sum = await this.prisma.aiCall.aggregate({
        _sum: { costMicroUsd: true },
        where: { createdAt: { gte: from, lt: to } },
      });
      return sum._sum.costMicroUsd ?? 0n;
    } catch {
      this.logger.error({ code: 'AI_ACCOUNTING_FAILED', reason: 'monthly_spend_read' });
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
        costMicroUsd: call.usage ? aiCostMicroUsd(call.model, call.usage) : null,
        stopReason: call.stopReason, outcome: call.outcome, durationMs: call.durationMs,
        pricingVersion: AI_PRICING_VERSION,
      },
      select: { id: true },
    });
    return row.id;
  }
}
