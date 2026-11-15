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
