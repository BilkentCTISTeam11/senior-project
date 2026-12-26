import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeatureNotInPlanException, placementRefusal, placementsLeft, QuotaExceededException } from './entitlements.service';
import { context, fixture, month, room } from './__fixtures__/credit-db';

describe('S6 credits: entitlements, proposals and plan switches', () => {
  afterEach(() => vi.useRealTimers());
  const time = () => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); };

  it('initializes a legacy free account under a user lock once, including simultaneous reads, with the full pool', async () => {
    time(); const f = fixture({ legacy: true });
    const results = await Promise.all([f.service.forUser('u1'), f.service.forUser('u1')]);
    expect(results.map((e) => e.credits.total)).toEqual([20, 20]);
    expect(f.tx.userSubscription.create).toHaveBeenCalledTimes(1);
    // S6: the new subscription writes no legacy allowance columns.
    expect(f.tx.userSubscription.create.mock.calls[0]![0].data).toEqual({ userId: 'u1', planId: 'user_free' });
    expect(f.lock.mock.invocationCallOrder[0]).toBeLessThan(f.tx.userSubscription.findFirst.mock.invocationCallOrder.at(-1)!);
    expect(f.lock).toHaveBeenCalledTimes(2);
  });

  it('takes a plain lock-free read for the common case, also across a UTC month change (no refresh write) (S-2)', async () => {
    time(); const f = fixture();
    const ent = await f.service.forUser('u1');
    await f.service.assertUser('u1', 'room.create');
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    await f.service.forUser('u1');
    expect(ent).toMatchObject({ credits: { total: 20, promo: 0, addon: 0, plan: { limit: 20, used: 0, remaining: 20, periodStart: month } }, modes: ['fast', 'auto'], placementsTotal: { used: 0, limit: 30 } });
    expect(ent).not.toHaveProperty('aiAllowanceRemaining');
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.lock).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.create).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.updateMany).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'VENDOR_USER'])('answers %s with the default plan, a zero pool, no lock and no write (S-2)', async (role) => {
    time(); const f = fixture({ legacy: true, role });
    const ent = await f.service.forUser('u1');
    expect(ent.plan.code).toBe('user_free');
    expect(ent.credits.total).toBe(0);
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.lock).not.toHaveBeenCalled();
    await expect(f.service.consumeAiProposal('u1', context(), {}, room)).rejects.toBeInstanceOf(FeatureNotInPlanException);
    await expect(f.credits.spend('u1', { job: 'chat_message', mode: 'auto', operationKey: 'chat:x' })).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
    expect(f.operations()).toHaveLength(0);
  });

  it('serialises with FOR NO KEY UPDATE, which does not conflict with FK inserts (S-1)', async () => {
    time(); const f = fixture();
    await f.service.consumeAiProposal('u1', context(), {}, room);
    const sql = (f.lock.mock.calls[0]![0] as unknown as string[]).join('?');
    expect(sql).toContain('FOR NO KEY UPDATE');
    expect(sql).not.toMatch(/FOR UPDATE/);
  });

  it('reads the monthly credits from the plan row, not a constant', async () => {
    time();
    expect((await fixture({ credits: 5 }).service.forUser('u1')).credits.total).toBe(5);
    expect((await fixture({ credits: 0 }).service.forUser('u1')).credits.total).toBe(0);
  });

  it('exposes the plan\'s daily attempts and monthly cost cap', async () => {
    time();
    expect(await fixture().service.forUser('u1')).toMatchObject({ aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 });
    expect(await fixture({ code: 'user_pro_annual' }).service.forUser('u1')).toMatchObject({ aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 });
  });

  it('charges a proposal at the job and mode price, writes the receipt with what was charged, and replays without another charge', async () => {
    time(); const f = fixture(); const proposal = { scene: { items: [] }, notes: ['valid'] };
    const first = await f.service.consumeAiProposal('u1', context(), proposal, room);
    proposal.notes.push('mutated');
    expect(first.proposalJson).toEqual({ scene: { items: [] }, notes: ['valid'] });
    expect(first).toMatchObject({ credits: 2, aiMode: 'auto', operationId: 'op1', allowancePeriodStart: month });
    expect(f.operations()).toEqual([expect.objectContaining({ operationKey: 'proposal:request-1', job: 'room_design', mode: 'auto', cost: 2, status: 'SPENT' })]);
    expect(await f.service.consumeAiProposal('u1', context(), {}, room)).toEqual(first);
    expect(await f.service.aiProposalReceipt('u1', context())).toEqual(first);
    expect((await f.service.forUser('u1')).credits).toMatchObject({ total: 18, plan: { used: 2, remaining: 18 } });
    expect(f.receipts()).toHaveLength(1);
    expect(f.operations()).toHaveLength(1);
  });

  it('charges a PICK_ONLY proposal as a product suggestion (auto = 1)', async () => {
    time(); const f = fixture();
    await f.service.consumeAiProposal('u1', context(), {}, { job: 'product_suggestion', mode: 'auto' });
    expect((await f.service.forUser('u1')).credits.total).toBe(19);
  });

  it('rejects a replay with a different input before spending', async () => {
    time(); const f = fixture();
    await f.service.consumeAiProposal('u1', context(), {}, room);
    await expect(f.service.consumeAiProposal('u1', context('request-1', 'b'.repeat(64)), {}, room)).rejects.toMatchObject({
      response: { code: 'AI_IDEMPOTENCY_CONFLICT' },
    });
    await expect(f.service.aiProposalReceipt('u1', context('request-1', 'b'.repeat(64)))).rejects.toMatchObject({
      response: { code: 'AI_IDEMPOTENCY_CONFLICT' },
    });
    expect((await f.service.forUser('u1')).credits.total).toBe(18);
  });

  it('checks the current plan again at finalization', async () => {
    time(); const f = fixture();
    f.service.assertAiPropose(await f.service.forUser('u1'), room);
    f.subs()[0]!.plan.aiEnabled = false;
    await expect(f.service.consumeAiProposal('u1', context(), {}, room)).rejects.toBeInstanceOf(FeatureNotInPlanException);
    expect(f.receipts()).toHaveLength(0);
    expect(f.operations()).toHaveLength(0);
  });

  it('refuses at finalization with CREDITS_EXHAUSTED when the pool cannot pay, storing nothing', async () => {
    time(); const f = fixture({ credits: 1 });
    await expect(f.service.consumeAiProposal('u1', context(), {}, room)).rejects.toMatchObject({ response: { code: 'CREDITS_EXHAUSTED', needed: 2, total: 1 } });
    expect(f.receipts()).toHaveLength(0);
    expect(f.operations()).toHaveLength(0);
    expect(f.ledger()).toHaveLength(0);
  });

  it('rolls the charge back when receipt persistence fails', async () => {
    time(); const f = fixture();
    f.tx.aiProposalReceipt.create.mockRejectedValueOnce(new Error('simulated write failure'));
    await expect(f.service.consumeAiProposal('u1', context(), {}, room)).rejects.toThrow('simulated write failure');
    expect((await f.service.forUser('u1')).credits.total).toBe(20);
    expect(f.receipts()).toHaveLength(0);
    expect(f.operations()).toHaveLength(0);
  });

  it('assertAiPropose: FEATURE_NOT_IN_PLAN, then MODE_UNAVAILABLE, MODE_NOT_IN_PLAN and CREDITS_EXHAUSTED', async () => {
    time(); const f = fixture({ credits: 1 });
    const ent = await f.service.forUser('u1');
    expect(() => f.service.assertAiPropose({ ...ent, aiEnabled: false }, room)).toThrow(FeatureNotInPlanException);
    expect(() => f.service.assertAiPropose(ent, { job: 'room_design', mode: 'strong' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'MODE_UNAVAILABLE' }) }));
    // The propose pipeline does not route by mode yet: only auto is offered (fast is unavailable, not an upsell).
    expect(() => f.service.assertAiPropose(ent, { job: 'room_design', mode: 'fast' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'MODE_UNAVAILABLE' }) }));
    expect(() => f.service.assertAiPropose({ ...ent, modes: ['fast'] }, room)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'MODE_NOT_IN_PLAN' }) }));
    expect(() => f.service.assertAiPropose(ent, room)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'CREDITS_EXHAUSTED', needed: 2, total: 1 }) }));
    expect(() => f.service.assertAiPropose(ent, { job: 'product_suggestion', mode: 'auto' })).not.toThrow();
  });

  it('a plan switch never refills this month\'s plan credits, across repeated switches and subscriptions', async () => {
    time(); const f = fixture({ code: 'user_pro_monthly' });
    await f.service.consumeAiProposal('u1', context(), {}, room);
    expect((await f.service.forUser('u1')).credits.total).toBe(398);
    expect((await f.service.switchUserPlan('u1', 'user_free')).credits.total).toBe(18);
    expect((await f.service.switchUserPlan('u1', 'user_free')).credits.total).toBe(18);
    expect((await f.service.switchUserPlan('u1', 'user_pro_monthly')).credits.total).toBe(398);
    expect((await f.service.switchUserPlan('u1', 'user_pro_annual')).credits.total).toBe(398);
    expect(f.subs().filter((s) => s.status === 'ACTIVE')).toHaveLength(1);
  });

  it('a switch returns the display-only refund quote of the plan left (Pro: unused plan credits × $0.05)', async () => {
    time(); const f = fixture({ code: 'user_pro_monthly' });
    await f.credits.spend('u1', { job: 'room_design', mode: 'strong', operationKey: 'k' }).catch(() => undefined); // strong is unavailable for room design
    for (let i = 0; i < 75; i += 1) await f.credits.spend('u1', { job: 'room_design', mode: 'auto', operationKey: `k${i}` });
    const result = await f.service.switchUserPlan('u1', 'user_free');
    // 400 − 150 used = 250 unused: 1999¢ × 250 / 400 = 1,249¢ (perCreditE4 is for display only).
    expect(result.refundQuote).toEqual({ currency: 'USD', perCreditE4: 500, unusedPlanCredits: 250, refundMinor: 1249, moneyMoves: false });
    expect((await fixture().service.switchUserPlan('u1', 'user_free')).refundQuote).toBeNull();
  });

  it('switching to the plan the user is already on rewrites nothing (no subscription row, no hook, no quote)', async () => {
    time(); const f = fixture({ code: 'user_pro_monthly' });
    const hook = vi.fn();
    const out = await f.service.switchUserPlan('u1', 'user_pro_monthly', hook);
    expect(out).toMatchObject({ plan: { code: 'user_pro_monthly' }, refundQuote: null });
    expect(f.tx.userSubscription.create).not.toHaveBeenCalled();
    expect(f.tx.userSubscription.updateMany).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
  });

  it('quotes the annual renewal term and only the unused current PLAN credits', async () => {
    time();
    const f = fixture({ code: 'user_pro_annual' });
    const sub = f.subs()[0]!;
    sub.startedAt = new Date('2026-03-15T12:00:00Z');
    f.grant('PROMO', 12);
    f.grant('ADDON', 100);
    const hook = vi.fn();
    const { refundQuote } = await f.service.switchUserPlan('u1', 'user_free', hook);
    expect(refundQuote).toEqual({
      currency: 'USD', perCreditE4: 415, unusedPlanCredits: 400, refundMinor: 8292, moneyMoves: false,
    });
    expect(hook).toHaveBeenCalledWith(f.tx, expect.objectContaining({ refundQuote }));
    expect((await f.service.switchUserPlan('u1', 'user_free')).refundQuote).toBeNull();
  });

  it('quotes prepaid annual months even when the plan has no monthly credits', () => {
    const { credits } = fixture();
    const term = { startedAt: new Date('2026-01-01T00:00:00Z'), expiresAt: new Date('2027-01-01T00:00:00Z') };
    const plan = { period: 'ANNUAL', priceUsdCents: 19900, monthlyCredits: 0 } as const;
    const quote = credits.refundQuote(plan, 0, term, new Date('2026-09-15T00:00:00Z'));
    expect(quote).toEqual({ currency: 'USD', perCreditE4: 0, unusedPlanCredits: 0, refundMinor: 4975, moneyMoves: false });
  });

  it('omits unused current credits when an annual term ended before their UTC period', () => {
    const { credits } = fixture();
    const term = { startedAt: new Date('2026-01-01T00:00:00Z'), expiresAt: new Date('2027-01-01T00:00:00Z') };
    const plan = { period: 'ANNUAL', priceUsdCents: 19900, monthlyCredits: 400 } as const;
    expect(credits.refundQuote(plan, 400, term, new Date('2027-01-01T00:00:00Z'))).toMatchObject({
      unusedPlanCredits: 0, refundMinor: 0,
    });
  });

  it.each(['user_plus_monthly', 'user_plus_annual', 'user_pro_monthly', 'user_pro_annual'])(
    '%s: an unused plan is quoted at exactly the price once, and leaving again quotes nothing', async (code) => {
      time(); const f = fixture({ code });
      const price = f.subs()[0]!.plan.priceUsdCents;
      const first = await f.service.switchUserPlan('u1', 'user_free');
      const second = await f.service.switchUserPlan('u1', 'user_free');
      expect(first.refundQuote?.refundMinor).toBe(price);
      expect(second.refundQuote).toBeNull();
    });

  it('runs the admin hook inside the switch transaction with from, to and the quote', async () => {
    time(); const f = fixture({ code: 'user_pro_monthly' });
    const hook = vi.fn(async (tx: unknown) => { expect(tx).toBe(f.tx); });
    await f.service.switchUserPlan('u1', 'user_free', hook);
    expect(hook).toHaveBeenCalledWith(f.tx, { from: { id: 'user_pro_monthly', code: 'user_pro_monthly' }, to: { id: 'user_free', code: 'user_free' }, refundQuote: expect.objectContaining({ unusedPlanCredits: 400 }) });
  });

  it('rejects strings and keys JSONB cannot store (U+0000, unpaired surrogates) as a clean 400 (N-7)', async () => {
    const f = fixture();
    for (const proposal of [
      { text: 'a\u0000b' }, { nested: { list: ['ok', 'x\u0000'] } }, { ['k\u0000']: 1 }, { text: 'lone \ud83d high' }, { text: 'lone \ude00 low' },
    ]) {
      await expect(f.service.consumeAiProposal('u1', context(), proposal, room)).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    }
    expect(f.db.$transaction).not.toHaveBeenCalled();
    await expect(f.service.consumeAiProposal('u1', context(), { text: 'valid pair 😀 ğüşiçö' }, room)).resolves.toBeDefined();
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
    await expect(f.service.consumeAiProposal('u1', context('', 'bad'), {}, room)).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    await expect(f.service.consumeAiProposal('u1', context(), { n: NaN }, room)).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    await expect(f.service.consumeAiProposal('u1', context(), { text: 'x'.repeat(256 * 1024) }, room)).rejects.toMatchObject({ response: { code: 'AI_PROPOSAL_INVALID' } });
    expect(f.db.$transaction).not.toHaveBeenCalled();
  });
});

