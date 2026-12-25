import { ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { VendorProductsController } from './vendor-products.controller';

type Row = { id: string; productId: string; version: number; status: string; isCurrent: boolean; tier: string; rejectionReason: string | null; repairSourceAssetId: string | null };
const asset = (over: Partial<Row>): Row => ({ id: 'a', productId: 'p', version: 1, status: 'ADMIN_REVIEW', isCurrent: false, tier: 'TIER3_VENDOR_SCAN', rejectionReason: null, repairSourceAssetId: null, ...over });

/** Evaluates only the Prisma features the controller uses on `assets`: where{OR/isCurrent/repairSourceAssetId/status}, orderBy, take. */
type Where = { OR?: Where[]; isCurrent?: boolean; repairSourceAssetId?: null; status?: string; productId?: string };
const matches = (row: Row, where: Where = {}): boolean =>
  (where.OR ? where.OR.some((w) => matches(row, w)) : true) &&
  (where.isCurrent === undefined || row.isCurrent === where.isCurrent) &&
  (where.repairSourceAssetId === undefined || row.repairSourceAssetId === where.repairSourceAssetId) &&
  (where.status === undefined || row.status === where.status) &&
  (where.productId === undefined || row.productId === where.productId);

function fixture(rows: Row[], gateMode: 'off' | 'watch' | 'on' = 'off') {
  const product = { id: 'p', kind: 'OBJECT', slug: 'p', name: 'Sofa', status: 'DRAFT', price: 10, currency: 'TRY', surface: null, opening: null, category: null,
    images: [{ url: 'u' }], isBundle: false, sku: null, brand: null, viewCount: 0, placeCount: 0, updatedAt: new Date(0), takenDownAt: null, takedownReason: null,
    _count: { variants: 0, inquiries: 0, images: 1 }, averageScore: 0, variants: [], bundleMembers: [] };
  const findMany = vi.fn(async (args: { include: { assets: { where?: Where; take: number } } }) => {
    if (!args.include) return []; // OC-43: the single-price lookup, a `select` read
    const spec = args.include.assets;
    const sorted = rows.filter((r) => matches(r, spec.where)).sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.version - a.version).slice(0, spec.take);
    return [{ ...product, assets: sorted.map(({ id, status, tier, rejectionReason }) => ({ id, status, tier, rejectionReason })) }];
  });
  const count = vi.fn(async (args: { where: Where }) => rows.filter((r) => matches(r, args.where)).length);
  const double = {
    product: { findMany, count: vi.fn(async () => 1), groupBy: vi.fn(async () => []), findFirst: vi.fn(async () => product), update: vi.fn(async () => ({ ...product, status: 'ACTIVE' })) },
    productImage: { count: vi.fn(async () => 1) },
    asset3D: { count },
    // CV2-05v: the list loads each product's colour family; none of these products has one.
    productFamilyMember: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
  };
  // The transaction client is the same double under another identity, so a test can tell what ran inside the transaction.
  const tx = { ...double };
  const prisma = { ...double, $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)) } as unknown as PrismaService;
  const entitlements = { forVendor: vi.fn(async () => ({})), assertListingActivate: vi.fn(async () => undefined) } as unknown as EntitlementsService;
  const tenant = { assertOwned: vi.fn((row: unknown) => row) } as unknown as TenantService;
  const config = { get: () => false, captureReviewGate: { mode: gateMode, scoreLine: 50, waitMinutes: 15 } } as unknown as AppConfigService;
  const controller = new VendorProductsController(prisma, tenant, {} as StorageService, entitlements, config);
  return { controller, findMany, count, prisma, tx, entitlements };
}
const user = { id: 'u' } as AuthUser;
const req = { method: 'POST', originalUrl: '/vendor/products/p/activate' } as Request;

