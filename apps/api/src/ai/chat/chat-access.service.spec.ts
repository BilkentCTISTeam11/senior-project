import { describe, expect, it, vi } from 'vitest';
import { CHAT_TURN_COST_CAP_MICRO_USD } from '../../billing/catalogue';
import { CreditsExhaustedException } from '../../billing/credits.service';
import { fixture } from '../../entitlements/__fixtures__/credit-db';
import { AiHttpException } from '../ai-http';
import { AiError } from '../ai.errors';
import { ChatAccessService } from './chat-access.service';
import type { ChatEvent } from './chat.events';
import { ChatService } from './chat.service';
import { untrustedData } from './tools';

const plan = (over: Record<string, unknown> = {}) => ({
  id: 'p', code: 'user_free', name: 'Ücretsiz', chatEnabled: true, chatTiers: ['fast', 'balanced'], modes: ['fast', 'auto'],
  monthlyCredits: 20, chatDailyMessages: 30, aiMonthlyCostCapCents: 50, ...over,
});
function setup(options: { plan?: Record<string, unknown>; total?: number; used?: number; operationsToday?: number; customer?: boolean } = {}) {
  const prisma = { aiCall: { groupBy: vi.fn(async () => Array.from({ length: options.operationsToday ?? 0 }, (_, i) => ({ operationId: `op${i}` }))) } };
  const credits = {
    planOf: vi.fn(async () => ({ plan: plan(options.plan), customer: options.customer ?? true })),
    balanceFor: vi.fn(async () => ({ plan: { limit: 20, used: options.used ?? 2, remaining: 18 }, promo: 0, addon: 0, total: options.total ?? 18 })),
    spend: vi.fn(async () => ({ operation: { id: 'op' }, charged: true })),
    refund: vi.fn(async () => ({ refunded: true })),
  };
  const usage = { operationUsage: vi.fn(async () => ({ rows: [] as { costMicroUsd: bigint | null }[], costMicroUsd: 0n })) };
  const service = new ChatAccessService(prisma as never, credits as never, usage as never);
  return { service, prisma, credits, usage };
}