describe('AI room draft entitlement (AI-05)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it('needs only an AI-enabled plan: no credit check and no charge', async () => {
    const f = fixture({ credits: 0 });
    await expect(f.service.assertUser('u1', 'ai.room.draft')).resolves.toBeUndefined();
    expect(f.tx.creditOperation.create).not.toHaveBeenCalled();
    expect(f.tx.aiProposalReceipt.create).not.toHaveBeenCalled();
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

describe('room quota counts every room (S6 §4.5)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it('reports the live non-template rooms of the user as rooms.used (no home or building collapsing)', async () => {
    const f = fixture({ rooms: 4 });
    expect((await f.service.forUser('u1')).rooms).toEqual({ used: 4, limit: 1 });
    expect(f.rooms).toHaveBeenCalledWith({ where: { userId: 'u1', deletedAt: null, isTemplate: false } });
  });

  it('assertRoomCreate locks the user inside the given transaction (no nested transaction), then counts, then passes below the limit', async () => {
    const f = fixture({ rooms: 0 });
    await expect(f.service.assertRoomCreate('u1', f.tx as never)).resolves.toBeUndefined();
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.order).toEqual(['lock', 'count']);
    expect((f.lock.mock.calls[0]![0] as unknown as string[]).join('?')).toContain('FOR NO KEY UPDATE');
  });

  it('assertRoomCreate throws the QUOTA_EXCEEDED (scope room) of assertUser(room.create) at the limit, with used = rooms + 1', async () => {
    const f = fixture({ rooms: 1 });
    const error = await f.service.assertRoomCreate('u1', f.tx as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaExceededException);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ code: 'QUOTA_EXCEEDED', action: 'room.create', used: 2, limit: 1, scope: 'room' });
    const advisory = await f.service.assertUser('u1', 'room.create').catch((e: unknown) => e);
    expect((advisory as QuotaExceededException).getResponse()).toEqual((error as QuotaExceededException).getResponse());
  });

  it('assertRoomCreate checks used + n for n rooms added', async () => {
    const f = fixture({ rooms: 0 });
    f.subs()[0]!.plan.roomQuota = 3 as never;
    await expect(f.service.assertRoomCreate('u1', f.tx as never, 3)).resolves.toBeUndefined();
    const error = await f.service.assertRoomCreate('u1', f.tx as never, 4).catch((e: unknown) => e);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ used: 4, limit: 3, scope: 'room' });
  });

  it('assertRoomCreate with an unlimited plan never refuses', async () => {
    const f = fixture({ rooms: 500 });
    f.subs()[0]!.plan.roomQuota = null as never;
    await expect(f.service.assertRoomCreate('u1', f.tx as never)).resolves.toBeUndefined();
  });
});

