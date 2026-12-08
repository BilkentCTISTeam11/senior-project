import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiClient } from '../src/ai/ai.client';
import { AiUsageService } from '../src/ai/ai-usage.service';
import type { AiRequest, AiResult } from '../src/ai/ai.types';
import { OFF_TOPIC_BRIEF } from '../src/ai/propose/stages/brief';
import { EntitlementsService } from '../src/entitlements/entitlements.service';
import { bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * AI-12 F4: a fake provider (no network, no key). It books one `ai_calls` row through the real AiUsageService, the way the
 * real client does after a paid call, and answers the brief stage with the fixed off-topic object. Any other stage fails loudly.
 */
const fakeAi = {
  usage: undefined as AiUsageService | undefined,
  generate: async <T>(request: AiRequest<T>): Promise<AiResult<T>> => {
    if (request.feature !== 'brief') throw new Error(`unexpected AI stage ${request.feature}`);
    const callId = await fakeAi.usage!.record({
      operationId: request.operationId, userId: request.userId, feature: request.feature, model: 'claude-haiku-5-5',
      usage: { inputTokens: 3000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }, stopReason: 'end_turn', outcome: 'success', durationMs: 1,
    });
    return { data: request.parse(JSON.parse(JSON.stringify(OFF_TOPIC_BRIEF))), callId, model: 'claude-haiku-5-5', durationMs: 1 };
  },
};

// Written for a future explicitly authorized isolated-DB run; do not run as part of AI-01 implementation.
describe('AI allowance transactional races', () => {
  let t: TestApp;
  let entitlements: EntitlementsService;
  let freePlanId: string;
  const users: string[] = [];
  const planIds: string[] = [];
  const context = (requestKey = unique('ai-request')) => ({ requestKey, inputHash: 'a'.repeat(64) });
  const month = () => {
    const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  };
  const user = async (remaining?: number) => {
    const row = await t.prisma.user.create({
      data: { email: `${unique('ai-allowance')}@test.local`, name: 'AI allowance fixture', passwordHash: 'inert-test-fixture', role: 'END_USER' },
    });
    users.push(row.id);
    if (remaining !== undefined) await t.prisma.userSubscription.create({
      data: { userId: row.id, planId: freePlanId, aiAllowanceRemaining: remaining, aiAllowancePeriodStart: month() },
    });
    return row.id;
  };

  beforeAll(async () => {
    t = await createTestApp([{ token: AiClient, useValue: fakeAi }]);
    fakeAi.usage = t.app.get(AiUsageService);
    entitlements = t.app.get(EntitlementsService);
    freePlanId = (await t.prisma.planDefinition.findUniqueOrThrow({ where: { code: 'user_free' } })).id;
  });
  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.aiCall.deleteMany({ where: { userId: { in: users } } });
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.prisma.userSubscription.deleteMany({ where: { planId: { in: planIds } } });
      await t.prisma.planDefinition.deleteMany({ where: { id: { in: planIds } } });
    }
    finally { await t.close(); }
  });

  it('creates one legacy subscription under concurrent entitlement reads', async () => {
    const id = await user();
    await Promise.all([entitlements.forUser(id), entitlements.forUser(id)]);
    expect(await t.prisma.userSubscription.count({ where: { userId: id, status: 'ACTIVE' } })).toBe(1);
    // S6-1 interim: the free plan's legacy allowance equals its 20 monthly credits (S6-2 rewrites this suite).
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(20);
  });

  it('grants the final credit to only one distinct concurrent proposal', async () => {
    const id = await user(1);
    const results = await Promise.allSettled([
      entitlements.consumeAiProposal(id, context(), { scene: { items: [] } }),
      entitlements.consumeAiProposal(id, context(), { scene: { items: [] } }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(0);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(1);
  });

  it('replays concurrent duplicate keys and refuses a different input hash', async () => {
    const id = await user(1), key = context();
    const [a, b] = await Promise.all([
      entitlements.consumeAiProposal(id, key, { scene: { items: [] } }),
      entitlements.consumeAiProposal(id, key, { scene: { items: [] } }),
    ]);
    expect(a.id).toBe(b.id);
    await expect(entitlements.consumeAiProposal(id, { ...key, inputHash: 'b'.repeat(64) }, {})).rejects.toMatchObject({
      response: { code: 'AI_IDEMPOTENCY_CONFLICT' },
    });
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(1);
  });

  it('rolls receipt and debit back together when the enclosing transaction fails', async () => {
    const id = await user(1);
    await expect(t.prisma.$transaction(async (tx) => {
      await entitlements.consumeAiProposal(id, context(), {}, tx);
      throw new Error('rollback fixture');
    })).rejects.toThrow('rollback fixture');
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(1);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(0);
  });

  it('does not deadlock when a caller transaction already inserted a user-referencing row (S-1)', async () => {
    const id = await user(2);
    const run = () => t.prisma.$transaction(async (tx) => {
      // The FK insert takes FOR KEY SHARE on the user row; FOR UPDATE here would deadlock two such callers.
      await tx.aiCall.create({ data: { operationId: unique('ai-op'), userId: id, feature: 'brief', model: 'claude-haiku-5-5',
        outcome: 'success', durationMs: 1, pricingVersion: 'e2e-fixture', costMicroUsd: 0n } });
      return entitlements.consumeAiProposal(id, context(), {}, tx);
    });
    const results = await Promise.allSettled([run(), run()]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(0);
  });

  it('rejects a proposal JSONB cannot store with a clean 400, not a database error (N-7)', async () => {
    const id = await user(1);
    await expect(entitlements.consumeAiProposal(id, context(), { text: 'a\u0000b' })).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(1);
  });

  it('does not replenish through plan switches, and refreshes an expired free period', async () => {
    const id = await user(10);
    await entitlements.consumeAiProposal(id, context(), {});
    expect((await entitlements.switchUserPlan(id, 'user_plus_monthly')).aiAllowanceRemaining).toBe(199);
    expect((await entitlements.switchUserPlan(id, 'user_free')).aiAllowanceRemaining).toBe(19);
    expect((await entitlements.switchUserPlan(id, 'user_free')).aiAllowanceRemaining).toBe(19);
    await t.prisma.userSubscription.updateMany({
      where: { userId: id, status: 'ACTIVE' },
      data: { aiAllowancePeriodStart: new Date('2000-01-01T00:00:00Z'), aiAllowanceRemaining: 0 },
    });
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(19);
  });

  it('AI-12 F5 (M3): free -> use 2 -> premium -> use 5 -> free -> premium never raises the month\'s total', async () => {
    const plans = await t.prisma.planDefinition.findMany({ where: { code: { in: ['user_free', 'user_plus_monthly', 'user_plus_annual'] } } });
    const allowance = Object.fromEntries(plans.map((p) => [p.code, p.aiAllowance]));
    expect(allowance).toEqual({ user_free: 20, user_plus_monthly: 200, user_plus_annual: 200 });
    const id = await user(20);
    const use = async (n: number) => { for (let i = 0; i < n; i += 1) await entitlements.consumeAiProposal(id, context(), {}); };
    const seen: Array<[string, number]> = [];
    const check = async (code: string, used: number, remaining: number) => {
      seen.push([code, remaining]);
      expect(remaining).toBe(allowance[code]! - used);
      expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(used);
    };
    await use(2);
    await check('user_free', 2, (await entitlements.forUser(id)).aiAllowanceRemaining);
    await check('user_plus_monthly', 2, (await entitlements.switchUserPlan(id, 'user_plus_monthly')).aiAllowanceRemaining);
    await use(5);
    await check('user_plus_monthly', 7, (await entitlements.forUser(id)).aiAllowanceRemaining);
    await check('user_free', 7, (await entitlements.switchUserPlan(id, 'user_free')).aiAllowanceRemaining);
    await check('user_plus_monthly', 7, (await entitlements.switchUserPlan(id, 'user_plus_monthly')).aiAllowanceRemaining);
    await check('user_plus_annual', 7, (await entitlements.switchUserPlan(id, 'user_plus_annual')).aiAllowanceRemaining);
    // Never more than allowance - 7 after the 7 uses, and the month's receipts stay far below 200.
    expect(seen.slice(3).every(([code, remaining]) => remaining <= allowance[code]! - 7)).toBe(true);
    expect(await t.prisma.userSubscription.count({ where: { userId: id, status: 'ACTIVE' } })).toBe(1);
    // receipts + remaining never exceeds the plan's monthly allowance, so the month's total can never pass 200.
    const final = await entitlements.forUser(id);
    expect(7 + final.aiAllowanceRemaining).toBeLessThanOrEqual(200);
  });

  it('AI-12 F4: an off-topic brief is 422 OFF_TOPIC with no receipt, the allowance unchanged and exactly one ai_calls row', async () => {
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    const room = await t.http().post('/api/v1/rooms/rect').set(bearer(account.accessToken))
      .send({ name: 'Off-topic', ceilingHeight: 2.6, width: 4, depth: 5, openings: [] }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(account.accessToken)).send({ roomId: room.body.id, name: 'Off-topic' }).expect(201);
    const before = (await entitlements.forUser(id)).aiAllowanceRemaining;
    expect(before).toBe(20);
    const response = await t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('off-topic'), baseVersion: design.body.version, brief: '17*23 kaç eder?', priceBand: { min: 0, max: 50_000 }, mode: 'FULL_ROOM',
    }).expect(422);
    expect(response.body).toMatchObject({ code: 'AI_PROPOSAL_FAILED', details: { reason: 'OFF_TOPIC' } });
    expect(Object.keys(response.body.details)).toEqual(['reason']);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(0);
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(before);
    const calls = await t.prisma.aiCall.findMany({ where: { userId: id } });
    expect(calls.map((c) => [c.feature, c.outcome])).toEqual([['brief', 'success']]);
  });

  it('AI-12 F5/F4 review: with a plan of aiDailyAttempts=2 the 3rd (off-topic) proposal of the day is 429 AI_DAILY_LIMIT', async () => {
    const plan = await t.prisma.planDefinition.create({
      data: { code: unique('ai-daily-2'), audience: 'END_USER', name: 'AI daily 2', aiEnabled: true, aiAllowance: 10, aiDailyAttempts: 2, aiMonthlyCostCapCents: 50 },
    });
    planIds.push(plan.id);
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    await t.prisma.userSubscription.updateMany({ where: { userId: id, status: 'ACTIVE' }, data: { status: 'CANCELLED' } });
    await t.prisma.userSubscription.create({ data: { userId: id, planId: plan.id, aiAllowanceRemaining: 10, aiAllowancePeriodStart: month() } });
    const room = await t.http().post('/api/v1/rooms/rect').set(bearer(account.accessToken))
      .send({ name: 'Daily', ceilingHeight: 2.6, width: 4, depth: 5, openings: [] }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(account.accessToken)).send({ roomId: room.body.id, name: 'Daily' }).expect(201);
    const propose = () => t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('daily'), baseVersion: design.body.version, brief: 'selam nasılsın', priceBand: { min: 0, max: 50_000 }, mode: 'FULL_ROOM',
    });
    for (let i = 0; i < 2; i += 1) expect((await propose().expect(422)).body.details).toEqual({ reason: 'OFF_TOPIC' });
    const third = await propose().expect(429);
    expect(third.body).toMatchObject({ code: 'AI_DAILY_LIMIT', details: { limit: 2 } });
    expect(await t.prisma.aiCall.count({ where: { userId: id } })).toBe(2);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(0);
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(10);
  });
});
