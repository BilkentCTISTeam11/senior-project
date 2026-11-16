import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService, FeatureNotInPlanException, QuotaExceededException } from './entitlements.service';

const month = new Date('2026-10-01T00:00:00Z');
let freeAllowance = 3;
let designQuota = 1;
const plan = (code = 'user_free') => ({
  id: code, code, name: code, period: 'NONE', audience: 'END_USER', roomQuota: 1, buildingQuota: code === 'user_free' ? 0 : 3, designQuota,
  placementQuota: 15, captureEnabled: false, aiEnabled: true,
  // AI-12 F5: premium monthly and annual are both 300 per UTC month, with per-plan daily attempts and cost cap.
  aiAllowance: code === 'user_free' ? freeAllowance : 300, variantsEnabled: true,
  aiDailyAttempts: code === 'user_free' ? 10 : 30, aiMonthlyCostCapCents: code === 'user_free' ? 50 : 200,
});
type Receipt = { userId: string; requestKey: string; inputHash: string; createdAt: Date; proposalJson: unknown };
type Subscription = {
  id: string; userId: string; planId: string; status: string; aiAllowanceRemaining: number;
  aiAllowancePeriodStart: Date | null; plan: ReturnType<typeof plan>;
};

function fixture(options: { legacy?: boolean; role?: string; code?: string; remaining?: number; period?: Date | null; allowance?: number; roomUnits?: number; buildings?: number; standalone?: number; sets?: number; designQuota?: number } = {}) {
  freeAllowance = options.allowance ?? 3;
  designQuota = options.designQuota ?? 1;
  const currentPlan = plan(options.code);
  let subs: Subscription[] = options.legacy ? [] : [{
    id: 's1', userId: 'u1', planId: currentPlan.id, status: 'ACTIVE',
    aiAllowanceRemaining: options.remaining ?? 3,
    aiAllowancePeriodStart: options.period === undefined ? month : options.period, plan: currentPlan,
  }];
  let receipts: Receipt[] = [];
  let beforeWrite: ((rows: Subscription[]) => void) | undefined;
  // P3-quota: `rooms.used` is one raw SQL count; the user lock is the other raw query. Two spies keep them apart.
  const lock = vi.fn(async (_strings?: TemplateStringsArray, ..._values: unknown[]) => [{ id: 'u1' }]);
  const roomUnits = vi.fn(async (_strings?: TemplateStringsArray, ..._values: unknown[]) => [{ n: options.roomUnits ?? 0 }]);
  const order: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('?').includes('FOR NO KEY UPDATE')) { order.push('lock'); return lock(strings, ...values); }
      order.push('count'); return roomUnits(strings, ...values);
    }),
    user: { findUniqueOrThrow: vi.fn(async () => ({ role: options.role ?? 'END_USER' })) },
    design: { count: vi.fn(async (_args?: unknown) => options.standalone ?? 0) },
    homeDesign: { count: vi.fn(async (_args?: unknown) => options.sets ?? 0) },
    building: { count: vi.fn(async () => options.buildings ?? 0) },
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
        where: { id?: string; status: string; aiAllowanceRemaining?: { gt: number }; aiAllowancePeriodStart?: Date | null };
        data: { status?: string; aiAllowanceRemaining?: number | { decrement: number }; aiAllowancePeriodStart?: Date | null };
      }) => {
        // A hook to simulate a concurrent writer (an admin reset) right before the conditional write runs.
        beforeWrite?.(subs);
        const rows = subs.filter((s) => s.status === where.status && (!where.id || s.id === where.id) &&
          (!where.aiAllowanceRemaining || s.aiAllowanceRemaining > where.aiAllowanceRemaining.gt) &&
          (!('aiAllowancePeriodStart' in where) || (s.aiAllowancePeriodStart?.getTime() ?? null) === (where.aiAllowancePeriodStart?.getTime() ?? null)));
        rows.forEach((s) => {
          if (data.status) s.status = data.status;
          if (typeof data.aiAllowanceRemaining === 'number') s.aiAllowanceRemaining = data.aiAllowanceRemaining;
          else if (data.aiAllowanceRemaining) s.aiAllowanceRemaining -= data.aiAllowanceRemaining.decrement;
          if ('aiAllowancePeriodStart' in data) s.aiAllowancePeriodStart = data.aiAllowancePeriodStart ?? null;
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
  return {
    service: new EntitlementsService(db as unknown as PrismaService), tx, db, lock, roomUnits, order, subs: () => subs, receipts: () => receipts,
    onBeforeWrite: (hook: ((rows: Subscription[]) => void) | undefined) => { beforeWrite = hook; },
  };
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
    expect(f.lock.mock.invocationCallOrder[0]).toBeLessThan(f.tx.userSubscription.findFirst.mock.invocationCallOrder.at(-1)!);
    expect(f.lock).toHaveBeenCalledTimes(2);
  });

  it('takes a plain lock-free read for the common case: no transaction, no lock, no write (S-2)', async () => {
    time(); const f = fixture({ remaining: 2 });
    const ent = await f.service.forUser('u1');
    await f.service.assertUser('u1', 'ai.propose');
    await f.service.assertUser('u1', 'room.create');
    expect(ent.aiAllowanceRemaining).toBe(2);
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.lock).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.update).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.create).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'VENDOR_USER'])('answers %s without a lock or a write when it has no subscription (S-2)', async (role) => {
    time(); const f = fixture({ legacy: true, role });
    await f.service.forUser('u1');
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.lock).not.toHaveBeenCalled();
  });

  it('locks only to refresh a stale free month, and still locks for debits and plan switches (S-2)', async () => {
    time(); const f = fixture({ remaining: 0 });
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    await f.service.forUser('u1');
    expect(f.lock).toHaveBeenCalledTimes(1);
    await f.service.consumeAiProposal('u1', context(), {});
    expect(f.lock).toHaveBeenCalledTimes(2);
    await f.service.switchUserPlan('u1', 'user_free');
    expect(f.lock).toHaveBeenCalledTimes(3);
  });

  it('serialises with FOR NO KEY UPDATE, which does not conflict with FK inserts (S-1)', async () => {
    time(); const f = fixture();
    await f.service.consumeAiProposal('u1', context(), {});
    const sql = (f.lock.mock.calls[0]![0] as unknown as string[]).join('?');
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
    const switching = fixture({ code: 'user_premium_monthly', remaining: 300, allowance });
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
    f.lock.mockImplementationOnce(async () => {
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

  it('AI-12 F5: premium refills at the UTC month boundary to 300 minus this month\'s receipts (inverted)', async () => {
    time(); const f = fixture({ code: 'user_premium_monthly', remaining: 17 });
    // same month: a plain read, no refresh
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(17);
    expect(f.tx.aiProposalReceipt.count).not.toHaveBeenCalled();
    f.receipts().push({ userId: 'u1', ...context('oct'), proposalJson: {}, createdAt: new Date('2026-10-20T00:00:00Z') });
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    f.receipts().push({ userId: 'u1', ...context('nov'), proposalJson: {}, createdAt: new Date('2026-11-01T00:00:00Z') });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(299);
    expect(f.subs()[0]!.aiAllowancePeriodStart).toEqual(new Date('2026-11-01T00:00:00Z'));
  });

  it('AI-12 F5: the annual plan is 300 each calendar month, not 300 a year', async () => {
    time(); const f = fixture({ code: 'user_premium_annual', remaining: 0 });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(0);
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(300);
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(300);
  });

  it('AI-12 F5: a NULL period start (admin edit or migration) makes a premium row recompute on the next read', async () => {
    time(); const f = fixture({ code: 'user_premium_monthly', period: null, remaining: 17 });
    f.receipts().push({ userId: 'u1', ...context(), proposalJson: {}, createdAt: new Date() });
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(299);
    expect(f.subs()[0]!.aiAllowancePeriodStart).toEqual(month);
  });

  it('AI-12 F5 review: the lazy refresh is compare-and-set, so an admin allowance reset made meanwhile is not overwritten', async () => {
    time(); const f = fixture({ code: 'user_premium_monthly', remaining: 17 });
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    let resets = 0;
    // The admin raises the allowance and resets the period to NULL between our read and our write (once).
    f.onBeforeWrite((rows) => {
      if (resets++ > 0) return;
      rows[0]!.plan = { ...rows[0]!.plan, aiAllowance: 400 };
      rows[0]!.aiAllowancePeriodStart = null;
    });
    // The re-read sees the reset and recomputes from the new allowance (400), not the stale 300.
    expect((await f.service.forUser('u1')).aiAllowanceRemaining).toBe(400);
    expect(f.subs()[0]!.aiAllowancePeriodStart).toEqual(new Date('2026-11-01T00:00:00Z'));
    expect(f.tx.userSubscription.updateMany).toHaveBeenCalledTimes(2);
    expect(f.tx.userSubscription.updateMany.mock.calls[0]![0].where).toMatchObject({ id: 's1', aiAllowancePeriodStart: month });
  });

  it('AI-12 F5: exposes the plan\'s daily attempts and monthly cost cap', async () => {
    time();
    expect(await fixture().service.forUser('u1')).toMatchObject({ aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 });
    expect(await fixture({ code: 'user_premium_annual' }).service.forUser('u1')).toMatchObject({ aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 });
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

  it('counts receipts across subscription history when switching plans repeatedly (M3: no fresh grant)', async () => {
    time(); const f = fixture({ code: 'user_premium_monthly', remaining: 300 });
    await f.service.consumeAiProposal('u1', context(), {});
    expect(f.subs()[0]!.aiAllowanceRemaining).toBe(299);
    expect((await f.service.switchUserPlan('u1', 'user_free')).aiAllowanceRemaining).toBe(2);
    expect((await f.service.switchUserPlan('u1', 'user_free')).aiAllowanceRemaining).toBe(2);
    expect((await f.service.switchUserPlan('u1', 'user_premium_monthly')).aiAllowanceRemaining).toBe(299);
    expect((await f.service.switchUserPlan('u1', 'user_premium_annual')).aiAllowanceRemaining).toBe(299);
    expect(f.subs().filter((s) => s.status === 'ACTIVE')).toHaveLength(1);
    expect(f.subs()[0]!.aiAllowancePeriodStart).toEqual(month);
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

describe('room quota counts homes (P3-quota)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it('reports the home-based count as rooms.used and counts it with one SQL over homes, rooms without a space and live non-template rooms', async () => {
    const f = fixture({ roomUnits: 4 });
    expect((await f.service.forUser('u1')).rooms).toEqual({ used: 4, limit: 1 });
    const sql = (f.roomUnits.mock.calls[0]![0] as unknown as string[]).join('?');
    // P3-8a §8: a building counts as one unit, a home outside any building as one, a legacy home-less room as one.
    expect(sql).toContain('count(DISTINCT COALESCE(bu.building_id, s.home_id, r.id))');
    expect(sql).toContain('LEFT JOIN home_spaces s ON s.room_id = r.id');
    expect(sql).toContain('LEFT JOIN building_units bu ON bu.home_id = s.home_id');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('r.is_template = false');
    expect(f.roomUnits.mock.calls[0]!.slice(1)).toEqual(['u1']);
  });

  it('assertRoomCreate locks the user inside the given transaction (no nested transaction), then counts, then passes below the limit', async () => {
    const f = fixture({ roomUnits: 0 });
    await expect(f.service.assertRoomCreate('u1', f.tx as never)).resolves.toBeUndefined();
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.order).toEqual(['lock', 'count']);
    expect((f.lock.mock.calls[0]![0] as unknown as string[]).join('?')).toContain('FOR NO KEY UPDATE');
  });

  it('assertRoomCreate throws the QUOTA_EXCEEDED of assertUser(room.create) at the limit, with used = units + 1', async () => {
    const f = fixture({ roomUnits: 1 });
    const error = await f.service.assertRoomCreate('u1', f.tx as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaExceededException);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ code: 'QUOTA_EXCEEDED', action: 'room.create', used: 2, limit: 1 });
    const advisory = await f.service.assertUser('u1', 'room.create').catch((e: unknown) => e);
    expect((advisory as QuotaExceededException).getResponse()).toEqual((error as QuotaExceededException).getResponse());
  });

  it('assertRoomCreate with an unlimited plan never refuses', async () => {
    const f = fixture({ roomUnits: 500 });
    f.subs()[0]!.plan.roomQuota = null as never;
    await expect(f.service.assertRoomCreate('u1', f.tx as never)).resolves.toBeUndefined();
  });
});

describe('building quota (P3-8a §8)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it('the free plan refuses building.create (limit 0) with the QUOTA_EXCEEDED shape, under the user lock and no nested transaction', async () => {
    const f = fixture({ buildings: 0 });
    const error = await f.service.assertBuildingCreate('u1', f.tx as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaExceededException);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ code: 'QUOTA_EXCEEDED', action: 'building.create', used: 1, limit: 0 });
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.order[0]).toBe('lock');
    const advisory = await f.service.assertUser('u1', 'building.create').catch((e: unknown) => e);
    expect((advisory as QuotaExceededException).getResponse()).toEqual((error as QuotaExceededException).getResponse());
  });

  it('a premium plan allows 3 buildings: the third passes, the fourth is refused', async () => {
    const two = fixture({ code: 'user_premium_monthly', buildings: 2 });
    await expect(two.service.assertBuildingCreate('u1', two.tx as never)).resolves.toBeUndefined();
    const three = fixture({ code: 'user_premium_monthly', buildings: 3 });
    const error = await three.service.assertBuildingCreate('u1', three.tx as never).catch((e: unknown) => e);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ action: 'building.create', used: 4, limit: 3 });
  });

  it('a downgrade (more buildings than the quota) blocks only the create: entitlements still read', async () => {
    const f = fixture({ buildings: 2 });
    await expect(f.service.forUser('u1')).resolves.toBeDefined();
    await expect(f.service.assertBuildingCreate('u1', f.tx as never)).rejects.toBeInstanceOf(QuotaExceededException);
  });
});

