import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { AdminPlansController, PlanLimitsDto } from './admin-plans.controller';
import { PlanAudience } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';

const errors = (values: Record<string, unknown>) => validate(plainToInstance(PlanLimitsDto, values));

describe('AI-25 admin chat entitlements', () => {
  it('accepts all supported tiers and zero quotas, including disabling chat', async () => {
    expect(await errors({ chatEnabled: false, chatTiers: ['fast', 'balanced', 'strong'], chatMonthlyCredits: 0, chatDailyMessages: 0 })).toEqual([]);
    expect(await errors({ chatTiers: [] })).toEqual([]);
  });

  it.each([
    { chatTiers: ['fast', 'unknown'] }, { chatTiers: ['fast', 'fast'] }, { chatTiers: 'fast' }, { chatTiers: null },
    { chatEnabled: null }, { chatMonthlyCredits: null }, { chatMonthlyCredits: -1 }, { chatMonthlyCredits: 1.5 },
    { chatDailyMessages: null }, { chatDailyMessages: 1_000_001 },
  ])('rejects malformed chat limits %j', async (values) => {
    expect((await errors(values)).length).toBeGreaterThan(0);
  });

  it('uses Prisma array equality for optimistic concurrency and audits tier changes', async () => {
    const before = { id: 'p', name: 'Premium', audience: PlanAudience.END_USER, chatTiers: ['fast'], aiAllowance: 10 };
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
