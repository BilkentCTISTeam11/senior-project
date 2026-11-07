import { describe, expect, it, vi } from 'vitest';
import { AdminAssetsController } from './admin-assets.controller';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { StorageService } from '../storage/storage.service';

describe('AI-08 admin review metadata', () => {
  it('keeps the admin review status filter and strips private run metadata from list rows', async () => {
    const findMany = vi.fn(async () => [{ id: 'child', productId: 'product', repairSourceAssetId: 'source', repairMetadata: { state: 'ADMIN_REVIEW', token: 'secret', normalizedInputKey: 'private/input.glb' } }]);
    const prisma = { asset3D: { findMany, count: vi.fn(async () => 1) } } as unknown as PrismaService;
    const controller = new AdminAssetsController(prisma, {} as AuditService, {} as StorageService);
    const result = await controller.list({});
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'ADMIN_REVIEW', product: { kind: 'OBJECT' } } }));
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('normalizedInputKey');
    expect(JSON.stringify(result)).toContain('sourceAssetId');
  });
});
