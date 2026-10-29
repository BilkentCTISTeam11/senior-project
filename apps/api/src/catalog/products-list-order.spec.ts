import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ProductSort } from './dto/product-query.dto';
import { ProductsService } from './products.service';

/**
 * A1-a (PR #27): seeded/imported products share created_at and place/view counts, so an ORDER BY
 * without a unique last key lets OFFSET paging repeat some rows and skip others. Every sort must end in p.id.
 */
describe('ProductsService.list ordering is total (stable OFFSET paging)', () => {
  const capture = async (q: Parameters<ProductsService['list']>[0]) => {
    const queries: string[] = [];
    const queryRaw = vi.fn(async (sql: { sql: string }) => {
      queries.push(sql.sql);
      return [];
    });
    const service = new ProductsService(
      { $queryRaw: queryRaw } as unknown as PrismaService,
      { get: () => false } as unknown as AppConfigService,
    );
    await service.list(q);
    return queries.find((s) => /ORDER BY/.test(s))!;
  };

  it.each([
    ['default relevance', {}],
    ['search relevance', { q: 'sofa' }],
    ['price asc', { sort: ProductSort.PRICE_ASC }],
    ['price desc', { sort: ProductSort.PRICE_DESC }],
    ['newest', { sort: ProductSort.NEWEST }],
  ])('%s ends in the product id', async (_name, q) => {
    const sql = await capture(q);
    expect(sql).toMatch(/ORDER BY [^]*p\.id ASC\s+LIMIT/);
  });
});
