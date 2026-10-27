import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { ProductsService } from './products.service';
import { HomeService } from './home.service';
import { FavoritesService } from './favorites.service';
import { CategoriesController } from './categories.controller';
import { VendorsPublicController } from './vendors-public.controller';
import { hasRequiredDimensions, hasRequiredGeometry, hasRequiredPlacement, isObjectProduct } from './object-product';

const orm = (value: unknown) => value as PrismaService;
/** Recess gate off: the 09a1 default for specs that predate it. */
const recessOff = { get: () => false } as unknown as AppConfigService;
const newProducts = (prisma: PrismaService) => new ProductsService(prisma, recessOff);
const product = (id = 'object') => ({
  id, kind: 'OBJECT', vendorId: 'vendor', slug: id, name: id,
  price: new Prisma.Decimal(12), currency: 'TRY', width: 1, depth: 0.5, height: 0.5,
  anchorType: 'FLOOR', fixtureType: 'NONE', status: 'ACTIVE', deletedAt: null, takenDownAt: null,
  isBundle: false, averageScore: 0, reviewCount: 0, description: '', materials: [], colours: [], styleTags: [], externalUrl: null,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor', status: 'APPROVED', averageRating: 0, locations: [] },
  category: { id: 'category', slug: 'category', name: 'Category', parent: null },
  images: [], variants: [], assets: [], _count: { bundleMembers: 0 }, bundleMembers: [] as unknown[],
});
const member = (value: unknown) => ({ offsetX: 1, offsetY: 0, offsetZ: 2, rotationDelta: 0.5, memberProduct: value });

// Unsupported/malformed records below are controlled repository fixtures, not real persisted SURFACE rows.
describe('explicit identity and boundary-specific structural geometry', () => {
  it('separates identity from geometry and introduces no positivity/finite policy', () => {
    expect(isObjectProduct({ kind: 'OBJECT' })).toBe(true);
    expect(isObjectProduct({})).toBe(false);
    expect(isObjectProduct({ kind: 'SURFACE' })).toBe(false);
    expect(hasRequiredGeometry({ width: null, depth: 1, height: 1, anchorType: 'FLOOR' })).toBe(false);
    expect(hasRequiredDimensions({ width: 0, depth: -1, height: Infinity })).toBe(true);
    expect(hasRequiredGeometry({ width: 0, depth: -1, height: Infinity, anchorType: 'SURFACE' })).toBe(true);
    const geometry = { width: 1, depth: 1, height: 1, anchorType: 'FLOOR' };
    expect(hasRequiredPlacement({ ...geometry, fixtureType: 'NONE' })).toBe(true);
    for (const fixtureType of [null, undefined, 0]) expect(hasRequiredPlacement({ ...geometry, fixtureType })).toBe(false);
    expect(hasRequiredPlacement({ ...geometry, width: null, fixtureType: 'NONE' })).toBe(false);
    expect(hasRequiredDimensions({ width: 1, depth: 1, height: 1 })).toBe(true);
  });
});