describe('P3-7 Rev 4: design units (a set is one unit)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it('designs.used = live standalone designs + live sets of live homes, counted with the member and home filters', async () => {
    const f = fixture({ standalone: 2, sets: 3, designQuota: 30 });
    expect((await f.service.forUser('u1')).designs).toEqual({ used: 5, limit: 30 });
    expect(f.tx.design.count).toHaveBeenCalledWith({ where: { userId: 'u1', deletedAt: null, homeDesignId: null } });
    expect(f.tx.homeDesign.count).toHaveBeenCalledWith({ where: { userId: 'u1', deletedAt: null, home: { deletedAt: null } } });
  });

  it('an EMPTY set is one unit (nothing but the set row counts)', async () => {
    const f = fixture({ standalone: 0, sets: 1, designQuota: 3 });
    expect((await f.service.forUser('u1')).designs.used).toBe(1);
  });

  it('create passes when used - adopted + 1 <= limit, even at a full quota, and refuses one over it; it runs `inLock` AFTER the user lock', async () => {
    const full = fixture({ standalone: 3, designQuota: 3 });
    await expect(full.service.assertDesignUnitCreate('u1', full.tx as never, async () => 3)).resolves.toBeUndefined();
    expect(full.order[0]).toBe('lock');
    const error = await fixture({ standalone: 3, designQuota: 3 }).service.assertDesignUnitCreate('u1', full.tx as never, async () => 0).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaExceededException);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ code: 'QUOTA_EXCEEDED', action: 'design.create', used: 4, limit: 3 });
    const partial = fixture({ standalone: 3, designQuota: 3 });
    await expect(partial.service.assertDesignUnitCreate('u1', partial.tx as never, async () => 1)).resolves.toBeUndefined(); // 3 - 1 + 1
  });

  it('the callback sees the user lock already taken, and its own error (the per-home set cap) propagates before any quota check', async () => {
    const f = fixture({ standalone: 0, designQuota: 3 });
    const seen: string[] = [];
    await expect(f.service.assertDesignUnitCreate('u1', f.tx as never, async () => { seen.push(...f.order); throw new Error('cap'); })).rejects.toThrow('cap');
    expect(seen).toEqual(['lock']);
    expect(f.tx.homeDesign.count).not.toHaveBeenCalled();
  });
});