describe('S6 §4.4 ChatAccessService', () => {
  it('status: creditsLeft is the whole pool, creditsUsed the plan bucket used, modes from the plan, cap from the plan', async () => {
    const h = setup({ total: 25, used: 4, operationsToday: 3 });
    expect(await h.service.status('u1')).toEqual({
      currentPlan: { id: 'p', code: 'user_free', name: 'Ücretsiz' }, customer: true, enabled: true, tiers: ['fast', 'balanced'], modes: ['fast', 'auto'],
      creditsUsed: 4, creditsLeft: 25, dailyLeft: 27, monthlyCostCapMicroUsd: 500_000n,
    });
    expect(h.credits.balanceFor).toHaveBeenCalledWith('u1', 20, h.prisma, expect.any(Date));
  });

  it('R-091: a paid rerun skips the credit and daily checks only; the charge state is read from the credit operation', async () => {
    await expect(setup({ total: 0, operationsToday: 30 }).service.assertTurn('u1', 'auto', true)).resolves.toMatchObject({ creditsLeft: 0, dailyLeft: 0 });
    await expect(setup({ plan: { chatEnabled: false } }).service.assertTurn('u1', 'auto', true)).rejects.toMatchObject({ code: 'CHAT_UPGRADE_REQUIRED' });
    await expect(setup().service.assertTurn('u1', 'balanced', true)).rejects.toMatchObject({ code: 'MODE_NOT_IN_PLAN' });
    await expect(setup({ customer: false }).service.assertTurn('u1', 'auto', true)).rejects.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    const h = setup();
    const findUnique = vi.fn().mockResolvedValueOnce({ status: 'REFUNDED' }).mockResolvedValueOnce(null);
    Object.assign(h.prisma, { creditOperation: { findUnique } });
    expect(await h.service.chargeStatus('u1', 'op')).toBe('REFUNDED');
    expect(await h.service.chargeStatus('u1', 'op')).toBeNull();
    expect(findUnique).toHaveBeenCalledWith({ where: { userId_operationKey: { userId: 'u1', operationKey: 'chat:op' } }, select: { status: true } });
  });

  it('a non-customer reads an empty pool and its turn answers FEATURE_NOT_IN_PLAN, not CREDITS_EXHAUSTED', async () => {
    const h = setup({ customer: false, total: 0 });
    await h.service.status('u1');
    expect(h.credits.balanceFor).toHaveBeenCalledWith('u1', null, h.prisma, expect.any(Date));
    await expect(h.service.assertTurn('u1', 'auto')).rejects.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('assertTurn: chat off or no auto tier → CHAT_UPGRADE_REQUIRED; explicit mode outside plan.modes → MODE_NOT_IN_PLAN (chat_tiers not consulted)', async () => {
    await expect(setup({ plan: { chatEnabled: false } }).service.assertTurn('u1', 'auto')).rejects.toMatchObject({ code: 'CHAT_UPGRADE_REQUIRED' });
    await expect(setup({ plan: { chatTiers: [] } }).service.assertTurn('u1', 'auto')).rejects.toMatchObject({ code: 'CHAT_UPGRADE_REQUIRED' });
    // balanced is in chat_tiers but not in the free plan's modes.
    await expect(setup().service.assertTurn('u1', 'balanced')).rejects.toMatchObject({ code: 'MODE_NOT_IN_PLAN', details: { requiredTier: 'balanced' } });
    // strong is in the plan's modes but not in chat_tiers: the explicit choice passes.
    await expect(setup({ plan: { modes: ['fast', 'auto', 'strong'] } }).service.assertTurn('u1', 'strong')).resolves.toMatchObject({ modes: ['fast', 'auto', 'strong'] });
  });

  it('assertTurn: a pool below the mode\'s price → CREDITS_EXHAUSTED with needed and total; then the daily cap', async () => {
    await expect(setup({ plan: { modes: ['fast', 'auto', 'strong'] }, total: 2 }).service.assertTurn('u1', 'strong')).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED', details: { needed: 3, total: 2 } });
    await expect(setup({ total: 0 }).service.assertTurn('u1', 'auto')).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED', details: { needed: 1, total: 0 } });
    await expect(setup({ operationsToday: 30 }).service.assertTurn('u1', 'auto')).rejects.toMatchObject({ code: 'CHAT_DAILY_LIMIT' });
  });

  it('charge: one chat_message spend keyed by the operation; exhaustion becomes the chat error', async () => {
    const h = setup();
    await h.service.charge('u1', 'fast', 'chat-1');
    expect(h.credits.spend).toHaveBeenCalledWith('u1', { job: 'chat_message', mode: 'fast', operationKey: 'chat:chat-1' });
    h.credits.spend.mockRejectedValueOnce(new CreditsExhaustedException(1, 0));
    await expect(h.service.charge('u1', 'auto', 'chat-2')).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED', details: { needed: 1, total: 0 } });
  });

  it('refundUnbilled: refunds only when the operation has no ai_calls row at all (any row, cost or outcome → no refund)', async () => {
    const h = setup();
    h.usage.operationUsage.mockResolvedValueOnce({ rows: [], costMicroUsd: 0n });
    expect(await h.service.refundUnbilled('u1', 'chat-1')).toBe(true);
    expect(h.credits.refund).toHaveBeenCalledWith('u1', 'chat:chat-1');
    for (const row of [{ costMicroUsd: 0n }, { costMicroUsd: null }, { costMicroUsd: 12n }]) {
      h.usage.operationUsage.mockResolvedValueOnce({ rows: [row], costMicroUsd: row.costMicroUsd ?? 0n });
      expect(await h.service.refundUnbilled('u1', 'chat-2')).toBe(false);
    }
    expect(h.credits.refund).toHaveBeenCalledTimes(1);
    h.usage.operationUsage.mockRejectedValueOnce(new Error('ledger down'));
    expect(await h.service.refundUnbilled('u1', 'chat-3')).toBe(false);
  });

  it('turnBudgetMicroUsd: the mode\'s turn ceiling minus this operation\'s spend; spent → CHAT_TURN_LIMIT', async () => {
    const h = setup();
    h.usage.operationUsage.mockResolvedValue({ rows: [], costMicroUsd: 5_000n });
    expect(await h.service.turnBudgetMicroUsd('fast', 'op')).toBe(5_000n);
    expect(await h.service.turnBudgetMicroUsd('auto', 'op')).toBe(25_000n);
    expect(await h.service.turnBudgetMicroUsd('balanced', 'op')).toBe(125_000n);
    expect(await h.service.turnBudgetMicroUsd('strong', 'op')).toBe(255_000n);
    h.usage.operationUsage.mockResolvedValue({ rows: [], costMicroUsd: CHAT_TURN_COST_CAP_MICRO_USD.balanced });
    await expect(h.service.turnBudgetMicroUsd('balanced', 'op')).rejects.toMatchObject({ code: 'CHAT_TURN_LIMIT' });
  });
});

/**
 * Integration style: the real ChatService, ChatAccessService and CreditsService over the in-memory credit ledger; only the
 * provider, the ai_calls ledger and the chat tables are fakes.
 */
describe('S6 §4.4 chat charge and refund, integrated', () => {
  function harness() {
    const f = fixture({ code: 'user_pro_monthly' });
    const calls = new Map<string, { costMicroUsd: bigint | null; outcome: string }[]>();
    const chatTables = {
      aiCall: { groupBy: vi.fn(async () => []) },
      aiConversation: { findFirst: vi.fn(async () => ({ id: 'c', title: 'Yeni konuşma' })), updateMany: vi.fn(async () => ({ count: 1 })) },
      aiChatMessage: { findMany: vi.fn(async () => []), create: vi.fn(async () => ({ id: 'm' })) },
    };
    Object.assign(f.tx, chatTables);
    Object.assign(f.db, chatTables);
    const usage = {
      operationUsage: vi.fn(async (operationId: string) => {
        const rows = calls.get(operationId) ?? [];
        return { rows, costMicroUsd: rows.reduce((n, r) => n + (r.costMicroUsd ?? 0n), 0n) };
      }),
    };
    const book = (operationId: string, costMicroUsd: bigint | null, outcome = 'success') => calls.set(operationId, [...(calls.get(operationId) ?? []), { costMicroUsd, outcome }]);
    const access = new ChatAccessService(f.db as never, f.credits, usage as never);
    const router = { choose: vi.fn(async () => ({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'score_standard' })) };
    const ai = { streamChat: vi.fn() };
    const tools = { assertDesignOwner: vi.fn(), definitionsFor: vi.fn(() => [{ name: 'search_products' }]), definitions: [], execute: vi.fn(async () => ({ content: untrustedData({ items: [] }) })) };
    const lease = { renew: vi.fn(), release: vi.fn(), subject: 'user:u1' };
    const limits = { assertUserMonthlyBudget: vi.fn(async () => undefined) };
    const config = { chat: { enabled: true, anonEnabled: true, fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' }, ai: { key: 'k' } };
    const service = new ChatService(f.db as never, access, router as never, tools as never, ai as never, { acquire: vi.fn(async () => lease) } as never, limits as never, usage as never, config as never,
      { definition: { name: 'delegate' }, execute: vi.fn() } as never, { definitions: [], execute: vi.fn() } as never, { definition: { name: 'visual_search' }, execute: vi.fn() } as never);
    const events: ChatEvent[] = [];
    const send = (abort = new AbortController()) => service.send('u1', 'c', { text: 'Koltuk öner' }, (e) => events.push(e), abort.signal);
    return { f, ai, router, events, send, book, limits };
  }

  it('a billed round before the failure: the charge stays (no refund)', async () => {
    const h = harness();
    h.ai.streamChat.mockImplementationOnce(async (request: { operationId: string }) => {
      h.book(request.operationId, 5_000n);
      return { message: { content: [{ type: 'tool_use', id: 't', name: 'search_products', input: {} }], stop_reason: 'tool_use' }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, costMicroUsd: 5_000n };
    });
    h.ai.streamChat.mockRejectedValueOnce(new AiError('AI_UNAVAILABLE'));
    await h.send();
    expect(h.events.at(-1)).toMatchObject({ event: 'error' });
    expect(h.f.operations()).toEqual([expect.objectContaining({ job: 'chat_message', mode: 'auto', cost: 1, status: 'SPENT' })]);
    expect((await h.f.credits.balance('u1')).total).toBe(399);
  });

  it('a recorded but unbilled (failed, cost 0) provider row also keeps the charge', async () => {
    const h = harness();
    h.ai.streamChat.mockImplementationOnce(async (request: { operationId: string }) => { h.book(request.operationId, 0n, 'provider_error'); throw new AiError('AI_UNAVAILABLE'); });
    await h.send();
    expect(h.f.operations()[0]).toMatchObject({ status: 'SPENT' });
  });

  it('a server failure before any provider call refunds the charge; a client abort never does', async () => {
    const h = harness();
    h.router.choose.mockRejectedValueOnce(new AiError('AI_UNAVAILABLE'));
    await h.send();
    expect(h.f.operations()[0]).toMatchObject({ status: 'REFUNDED' });
    expect((await h.f.credits.balance('u1')).total).toBe(400);
    const aborted = harness();
    const abort = new AbortController();
    aborted.router.choose.mockImplementationOnce(async () => { abort.abort(); throw new AiError('AI_ABORTED'); });
    await aborted.send(abort);
    expect(aborted.f.operations()[0]).toMatchObject({ status: 'SPENT' });
  });

  it('an exhausted monthly cost cap never charges (checked before the charge)', async () => {
    const h = harness();
    h.limits.assertUserMonthlyBudget.mockRejectedValueOnce(new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'));
    await h.send();
    expect(h.f.operations()).toHaveLength(0);
    expect(h.events).toEqual([{ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } }]);
  });
});