describe('public products and historical editor hydration', () => {
  it('drops unsupported/missing identity or malformed numeric card roots without fabricating geometry', async () => {
    const rows = [product(), { ...product('surface'), kind: 'SURFACE' }, { ...product('missing'), kind: undefined },
      { ...product('null'), width: null }, { ...product('anchor'), anchorType: null }];
    const service = newProducts(orm({ product: { findMany: vi.fn().mockResolvedValue(rows) } }));
    const cards = await service.cardsByIds(rows.map(p => p.id));
    expect(cards.map(p => p.id)).toEqual(['object']);
    expect(cards[0]).toMatchObject({ width: 1, depth: 0.5, height: 0.5, price: 12 });
  });

  it('uses the same explicit OBJECT predicate in listing ids, total and facets', async () => {
    const raw = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 0n }]).mockResolvedValueOnce([]);
    const result = await newProducts(orm({ $queryRaw: raw })).list({});
    expect(result).toMatchObject({ items: [], total: 0 });
    expect(raw).toHaveBeenCalledTimes(3);
    for (const [sql] of raw.mock.calls) expect((sql as Prisma.Sql).sql).toContain("p.kind = 'OBJECT'");
  });

  it.each([
    ['member kind', { ...product('bad'), kind: 'SURFACE' }],
    ['missing member kind', { ...product('bad'), kind: undefined }],
    ['member geometry', { ...product('bad'), height: null }],
    ['member anchor', { ...product('bad'), anchorType: null }],
  ])('omits the WHOLE malformed editor bundle (%s), retaining independent valid history', async (_reason, invalid) => {
    const historical = { ...product('history'), status: 'INACTIVE', deletedAt: new Date(),
      assets: [{ id: 'old', version: 1, glbUrl: 'old.glb', isCurrent: false }, { id: 'new', version: 2, glbUrl: 'new.glb', isCurrent: true }] };
    const bundle = { ...product('bundle'), isBundle: true, bundleMembers: [member(product('good')), member(invalid)] };
    const service = newProducts(orm({ product: { findMany: vi.fn().mockResolvedValue([
      historical, bundle, { ...product('bad-root'), kind: 'SURFACE' }, { ...product('bad-size'), width: null },
    ]) } }));
    const result = await service.editorBatch(['history', 'bundle', 'bad-root', 'bad-size']);
    expect(result.map(p => p.id)).toEqual(['history']);
    expect(result[0]?.available).toBe(false);
    expect(result[0]?.assetVersions).toEqual([
      { version: 1, glbUrl: 'old.glb', mobileGlbUrl: undefined }, { version: 2, glbUrl: 'new.glb', mobileGlbUrl: undefined },
    ]);
  });

  it('preserves every valid editor bundle member and its offsets', async () => {
    const members = [member(product('first')), { ...member(product('second')), offsetX: 3 }];
    const service = newProducts(orm({ product: { findMany: vi.fn().mockResolvedValue([{ ...product('bundle'), isBundle: true, bundleMembers: members }]) } }));
    const result = await service.editorBatch(['bundle']);
    expect(result[0]?.bundleMembers?.map(m => [m.product.id, m.offsetX, m.rotationDelta])).toEqual([
      ['first', 1, 0.5], ['second', 3, 0.5],
    ]);
  });

  it.each([
    { ...product(), kind: 'SURFACE' }, { ...product(), kind: undefined }, { ...product(), depth: null },
    { ...product(), isBundle: true, bundleMembers: [member(product('good')), member({ ...product('bad'), kind: 'SURFACE' })] },
    { ...product(), isBundle: true, bundleMembers: [member({ ...product('bad'), width: null })] },
  ])('rejects unsupported detail before view/interaction writes', async row => {
    const update = vi.fn(); const create = vi.fn(); const findMany = vi.fn();
    const service = newProducts(orm({ product: { findFirst: vi.fn().mockResolvedValue(row), update, findMany }, interactionEvent: { create } }));
    await expect(service.detailBySlug('object', 'viewer')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(update).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled(); expect(findMany).not.toHaveBeenCalled();
  });

  it('allows the public member dimensions summary without widening it to an anchor/identity response', async () => {
    const nested = { ...product('member'), anchorType: undefined };
    const update = vi.fn().mockResolvedValue({}); const create = vi.fn().mockResolvedValue({});
    const service = newProducts(orm({ product: {
      findFirst: vi.fn().mockResolvedValue({ ...product('bundle'), isBundle: true, bundleMembers: [member(nested)] }),
      findMany: vi.fn().mockResolvedValue([]), update,
    }, interactionEvent: { create } }));
    const result = await service.detailBySlug('bundle', 'viewer');
    expect(result.bundleMembers[0]?.product).toEqual({ id: 'member', slug: 'member', name: 'member', width: 1, depth: 0.5, height: 0.5, price: 12, thumbnailUrl: null });
    expect(update).toHaveBeenCalledOnce(); expect(create).toHaveBeenCalledOnce();
  });
});

