import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { CHAT_TURN_COST_CAP_MICRO_USD, CREDIT_COSTS } from '../../billing/catalogue';
import { CreditsExhaustedException, CreditsService } from '../../billing/credits.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AiUsageService } from '../ai-usage.service';
import { centsToMicroUsd } from '../ai-user-limits.service';
import type { CreditOperationStatus } from '../../generated/prisma/client';
import { ChatError, type ChatMode, type ChatStatus, type ChatTier } from './chat.events';

const tiers: ChatTier[] = ['fast', 'balanced', 'strong'];
const CHAT_FEATURES = ['chat', 'chat-router', 'chat-worker'];

/**
 * S6 §4.4 — who may chat and what a turn may cost (replaces the cost-derived chat credits of AI-30).
 *
 * - A user message costs `chat_message` credits of the chosen mode (`auto` = the Otomatik price), charged once per turn
 *   (`chat:<operationId>`) under the user's AI lease after the turn checks. Router, tool rounds, `delegate` and
 *   `visual_search` are included in that charge.
 * - An explicitly chosen mode is gated by the plan's `modes` only; `chat_tiers` stays the router's internal cap for `auto`
 *   and for `delegate` (never shown, never checked for an explicit mode).
 * - Two provider-cost limits with their own codes: the user's monthly `aiMonthlyCostCapCents` (checked before the charge and
 *   before every call; AI_BUDGET_EXCEEDED) and the per-turn ceiling `CHAT_TURN_COST_CAP_MICRO_USD[mode]` (CHAT_TURN_LIMIT).
 * - A charge is refunded only for a server-side failure before any provider call was recorded for the operation (no
 *   `ai_calls` row at all); never on a client abort.
 */
@Injectable()
export class ChatAccessService {
  private readonly logger = new Logger(ChatAccessService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly credits: CreditsService,
    private readonly usage: AiUsageService,
  ) {}

  /** Read-only plan, credit and daily-message lookup. Must run under the caller's user AI lease before a paid turn. */
  async status(userId: string, now = new Date()): Promise<ChatStatus> {
    const { plan, customer } = await this.credits.planOf(userId, this.prisma, now);
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const nextDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const [balance, operations] = await Promise.all([
      this.credits.balanceFor(userId, customer ? plan.monthlyCredits : null, this.prisma, now),
      // One operation spans routing and every tool round; ledger rows survive conversation retention.
      this.prisma.aiCall.groupBy({ by: ['operationId'], where: { userId, feature: { in: CHAT_FEATURES }, createdAt: { gte: day, lt: nextDay } } }),
    ]);
    return {
      currentPlan: { id: plan.id, code: plan.code, name: plan.name }, customer, enabled: plan.chatEnabled,
      tiers: plan.chatTiers.filter((tier): tier is ChatTier => tiers.includes(tier as ChatTier)),
      modes: plan.modes.filter((mode): mode is ChatMode => mode === 'auto' || tiers.includes(mode as ChatTier)),
      creditsUsed: balance.plan.used,
      creditsLeft: balance.total,
      dailyLeft: Math.max(0, plan.chatDailyMessages - operations.length),
      monthlyCostCapMicroUsd: centsToMicroUsd(plan.aiMonthlyCostCapCents),
    };
  }

  /**
   * The turn checks, in order: chat on the plan (and, for `auto`, a router tier), an explicit mode in the plan's `modes`
   * (MODE_NOT_IN_PLAN), enough credits for the mode's price (CREDITS_EXHAUSTED), the daily message cap.
   * `paid` (R-091: a rerun of a turn whose charge is SPENT) skips the last two: the message is already paid and counted.
   */
  async assertTurn(userId: string, mode: ChatMode, paid = false): Promise<ChatStatus> {
    const status = await this.status(userId);
    // Vendor and admin accounts can never spend (the route is customer-only too).
    if (!status.customer) throw new ChatError('FEATURE_NOT_IN_PLAN');
    if (!status.enabled || (mode === 'auto' && status.tiers.length === 0)) {
      throw new ChatError('CHAT_UPGRADE_REQUIRED', { currentPlan: status.currentPlan });
    }
    if (!status.modes.includes(mode)) throw new ChatError('MODE_NOT_IN_PLAN', { currentPlan: status.currentPlan, requiredTier: mode });
    const needed = CREDIT_COSTS.chat_message[mode];
    if (!paid && status.creditsLeft < needed) throw new ChatError('CREDITS_EXHAUSTED', { currentPlan: status.currentPlan, needed, total: status.creditsLeft });
    if (!paid && status.dailyLeft <= 0) throw new ChatError('CHAT_DAILY_LIMIT');
    return status;
  }

