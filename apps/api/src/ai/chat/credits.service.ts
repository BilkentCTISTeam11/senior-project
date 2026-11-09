import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ChatError, type ChatMode, type ChatStatus, type ChatTier } from './chat.events';

const tiers: ChatTier[] = ['fast', 'balanced', 'strong'];
@Injectable()
export class ChatCreditsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Read-only plan and ledger lookup. Must run under the caller's user AI lease before spending. */
  async status(userId: string, now = new Date()): Promise<ChatStatus> {
    const sub = await this.prisma.userSubscription.findFirst({
      where: { userId, status: 'ACTIVE' }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], include: { plan: true },
    });
    const plan = sub?.plan ?? await this.prisma.planDefinition.findFirstOrThrow({
      where: { audience: 'END_USER', isDefault: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const nextDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const [sum, operations] = await Promise.all([
      this.prisma.aiCall.aggregate({ where: { userId, feature: { in: ['chat', 'chat-router', 'chat-worker'] }, createdAt: { gte: month, lt: nextMonth } }, _sum: { costMicroUsd: true } }),
      // One operation spans routing and every tool round; ledger rows survive conversation retention.
      this.prisma.aiCall.groupBy({ by: ['operationId'], where: { userId, feature: { in: ['chat', 'chat-router', 'chat-worker'] }, createdAt: { gte: day, lt: nextDay } } }),
    ]);
    const spent = sum._sum.costMicroUsd ?? 0n;
    const used = Number((spent + 999n) / 1000n);
    const budget = BigInt(plan.chatMonthlyCredits) * 1000n;
    return {
      currentPlan: { id: plan.id, code: plan.code, name: plan.name }, enabled: plan.chatEnabled,
      tiers: plan.chatTiers.filter((tier): tier is ChatTier => tiers.includes(tier as ChatTier)),
      creditsUsed: used, creditsLeft: Math.max(0, plan.chatMonthlyCredits - used),
      dailyLeft: Math.max(0, plan.chatDailyMessages - operations.length),
      monthlyCostCapMicroUsd: BigInt(plan.aiMonthlyCostCapCents) * 10_000n,
      remainingMicroUsd: spent < budget ? budget - spent : 0n,
    };
  }

  async assertTurn(userId: string, mode: ChatMode): Promise<ChatStatus> {
    const status = await this.status(userId);
    if (!status.enabled || status.tiers.length === 0 || (mode !== 'auto' && (!status.tiers.includes(mode) || mode === 'strong'))) {
      throw new ChatError('CHAT_UPGRADE_REQUIRED', { currentPlan: status.currentPlan, ...(mode === 'auto' ? {} : { requiredTier: mode }) });
    }
    if (status.creditsLeft <= 0) throw new ChatError('CHAT_CREDITS_EXHAUSTED', { currentPlan: status.currentPlan });
    if (status.dailyLeft <= 0) throw new ChatError('CHAT_DAILY_LIMIT');
    return status;
  }
}