describe('metadata/public selection boundaries', () => {
  it('counts OBJECTs without requiring geometry and retains the canonical empty category', async () => {
    const rows = [{ kind: 'OBJECT', width: null }, { kind: 'SURFACE', width: null }];
    const service = new CategoriesController(orm({
      category: { findMany: vi.fn().mockResolvedValue([{ id: 'root', name: 'Root', slug: 'root', nameEn: null, depth: 0, parentId: null, roomTypes: [], status: 'ACTIVE' },
        { id: 'empty', name: 'Empty', slug: 'empty', nameEn: null, depth: 0, parentId: null, roomTypes: [], status: 'ACTIVE' }]) },
      product: { groupBy: vi.fn(async ({ where }) => [{ categoryId: 'root', _count: { _all: rows.filter(p => !where.kind || p.kind === where.kind).length } }]) },
    }));
    expect((await service.tree()).map(row => [row.id, row.productCount])).toEqual([['root', 1], ['empty', 0]]);
  });

  it('retains an approved map vendor without products when no category is requested', async () => {
    const findMany = vi.fn(async ({ where }) => where.vendor.products ? [] : [{
      id: 'location', name: 'Store', address: 'Address', city: 'City', latitude: 1, longitude: 2,
      vendor: { id: 'vendor', slug: 'vendor', companyName: 'Empty vendor', _count: { products: 0 } },
    }]);
    const controller = new VendorsPublicController(orm({ storeLocation: { findMany } }), {} as ProductsService);
    expect((await controller.locations()).map(p => p.vendor.productCount)).toEqual([0]);
    expect(await controller.locations(undefined, 'category')).toEqual([]);
  });

  it('filters campaign member identity BEFORE dedup/slice24, preserving ranked eligible ids', async () => {
    const objectIds = Array.from({ length: 30 }, (_, i) => `object-${i}`);
    const candidates = [
      ...Array.from({ length: 25 }, (_, i) => ({ productId: `surface-${i}`, product: { kind: 'SURFACE' } })),
      ...[objectIds[0]!, ...objectIds].map(productId => ({ productId, product: { kind: 'OBJECT' } })),
    ];
    const cards = vi.fn(async (ids: string[]) => ids.map(id => ({ id })));
    const prisma = { campaign: { findMany: vi.fn().mockResolvedValue([{ products: candidates }]) },
      product: { findMany: vi.fn(async ({ where }) => where.id.in.map((id: string) => ({ id, kind: 'OBJECT' }))) } };
    const service = new HomeService(orm(prisma), { cardsByIds: cards } as unknown as ProductsService);
    const result = await service.resolve([{ id: 'module', type: 'EDITORS_PICK', status: 'ACTIVE', config: {}, title: '', subtitle: '', startsAt: null, endsAt: null } as never]);
    expect(result[0]?.content).toEqual({ kind: 'products', products: objectIds.slice(0, 24).map(id => ({ id })) });
    expect(cards).toHaveBeenCalledWith(objectIds.slice(0, 24));
  });

  it('keeps configured picks ordered and drops unsupported final identities', async () => {
    const cards = vi.fn().mockResolvedValue([]);
    const service = new HomeService(orm({ product: { findMany: vi.fn().mockResolvedValue([{ id: 'bad', kind: 'SURFACE' }, { id: 'second', kind: 'OBJECT' }, { id: 'first', kind: 'OBJECT' }]) } }), { cardsByIds: cards } as unknown as ProductsService);
    await service.publicCards(['first', 'bad', 'second']);
    expect(cards).toHaveBeenCalledWith(['first', 'second']);
  });

  it('keeps favorites object-only while exact removal remains kind-agnostic cleanup', async () => {
    const favorite = { findMany: vi.fn().mockResolvedValue([
      { productId: 'valid', product: { kind: 'OBJECT' } }, { productId: 'surface', product: { kind: 'SURFACE' } }, { productId: 'missing', product: {} },
    ]), upsert: vi.fn(), deleteMany: vi.fn().mockResolvedValue({ count: 1 }) };
    const cards = vi.fn().mockResolvedValue([]);
    const service = new FavoritesService(orm({ favorite, product: { findFirst: vi.fn().mockResolvedValue({ id: 'surface', kind: 'SURFACE' }) } }), { cardsByIds: cards } as unknown as ProductsService);
    expect(await service.ids('user')).toEqual(['valid']);
    await service.list('user'); expect(cards).toHaveBeenCalledWith(['valid']);
    await expect(service.add('user', 'surface')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(favorite.upsert).not.toHaveBeenCalled();
    await service.remove('user', 'surface');
    expect(favorite.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user', productId: 'surface' } });
  });
});
