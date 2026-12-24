import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import type { ProductDetailResponse } from './dto/product.response';
import { PUBLIC_PRODUCT_INPUT } from './public-where';
import { ProductsService } from './products.service';
import { VendorsPublicController } from './vendors-public.controller';
import { hasRequiredDimensions, hasRequiredGeometry, hasRequiredPlacement, isObjectProduct } from './object-product';

const openapi = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/api-client/openapi.json'), 'utf8')) as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } };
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
  it('preserves every valid editor bundle member and its offsets', async () => {
    const members = [member(product('first')), { ...member(product('second')), offsetX: 3 }];
    const service = newProducts(orm({ product: { findMany: vi.fn().mockResolvedValue([{ ...product('bundle'), isBundle: true, bundleMembers: members }]) }, productFamilyMember: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) }, $queryRaw: vi.fn().mockResolvedValue([]) }));
    const result = await service.editorBatch(['bundle']);
    expect(result[0]?.bundleMembers?.map(m => [m.product.id, m.offsetX, m.rotationDelta])).toEqual([
      ['first', 1, 0.5], ['second', 3, 0.5],
    ]);
  });

  it('allows the public member dimensions summary without widening it to an anchor/identity response', async () => {
    const nested = { ...product('member'), anchorType: undefined };
    const update = vi.fn().mockResolvedValue({}); const create = vi.fn().mockResolvedValue({});
    const findFirst = vi.fn().mockResolvedValue({ ...product('bundle'), isBundle: true, _count: { bundleMembers: 3 }, bundleMembers: [member(nested)] });
    const service = newProducts(orm({ product: {
      findFirst,
      findMany: vi.fn().mockResolvedValue([]), update,
    }, interactionEvent: { create }, productFamilyMember: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) }, $queryRaw: vi.fn(async (sql: { text?: string }) => (sql.text?.includes('product_slug_redirects') ? [{ id: 'resolved', slug: 'resolved', name: 'resolved' }] : [])) /* CV2-17 resolver */ }));
    const result = await service.detailBySlug('bundle', 'viewer');
    expect(result.bundleMembers[0]?.product).toEqual({ id: 'member', slug: 'member', name: 'member', width: 1, depth: 0.5, height: 0.5, price: 12, thumbnailUrl: null });
    // Only public pieces are read; the others are still counted.
    expect(findFirst.mock.calls[0]![0].include.bundleMembers.where).toEqual({ memberProduct: PUBLIC_PRODUCT_INPUT });
    expect(result.bundleItemCount).toBe(3);
    // OC-43 3b: the published contract names exactly what a set answers.
    const contract: Pick<ProductDetailResponse, 'isBundle' | 'bundleItemCount' | 'bundleMembers'> = result;
    const published = (name: string) => Object.keys(openapi.components.schemas[name]!.properties).sort();
    expect(Object.keys(contract.bundleMembers[0]!).sort()).toEqual(published('SetPieceResponse'));
    expect(Object.keys(contract.bundleMembers[0]!.product).sort()).toEqual(published('SetPieceProductResponse'));
    expect(published('ProductDetailResponse')).toEqual(expect.arrayContaining(['isBundle', 'bundleItemCount', 'bundleMembers']));
    expect(update).toHaveBeenCalledOnce(); expect(create).toHaveBeenCalledOnce();
  });
});

describe('metadata/public selection boundaries', () => {
  it('retains an approved map vendor without products when no category is requested', async () => {
    const findMany = vi.fn(async ({ where }) => where.vendor.products ? [] : [{
      id: 'location', name: 'Store', address: 'Address', city: 'City', latitude: 1, longitude: 2,
      vendor: { id: 'vendor', slug: 'vendor', companyName: 'Empty vendor' },
    }]);
    const controller = new VendorsPublicController(orm({ storeLocation: { findMany }, $queryRaw: vi.fn().mockResolvedValue([]) }), {} as ProductsService);
    expect((await controller.locations()).map(p => p.vendor.productCount)).toEqual([0]);
    expect(await controller.locations(undefined, 'category')).toEqual([]);
  });

});