describe('OC-00 rule 28 (b): the listed size in the vendor product list', () => {
  it('each item carries width, depth and height in metres, as stored (the phone shows them before a scan)', async () => {
    const f = fixture([]);
    (f.findMany as unknown as { mockImplementationOnce: (fn: () => Promise<unknown[]>) => void }).mockImplementationOnce(async () => [{
      kind: 'OBJECT', id: 'p', slug: 'p', name: 'Sofa', status: 'DRAFT', price: 10, currency: 'TRY', surface: null, opening: null, curtain: null, category: null, images: [], isBundle: false,
      sku: null, brand: null, viewCount: 0, placeCount: 0, updatedAt: new Date(0), takenDownAt: null, takedownReason: null, _count: { variants: 0, inquiries: 0, images: 0 },
      assets: [], width: 1.8, depth: 0.9, height: 0.75,
    }]);
    const result = await f.controller.list('vendor', {} as never);
    expect(result.items[0]).toMatchObject({ width: 1.8, depth: 0.9, height: 0.75 });
  });
});

describe('AI-08: repair children in the vendor product list', () => {
  const source = (over: Partial<Row> = {}) => asset({ id: 'source', version: 1, status: 'ADMIN_REVIEW', ...over });
  const child = (over: Partial<Row> = {}) => asset({ id: 'child', version: 2, repairSourceAssetId: 'source', status: 'PENDING', ...over });

  it.each(['PENDING', 'CONVERTING', 'REJECTED', 'FAILED'])('a %s repair child never replaces the uploaded scan\'s status when no model is current', async (status) => {
    const f = fixture([source(), child({ status, rejectionReason: 'REPAIR_VALIDATION no safe repair' })]);
    const result = await f.controller.list('vendor', {} as never);
    expect(result.items[0]!.asset).toEqual({ id: 'source', status: 'ADMIN_REVIEW', tier: 'TIER3_VENDOR_SCAN', rejectionReason: null });
  });

  it('a REJECTED upload is still reported as rejected (only children are skipped)', async () => {
    const f = fixture([source({ status: 'REJECTED', rejectionReason: 'too many triangles' }), child()]);
    expect((await f.controller.list('vendor', {} as never)).items[0]!.asset).toMatchObject({ id: 'source', status: 'REJECTED', rejectionReason: 'too many triangles' });
  });

  it('an approved (current) child is the version in use and is shown', async () => {
    const f = fixture([source({ status: 'REJECTED' }), child({ status: 'VALIDATED', isCurrent: true })]);
    expect((await f.controller.list('vendor', {} as never)).items[0]!.asset).toMatchObject({ id: 'child', status: 'VALIDATED' });
  });

  it('a current source stays in use while a newer child is under review', async () => {
    const f = fixture([source({ status: 'VALIDATED', isCurrent: true }), child({ status: 'ADMIN_REVIEW' })]);
    expect((await f.controller.list('vendor', {} as never)).items[0]!.asset).toMatchObject({ id: 'source', status: 'VALIDATED' });
  });

  it('asks the database for current-or-root versions only', async () => {
    const f = fixture([source()]);
    await f.controller.list('vendor', {} as never);
    expect(f.findMany.mock.calls[0]![0].include.assets.where).toEqual({ OR: [{ isCurrent: true }, { repairSourceAssetId: null }] });
  });
});