  /** R-091: the state of a turn's charge; null when it was never charged. */
  async chargeStatus(userId: string, operationId: string): Promise<CreditOperationStatus | null> {
    const operation = await this.prisma.creditOperation.findUnique({
      where: { userId_operationKey: { userId, operationKey: `chat:${operationId}` } }, select: { status: true },
    });
    return operation?.status ?? null;
  }

  /** Charge one user message (idempotent by operation id). Call under the user's AI lease, after `assertTurn`. */
  async charge(userId: string, mode: ChatMode, operationId: string): Promise<void> {
    try {
      await this.credits.spend(userId, { job: 'chat_message', mode, operationKey: `chat:${operationId}` });
    } catch (error) {
      if (error instanceof CreditsExhaustedException) {
        const body = error.getResponse() as { needed?: number; total?: number };
        throw new ChatError('CREDITS_EXHAUSTED', { needed: body.needed, total: body.total });
      }
      if (error instanceof ForbiddenException && (error.getResponse() as { code?: string }).code === 'MODE_NOT_IN_PLAN') {
        throw new ChatError('MODE_NOT_IN_PLAN', { requiredTier: mode });
      }
      throw error;
    }
  }

  /**
   * Refund the turn's charge when it failed on the server before any provider call was recorded for the operation (e.g. the
   * provider was unavailable before the router call). ANY `ai_calls` row of the operation (any cost, any outcome) means a
   * provider call was attempted: no refund. A provider call whose own accounting write failed (`usage.record` throwing) leaves
   * no row although the provider may have billed; the AiClient then fails the turn with AI_ACCOUNTING_FAILED and this refund is
   * granted. That case is rare, bounded by the global budget reservation and the monthly cost cap, and accepted. Best effort:
   * a failed refund is logged, never turned into a second error for the user.
   */
  async refundUnbilled(userId: string, operationId: string): Promise<boolean> {
    try {
      const usage = await this.usage.operationUsage(operationId);
      if (usage.rows.length > 0) return false;
      return (await this.credits.refund(userId, `chat:${operationId}`)).refunded;
    } catch (error) {
      this.logger.warn({ code: 'CHAT_REFUND_FAILED', kind: (error as Error)?.constructor?.name });
      return false;
    }
  }

  /**
   * The provider-cost budget for the next call of a turn: what is left of the turn's ceiling for the mode
   * (`CHAT_TURN_COST_CAP_MICRO_USD`) after this operation's spend so far. A spent ceiling throws CHAT_TURN_LIMIT (the answer got
   * too long; no upsell). The user's monthly AI cost cap is enforced separately, before every call and before the charge, with
   * `AiUserLimitsService.assertUserMonthlyBudget` (AI_USER_BUDGET_EXCEEDED → SSE AI_BUDGET_EXCEEDED), so the two limits keep
   * their own codes: a client refusal against this budget (AiChatCreditsError) is always the turn ceiling.
   */
  async turnBudgetMicroUsd(mode: ChatMode, operationId: string): Promise<bigint> {
    const operation = await this.usage.operationUsage(operationId);
    const left = CHAT_TURN_COST_CAP_MICRO_USD[mode] - operation.costMicroUsd;
    if (left <= 0n) throw new ChatError('CHAT_TURN_LIMIT');
    return left;
  }
}