describe('placements per room and in total, grandfathered (S6 §4.5)', () => {
  const h = (perRoom: number | null, total: number | null, others: number) => ({ perRoom, total, others });
  const body = (e: QuotaExceededException | null) => e?.getResponse();

  it('placementRefusal: refuses only growth above a limit, per room first, then in total, with the count after the write', () => {
    expect(placementRefusal(h(10, 30, 0), 0, 10)).toBeNull();
    expect(body(placementRefusal(h(10, 30, 0), 0, 11))).toMatchObject({ code: 'QUOTA_EXCEEDED', action: 'design.place', used: 11, limit: 10, scope: 'perRoom' });
    expect(placementRefusal(h(10, 30, 20), 5, 10)).toBeNull();
    expect(body(placementRefusal(h(10, 30, 21), 5, 10))).toMatchObject({ used: 31, limit: 30, scope: 'total' });
    expect(body(placementRefusal(h(10, 30, 25), 9, 11))).toMatchObject({ scope: 'perRoom' });
    expect(placementRefusal(h(null, null, 1e6), 0, 1e4)).toBeNull();
  });

  it('placementRefusal grandfathers: an over-limit design saves while it does not grow (same, fewer, moved), never when it grows', () => {
    // 15 items on a per-room limit of 10 and 40 in total on a limit of 30: unchanged and shrinking saves pass.
    expect(placementRefusal(h(10, 30, 25), 15, 15)).toBeNull();
    expect(placementRefusal(h(10, 30, 25), 15, 12)).toBeNull();
    expect(body(placementRefusal(h(10, 30, 25), 15, 16))).toMatchObject({ used: 16, limit: 10, scope: 'perRoom' });
    // Under the per-room limit but the user's total is over (a downgrade): adding is refused, removing passes.
    expect(body(placementRefusal(h(10, 30, 40), 3, 4))).toMatchObject({ used: 44, limit: 30, scope: 'total' });
    expect(placementRefusal(h(10, 30, 40), 3, 2)).toBeNull();
  });

  it('placementsLeft is the inverse of placementRefusal (grandfathered limits, never negative, null when unlimited)', () => {
    expect(placementsLeft(h(10, 30, 0), 0, 4)).toBe(6);
    expect(placementsLeft(h(10, 30, 25), 0, 4)).toBe(1);
    expect(placementsLeft(h(10, 30, 40), 3, 3)).toBe(0);
    expect(placementsLeft(h(10, 30, 0), 15, 12)).toBe(3); // back up to the stored 15, not beyond
    expect(placementsLeft(h(null, 30, 10), 0, 0)).toBe(20);
    expect(placementsLeft(h(null, null, 10), 0, 0)).toBeNull();
    for (const [hh, before, current] of [[h(10, 30, 7), 2, 5], [h(10, 30, 40), 12, 8], [h(50, 1000, 990), 0, 3]] as const) {
      const left = placementsLeft(hh, before, current)!;
      expect(placementRefusal(hh, before, current + left)).toBeNull();
      expect(placementRefusal(hh, before, current + left + 1)).not.toBeNull();
    }
  });

  it('assertPlacements reads nothing for a write that does not grow and sums the OTHER live designs for one that does', async () => {
    const f = fixture({ placements: 25 });
    await expect(f.service.assertPlacements('u1', 'd1', { before: 40, after: 40 })).resolves.toBeNull();
    expect(f.placements).not.toHaveBeenCalled();
    await expect(f.service.assertPlacements('u1', 'd1', { before: 3, after: 5 })).resolves.toEqual({ perRoom: 15, total: 30, others: 25 });
    const sql = (f.placements.mock.calls[0]![0] as unknown as string[]).join('?');
    expect(sql).toContain('SUM(d.placement_count)');
    expect(sql).toContain('d.deleted_at IS NULL');
    expect(sql).toContain('h.deleted_at IS NULL');
    expect(sql).toContain('d.id <>');
    expect(f.placements.mock.calls[0]!.slice(1)).toEqual(['u1', 'd1', 'd1']);
    const error = await f.service.assertPlacements('u1', 'd1', { before: 3, after: 6 }).catch((e: unknown) => e);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ used: 31, limit: 30, scope: 'total' });
  });

  it('placementsTotal.used is the SUM over all live designs (no design excluded)', async () => {
    const f = fixture({ placements: 17 });
    expect((await f.service.forUser('u1')).placementsTotal).toEqual({ used: 17, limit: 30 });
    expect(f.placements.mock.calls[0]!.slice(1)).toEqual(['u1', null, null]);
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
    const two = fixture({ code: 'user_plus_monthly', buildings: 2 });
    await expect(two.service.assertBuildingCreate('u1', two.tx as never)).resolves.toBeUndefined();
    const three = fixture({ code: 'user_plus_monthly', buildings: 3 });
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

describe('a subscription whose term is over', () => {
  const NOW = new Date('2026-10-20T12:00:00Z');
  const at = (now = NOW) => vi.useFakeTimers({ now });
  afterEach(() => vi.useRealTimers());
  const lapsed = (code = 'user_pro_monthly', expiresAt = new Date('2026-10-20T12:00:00Z')) => {
    const f = fixture({ code });
    Object.assign(f.subs()[0]!, { startedAt: new Date('2026-08-01T00:00:00Z'), expiresAt });
    return f;
  };

  it('grants the default plan from the end instant: no Pro credits, modes, buildings or quotas', async () => {
    at(); const f = lapsed();
    const ent = await f.service.forUser('u1');
    expect(ent).toMatchObject({ plan: { code: 'user_free' }, modes: ['fast', 'auto'], placementsTotal: { limit: 30 } });
    expect(ent.credits.total).toBe(20);
    await expect(f.service.assertUser('u1', 'building.create')).rejects.toBeInstanceOf(QuotaExceededException);
    await expect(f.credits.spend('u1', { job: 'chat_message', mode: 'strong', operationKey: 'k' })).rejects.toMatchObject({ response: { code: 'MODE_NOT_IN_PLAN' } });
  });

  it('still grants it one millisecond before the end', async () => {
    at(new Date(NOW.getTime() - 1)); const f = lapsed();
    expect((await f.service.forUser('u1')).credits.total).toBe(400);
  });

  it('gets the default subscription like an account without one, leaving the old row as it was', async () => {
    at(); const f = lapsed();
    await f.service.consumeAiProposal('u1', context(), {}, room);
    await f.service.forUser('u1');
    expect(f.tx.userSubscription.create).toHaveBeenCalledOnce();
    expect(f.tx.userSubscription.updateMany).not.toHaveBeenCalled();
    expect(f.subs().map((s) => [s.planId, s.status])).toEqual([['user_free', 'ACTIVE'], ['user_pro_monthly', 'ACTIVE']]);
  });

  it('does not hide an older current row behind a newer expired one', async () => {
    at(); const f = lapsed('user_pro_monthly', new Date('2026-10-01T00:00:00Z'));
    const pro = f.subs()[0]!;
    const plus = { ...pro.plan, id: 'user_plus_monthly', code: 'user_plus_monthly' };
    f.subs().push({ ...pro, id: 's0', planId: plus.id, plan: plus, startedAt: new Date('2026-07-01T00:00:00Z'), expiresAt: null });
    expect(await f.service.forUser('u1')).toMatchObject({ plan: { code: 'user_plus_monthly' } });
    expect(f.tx.userSubscription.create).not.toHaveBeenCalled();
  });

  it('a late renewal gives the plan again, less what was spent in the month, with no quote for the lapsed term', async () => {
    at(); const f = lapsed('user_pro_annual', new Date('2026-10-05T00:00:00Z'));
    await f.credits.spend('u1', { job: 'room_design', mode: 'auto', operationKey: 'gap' });
    const renewed = await f.service.switchUserPlan('u1', 'user_pro_annual');
    expect(renewed.refundQuote).toBeNull();
    // Re-assigning the lapsed plan writes a new term; it is not an "already on this plan" no-op.
    expect(f.tx.userSubscription.create).toHaveBeenCalledWith({ data: { userId: 'u1', planId: 'user_pro_annual' } });
    expect(renewed.plan.code).toBe('user_pro_annual');
    expect(renewed.credits.plan).toMatchObject({ limit: 400, used: 2, remaining: 398 });
    expect(f.subs().filter((s) => s.status === 'ACTIVE')).toHaveLength(1);
  });
});
