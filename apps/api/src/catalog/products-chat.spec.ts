import { describe, expect, it, vi } from 'vitest';
import { ProductsService } from './products.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
describe('catalogue chat reads', () => {
  it('applies cm dimensions as metre SQL filters before pagination and counting', async () => {
    const queries: { sql: string; values: unknown[] }[] = [];
    const service = new ProductsService({ $queryRaw: vi.fn(async (sql) => { queries.push(sql); return []; }) } as unknown as PrismaService, { get: () => false } as unknown as AppConfigService);
    await service.list({ maxWidthCm: 210, maxDepthCm: 90, maxHeightCm: 120, pageSize: 10 }, { skipFacets: true });
    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect(query.sql).toContain('p.width <= ?'); expect(query.sql).toContain('p.depth <= ?'); expect(query.sql).toContain('p.height <= ?');
      expect(query.values).toEqual(expect.arrayContaining([2.1, 0.9, 1.2]));
    }
  });
  it('reads AI details under public visibility and disables view recording', async () => {
    const service = new ProductsService({} as PrismaService, { get: () => true } as unknown as AppConfigService);
    const internal = service as unknown as { loadDetail: (where: unknown) => Promise<unknown>; detailOf: (...args: unknown[]) => Promise<unknown> };
    const row = { id: 'p', stock: 4, leadTimeDays: 3, brand: 'Brand' };
    const load = vi.spyOn(internal, 'loadDetail').mockResolvedValue(row);
    const detail = vi.spyOn(internal, 'detailOf').mockResolvedValue({ id: 'p' });
    expect(await service.detailForAiById('p')).toMatchObject({ id: 'p', stock: 4, leadTimeDays: 3, brand: 'Brand' });
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ id: 'p', status: 'ACTIVE', deletedAt: null, takenDownAt: null, isTestListing: false, vendor: { status: 'APPROVED', isTest: false } }));
    expect(detail).toHaveBeenCalledWith(row, undefined, false);
  });
});
