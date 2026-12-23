import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService, QuotaExceededException } from './entitlements.service';

/** GENEL-06: the check itself; that the lock holds for real requests is test/vendor-listing-limit.e2e.ts. */
function fixture(listingQuota: number | null, others: number) {
  const calls: string[] = [];
  const count = vi.fn(async (_args: { where: unknown }) => { calls.push('count'); return others; });
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => { calls.push(`${strings.join('?').trim()} [${values.join()}]`); return []; }),
    vendorProfile: { findUniqueOrThrow: vi.fn(async () => { calls.push('plan'); return { plan: { listingQuota } }; }) },
    product: { count },
  } as unknown as Prisma.TransactionClient;
  // The root client has no methods: everything has to run on the caller's transaction.
  const service = new EntitlementsService({} as PrismaService, {} as never);
  return { calls, count, run: () => service.assertListingActivate('v1', 'p1', tx) };
}

describe('assertListingActivate', () => {
  it('locks the store before it reads the plan and counts, all in the given transaction', async () => {
    const f = fixture(10, 9);
    await expect(f.run()).resolves.toBeUndefined();
    expect(f.calls).toEqual(['SELECT id FROM vendor_profiles WHERE id = ? FOR NO KEY UPDATE [v1]', 'plan', 'count']);
  });

  it("counts the store's other active listings, so a listing that is active already takes no second place", async () => {
    const f = fixture(1, 0);
    await f.run();
    expect(f.count).toHaveBeenCalledWith({ where: { vendorId: 'v1', status: 'ACTIVE', deletedAt: null, id: { not: 'p1' } } });
  });

  it('refuses the listing that does not fit with the unchanged answer', async () => {
    const error = await fixture(10, 10).run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaExceededException);
    expect((error as QuotaExceededException).getStatus()).toBe(403);
    expect((error as QuotaExceededException).getResponse()).toEqual({
      code: 'QUOTA_EXCEEDED', action: 'listing.activate', used: 11, limit: 10, message: 'Your current plan does not allow this. Compare plans to continue.',
    });
  });

  it('limit 0 refuses the first listing; no limit refuses none', async () => {
    await expect(fixture(0, 0).run()).rejects.toBeInstanceOf(QuotaExceededException);
    await expect(fixture(null, 5000).run()).resolves.toBeUndefined();
  });
});
