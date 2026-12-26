import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from './products.service';

describe('ProductsService.aiCandidateTagsByIds', () => {
  const build = (rows: unknown[] = []) => {
    const findMany = vi.fn(async () => rows);
    const service = new ProductsService({ product: { findMany } } as unknown as PrismaService, { get: () => false } as unknown as AppConfigService);
    return { service, findMany };
  };

  it('reads only the three tag arrays and the stock under the public visibility rules', async () => {
    const rows = [{ id: 'a', materials: ['m'], colours: ['c'], styleTags: ['s'], stock: null, leadTimeDays: null }];
    const { service, findMany } = build(rows);
    await expect(service.aiCandidateTagsByIds(['a', 'b'])).resolves.toEqual(rows);
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] }, status: 'ACTIVE', deletedAt: null, takenDownAt: null, isTestListing: false, vendor: { status: 'APPROVED', isTest: false } },
      select: { id: true, materials: true, colours: true, styleTags: true, stock: true, leadTimeDays: true },
    });
  });

  it('does not query for an empty id set', async () => {
    const { service, findMany } = build();
    await expect(service.aiCandidateTagsByIds([])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
