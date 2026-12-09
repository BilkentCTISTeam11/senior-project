import { vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service';
import { VendorScanCreditsService } from '../vendor-scan-credits.service';

/**
 * S6-5 test fixture: an in-memory Prisma double with the query shapes VendorScanCreditsService uses (vendor plan, grants,
 * spends, allocations) and a serialising `$transaction` that rolls every table back on a throw. Lock and constraint
 * semantics are covered by test/vendor-scan-credits.e2e.ts.
 */
type Grant = { id: string; vendorId: string; periodStart: Date; amount: number; remaining: number; expiresAt: Date; planId: string | null; kind: string; createdAt: Date };
type Spend = { id: string; vendorId: string; operationKey: string; kind: string; amount: number; status: string; createdAt: Date };
type Allocation = { spendId: string; grantId: string; amount: number; refundedToGrantId?: string | null };

export function scanFixture(options: { monthly?: number; planId?: string; planStartedAt?: Date | null; status?: string } = {}) {
  const vendor = { id: 'v1', planId: options.planId ?? 'vendor_pro_monthly', planStartedAt: options.planStartedAt ?? null, monthly: options.monthly ?? 200, status: options.status ?? 'APPROVED' };
  let grants: Grant[] = [];
  let spends: Spend[] = [];
  let allocations: Allocation[] = [];
  let seq = 0;
  const plans: Record<string, number> = { vendor_free: 0, vendor_pro_monthly: 200, vendor_business_monthly: 700 };
  const locks: string[] = [];
  const gte = (value: Date, bound?: Date) => !bound || value.getTime() >= bound.getTime();

  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('?').includes('FROM vendor_profiles') && strings.join('?').includes('FOR NO KEY UPDATE')) locks.push(String(values[0]));
      return [{ id: values[0] }];
    }),
    vendorProfile: {
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
        if (where.id !== vendor.id) throw new Error('not found');
        return {
          planId: vendor.planId, planStartedAt: vendor.planStartedAt, status: vendor.status,
          plan: { id: vendor.planId, code: vendor.planId, name: vendor.planId, period: 'MONTHLY', listingQuota: 200, scanCreditsMonthly: vendor.monthly },
        };
      }),
      // EntitlementsService.switchVendorPlan: the plan change (the target plan's credits come from `plans`).
      update: vi.fn(async ({ data }: { data: { planId: string; planStartedAt: Date } }) => {
        Object.assign(vendor, { planId: data.planId, planStartedAt: data.planStartedAt, monthly: plans[data.planId] ?? 0 });
        return {};
      }),
    },
    planDefinition: {
      findUnique: vi.fn(async ({ where }: { where: { code: string } }) =>
        where.code in plans ? { id: where.code, code: where.code, audience: 'VENDOR', isPublic: true, price: 0, priceUsdCents: 4900 } : null),
    },
    product: { count: vi.fn(async () => 0) },
    vendorScanGrant: {
      findMany: vi.fn(async ({ where }: { where: { vendorId: string; kind?: string; periodStart?: { gte: Date }; expiresAt?: { gt: Date }; remaining?: { gt: number } } }) => {
        const rows = grants.filter((g) => g.vendorId === where.vendorId && gte(g.periodStart, where.periodStart?.gte) && (!where.kind || g.kind === where.kind)
          && (!where.expiresAt || g.expiresAt.getTime() > where.expiresAt.gt.getTime())
          && (!where.remaining || g.remaining > where.remaining.gt));
        return [...rows].sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime() || a.periodStart.getTime() - b.periodStart.getTime()
          || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)).map((g) => ({ ...g }));
      }),
      createMany: vi.fn(async ({ data }: { data: Omit<Grant, 'id'>[] }) => {
        for (const row of data) grants.push({ ...row, id: `g${++seq}` });
        return { count: data.length };
      }),
      create: vi.fn(async ({ data }: { data: Omit<Grant, 'id'> }) => {
        const row = { ...data, id: `g${++seq}` }; grants.push(row); return { ...row };
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { remaining: { decrement?: number; increment?: number } } }) => {
        const g = grants.find((x) => x.id === where.id)!;
        g.remaining += (data.remaining.increment ?? 0) - (data.remaining.decrement ?? 0);
        if (g.remaining < 0 || g.remaining > g.amount) throw new Error('vendor_scan_grants_remaining_check');
        return { ...g };
      }),
    },
    vendorScanSpend: {
      findUnique: vi.fn(async ({ where }: { where: { vendorId_operationKey: { vendorId: string; operationKey: string } } }) =>
        spends.find((s) => s.vendorId === where.vendorId_operationKey.vendorId && s.operationKey === where.vendorId_operationKey.operationKey) ?? null),
      create: vi.fn(async ({ data }: { data: Omit<Spend, 'id'> }) => {
        if (spends.some((s) => s.vendorId === data.vendorId && s.operationKey === data.operationKey)) throw new Error('unique violation');
        const row = { ...data, id: `s${++seq}` }; spends.push(row); return { ...row };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: { status: string } }) => {
        const rows = spends.filter((s) => s.id === where.id && s.status === where.status);
        rows.forEach((s) => { s.status = data.status; });
        return { count: rows.length };
      }),
    },
    vendorScanSpendAllocation: {
      createMany: vi.fn(async ({ data }: { data: Allocation[] }) => { allocations.push(...data); return { count: data.length }; }),
      findMany: vi.fn(async ({ where }: { where: { spendId: string } }) =>
        allocations.filter((a) => a.spendId === where.spendId).map((a) => ({ ...a, grant: { expiresAt: grants.find((g) => g.id === a.grantId)!.expiresAt } }))),
      update: vi.fn(async ({ where, data }: { where: { spendId_grantId: { spendId: string; grantId: string } }; data: { refundedToGrantId: string | null } }) => {
        const a = allocations.find((x) => x.spendId === where.spendId_grantId.spendId && x.grantId === where.spendId_grantId.grantId)!;
        a.refundedToGrantId = data.refundedToGrantId; return { ...a };
      }),
    },
  };
  let chain = Promise.resolve();
  const db = {
    ...tx,
    $transaction: vi.fn(async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
      const run = chain.then(async () => {
        const snapshot = { grants: grants.map((g) => ({ ...g })), spends: spends.map((s) => ({ ...s })), allocations: allocations.map((a) => ({ ...a })), seq };
        try { return await fn(tx); } catch (error) {
          grants = snapshot.grants; spends = snapshot.spends; allocations = snapshot.allocations; seq = snapshot.seq;
          throw error;
        }
      });
      chain = run.then(() => undefined, () => undefined);
      return run;
    }),
  };
  const service = new VendorScanCreditsService(db as unknown as PrismaService);
  return {
    db, tx, service, vendor, locks,
    grants: () => grants,
    spends: () => spends,
    allocations: () => allocations,
    /** Seed a grant directly (as an earlier month's write would have). */
    addGrant: (g: Partial<Grant> & { periodStart: Date; amount: number; expiresAt: Date }) => {
      grants.push({ id: `g${++seq}`, vendorId: 'v1', remaining: g.amount, planId: vendor.planId, kind: 'plan', createdAt: g.periodStart, ...g });
    },
  };
}