describe('AI-08: publish lock and repair children', () => {
  const source = (over: Partial<Row> = {}) => asset({ id: 'source', version: 1, status: 'VALIDATED', isCurrent: true, ...over });
  const child = (over: Partial<Row> = {}) => asset({ id: 'child', version: 2, repairSourceAssetId: 'source', status: 'ADMIN_REVIEW', ...over });

  it('an unreviewed repair child does not block publishing once the uploaded scan was decided', async () => {
    const f = fixture([source(), child()]);
    await expect(f.controller.activate('vendor', 'p', user, req)).resolves.toBeDefined();
    expect(f.count.mock.calls[0]![0].where).toMatchObject({ productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null });
    expect(f.entitlements.assertListingActivate).toHaveBeenCalledWith('vendor', 'p', f.tx);
  });

  it('a scan still in admin review keeps the listing a draft (V26 unchanged)', async () => {
    const f = fixture([source({ status: 'ADMIN_REVIEW', isCurrent: false }), child()]);
    await expect(f.controller.activate('vendor', 'p', user, req)).rejects.toBeInstanceOf(ConflictException);
    expect(f.prisma.product.update).not.toHaveBeenCalled();
  });

  it('OC-11 A: with the score gate on, a scan it holds (enforced, not ended) is left out of the lock; off or watch, nothing changes', async () => {
    const on = fixture([source()], 'on');
    await on.controller.activate('vendor', 'p', user, req);
    expect(on.count.mock.calls[0]![0].where).toMatchObject({ NOT: { captureReviewHold: { is: { mode: 'ENFORCED', releasedAt: null } } } });
    for (const mode of ['off', 'watch'] as const) {
      const f = fixture([source()], mode);
      await f.controller.activate('vendor', 'p', user, req);
      expect(f.count.mock.calls[0]![0].where).not.toHaveProperty('NOT');
    }
  });
});

describe('GENEL-06: the listing limit and the activation share one transaction', () => {
  it('a refused listing is not updated, and the refusal is passed on as it is', async () => {
    const f = fixture([]);
    const refusal = new Error('QUOTA_EXCEEDED');
    vi.mocked(f.entitlements.assertListingActivate).mockRejectedValueOnce(refusal);
    await expect(f.controller.activate('vendor', 'p', user, req)).rejects.toBe(refusal);
    expect(f.prisma.product.update).not.toHaveBeenCalled();
  });

  it('a listing that is already active answers without a check, a transaction or a write', async () => {
    const f = fixture([]);
    f.tx.product.findFirst.mockImplementationOnce(async () => ({ ...(await f.tx.product.findFirst()), status: 'ACTIVE' }));
    await expect(f.controller.activate('vendor', 'p', user, req)).resolves.toMatchObject({ status: 'ACTIVE' });
    expect(f.entitlements.assertListingActivate).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.prisma.product.update).not.toHaveBeenCalled();
  });
});

describe('vendor product list search (z8tj1j0h0j)', () => {
  type Args = { where: Record<string, unknown>; skip?: number; take?: number };
  const spies = () => {
    const f = fixture([]);
    const queryRaw = vi.fn(async (sql: { sql: string }) => (sql.sql.includes('count(*)') ? [{ total: 41 }] : [{ id: 'p' }]));
    (f.prisma as unknown as { $queryRaw: unknown }).$queryRaw = queryRaw;
    const product = f.prisma.product as unknown as { count: ReturnType<typeof vi.fn>; groupBy: ReturnType<typeof vi.fn> };
    return { ...f, queryRaw, product };
  };

  it('reads the matched ids under the vendor filter, takes total from the search and keeps the status counts whole', async () => {
    const f = spies();
    const result = await f.controller.list('vendor', { q: 'kol', page: 2 } as never);
    const args = f.findMany.mock.calls[0]![0] as unknown as Args;
    expect(args.where).toEqual({ vendorId: 'vendor', deletedAt: null, id: { in: ['p'] } });
    // The database already cut the page.
    expect(args.skip).toBeUndefined();
    expect(result.total).toBe(41);
    expect(f.product.count).not.toHaveBeenCalled();
    expect((f.product.groupBy.mock.calls[0]![0] as Args).where).toEqual({ vendorId: 'vendor', deletedAt: null });
  });

  it('without a search runs no raw query and pages as before', async () => {
    const f = spies();
    await f.controller.list('vendor', { q: '', page: 2 } as never);
    expect(f.queryRaw).not.toHaveBeenCalled();
    expect(f.findMany.mock.calls[0]![0]).toMatchObject({ skip: 30, take: 30 });
  });
});
