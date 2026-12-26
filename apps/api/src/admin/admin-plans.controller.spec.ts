import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { AdminPlansController, PlanLimitsDto } from './admin-plans.controller';
import { currentSubscriptionWhere } from '../billing/rules';
import { PlanAudience } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';

const errors = (values: Record<string, unknown>) => validate(plainToInstance(PlanLimitsDto, values));

describe('AI-25 admin chat entitlements', () => {
  it('accepts all supported tiers and zero quotas, including disabling chat', async () => {
    expect(await errors({ chatEnabled: false, chatTiers: ['fast', 'balanced', 'strong'], chatDailyMessages: 0 })).toEqual([]);
    expect(await errors({ chatTiers: [] })).toEqual([]);
  });

  it.each([
    { chatTiers: ['fast', 'unknown'] }, { chatTiers: ['fast', 'fast'] }, { chatTiers: 'fast' }, { chatTiers: null },
    { chatEnabled: null },
    { chatDailyMessages: null }, { chatDailyMessages: 1_000_001 },
  ])('rejects malformed chat limits %j', async (values) => {
    expect((await errors(values)).length).toBeGreaterThan(0);
  });

  it('uses Prisma array equality for optimistic concurrency and audits tier changes', async () => {
    const before = { id: 'p', name: 'Plus', audience: PlanAudience.END_USER, chatTiers: ['fast'], modes: ['fast', 'auto'] };
    const after = { ...before, chatTiers: ['fast', 'balanced'] };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const tx = { planDefinition: { updateMany, findUniqueOrThrow: vi.fn(async () => after) } };
    const prisma = { planDefinition: { findUnique: vi.fn(async () => before) }, userSubscription: { count: vi.fn(async () => 2) }, $transaction: vi.fn(async (fn) => fn(tx)) };
    const audit = { record: vi.fn() };
    const controller = new AdminPlansController(prisma as unknown as PrismaService, audit as unknown as AuditService);
    await controller.update('p', { limits: { chatTiers: after.chatTiers }, expected: { chatTiers: before.chatTiers }, note: 'Enable balanced' }, { id: 'admin' } as AuthUser);
    expect(updateMany).toHaveBeenCalledWith({ where: { id: 'p', AND: [{ chatTiers: { equals: ['fast'] } }] }, data: { chatTiers: ['fast', 'balanced'] } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ chatTiers: { from: ['fast'], to: ['fast', 'balanced'] } }) }), tx);
  });

  it('rejects chat entitlements on vendor plans', async () => {
    const prisma = { planDefinition: { findUnique: vi.fn(async () => ({ id: 'p', audience: PlanAudience.VENDOR })) } };
    const controller = new AdminPlansController(prisma as unknown as PrismaService, {} as AuditService);
    await expect(controller.preview('p', { limits: { chatEnabled: true } })).rejects.toThrow('Not a limit of this plan');
  });
});

