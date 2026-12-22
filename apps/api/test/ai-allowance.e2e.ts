import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiClient } from '../src/ai/ai.client';
import { AiUsageService } from '../src/ai/ai-usage.service';
import type { AiRequest, AiResult } from '../src/ai/ai.types';
import { OFF_TOPIC_BRIEF } from '../src/ai/propose/stages/brief';
import { CreditsService } from '../src/billing/credits.service';
import { EntitlementsService } from '../src/entitlements/entitlements.service';
import { adminToken, assignPlan, bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';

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

/**
 * S6-2 (docs/tasks/plans/S6-00-plans-credits.md §4.3, §4.4, §4.9): the credit pool on a real database — the per-user lock
 * against concurrent spends, idempotent charges, refunds, the month boundary, plan switches that never refill, and the HTTP
 * surface (entitlements, the self-service plan gate, the admin assignment, the proposal mode gate). File name kept from AI-01.
 */
describe('S6 credits on a real database', () => {
  let t: TestApp;
  let entitlements: EntitlementsService;
  let credits: CreditsService;
  let freePlanId: string;
  const users: string[] = [];
  const planIds: string[] = [];
  const room = { job: 'room_design', mode: 'auto' } as const;
  const context = (requestKey = unique('ai-request')) => ({ requestKey, inputHash: 'a'.repeat(64) });
  const month = (offset = 0) => {
    const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  };
  /** A fixture customer; `planId` subscribes it (no subscription = a legacy account). */
  const user = async (planId?: string) => {
    const row = await t.prisma.user.create({
      data: { email: `${unique('credits')}@test.local`, name: 'Credits fixture', passwordHash: 'inert-test-fixture', role: 'END_USER' },
    });
    users.push(row.id);
    if (planId) await t.prisma.userSubscription.create({ data: { userId: row.id, planId } });
    return row.id;
  };
  /** A hidden END_USER plan with `monthlyCredits` (free modes), removed after the suite. */
  const tinyPlan = async (monthlyCredits: number, extra: Record<string, unknown> = {}) => {
    const plan = await t.prisma.planDefinition.create({
      data: { code: unique('credits-plan'), audience: 'END_USER', name: 'Credits fixture', isPublic: false, aiEnabled: true, chatEnabled: true, monthlyCredits, modes: ['fast', 'auto'], aiDailyAttempts: 10, aiMonthlyCostCapCents: 50, ...extra },
    });
    planIds.push(plan.id);
    return plan.id;
  };
  const total = async (id: string) => (await entitlements.forUser(id)).credits.total;

  beforeAll(async () => {
    t = await createTestApp([{ token: AiClient, useValue: fakeAi }]);
    fakeAi.usage = t.app.get(AiUsageService);
    entitlements = t.app.get(EntitlementsService);
    credits = t.app.get(CreditsService);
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

  it('creates one legacy subscription under concurrent entitlement reads, with the free plan\'s full pool', async () => {
    const id = await user();
    await Promise.all([entitlements.forUser(id), entitlements.forUser(id)]);
    expect(await t.prisma.userSubscription.count({ where: { userId: id, status: 'ACTIVE' } })).toBe(1);
    expect((await entitlements.forUser(id)).credits).toMatchObject({ total: 20, promo: 0, addon: 0, plan: { limit: 20, used: 0, remaining: 20 } });
  });

  it('charges the last credits to only one of two concurrent distinct proposals', async () => {
    const id = await user(await tinyPlan(2));
    const results = await Promise.allSettled([
      entitlements.consumeAiProposal(id, context(), { scene: { items: [] } }, room),
      entitlements.consumeAiProposal(id, context(), { scene: { items: [] } }, room),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ response: { code: 'CREDITS_EXHAUSTED', needed: 2, total: 0 } });
    expect(await total(id)).toBe(0);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(1);
    expect(await t.prisma.creditOperation.count({ where: { userId: id } })).toBe(1);
  });

  it('replays concurrent duplicate keys with one charge and refuses a different input hash', async () => {
    const id = await user(freePlanId), key = context();
    const [a, b] = await Promise.all([
      entitlements.consumeAiProposal(id, key, { scene: { items: [] } }, room),
      entitlements.consumeAiProposal(id, key, { scene: { items: [] } }, room),
    ]);
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({ credits: 2, aiMode: 'auto', operationId: expect.any(String) });
    await expect(entitlements.consumeAiProposal(id, { ...key, inputHash: 'b'.repeat(64) }, {}, room)).rejects.toMatchObject({
      response: { code: 'AI_IDEMPOTENCY_CONFLICT' },
    });
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(1);
    expect(await t.prisma.creditOperation.findMany({ where: { userId: id }, select: { operationKey: true, cost: true } })).toEqual([{ operationKey: `proposal:${key.requestKey}`, cost: 2 }]);
    expect(await total(id)).toBe(18);
  });

  it('rolls receipt and charge back together when the enclosing transaction fails', async () => {
    const id = await user(freePlanId);
    await expect(t.prisma.$transaction(async (tx) => {
      await entitlements.consumeAiProposal(id, context(), {}, room, tx);
      throw new Error('rollback fixture');
    })).rejects.toThrow('rollback fixture');
    expect(await total(id)).toBe(20);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(0);
    expect(await t.prisma.creditOperation.count({ where: { userId: id } })).toBe(0);
    expect(await t.prisma.creditLedgerEntry.count({ where: { userId: id } })).toBe(0);
  });

  it('does not deadlock when a caller transaction already inserted a user-referencing row (S-1)', async () => {
    const id = await user(freePlanId);
    const run = () => t.prisma.$transaction(async (tx) => {
      // The FK insert takes FOR KEY SHARE on the user row; FOR UPDATE here would deadlock two such callers.
      await tx.aiCall.create({ data: { operationId: unique('ai-op'), userId: id, feature: 'brief', model: 'claude-haiku-5-5',
        outcome: 'success', durationMs: 1, pricingVersion: 'e2e-fixture', costMicroUsd: 0n } });
      return entitlements.consumeAiProposal(id, context(), {}, room, tx);
    });
    const results = await Promise.allSettled([run(), run()]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await total(id)).toBe(16);
  });

  it('rejects a proposal JSONB cannot store with a clean 400, not a database error (N-7)', async () => {
    const id = await user(freePlanId);
    await expect(entitlements.consumeAiProposal(id, context(), { text: 'a\u0000b' }, room)).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    expect(await total(id)).toBe(20);
  });

  it('Pro: every mode costs the owner table, retries never double-charge, and the pool runs out with CREDITS_EXHAUSTED', async () => {
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    await assignPlan(t, account.accessToken, 'user_pro_monthly');
    expect(await total(id)).toBe(400);
    for (const [mode, cost] of [['fast', 1], ['auto', 1], ['balanced', 2], ['strong', 3]] as const) {
      const key = `chat:${unique(mode)}`;
      const first = await credits.spend(id, { job: 'chat_message', mode, operationKey: key });
      const retry = await credits.spend(id, { job: 'chat_message', mode, operationKey: key });
      expect([first.operation.cost, first.charged, retry.charged, retry.operation.id]).toEqual([cost, true, false, first.operation.id]);
    }
    const roomDesign = await entitlements.consumeAiProposal(id, context(), {}, room);
    const pick = await entitlements.consumeAiProposal(id, context(), {}, { job: 'product_suggestion', mode: 'auto' });
    expect([roomDesign.credits, roomDesign.aiMode, pick.credits, pick.aiMode]).toEqual([2, 'auto', 1, 'auto']);
    expect(await total(id)).toBe(400 - 7 - 3);
    // Modes the propose pipeline cannot run yet (it does not route by mode) are refused without a charge.
    for (const mode of ['fast', 'strong'] as const) {
      await expect(entitlements.consumeAiProposal(id, context(), {}, { job: 'room_design', mode })).rejects.toMatchObject({ response: { code: 'MODE_UNAVAILABLE' } });
    }
    for (let left = 390; left >= 6; left -= 3) await credits.spend(id, { job: 'chat_message', mode: 'strong', operationKey: `chat:${unique('drain')}` });
    await credits.spend(id, { job: 'chat_message', mode: 'balanced', operationKey: `chat:${unique('drain')}` });
    expect(await total(id)).toBe(1);
    await expect(credits.spend(id, { job: 'chat_message', mode: 'strong', operationKey: 'chat:last' })).rejects.toMatchObject({ response: { code: 'CREDITS_EXHAUSTED', needed: 3, total: 1 } });
    await expect(credits.spend(id, { job: 'chat_message', mode: 'fast', operationKey: 'chat:last' })).resolves.toMatchObject({ charged: true });
    expect((await entitlements.forUser(id)).credits).toMatchObject({ total: 0, plan: { used: 400, remaining: 0 } });
    expect(await t.prisma.creditOperation.count({ where: { userId: id, operationKey: 'chat:last' } })).toBe(1);
  });

  it('a plan switch never refills the month: free → use 2 → Pro → free → Pro', async () => {
    const id = await user(freePlanId);
    await entitlements.consumeAiProposal(id, context(), {}, room);
    expect((await entitlements.switchUserPlan(id, 'user_pro_monthly')).credits.total).toBe(398);
    expect((await entitlements.switchUserPlan(id, 'user_free')).credits.total).toBe(18);
    expect((await entitlements.switchUserPlan(id, 'user_pro_annual')).credits.total).toBe(398);
    expect(await t.prisma.userSubscription.count({ where: { userId: id, status: 'ACTIVE' } })).toBe(1);
  });

  it('only this UTC month\'s plan spend counts; a refund lands in its original month; promo and add-on carry over', async () => {
    const id = await user(freePlanId);
    // Last month's spend (and its refund) never touch this month's plan bucket.
    const old = await t.prisma.creditOperation.create({ data: { userId: id, operationKey: unique('old'), job: 'chat_message', mode: 'auto', cost: 5 } });
    await t.prisma.creditLedgerEntry.createMany({ data: [
      { userId: id, operationId: old.id, bucket: 'PLAN', delta: -5, kind: 'SPEND', periodStart: month(-1) },
      { userId: id, bucket: 'PROMO', delta: 4, kind: 'GRANT' },
      { userId: id, bucket: 'ADDON', delta: 100, kind: 'GRANT' },
    ] });
    expect((await entitlements.forUser(id)).credits).toMatchObject({ plan: { used: 0, remaining: 20 }, promo: 4, addon: 100, total: 124 });
    await t.prisma.creditOperation.update({ where: { id: old.id }, data: { operationKey: 'chat:old' } });
    expect(await credits.refund(id, 'chat:old')).toEqual({ refunded: true });
    expect(await t.prisma.creditLedgerEntry.findFirst({ where: { userId: id, kind: 'REFUND' } })).toMatchObject({ bucket: 'PLAN', delta: 5, periodStart: month(-1) });
    expect((await entitlements.forUser(id)).credits.plan).toMatchObject({ used: 0, remaining: 20 });
    // This month: plan first, then promo, then add-on; a refund restores each bucket and is idempotent.
    for (let i = 0; i < 10; i += 1) await credits.spend(id, { job: 'room_design', mode: 'auto', operationKey: `p:${i}` });
    await credits.spend(id, { job: 'room_design', mode: 'auto', operationKey: 'split' }); // promo 2
    await credits.spend(id, { job: 'room_design', mode: 'auto', operationKey: 'split2' }); // promo 2
    await credits.spend(id, { job: 'room_design', mode: 'auto', operationKey: 'split3' }); // addon 2
    expect((await entitlements.forUser(id)).credits).toMatchObject({ plan: { remaining: 0 }, promo: 0, addon: 98, total: 98 });
    expect(await credits.refund(id, 'p:0')).toEqual({ refunded: true });
    expect(await credits.refund(id, 'p:0')).toEqual({ refunded: false });
    expect(await credits.refund(id, 'split2')).toEqual({ refunded: true });
    expect((await entitlements.forUser(id)).credits).toMatchObject({ plan: { used: 18, remaining: 2 }, promo: 2, addon: 98, total: 102 });
  });

  it('vendor and admin accounts read an empty pool and can never spend', async () => {
    const row = await t.prisma.user.create({ data: { email: `${unique('credits-admin')}@test.local`, name: 'Admin fixture', passwordHash: 'inert', role: 'ADMIN' } });
    users.push(row.id);
    expect((await entitlements.forUser(row.id)).credits.total).toBe(0);
    await expect(credits.spend(row.id, { job: 'chat_message', mode: 'auto', operationKey: 'x' })).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
    expect(await t.prisma.userSubscription.count({ where: { userId: row.id } })).toBe(0);
  });

  it('HTTP: /users/me shows credits and modes; self-service takes only the free plan (with the refund quote); the admin assigns paid plans', async () => {
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    const me = (await t.http().get('/api/v1/users/me').set(bearer(account.accessToken)).expect(200)).body;
    expect(me.entitlements).toMatchObject({ plan: { code: 'user_free' }, credits: { total: 20, plan: { limit: 20 } }, modes: ['fast', 'auto'], placementsTotal: { limit: 30 } });
    expect(me.entitlements).not.toHaveProperty('aiAllowanceRemaining');
    expect(me.entitlements).not.toHaveProperty('aiMonthlyCostCapCents');
    // Re-picking the current plan rewrites nothing.
    const subs = await t.prisma.userSubscription.count({ where: { userId: id } });
    expect((await t.http().post('/api/v1/users/me/plan').set(bearer(account.accessToken)).send({ planCode: 'user_free' }).expect(201)).body.refundQuote).toBeNull();
    expect(await t.prisma.userSubscription.count({ where: { userId: id } })).toBe(subs);
    for (const planCode of ['user_plus_monthly', 'user_pro_annual', 'user_studio_monthly']) {
      expect((await t.http().post('/api/v1/users/me/plan').set(bearer(account.accessToken)).send({ planCode }).expect(403)).body.code).toBe('PLAN_ADMIN_ONLY');
    }
    const admin = await adminToken(t);
    const assigned = await t.http().post(`/api/v1/admin/users/${id}/plan`).set(bearer(admin)).send({ planCode: 'user_pro_monthly', note: 'S6 e2e' }).expect(201);
    expect(assigned.body).toMatchObject({ plan: { code: 'user_pro_monthly' }, credits: { total: 400 }, modes: ['fast', 'auto', 'balanced', 'strong'], refundQuote: null });
    expect(await t.prisma.adminAuditLog.findFirst({ where: { action: 'user.plan', targetId: id } })).toMatchObject({ note: 'S6 e2e', metadata: { from: 'user_free', to: 'user_pro_monthly', refundQuote: null } });
    await t.http().post(`/api/v1/admin/users/${id}/plan`).set(bearer(admin)).send({ planCode: 'vendor_pro_monthly' }).expect(403);
    await credits.spend(id, { job: 'chat_message', mode: 'strong', operationKey: 'q' }); // 3 of 400 used
    const cancelled = await t.http().post('/api/v1/users/me/plan').set(bearer(account.accessToken)).send({ planCode: 'user_free' }).expect(201);
    // Pro $19.99 / 400 = 500 E4 per credit; 397 unused → 1,985 ¢. Display only.
    expect(cancelled.body).toMatchObject({ plan: { code: 'user_free' }, credits: { total: 17 }, refundQuote: { currency: 'USD', perCreditE4: 500, unusedPlanCredits: 397, refundMinor: 1985, moneyMoves: false } });
  });

  it('HTTP: GET /plans is the public END_USER list with whitelisted fields and the credit price list', async () => {
    const body = (await t.http().get('/api/v1/plans').expect(200)).body;
    expect(body.plans.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['user_free', 'user_plus_monthly', 'user_pro_monthly', 'user_studio_annual']));
    expect(JSON.stringify(body)).not.toMatch(/aiDailyAttempts|chatDailyMessages|aiMonthlyCostCapCents|chatTiers|designQuota|buildingQuota|vendor_/);
    expect(body).toMatchObject({ defaultMode: 'auto', creditCosts: { room_design: { strong: 14 } }, jobModes: { room_design: ['auto'] }, addon: { blockCredits: 100 } });
    expect((await t.http().get('/api/v1/plans?audience=VENDOR').expect(200)).body.plans).toEqual([]);
  });

  it('HTTP: a propose with a mode the pipeline cannot run is MODE_UNAVAILABLE before any provider call', async () => {
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    const roomRes = await t.http().post('/api/v1/rooms/rect').set(bearer(account.accessToken))
      .send({ name: 'Mode', ceilingHeight: 2.6, width: 4, depth: 5, openings: [] }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(account.accessToken)).send({ roomId: roomRes.body.id, name: 'Mode' }).expect(201);
    const res = await t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('mode'), baseVersion: design.body.version, brief: 'Modern bir salon', mode: 'FULL_ROOM', aiMode: 'strong',
    }).expect(400);
    expect(res.body.code).toBe('MODE_UNAVAILABLE');
    // The propose pipeline does not route by mode yet: fast is unavailable too (S6-2 review).
    const fast = await t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('mode'), baseVersion: design.body.version, brief: 'Modern bir salon', mode: 'PICK_ONLY', aiMode: 'fast',
    }).expect(400);
    expect(fast.body.code).toBe('MODE_UNAVAILABLE');
    await t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('mode'), baseVersion: design.body.version, brief: 'Modern bir salon', mode: 'FULL_ROOM', aiMode: 'turbo',
    }).expect(400);
    expect(await t.prisma.aiCall.count({ where: { userId: id } })).toBe(0);
  });

  it('AI-12 F4: an off-topic brief is 422 OFF_TOPIC with no receipt, no charge and exactly one ai_calls row', async () => {
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    const roomRes = await t.http().post('/api/v1/rooms/rect').set(bearer(account.accessToken))
      .send({ name: 'Off-topic', ceilingHeight: 2.6, width: 4, depth: 5, openings: [] }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(account.accessToken)).send({ roomId: roomRes.body.id, name: 'Off-topic' }).expect(201);
    expect(await total(id)).toBe(20);
    const response = await t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('off-topic'), baseVersion: design.body.version, brief: '17*23 kaç eder?', priceBand: { min: 0, max: 50_000 }, mode: 'FULL_ROOM',
    }).expect(422);
    expect(response.body).toMatchObject({ code: 'AI_PROPOSAL_FAILED', details: { reason: 'OFF_TOPIC' } });
    expect(Object.keys(response.body.details)).toEqual(['reason']);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(0);
    expect(await t.prisma.creditOperation.count({ where: { userId: id } })).toBe(0);
    expect(await total(id)).toBe(20);
    const calls = await t.prisma.aiCall.findMany({ where: { userId: id } });
    expect(calls.map((c) => [c.feature, c.outcome])).toEqual([['brief', 'success']]);
  });

  it('AI-12 F5/F4 review: with a plan of aiDailyAttempts=2 the 3rd (off-topic) proposal of the day is 429 AI_DAILY_LIMIT', async () => {
    const planId = await tinyPlan(10, { aiDailyAttempts: 2 });
    const account = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: account.email } })).id;
    users.push(id);
    await t.prisma.userSubscription.updateMany({ where: { userId: id, status: 'ACTIVE' }, data: { status: 'CANCELLED' } });
    await t.prisma.userSubscription.create({ data: { userId: id, planId } });
    const roomRes = await t.http().post('/api/v1/rooms/rect').set(bearer(account.accessToken))
      .send({ name: 'Daily', ceilingHeight: 2.6, width: 4, depth: 5, openings: [] }).expect(201);
    const design = await t.http().post('/api/v1/designs').set(bearer(account.accessToken)).send({ roomId: roomRes.body.id, name: 'Daily' }).expect(201);
    const propose = () => t.http().post(`/api/v1/designs/${design.body.id}/ai/propose`).set(bearer(account.accessToken)).send({
      requestKey: unique('daily'), baseVersion: design.body.version, brief: 'selam nasılsın', priceBand: { min: 0, max: 50_000 }, mode: 'FULL_ROOM',
    });
    for (let i = 0; i < 2; i += 1) expect((await propose().expect(422)).body.details).toEqual({ reason: 'OFF_TOPIC' });
    const third = await propose().expect(429);
    expect(third.body).toMatchObject({ code: 'AI_DAILY_LIMIT', details: { limit: 2 } });
    expect(await t.prisma.aiCall.count({ where: { userId: id } })).toBe(2);
    expect(await t.prisma.aiProposalReceipt.count({ where: { userId: id } })).toBe(0);
    expect(await total(id)).toBe(10);
  });
});
