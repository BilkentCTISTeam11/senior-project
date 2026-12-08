import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture, month } from '../entitlements/__fixtures__/credit-db';

describe('S6 CreditsService', () => {
  afterEach(() => vi.useRealTimers());
  const time = (at = '2026-10-29T12:00:00Z') => { vi.useFakeTimers(); vi.setSystemTime(new Date(at)); };
  const spend = (f: ReturnType<typeof fixture>, key: string, job: 'room_design' | 'product_suggestion' | 'chat_message' = 'chat_message', mode: 'fast' | 'auto' | 'balanced' | 'strong' = 'auto') =>
    f.credits.spend('u1', { job, mode, operationKey: key });

  it('costs equal the owner table and the default mode is auto', async () => {
    const { CREDIT_COSTS, DEFAULT_AI_MODE } = await import('../billing/catalogue');
    expect(DEFAULT_AI_MODE).toBe('auto');
    expect(CREDIT_COSTS).toEqual({
      room_design: { fast: 1, auto: 2, balanced: 4, strong: 14 },
      product_suggestion: { fast: 1, auto: 1, balanced: 2, strong: 5 },
      chat_message: { fast: 1, auto: 1, balanced: 2, strong: 3 },
      realistic_image: { fast: 4, auto: 4, balanced: 4, strong: 7 },
    });
    time(); const f = fixture({ code: 'user_pro_monthly' });
    for (const [mode, cost] of [['fast', 1], ['auto', 1], ['balanced', 2], ['strong', 3]] as const) {
      const { operation } = await spend(f, `chat:${mode}`, 'chat_message', mode);
      expect(operation.cost).toBe(cost);
    }
    expect((await f.credits.balance('u1')).total).toBe(400 - 7);
  });

  it('spends PLAN, then PROMO, then ADDON, one ledger row per non-zero bucket, PLAN rows carrying the UTC month', async () => {
    time(); const f = fixture({ credits: 1 });
    f.grant('PROMO', 1); f.grant('ADDON', 5);
    await spend(f, 'a', 'room_design', 'auto'); // 2: plan 1 + promo 1
    await spend(f, 'b', 'room_design', 'auto'); // 2: addon 2
    const rows = f.ledger().filter((e) => e.kind === 'SPEND');
    expect(rows.map((e) => [e.operationId, e.bucket, e.delta, e.periodStart])).toEqual([
      ['op1', 'PLAN', -1, month], ['op1', 'PROMO', -1, null], ['op2', 'ADDON', -2, null],
    ]);
    expect(await f.credits.balance('u1')).toMatchObject({ plan: { remaining: 0, used: 1 }, promo: 0, addon: 3, total: 3 });
  });

  it('an idempotent retry cannot charge twice, in any bucket', async () => {
    time(); const f = fixture({ credits: 1 });
    f.grant('ADDON', 10);
    const first = await spend(f, 'proposal:k', 'room_design', 'auto'); // plan 1 + addon 1
    const again = await spend(f, 'proposal:k', 'room_design', 'auto');
    expect(first.charged).toBe(true);
    expect(again).toEqual({ operation: first.operation, charged: false });
    expect(f.ledger().filter((e) => e.kind === 'SPEND')).toHaveLength(2);
    expect((await f.credits.balance('u1')).total).toBe(9);
  });

  it('refuses CREDITS_EXHAUSTED with needed and total and writes nothing', async () => {
    time(); const f = fixture({ credits: 2 });
    await expect(spend(f, 'x', 'chat_message', 'fast')).resolves.toBeDefined();
    await expect(f.db.$transaction((tx) => f.credits.spend('u1', { job: 'room_design', mode: 'auto', operationKey: 'y' }, tx as never))).rejects.toMatchObject({ response: { code: 'CREDITS_EXHAUSTED', needed: 2, total: 1 } });
    expect(f.operations().map((o) => o.operationKey)).toEqual(['x']);
  });

  it('gates modes: MODE_UNAVAILABLE before MODE_NOT_IN_PLAN, both before any write', async () => {
    time(); const f = fixture();
    await expect(spend(f, 'a', 'room_design', 'balanced')).rejects.toMatchObject({ response: { code: 'MODE_UNAVAILABLE' } });
    await expect(spend(f, 'b', 'chat_message', 'strong')).rejects.toMatchObject({ response: { code: 'MODE_NOT_IN_PLAN' } });
    expect(f.operations()).toHaveLength(0);
    const ent = { modes: ['fast', 'auto'], credits: { total: 0 } };
    expect(() => f.credits.assertCanSpend(ent, 'chat_message', 'strong')).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'MODE_NOT_IN_PLAN' }) }));
    expect(() => f.credits.assertCanSpend(ent, 'realistic_image', 'fast')).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'MODE_UNAVAILABLE' }) }));
    expect(() => f.credits.assertCanSpend(ent, 'chat_message', 'auto')).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'CREDITS_EXHAUSTED', needed: 1, total: 0 }) }));
  });

  it('refund restores each bucket with the ORIGINAL period, is idempotent, and ignores unknown keys', async () => {
    time('2026-10-31T23:59:00Z'); const f = fixture({ credits: 1 });
    f.grant('PROMO', 5);
    await spend(f, 'chat:op', 'room_design', 'auto'); // plan 1 + promo 1 in October
    vi.setSystemTime(new Date('2026-11-01T00:01:00Z'));
    expect(await f.credits.refund('u1', 'chat:op')).toEqual({ refunded: true });
    expect(await f.credits.refund('u1', 'chat:op')).toEqual({ refunded: false });
    expect(await f.credits.refund('u1', 'unknown')).toEqual({ refunded: false });
    const refunds = f.ledger().filter((e) => e.kind === 'REFUND');
    expect(refunds.map((e) => [e.bucket, e.delta, e.periodStart])).toEqual([['PLAN', 1, month], ['PROMO', 1, null]]);
    expect(f.operations()[0]!.status).toBe('REFUNDED');
    // The October refund does not inflate November's plan bucket; promo is back to 5.
    expect(await f.credits.balance('u1')).toMatchObject({ plan: { used: 0, remaining: 1 }, promo: 5, total: 6 });
  });

  it('a spend retried after its refund (same key, REFUNDED) returns charged:false and never charges again', async () => {
    time(); const f = fixture();
    await spend(f, 'chat:op', 'chat_message', 'auto');
    expect(await f.credits.refund('u1', 'chat:op')).toEqual({ refunded: true });
    const retry = await spend(f, 'chat:op', 'chat_message', 'auto');
    expect(retry).toMatchObject({ charged: false, operation: { status: 'REFUNDED' } });
    expect(f.ledger().filter((e) => e.kind === 'SPEND')).toHaveLength(1);
    expect((await f.credits.balance('u1')).total).toBe(20);
  });

  it('starts every UTC month with the full plan pool; promo and add-on carry over (no plan rollover)', async () => {
    time('2026-10-31T23:59:59Z'); const f = fixture({ credits: 3 });
    f.grant('ADDON', 4);
    await spend(f, 'a', 'room_design', 'auto');
    expect((await f.credits.balance('u1')).total).toBe(1 + 4);
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
    expect(await f.credits.balance('u1')).toMatchObject({ plan: { limit: 3, used: 0, remaining: 3, periodStart: new Date('2026-11-01T00:00:00Z'), periodEnd: new Date('2026-12-01T00:00:00Z') }, addon: 4, total: 7 });
  });

  it('takes the user lock inside the caller transaction for spend and refund', async () => {
    time(); const f = fixture();
    await f.credits.spend('u1', { job: 'chat_message', mode: 'auto', operationKey: 'k' }, f.tx as never);
    await f.credits.refund('u1', 'k', f.tx as never);
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.lock).toHaveBeenCalledTimes(2);
  });
});

