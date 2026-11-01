import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService, FeatureNotInPlanException, QuotaExceededException } from './entitlements.service';

const month = new Date('2026-10-01T00:00:00Z');
let freeAllowance = 3;
const plan = (code = 'user_free') => ({
  id: code, code, name: code, period: 'NONE', audience: 'END_USER', roomQuota: 1, designQuota: 1,
  placementQuota: 15, captureEnabled: false, aiEnabled: true,
  aiAllowance: code === 'user_free' ? freeAllowance : 50, variantsEnabled: true,
});
type Receipt = { userId: string; requestKey: string; inputHash: string; createdAt: Date; proposalJson: unknown };
type Subscription = {
  id: string; userId: string; planId: string; status: string; aiAllowanceRemaining: number;
  aiAllowancePeriodStart: Date | null; plan: ReturnType<typeof plan>;
};

function fixture(options: { legacy?: boolean; role?: string; code?: string; remaining?: number; period?: Date | null; allowance?: number } = {}) {
  freeAllowance = options.allowance ?? 3;
  const currentPlan = plan(options.code);
  let subs: Subscription[] = options.legacy ? [] : [{
    id: 's1', userId: 'u1', planId: currentPlan.id, status: 'ACTIVE',
    aiAllowanceRemaining: options.remaining ?? 3,
    aiAllowancePeriodStart: options.period === undefined ? month : options.period, plan: currentPlan,
  }];
  let receipts: Receipt[] = [];
  const tx = {
    $queryRaw: vi.fn(async (_strings?: TemplateStringsArray, ..._values: unknown[]) => [{ id: 'u1' }]),
    user: { findUniqueOrThrow: vi.fn(async () => ({ role: options.role ?? 'END_USER' })) },
    room: { count: vi.fn(async () => 0) }, design: { count: vi.fn(async () => 0) },
    planDefinition: {
      findUnique: vi.fn(async ({ where }: { where: { code: string } }) => plan(where.code)),
      findFirstOrThrow: vi.fn(async () => currentPlan),
    },
    userSubscription: {
      findFirst: vi.fn(async () => subs.find((s) => s.status === 'ACTIVE') ?? null),
      create: vi.fn(async ({ data }: { data: Omit<Subscription, 'id' | 'plan'> }) => {
        const row = { ...data, id: `s${subs.length + 1}`, status: 'ACTIVE', plan: plan(data.planId) };
        subs.unshift(row); return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Subscription> }) => {
        const row = subs.find((s) => s.id === where.id)!; Object.assign(row, data); return row;
      }),
      updateMany: vi.fn(async ({ where, data }: {
        where: { id?: string; status: string; aiAllowanceRemaining?: { gt: number } };
        data: { status?: string; aiAllowanceRemaining?: { decrement: number } };
      }) => {
        const rows = subs.filter((s) => s.status === where.status && (!where.id || s.id === where.id) &&
          (!where.aiAllowanceRemaining || s.aiAllowanceRemaining > where.aiAllowanceRemaining.gt));
        rows.forEach((s) => {
          if (data.status) s.status = data.status;
          if (data.aiAllowanceRemaining) s.aiAllowanceRemaining -= data.aiAllowanceRemaining.decrement;
        });
        return { count: rows.length };
      }),
    },
    aiProposalReceipt: {
      findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string; requestKey: string } } }) =>
        receipts.find((r) => r.userId === where.userId_requestKey.userId && r.requestKey === where.userId_requestKey.requestKey) ?? null),
      count: vi.fn(async ({ where }: { where: { createdAt: { gte: Date; lt: Date } } }) =>
        receipts.filter((r) => r.createdAt >= where.createdAt.gte && r.createdAt < where.createdAt.lt).length),
      create: vi.fn(async ({ data }: { data: Omit<Receipt, 'createdAt'> & { createdAt?: Date } }) => {
        const row = { ...data, createdAt: data.createdAt ?? new Date() }; receipts.push(row); return row;
      }),
    },
  };
  // A transaction mock can prove call ordering/rollback; DB lock semantics are covered by the unrun e2e suite.
  let queue = Promise.resolve();
  const db = { ...tx, $transaction: vi.fn(<T>(action: (db: typeof tx) => Promise<T>) => {
    const task = queue.then(async () => {
      const savedSubs = structuredClone(subs), savedReceipts = structuredClone(receipts);
      try { return await action(tx); } catch (error) { subs = savedSubs; receipts = savedReceipts; throw error; }
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
  }) };
  return { service: new EntitlementsService(db as unknown as PrismaService), tx, db, subs: () => subs, receipts: () => receipts };
}
const context = (key = 'request-1', hash = 'a'.repeat(64)) => ({ requestKey: key, inputHash: hash });

describe('AI proposal allowance', () => {
  afterEach(() => vi.useRealTimers());
  const time = () => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); };

  it('initializes a legacy free account under a user lock once, including simultaneous reads', async () => {
    time(); const f = fixture({ legacy: true });
    const results = await Promise.all([f.service.forUser('u1'), f.service.forUser('u1')]);
    expect(results.map((e) => e.aiAllowanceRemaining)).toEqual([3, 3]);
    expect(f.tx.userSubscription.create).toHaveBeenCalledTimes(1);
    // S-2: the read is lock-free; the lock is taken before the re-read that decides whether to create.
    expect(f.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(f.tx.userSubscription.findFirst.mock.invocationCallOrder.at(-1)!);
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('takes a plain lock-free read for the common case: no transaction, no lock, no write (S-2)', async () => {
    time(); const f = fixture({ remaining: 2 });
    const ent = await f.service.forUser('u1');
    await f.service.assertUser('u1', 'ai.propose');
    await f.service.assertUser('u1', 'room.create');
    expect(ent.aiAllowanceRemaining).toBe(2);
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.update).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.create).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'VENDOR_USER'])('answers %s without a lock or a write when it has no subscription (S-2)', async (role) => {
    time(); const f = fixture({ legacy: true, role });
    await f.service.forUser('u1');
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('locks only to refresh a stale free month, and still locks for debits and plan switches (S-2)', async () => {
    time(); const f = fixture({ remaining: 0 });
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    await f.service.forUser('u1');
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(1);
    await f.service.consumeAiProposal('u1', context(), {});
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(2);
    await f.service.switchUserPlan('u1', 'user_free');
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('serialises with FOR NO KEY UPDATE, which does not conflict with FK inserts (S-1)', async () => {
    time(); const f = fixture();
    await f.service.consumeAiProposal('u1', context(), {});
    const sql = (f.tx.$queryRaw.mock.calls[0]![0] as unknown as string[]).join('?');
    expect(sql).toContain('FOR NO KEY UPDATE');
    expect(sql).not.toMatch(/FOR UPDATE/);
  });

  it.each([[5, 5], [0, 0], [1, 1]])('reads the free allowance from the plan row (%i), not a constant (S-4)', async (allowance, expected) => {
    time();
    const legacy = fixture({ legacy: true, allowance });
    expect((await legacy.service.forUser('u1')).aiAllowanceRemaining).toBe(expected);
    const rollover = fixture({ remaining: 0, allowance });
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    expect((await rollover.service.forUser('u1')).aiAllowanceRemaining).toBe(expected);
    const switching = fixture({ code: 'user_premium_monthly', allowance });
    expect((await switching.service.switchUserPlan('u1', 'user_free')).aiAllowanceRemaining).toBe(expected);
  });

  it('subtracts this month\'s receipts from the configured allowance and never goes negative (S-4)', async () => {
    time(); const f = fixture({ period: null, remaining: 0, allowance: 5 });
    for (const key of ['a', 'b']) f.receipts().push({ userId: 'u1', ...context(key), proposalJson: {}, createdAt: new Date() });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(3);
    const lowered = fixture({ period: null, remaining: 0, allowance: 1 });
    for (const key of ['a', 'b']) lowered.receipts().push({ userId: 'u1', ...context(key), proposalJson: {}, createdAt: new Date() });
    expect((await lowered.service.forUser('u1')).aiAllowanceRemaining).toBe(0);
  });

  it('initializes a newly registered free row with an unset period and counts prior receipts', async () => {
    time(); const f = fixture({ period: null, remaining: 0 });
    f.receipts().push({ userId: 'u1', ...context(), proposalJson: {}, createdAt: new Date() });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(2);
    expect(f.subs()[0]!.aiAllowancePeriodStart).toEqual(month);
  });

  it('does not replenish a same-month allowance on entitlement reads or assertions', async () => {
    time(); const f = fixture({ remaining: 1 });
    await f.service.assertUser('u1', 'ai.propose');
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(1);
    expect(f.tx.userSubscription.update).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.updateMany).not.toHaveBeenCalled();
  });

  it('resets free allowance at the UTC month boundary, with no rollover', async () => {
    time(); const f = fixture({ remaining: 0 });
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(3);
    expect(f.subs()[0]!.aiAllowancePeriodStart).toEqual(new Date('2026-11-01T00:00:00Z'));
  });

  it('uses the post-lock month for both the debit and receipt across UTC midnight', async () => {
    time(); vi.setSystemTime(new Date('2026-10-31T23:59:59.999Z'));
    const f = fixture({ remaining: 0 });
    const afterLock = new Date('2026-11-01T00:00:00.001Z');
    f.tx.$queryRaw.mockImplementationOnce(async () => {
      vi.setSystemTime(afterLock); return [{ id: 'u1' }];
    });
    await f.service.consumeAiProposal('u1', context(), {});
    expect(f.tx.aiProposalReceipt.create.mock.calls[0]![0].data).toMatchObject({
      createdAt: afterLock, allowancePeriodStart: new Date('2026-11-01T00:00:00Z'),
    });
    expect((await f.service.switchUserPlan('u1', 'user_free')).aiAllowanceRemaining).toBe(2);
  });

  it.each(['ADMIN', 'VENDOR_USER'])('never subscribes or consumes for %s', async (role) => {
    time(); const f = fixture({ legacy: true, role });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(0);
    expect(f.tx.userSubscription.create).not.toHaveBeenCalled();
    await expect(f.service.consumeAiProposal('u1', context(), {})).rejects.toBeInstanceOf(FeatureNotInPlanException);
  });

  it('leaves premium allowance unchanged across month refresh', async () => {
    time(); const f = fixture({ code: 'user_premium_monthly', period: null, remaining: 17 });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(17);
    expect(f.tx.aiProposalReceipt.count).not.toHaveBeenCalled();
  });

  it('debits one successful proposal, snapshots it, and replays without another charge', async () => {
    time(); const f = fixture(); const proposal = { scene: { items: [] }, notes: ['valid'] };
    const first = await f.service.consumeAiProposal('u1', context(), proposal);
    proposal.notes.push('mutated');
    expect(first.proposalJson).toEqual({ scene: { items: [] }, notes: ['valid'] });
    expect(await f.service.consumeAiProposal('u1', context(), {})).toEqual(first);
    expect(await f.service.aiProposalReceipt('u1', context())).toEqual(first);
    expect(f.subs()[0]!.aiAllowanceRemaining).toBe(2);
    expect(f.receipts()).toHaveLength(1);
  });

  it('rejects a replay with a different input before spending', async () => {
    time(); const f = fixture();
    await f.service.consumeAiProposal('u1', context(), {});
    await expect(f.service.consumeAiProposal('u1', context('request-1', 'b'.repeat(64)), {})).rejects.toMatchObject({
      response: { code: 'AI_IDEMPOTENCY_CONFLICT' },
    });
    await expect(f.service.aiProposalReceipt('u1', context('request-1', 'b'.repeat(64)))).rejects.toMatchObject({
      response: { code: 'AI_IDEMPOTENCY_CONFLICT' },
    });
    expect(f.subs()[0]!.aiAllowanceRemaining).toBe(2);
  });

  it('checks the current plan again at finalization', async () => {
    time(); const f = fixture();
    await f.service.assertUser('u1', 'ai.propose');
    f.subs()[0]!.plan.aiEnabled = false;
    await expect(f.service.consumeAiProposal('u1', context(), {})).rejects.toBeInstanceOf(FeatureNotInPlanException);
    expect(f.receipts()).toHaveLength(0);
    expect(f.subs()[0]!.aiAllowanceRemaining).toBe(3);
  });

  it('rejects exhaustion using the atomic conditional decrement result', async () => {
    time(); const f = fixture({ remaining: 0 });
    await expect(f.service.consumeAiProposal('u1', context(), {})).rejects.toBeInstanceOf(QuotaExceededException);
    expect(f.receipts()).toHaveLength(0);
  });

  it('rolls debit back when receipt persistence fails', async () => {
    time(); const f = fixture();
    f.tx.aiProposalReceipt.create.mockRejectedValueOnce(new Error('simulated write failure'));
    await expect(f.service.consumeAiProposal('u1', context(), {})).rejects.toThrow('simulated write failure');
    expect(f.subs()[0]!.aiAllowanceRemaining).toBe(3);
    expect(f.receipts()).toHaveLength(0);
  });

  it('counts receipts across subscription history when switching back to free repeatedly', async () => {
    time(); const f = fixture({ code: 'user_premium_monthly' });
    await f.service.consumeAiProposal('u1', context(), {});
    expect((await f.service.switchUserPlan('u1', 'user_free')).aiAllowanceRemaining).toBe(2);
    expect((await f.service.switchUserPlan('u1', 'user_free')).aiAllowanceRemaining).toBe(2);
  });

  it('rejects strings and keys JSONB cannot store (U+0000, unpaired surrogates) as a clean 400 (N-7)', async () => {
    const f = fixture();
    for (const proposal of [
      { text: 'a\u0000b' }, { nested: { list: ['ok', 'x\u0000'] } }, { ['k\u0000']: 1 }, { text: 'lone \ud83d high' }, { text: 'lone \ude00 low' },
    ]) {
      await expect(f.service.consumeAiProposal('u1', context(), proposal)).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    }
    expect(f.db.$transaction).not.toHaveBeenCalled();
    await expect(f.service.consumeAiProposal('u1', context(), { text: 'valid pair \ud83d\ude00 ğüşiçö' })).resolves.toBeDefined();
  });

  it('looks up a receipt only for the asking user, and returns null when there is none (N-7)', async () => {
    time(); const f = fixture();
    expect(await f.service.aiProposalReceipt('u1', context())).toBeNull();
    f.receipts().push({ userId: 'other', ...context(), proposalJson: { secret: true }, createdAt: new Date() });
    expect(await f.service.aiProposalReceipt('u1', context())).toBeNull();
    await expect(f.service.aiProposalReceipt('u1', context('', 'bad'))).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
  });

  it('answers a non-customer plan switch with a role error, not a plan-gating one (N-8)', async () => {
    time(); const f = fixture({ role: 'VENDOR_USER' });
    await expect(f.service.switchUserPlan('u1', 'user_free')).rejects.toMatchObject({ response: { code: 'PLAN_UNKNOWN' } });
  });

  it('rejects invalid context and nonfinite/oversized snapshots before starting a transaction', async () => {
    const f = fixture();
    await expect(f.service.consumeAiProposal('u1', context('', 'bad'), {})).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    await expect(f.service.consumeAiProposal('u1', context(), { n: NaN })).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    await expect(f.service.consumeAiProposal('u1', context(), { text: 'x'.repeat(256 * 1024) })).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    expect(f.db.$transaction).not.toHaveBeenCalled();
  });
});

describe('AI room draft entitlement (AI-05)', () => {
  // The fixture's allowance period starts 2026-10-01; pin the clock inside it so the period has not reset.
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it('needs only an AI-enabled plan: no allowance check and no allowance write', async () => {
    const f = fixture({ remaining: 0 });
    await expect(f.service.assertUser('u1', 'ai.propose')).rejects.toBeInstanceOf(QuotaExceededException);
    await expect(f.service.assertUser('u1', 'ai.room.draft')).resolves.toBeUndefined();
    expect(f.tx.userSubscription.updateMany).not.toHaveBeenCalled();
    expect(f.tx.aiProposalReceipt.create).not.toHaveBeenCalled();
    expect(f.subs()[0]!.aiAllowanceRemaining).toBe(0);
  });

  it('a plan without AI is FEATURE_NOT_IN_PLAN', async () => {
    const f = fixture();
    f.subs()[0]!.plan.aiEnabled = false;
    await expect(f.service.assertUser('u1', 'ai.room.draft')).rejects.toBeInstanceOf(FeatureNotInPlanException);
  });

  it.each(['ADMIN', 'VENDOR_USER'])('%s is refused even though the default plan has AI on (mirrors consumeAiProposal)', async (role) => {
    const f = fixture({ legacy: true, role });
    await expect(f.service.assertUser('u1', 'ai.room.draft')).rejects.toBeInstanceOf(FeatureNotInPlanException);
  });
});
