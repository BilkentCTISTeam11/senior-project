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
    expect(sql).toMatch(/ORDER BY [^]*\bid ASC\s+LIMIT/);
  });
});

describe('ProductsService.list collapses to one representative per family (CV2-05v-2b SQL shape)', () => {
  const capture = async (q: Parameters<ProductsService['list']>[0]) => {
    const queries: string[] = [];
    const queryRaw = vi.fn(async (sql: { sql: string }) => {
      queries.push(sql.sql);
      return [];
    });
    const service = new ProductsService({ $queryRaw: queryRaw } as unknown as PrismaService, { get: () => false } as unknown as AppConfigService);
    await service.list(q);
    return queries;
  };

  it.each([['relevance', {}], ['newest', { sort: ProductSort.NEWEST }], ['price_asc', { sort: ProductSort.PRICE_ASC }], ['search', { q: 'sofa' }]])(
    '%s picks DISTINCT ON the family group and counts distinct groups',
    async (_name, q) => {
      const [ids, count] = await capture(q);
      expect(ids).toMatch(/DISTINCT ON \(gid\)/);
      expect(ids).toMatch(/LEFT JOIN product_family_members m ON m\.product_id = p\.id/);
      expect(ids).toMatch(/m\.product_id IS NULL OR m\.axis::text = ANY\(/);
      expect(count).toMatch(/count\(DISTINCT coalesce\(\(CASE WHEN m\.family_id IN [^]*, p\.id\)\)/);
    },
  );

  it('orders newest by the family age (min created_at of all visible picker members) only when sorting by newest', async () => {
    expect((await capture({ sort: ProductSort.NEWEST }))[0]).toMatch(/min\(p2\.created_at\) AS family_created_at[^]*ORDER BY family_created_at DESC, gid ASC, id ASC/);
    expect((await capture({}))[0]).not.toMatch(/family_created_at/);
  });

  it('ranks the representative by relevance only with a query, then prefers the default member', async () => {
    expect((await capture({ q: 'sofa' }))[0]).toMatch(/ORDER BY gid, rank DESC, is_default DESC, member_order ASC, id ASC/);
    expect((await capture({}))[0]).toMatch(/ORDER BY gid, is_default DESC, member_order ASC, id ASC/);
  });

  it('treats a family above 40 visible picker members as no family (its members stay ordinary cards)', async () => {
    const [ids, count] = await capture({ sort: ProductSort.NEWEST });
    for (const sql of [ids, count]) expect(sql).toMatch(/CASE WHEN m\.family_id IN \(\s*SELECT m3\.family_id[^]*HAVING count\(\*\) > \?\)/);
  });

  it('never mentions the MOUNT literal', async () => {
    for (const sql of await capture({ q: 'x', sort: ProductSort.NEWEST })) expect(sql).not.toMatch(/MOUNT/);
  });
});
