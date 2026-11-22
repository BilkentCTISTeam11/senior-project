import { describe, it, expect, vi } from 'vitest';
import { ChatCreditsService } from './credits.service';
import type { PrismaService } from '../../prisma/prisma.service';
const plan = { id: 'p', code: 'free', name: 'Free', chatEnabled: true, chatTiers: ['fast', 'balanced'], chatMonthlyCredits: 300, chatDailyMessages: 30, aiMonthlyCostCapCents: 100 };
function setup(cost = 1001n, daily = 2, active = true, overrides = {}) {
  const p = { ...plan, ...overrides };
  const db = { userSubscription: { findFirst: vi.fn().mockResolvedValue(active ? { plan: p } : null) }, planDefinition: { findFirstOrThrow: vi.fn().mockResolvedValue(p) },
    aiCall: { aggregate: vi.fn().mockResolvedValue({ _sum: { costMicroUsd: cost } }), groupBy: vi.fn().mockResolvedValue(Array.from({ length: daily }, (_, i) => ({ operationId: `op-${i}` }))) }, aiChatMessage: { count: vi.fn().mockResolvedValue(daily) } };
  return { db, service: new ChatCreditsService(db as unknown as PrismaService) };
}
describe('chat credit ledger', () => {
  it('rounds used credits upward but preserves exact remaining micro USD, with UTC windows', async () => {
    const { db, service } = setup();
    const status = await service.status('u', new Date('2026-11-01T00:30:00+03:00'));
    expect(status).toMatchObject({ creditsUsed: 2, creditsLeft: 298, remainingMicroUsd: 298999n, dailyLeft: 28, monthlyCostCapMicroUsd: 1000000n });
    expect(db.aiCall.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u', feature: { in: ['chat', 'chat-router', 'chat-worker'] }, createdAt: { gte: new Date('2026-10-01Z'), lt: new Date('2026-11-01Z') } } }));
    expect(db.aiCall.groupBy).toHaveBeenCalledWith({ by: ['operationId'], where: { userId: 'u', feature: { in: ['chat', 'chat-router', 'chat-worker'] }, createdAt: { gte: new Date('2026-10-31Z'), lt: new Date('2026-11-01Z') } } });
  });
  it('keeps the daily limit after conversation history is deleted', async () => {
    const { db, service } = setup(0n, 30);
    expect((await service.status('u')).dailyLeft).toBe(0);
    db.aiChatMessage.count.mockResolvedValue(0);
    expect((await service.status('u')).dailyLeft).toBe(0);
    await expect(service.assertTurn('u', 'auto')).rejects.toMatchObject({ code: 'CHAT_DAILY_LIMIT' });
    expect(db.aiChatMessage.count).not.toHaveBeenCalled();
  });
  it('counts distinct operations rather than classifier and tool round calls', async () => {
    const { db, service } = setup(0n, 0);
    const ledger = [
      { operationId: 'turn-1', feature: 'chat-router' },
      { operationId: 'turn-1', feature: 'chat' },
      { operationId: 'turn-1', feature: 'chat' },
      { operationId: 'turn-2', feature: 'chat' },
    ];
    db.aiCall.groupBy.mockImplementation(async () => [...new Set(ledger.map((row) => row.operationId))].map((operationId) => ({ operationId })));
    expect((await service.status('u')).dailyLeft).toBe(28);
    expect(db.aiCall.groupBy).toHaveBeenCalledWith(expect.objectContaining({ by: ['operationId'] }));
  });
  it('reads the default end-user plan for legacy users without writing', async () => {
    const { db, service } = setup(0n, 0, false);
    expect((await service.status('u')).creditsLeft).toBe(300);
    expect(db.planDefinition.findFirstOrThrow).toHaveBeenCalledWith({ where: { audience: 'END_USER', isDefault: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  });
  it.each([['CHAT_CREDITS_EXHAUSTED', 300000n, 0, {}], ['CHAT_DAILY_LIMIT', 0n, 30, {}], ['CHAT_UPGRADE_REQUIRED', 0n, 0, { chatEnabled: false }]])('rejects %s before spending', async (code, cost, count, overrides) => {
    await expect(setup(cost, count, true, overrides).service.assertTurn('u', 'auto')).rejects.toMatchObject({ code });
  });
  it('admits strong for an entitled premium plan and rejects it for free', async () => {
    await expect(setup(0n, 0, true, { chatTiers: ['fast', 'balanced', 'strong'] }).service.assertTurn('u', 'strong')).resolves.toMatchObject({ tiers: ['fast', 'balanced', 'strong'] });
    await expect(setup(0n, 0).service.assertTurn('u', 'strong')).rejects.toMatchObject({ code: 'CHAT_UPGRADE_REQUIRED', details: { requiredTier: 'strong' } });
  });
});
