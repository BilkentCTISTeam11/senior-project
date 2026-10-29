import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EntitlementsService } from '../src/entitlements/entitlements.service';
import { createTestApp, type TestApp, unique } from './helpers/app';

// Written for a future explicitly authorized isolated-DB run; do not run as part of AI-01 implementation.
describe('AI allowance transactional races', () => {
  let t: TestApp;
  let entitlements: EntitlementsService;
  let freePlanId: string;
  const users: string[] = [];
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
    t = await createTestApp();
    entitlements = t.app.get(EntitlementsService);
    freePlanId = (await t.prisma.planDefinition.findUniqueOrThrow({ where: { code: 'user_free' } })).id;
  });
  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.aiCall.deleteMany({ where: { userId: { in: users } } });
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    }
    finally { await t.close(); }
  });

  it('creates one legacy subscription under concurrent entitlement reads', async () => {
    const id = await user();
    await Promise.all([entitlements.forUser(id), entitlements.forUser(id)]);
    expect(await t.prisma.userSubscription.count({ where: { userId: id, status: 'ACTIVE' } })).toBe(1);
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(3);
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
    const id = await user(3);
    await entitlements.consumeAiProposal(id, context(), {});
    await entitlements.switchUserPlan(id, 'user_premium_monthly');
    expect((await entitlements.switchUserPlan(id, 'user_free')).aiAllowanceRemaining).toBe(2);
    expect((await entitlements.switchUserPlan(id, 'user_free')).aiAllowanceRemaining).toBe(2);
    await t.prisma.userSubscription.updateMany({
      where: { userId: id, status: 'ACTIVE' },
      data: { aiAllowancePeriodStart: new Date('2000-01-01T00:00:00Z'), aiAllowanceRemaining: 0 },
    });
    expect((await entitlements.forUser(id)).aiAllowanceRemaining).toBe(2);
  });
});
