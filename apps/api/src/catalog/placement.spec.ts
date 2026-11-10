import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ProductQueryDto } from './dto/product-query.dto';
import { ProductsService } from './products.service';

/** Recess gate off: the 09a1 default for specs that predate it. */
const recessOff = { get: () => false } as unknown as AppConfigService;
const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});
const query = (value: unknown): Promise<ProductQueryDto> =>
  pipe.transform(value, { type: 'query', metatype: ProductQueryDto });

describe('placement query DTO', () => {
  it.each(['true', '1', true])('parses %s as true', async (mountable) => {
    expect((await query({ mountable })).mountable).toBe(true);
  });
  it.each(['false', '0', false])(
    'parses %s as false with implicit conversion enabled',
    async (mountable) => {
      expect((await query({ mountable })).mountable).toBe(false);
    },
  );
  it.each(['wat', ['true', 'false']])('rejects invalid mountable %s', async (mountable) => {
    await expect(query({ mountable })).rejects.toThrow();
  });
  it('validates allowsAnchor and keeps an omitted filter absent', async () => {
    expect((await query({})).mountable).toBeUndefined();
    expect((await query({ allowsAnchor: 'WALL' })).allowsAnchor).toBe('WALL');
    await expect(query({ allowsAnchor: 'wall' })).rejects.toThrow();
    await expect(query({ allowsAnchor: ['WALL', 'FLOOR'] })).rejects.toThrow();
  });
});

describe('placement product responses and SQL filters', () => {
  const tv = {
    id: 'tv',
    kind: 'OBJECT',
    vendorId: 'v',
    slug: 'tv',
    name: 'TV',
    description: '',
    price: 100,
    currency: 'TRY',
    width: 1.2,
    depth: 0.1,
    height: 0.7,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    status: 'ACTIVE',
    deletedAt: null,
    takenDownAt: null,
    isBundle: false,
    averageScore: 0,
    reviewCount: 0,
    materials: [],
    colours: [],
    styleTags: [],
    externalUrl: null,
    vendor: { id: 'v', slug: 'v', companyName: 'Vendor', status: 'APPROVED', averageRating: 0 },
    category: {
      id: 'c',
      slug: 'televizyon',
      name: 'TV',
      parent: null,
      placementRule: { allowedAnchors: ['WALL', 'SURFACE'], carriesItems: true },
    },
    images: [],
    variants: [],
    assets: [],
    _count: { bundleMembers: 0 },
    bundleMembers: [],
  };
  const fields = { allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'], mountable: true, carriesItems: true };
  const makeService = () => {
    const prisma = {
      product: {
        findMany: vi.fn().mockResolvedValue([tv]),
        findFirst: vi.fn().mockResolvedValue(tv),
        update: vi.fn().mockResolvedValue(tv),
      },
      productFamilyMember: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) }, $queryRaw: vi.fn(async (sql: { text?: string }) => (sql.text?.includes('product_slug_redirects') ? [{ id: 'resolved', slug: 'resolved', name: 'resolved' }] : [])) /* CV2-17 resolver */,
    };
    return { prisma, service: new ProductsService(prisma as unknown as PrismaService, recessOff) };
  };

  it('exposes the same effective fields on cards, detail, batch roots and bundle members', async () => {
    const { service, prisma } = makeService();
    expect((await service.cardsByIds(['tv']))[0]).toMatchObject(fields);
    expect(prisma.product.findMany.mock.calls[0]?.[0]).toMatchObject({
      include: { category: { select: { placementRule: { select: { carriesItems: true } } } } },
    });
    const batch = await service.editorBatch(['tv']);
    expect(prisma.product.findMany.mock.calls[1]?.[0]).toMatchObject({
      include: {
        category: { select: { placementRule: { select: { carriesItems: true } } } },
        bundleMembers: { include: { memberProduct: { include: { category: { select: { placementRule: { select: { carriesItems: true } } } } } } } },
      },
    });
    expect(batch[0]).toMatchObject(fields);
    const detail = await service.detailBySlug('tv');
    expect(detail).toMatchObject(fields);
    expect(prisma.product.findFirst.mock.calls[0]?.[0]).toMatchObject({
      include: { category: { select: { placementRule: { select: { carriesItems: true } } } } },
    });
    expect(detail.category).not.toHaveProperty('placementRule');
    prisma.product.findMany.mockResolvedValueOnce([
      {
        ...tv,
        isBundle: true,
        bundleMembers: [
          { offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, memberProduct: tv },
        ],
      },
    ] as never);
    const bundle = (await service.editorBatch(['tv']))[0]!;
    expect(bundle.mountable).toBe(false);
    expect(bundle.carriesItems).toBe(false);
    expect(bundle.bundleMembers?.[0]?.product).toMatchObject(fields);
  });

  it.each([null, { allowedAnchors: ['WALL'], carriesItems: false }])('defaults absent/disabled support across response paths: %j', async (placementRule) => {
    const { service, prisma } = makeService();
    const product = { ...tv, category: { ...tv.category, placementRule } };
    prisma.product.findMany.mockResolvedValue([product] as never);
    prisma.product.findFirst.mockResolvedValue(product as never);
    expect((await service.cardsByIds(['tv']))[0]?.carriesItems).toBe(false);
    expect((await service.editorBatch(['tv']))[0]?.carriesItems).toBe(false);
    expect((await service.detailBySlug('tv')).carriesItems).toBe(false);
  });

  it.each([true, false])(
    'combines mountable=%s and allowsAnchor with category, room and pagination',
    async (mountable) => {
      const queries: Prisma.Sql[] = [];
      const prisma = {
        $queryRaw: vi.fn(async (sql: Prisma.Sql) => {
          queries.push(sql);
          if (sql.text.includes('count(DISTINCT')) return [{ count: 0n }];
          return [];
        }),
      };
      const service = new ProductsService(prisma as unknown as PrismaService, recessOff);
      const result = await service.list({
        mountable,
        allowsAnchor: 'WALL',
        category: 'elektronik',
        roomType: 'LIVING',
        page: 2,
        pageSize: 3,
      });
      expect(result).toMatchObject({ page: 2, pageSize: 3, total: 0 });
      expect(queries).toHaveLength(3);
      for (const sql of queries) {
        expect(sql.text).toContain('category_placement_rules');
        expect(sql.text).toContain('NOT p.is_bundle');
        expect(sql.values).toEqual(
          expect.arrayContaining([['elektronik'], 'LIVING', 'WALL', 'FLOOR', 'SURFACE']),
        );
        expect(sql.text.includes('NOT (p.kind')).toBe(!mountable);
      }
      expect(queries[0]!.values.slice(-2)).toEqual([3, 3]);
    },
  );
});

describe('task 63 soft-host fields stay out of public product payloads', async () => {
  const { productPlacement } = await import('@keyif/scene-engine');
  const { publicPlacement } = await import('./placement');
  const rule = { allowedAnchors: ['FLOOR' as const], carriesItems: false, softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 };
  const product = { kind: 'OBJECT', isBundle: false, anchorType: 'FLOOR' as const };
  it('the editor batch placement carries them, cards and detail do not', () => {
    expect(productPlacement(product, rule)).toMatchObject({ softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 });
    const pub = publicPlacement(product, rule);
    expect(pub).not.toHaveProperty('softHostGuests');
    expect(pub).not.toHaveProperty('softHostSeatFraction');
    expect(pub.carriesItems).toBe(false);
  });
  it('a bundle or non-object never carries the capability', () => {
    expect(productPlacement({ ...product, isBundle: true }, rule)).toMatchObject({ softHostGuests: [], softHostSeatFraction: null });
  });
});
