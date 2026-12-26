import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '../generated/prisma/client';
import {
  CATEGORY_NAME_EN,
  retireCategories,
  seedCategories,
  seedPlacementRules,
  validateCatalog,
} from '../../prisma/seed/catalog';
import { EDITOR_ONLY_FAMILY_CATEGORIES } from './product-families';

type Catalog = Parameters<typeof validateCatalog>[0];
function fixture(): Catalog {
  return JSON.parse(
    readFileSync(path.resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
  ) as Catalog;
}

describe('catalog seed validation', () => {
  it('lists every editor-only family category slug in the category tree (a rename fails here, not silently in the pickers)', () => {
    const slugs = new Set(fixture().categories.map((c) => c.slug));
    expect(EDITOR_ONLY_FAMILY_CATEGORIES.length).toBeGreaterThan(0);
    for (const slug of ['spot', 'kapi', 'pencere', 'perde'])
      expect(EDITOR_ONLY_FAMILY_CATEGORIES).toContain(slug);
    for (const slug of EDITOR_ONLY_FAMILY_CATEGORIES) expect(slugs.has(slug), slug).toBe(true);
  });

  it('accepts the canonical tree and derives its English names', () => {
    const catalog = fixture();
    expect(() => validateCatalog(catalog)).not.toThrow();
    expect(Object.keys(CATEGORY_NAME_EN)).toHaveLength(114);
    expect(CATEGORY_NAME_EN['kanepe']).toBe('Sofas');
    expect(catalog.categories).toHaveLength(114);
    expect(catalog.categories.find((c) => c.slug === 'kirlent')).toEqual({
      slug: 'kirlent',
      name: 'Kirlent ve Minder',
      nameEn: 'Cushions',
      parentSlug: 'dekorasyon',
      sortOrder: 9,
      roomTypes: ['LIVING', 'BEDROOM', 'KIDS', 'OUTDOOR'],
    });
    expect(CATEGORY_NAME_EN.kirlent).toBe('Cushions');
  });

  it('offers every seeded light fixture type through an approved vendor (z8tj1hg572)', () => {
    // The PENDING vendor exists for the approval flow; its products never reach the public catalogue or the editor.
    const { vendors, products } = fixture();
    const approved = new Set(vendors.filter((v) => v.status === 'APPROVED').map((v) => v.slug));
    const visible = new Set(products.filter((p) => approved.has(p.vendorSlug)).map((p) => p.fixtureType));
    for (const { fixtureType } of products) expect(visible.has(fixtureType), fixtureType).toBe(true);
    expect(vendors.some((v) => v.status === 'PENDING' && products.some((p) => p.vendorSlug === v.slug))).toBe(true);
  });

  it('requires English names and valid, non-empty leaf room tags', () => {
    const catalog = fixture();
    const leaf = catalog.categories.find((c) => c.slug === 'kanepe')!;
    leaf.nameEn = '';
    expect(() => validateCatalog(catalog)).toThrow('nameEn');
    leaf.nameEn = 'Sofas';
    leaf.roomTypes = [];
    expect(() => validateCatalog(catalog)).toThrow('requires roomTypes');
    leaf.roomTypes = ['UNKNOWN' as never];
    expect(() => validateCatalog(catalog)).toThrow('Invalid roomTypes');
  });

  it('OC-42: a set may repeat a member, up to 40 pieces', () => {
    const catalog = fixture();
    const set = catalog.products.find((p) => p.isBundle)!;
    const piece = set.bundleMembers![0]!;
    set.bundleMembers = Array.from({ length: 40 }, () => piece);
    expect(() => validateCatalog(catalog)).not.toThrow();
    set.bundleMembers.push(piece);
    expect(() => validateCatalog(catalog)).toThrow('more than 40 pieces');
  });

  it('requires retiredCategorySlugs to be an array', () => {
    for (const value of [undefined, null, 'mobilya', {}]) {
      const catalog = fixture();
      catalog.retiredCategorySlugs = value as never;
      expect(() => validateCatalog(catalog)).toThrow('must be an array');
    }
  });

  it('rejects excessive depth and cycles', () => {
    const catalog = fixture();
    const leaf = catalog.categories.find((c) => c.slug === 'kanepe')!;
    const extra = { ...leaf, slug: 'extra', parentSlug: leaf.slug };
    catalog.categories.push(extra, { ...extra, slug: 'too-deep', parentSlug: 'extra' });
    expect(() => validateCatalog(catalog)).toThrow('depth');
    catalog.categories = fixture().categories;
    catalog.categories.find((c) => c.slug === 'oturma-grubu')!.parentSlug = 'kanepe';
    expect(() => validateCatalog(catalog)).toThrow('cycle');
  });

  it('rejects missing parents, retired overlap and products on non-leaves', () => {
    const catalog = fixture();
    catalog.categories[0]!.parentSlug = 'missing';
    expect(() => validateCatalog(catalog)).toThrow('Unknown parent');
    catalog.categories = fixture().categories;
    catalog.retiredCategorySlugs.push('kanepe');
    expect(() => validateCatalog(catalog)).toThrow('retired category');
    catalog.retiredCategorySlugs = fixture().retiredCategorySlugs;
    catalog.products[0]!.categorySlug = 'oturma-grubu';
    expect(() => validateCatalog(catalog)).toThrow('leaf category');
  });
});

describe('retired seed categories', () => {
  it('promotes children, repoints proxies, deletes empty nodes and hides nodes with any product', async () => {
    const tx = {
      category: {
        findUnique: vi.fn(({ where }: { where: { slug: string } }) => ({ id: where.slug })),
        findUniqueOrThrow: vi.fn(({ where }: { where: { slug: string } }) => ({ id: where.slug })),
        updateMany: vi.fn(),
        delete: vi.fn(),
        update: vi.fn(),
      },
      proxyMeshTemplate: { updateMany: vi.fn() },
      product: {
        count: vi.fn(({ where }: { where: { categoryId: string } }) =>
          where.categoryId === 'mobilya' ? 1 : 0,
        ),
      },
      categoryField: { count: vi.fn(() => 0) },
      categoryPlacementRule: { count: vi.fn(() => 0) },
      $executeRaw: vi.fn(),
    };
    await retireCategories(tx as unknown as Prisma.TransactionClient, [
      'mobilya',
      'masa-sandalye',
      'calisma-odasi',
    ]);
    expect(tx.category.updateMany).toHaveBeenCalledWith({
      where: { parentId: 'mobilya' },
      data: { parentId: null },
    });
    expect(tx.proxyMeshTemplate.updateMany).toHaveBeenCalledWith({
      where: { categoryId: 'mobilya' },
      data: { categoryId: null },
    });
    expect(tx.proxyMeshTemplate.updateMany).toHaveBeenCalledWith({
      where: { categoryId: 'masa-sandalye' },
      data: { categoryId: 'masalar' },
    });
    expect(tx.proxyMeshTemplate.updateMany).toHaveBeenCalledWith({
      where: { categoryId: 'calisma-odasi' },
      data: { categoryId: 'calisma-masasi' },
    });
    expect(tx.product.count).toHaveBeenCalledWith({ where: { categoryId: 'mobilya' } });
    expect(tx.category.update).toHaveBeenCalledWith({
      where: { id: 'mobilya' },
      data: { status: 'HIDDEN' },
    });
    expect(tx.category.delete).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it.each(['categoryField', 'categoryPlacementRule'] as const)(
    'hides retired categories with %s data instead of cascading deletion',
    async (reference) => {
      const tx = {
        category: {
          findUnique: vi.fn(() => ({ id: 'retired-id' })),
          updateMany: vi.fn(),
          delete: vi.fn(),
          update: vi.fn(),
        },
        proxyMeshTemplate: { updateMany: vi.fn() },
        product: { count: vi.fn(() => 0) },
        categoryField: { count: vi.fn(() => 0) },
        categoryPlacementRule: { count: vi.fn(() => 0) },
        $executeRaw: vi.fn(),
      };
      tx[reference].count.mockReturnValue(1);
      await retireCategories(tx as unknown as Prisma.TransactionClient, ['mobilya']);
      expect(tx.category.delete).not.toHaveBeenCalled();
      expect(tx.category.update).toHaveBeenCalledWith({
        where: { id: 'retired-id' },
        data: { status: 'HIDDEN' },
      });
    },
  );
});

describe('category seed upsert', () => {
  it('handles unordered rows and overwrites both English names and room types', async () => {
    const tx = {
      category: {
        findUniqueOrThrow: vi.fn(({ where }: { where: { slug: string } }) => ({ id: where.slug })),
        upsert: vi.fn(({ where }: { where: { slug: string } }) => ({ id: `id-${where.slug}` })),
      },
      categoryPlacementRule: { createMany: vi.fn() },
      $executeRaw: vi.fn(),
    };
    const prisma = { $transaction: vi.fn((run: (client: typeof tx) => Promise<void>) => run(tx)) };
    const catalog = fixture();
    const leaf = catalog.categories.find((c) => c.slug === 'kanepe')!;
    const root = catalog.categories.find((c) => c.slug === 'oturma-grubu')!;
    await seedCategories(prisma as unknown as PrismaClient, [leaf, root], []);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 60_000 });
    expect(tx.category.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(tx.category.upsert.mock.calls[0]![0]).toMatchObject({ where: { slug: root.slug } });
    expect(tx.category.upsert.mock.calls[1]![0]).toMatchObject({
      where: { slug: 'kanepe' },
      create: { nameEn: 'Sofas', roomTypes: leaf.roomTypes, depth: 1, parentId: `id-${root.slug}` },
      update: { nameEn: 'Sofas', roomTypes: leaf.roomTypes, depth: 1, parentId: `id-${root.slug}` },
    });
    expect(tx.categoryPlacementRule.createMany).toHaveBeenCalledWith({
      data: [
        {
          categoryId: 'id-kanepe',
          defaultAnchor: 'FLOOR',
          defaultFixture: 'NONE',
          allowedAnchors: ['FLOOR'],
          carriesItems: false,
          // Task 63: a sofa is a frozen soft host (cushions at the seat plane); CV2-24 v2 adds the blanket.
          softHostGuests: ['kirlent', 'battaniye'],
          softHostSeatFraction: 0.5,
        },
      ],
      skipDuplicates: true,
    });
  });
});

describe('placement rule seed (CV2-07a)', () => {
  const run = async (roleTable?: unknown) => {
    const createMany = vi.fn();
    const categories = fixture().categories;
    const ids = new Map(categories.map((c) => [c.slug, `id-${c.slug}`]));
    await seedPlacementRules(
      { categoryPlacementRule: { createMany } } as never,
      categories,
      ids,
      ...(roleTable === undefined ? [] : [roleTable]),
    );
    return createMany;
  };

  it('creates (never updates) a rule for every non-material leaf of the role table', async () => {
    const createMany = await run();
    expect(createMany).toHaveBeenCalledTimes(1);
    const { data, skipDuplicates } = createMany.mock.calls[0]![0] as {
      data: { categoryId: string; defaultAnchor: string; allowedAnchors: string[] }[];
      skipDuplicates: boolean;
    };
    expect(skipDuplicates).toBe(true);
    expect(data).toHaveLength(93);
    const ids = data.map((row) => row.categoryId);
    for (const slug of ['boya', 'parke', 'fayans', 'duvar-kagidi', 'oturma-grubu'])
      expect(ids).not.toContain(`id-${slug}`);
    expect(data.find((row) => row.categoryId === 'id-televizyon')).toMatchObject({
      defaultAnchor: 'FLOOR',
      allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
    });
    for (const row of data) expect(row.allowedAnchors).toContain(row.defaultAnchor);
  });

  it('validates the role table through CategoryRolesSchema', async () => {
    await expect(
      run({ kanepe: { role: 'object', mounts: ['floor'], defaultMount: 'wall', originRules: {} } }),
    ).rejects.toThrow();
    await expect(run({})).rejects.toThrow('Missing category role');
  });
});
