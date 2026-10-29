import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import { AiHttpException } from './ai-http';
import type { AiUsageService } from './ai-usage.service';
import { AiUserLimitsService } from './ai-user-limits.service';

const NOW = new Date('2026-10-29T18:30:00Z');

function make(opts: { operations?: number; spent?: bigint; cap?: bigint } = {}) {
  const countOperationsSince = vi.fn().mockResolvedValue(opts.operations ?? 0);
  const userMonthlySpendMicroUsd = vi.fn().mockResolvedValue(opts.spent ?? 0n);
  const service = new AiUserLimitsService(
    { countOperationsSince, userMonthlySpendMicroUsd } as unknown as AiUsageService,
    { ai: { userMonthlyBudgetMicroUsd: opts.cap ?? 500_000n } } as unknown as AppConfigService,
  );
  return { service, countOperationsSince, userMonthlySpendMicroUsd };
}
const rejection = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as AiHttpException; } throw new Error('did not reject'); };

describe('AiUserLimitsService.assertDailyOperations', () => {
  it('counts since the UTC day start and allows the operation below the limit', async () => {
    const h = make({ operations: 9 });
    await expect(h.service.assertDailyOperations('u', ['brief', 'selection'], 10, 'AI_DAILY_LIMIT', NOW)).resolves.toBeUndefined();
    expect(h.countOperationsSince).toHaveBeenCalledWith('u', ['brief', 'selection'], new Date('2026-10-29T00:00:00Z'));
  });
  it('refuses at the limit with the given feature code, details.limit and Retry-After to UTC midnight', async () => {
    const e = await rejection(make({ operations: 10 }).service.assertDailyOperations('u', ['room'], 10, 'AI_DRAFT_LIMIT', NOW));
    expect(e.getStatus()).toBe(429);
    expect(e.getResponse()).toMatchObject({ code: 'AI_DRAFT_LIMIT', details: { limit: 10 } });
    expect(e.retryAfterSeconds).toBe(5.5 * 3600);
  });
});

describe('AiUserLimitsService.assertUserMonthlyBudget', () => {
  it('allows spend + reserve up to exactly the cap', async () => {
    await expect(make({ spent: 480_000n }).service.assertUserMonthlyBudget('u', 20_000n, NOW)).resolves.toBeUndefined();
    await expect(make({ spent: 480_000n }).service.assertUserMonthlyBudget('u', 20_000, NOW)).resolves.toBeUndefined();
  });
  it('refuses above the cap with resetsAt at the next UTC month', async () => {
    const e = await rejection(make({ spent: 480_001n }).service.assertUserMonthlyBudget('u', 20_000n, NOW));
    expect(e.getStatus()).toBe(429);
    expect(e.getResponse()).toMatchObject({ code: 'AI_USER_BUDGET_EXCEEDED', details: { resetsAt: '2026-11-01T00:00:00.000Z' } });
    expect(e.retryAfterSeconds).toBeGreaterThan(0);
  });
  it('a zero cap blocks the user', async () => {
    await rejection(make({ cap: 0n }).service.assertUserMonthlyBudget('u', 1n, NOW));
  });
});