describe('S6 admin plan credits', () => {
  it('accepts monthly credits, a non-empty subset of AI modes, a total placement quota and vendor scan credits', async () => {
    expect(await errors({ monthlyCredits: 0, modes: ['fast', 'auto', 'balanced', 'strong'], placementTotalQuota: null, scanCreditsMonthly: 700 })).toEqual([]);
    expect(await errors({ placementTotalQuota: 40_000, modes: ['auto'] })).toEqual([]);
    // The default mode (auto) is required: requests without a mode run it.
    expect((await errors({ modes: ['fast'] })).length).toBeGreaterThan(0);
    expect((await errors({ modes: ['fast', 'balanced', 'strong'] })).length).toBeGreaterThan(0);
  });

  it.each([
    { modes: [] }, { modes: ['turbo'] }, { modes: ['fast', 'fast'] }, { modes: 'fast' }, { modes: null },
    { monthlyCredits: null }, { monthlyCredits: -1 }, { monthlyCredits: 1.5 }, { scanCreditsMonthly: -1 }, { placementTotalQuota: -5 },
  ])('rejects malformed credit limits %j', async (values) => {
    expect((await errors(values)).length).toBeGreaterThan(0);
  });

  it('no longer takes the END_USER meaning of aiAllowance or chatMonthlyCredits', async () => {
    const prisma = { planDefinition: { findUnique: vi.fn(async () => ({ id: 'p', audience: PlanAudience.END_USER })) } };
    const controller = new AdminPlansController(prisma as unknown as PrismaService, {} as AuditService);
    await expect(controller.preview('p', { limits: { aiAllowance: 5 } })).rejects.toThrow('Not a limit of this plan: aiAllowance');
    // The global ValidationPipe (whitelist + forbidNonWhitelisted) refuses the removed key outright.
    expect((await validate(plainToInstance(PlanLimitsDto, { chatMonthlyCredits: 5 }), { whitelist: true, forbidNonWhitelisted: true })).length).toBeGreaterThan(0);
  });

  it('vendor plans take scan credits and the listing-assistant allowance, not END_USER credits', async () => {
    const prisma = { planDefinition: { findUnique: vi.fn(async () => ({ id: 'p', audience: PlanAudience.VENDOR })) } };
    const controller = new AdminPlansController(prisma as unknown as PrismaService, {} as AuditService);
    await expect(controller.preview('p', { limits: { monthlyCredits: 5 } })).rejects.toThrow('Not a limit of this plan: monthlyCredits');
    await expect(controller.preview('p', { limits: { modes: ['auto'] } })).rejects.toThrow('Not a limit of this plan: modes');
  });

  it('compare-and-sets modes with array equality, needs no allowance reset, and audits the change', async () => {
    const before = { id: 'p', name: 'Plus', audience: PlanAudience.END_USER, modes: ['fast', 'auto'], monthlyCredits: 200 };
    const after = { ...before, modes: ['fast', 'auto', 'strong'], monthlyCredits: 150 };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const subscriptionWrite = vi.fn();
    const tx = { planDefinition: { updateMany, findUniqueOrThrow: vi.fn(async () => after) }, userSubscription: { updateMany: subscriptionWrite } };
    const queryRaw = vi.fn(async () => [{ n: 1 }]);
    const prisma = { planDefinition: { findUnique: vi.fn(async () => before) }, userSubscription: { count: vi.fn(async () => 2) }, $queryRaw: queryRaw, $transaction: vi.fn(async (fn) => fn(tx)) };
    const audit = { record: vi.fn() };
    const controller = new AdminPlansController(prisma as unknown as PrismaService, audit as unknown as AuditService);
    const out = await controller.update('p', { limits: { modes: after.modes, monthlyCredits: 150 }, expected: { modes: before.modes, monthlyCredits: 200 }, note: 'Open strong' }, { id: 'admin' } as AuthUser);
    expect(updateMany).toHaveBeenCalledWith({ where: { id: 'p', AND: [{ modes: { equals: ['fast', 'auto'] } }, { monthlyCredits: 200 }] }, data: { modes: ['fast', 'auto', 'strong'], monthlyCredits: 150 } });
    expect(subscriptionWrite).not.toHaveBeenCalled();
    // Impact: members who already used at least the new monthly credits this month.
    expect(out.impact).toEqual({ members: 2, overLimit: { rooms: 0, credits: 1 } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ modes: { from: ['fast', 'auto'], to: ['fast', 'auto', 'strong'] }, monthlyCredits: { from: 200, to: 150 } }) }), tx);
  });
});

describe('admin plan member counts', () => {
  it('counts only subscriptions whose term is not over', async () => {
    const count = vi.fn(async (_args: unknown) => 0);
    const prisma = { planDefinition: { findUnique: vi.fn(async () => ({ id: 'p', audience: PlanAudience.END_USER, period: 'MONTHLY' })) }, userSubscription: { count } };
    const controller = new AdminPlansController(prisma as unknown as PrismaService, {} as AuditService);
    vi.useFakeTimers({ now: new Date('2026-10-20T12:00:00Z') });
    try {
      await controller.preview('p', { limits: {} });
      expect(count).toHaveBeenCalledWith({ where: { planId: 'p', ...currentSubscriptionWhere(new Date()) } });
    } finally { vi.useRealTimers(); }
  });
});
