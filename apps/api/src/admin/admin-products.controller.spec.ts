import { describe, expect, it, vi } from 'vitest';
import type { MailService } from '../mail/mail.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { AuditService } from '../audit/audit.service';
import { AdminProductsController } from './admin-products.controller';
import type { AdminProductModerationService } from './admin-product-moderation.service';
import type { AdminProductFamilyService } from './admin-product-family.service';
import { NOT_A_SYSTEM_REJECTION } from '../photo-model/accept.sweep';

describe('AI-08: vendor summary on the admin product detail', () => {
  it('counts rejected uploads only: system-rejected repair children are not vendor rejections', async () => {
    const product = { id: 'p', vendorId: 'v', price: 1, averageScore: 0, assets: [], takenDownAt: null, status: 'DRAFT', moderatedVersion: null, contentVersion: 1 };
    const count = vi.fn(async () => 0);
    const prisma = { product: { findFirst: vi.fn(async () => product), count }, adminAuditLog: { count }, asset3D: { count } } as unknown as PrismaService;
    const controller = new AdminProductsController(prisma, { checks: vi.fn(async () => null) } as unknown as AdminProductModerationService,
      { forProduct: vi.fn(async () => null) } as unknown as AdminProductFamilyService, {} as AuditService, {} as MailService, {} as StorageService);
    await controller.detail('p');
    // Review of 82ad7418 (m1): nor the accept sweep's automatic rejections of photo models.
    expect(vi.mocked(prisma.asset3D.count)).toHaveBeenCalledWith({ where: { product: { vendorId: 'v' }, status: 'REJECTED', repairSourceAssetId: null, ...NOT_A_SYSTEM_REJECTION } });
  });
});

describe('UT-MOD-01: two admins take the same product down at once', () => {
  it('one succeeds, the other is 409 PRODUCT_ALREADY_TAKEN_DOWN, with one audit record and one mail', async () => {
    // The claim is `UPDATE ... WHERE taken_down_at IS NULL`: only the first writer changes a row.
    let takenDown = false;
    const tx = {
      $executeRaw: vi.fn(async () => {
        if (takenDown) return 0;
        takenDown = true;
        return 1;
      }),
      product: { count: vi.fn(async () => 1), findUniqueOrThrow: vi.fn(async () => ({ name: 'Berjer', vendorId: 'v' })) },
      productFamilyMember: { findUnique: vi.fn(async () => null) },
    };
    const prisma = {
      product: { count: vi.fn(async () => 0) }, // not a platform product
      vendorProfile: { findUnique: vi.fn(async () => ({ user: { email: 'vendor@example.test' } })) },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    } as unknown as PrismaService;
    const record = vi.fn();
    const sendProductTakenDown = vi.fn();
    const controller = new AdminProductsController(prisma, {} as AdminProductModerationService, {} as AdminProductFamilyService,
      { record } as unknown as AuditService, { sendProductTakenDown } as unknown as MailService, {} as StorageService);
    const takeDown = (adminId: string) => controller.takeDown('p', { note: 'kural ihlali', reasonCode: 'QUALITY' } as never, { id: adminId } as never);

    const results = await Promise.allSettled([takeDown('a1'), takeDown('a2')]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 409, response: { code: 'PRODUCT_ALREADY_TAKEN_DOWN' } });
    expect(record).toHaveBeenCalledTimes(1);
    expect(sendProductTakenDown).toHaveBeenCalledTimes(1);
  });
});
