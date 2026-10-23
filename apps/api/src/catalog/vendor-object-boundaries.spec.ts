import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { Request } from 'express';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { AuthUser } from '../auth/auth.types';
import { TenantService } from '../tenancy/tenant.service';
import { VendorProductsController } from './vendor-products.controller';
import type { CreateProductDto } from './dto/vendor-product.dto';

const user = { id: 'vendor-user', role: 'VENDOR_USER' } as AuthUser;
const req = { method: 'PATCH', originalUrl: '/api/v1/vendor/products/root' } as Request;
const member = (kind: unknown = 'OBJECT') => ({
  offsetX: 1, offsetY: 2, offsetZ: 3, rotationDelta: 0.2,
  // Own member summaries deliberately have no dimensions/anchor.
  memberProduct: { id: 'member', kind, name: 'Member', slug: 'member', images: [] },
});
const row = () => ({
  id: 'root', vendorId: 'vendor', kind: 'OBJECT', name: 'Root', slug: 'root', price: 12, averageScore: 0,
  width: 1, depth: 0.5, height: 0.5, anchorType: 'FLOOR', isBundle: true, status: 'DRAFT',
  variants: [], images: [], bundleMembers: [member()],
});
function setup(value: unknown = row()) {
  const current = value as ReturnType<typeof row>;
  let members = current.bundleMembers;
  const productUpdate = vi.fn(async ({ data }) => ({ ...current, ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)), bundleMembers: members }));
  const product = {
    findFirst: vi.fn().mockResolvedValue(current),
    findMany: vi.fn().mockResolvedValue([{ id: 'replacement', kind: 'OBJECT', isBundle: false }]),
    findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(current), update: productUpdate,
    count: vi.fn().mockResolvedValue(1), groupBy: vi.fn().mockResolvedValue([]),
  };
  const productVariant = { deleteMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() };
  const bundleMember = {
    deleteMany: vi.fn(async () => { members = []; }),
    createMany: vi.fn(async () => { members = [{ ...member(), memberProduct: { ...member().memberProduct, id: 'replacement' } }]; }),
  };
  const productImage = { count: vi.fn().mockResolvedValue(1), findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 1 }), delete: vi.fn() };
  const tenantAccessLog = { create: vi.fn().mockResolvedValue({}) };
  const storage = { put: vi.fn(), delete: vi.fn() };
  const entitlements = { assertVendor: vi.fn(), forVendor: vi.fn() };
  const prisma = {
    product, productVariant, bundleMember, productImage, tenantAccessLog,
    asset3D: { count: vi.fn().mockResolvedValue(0) },
    category: { findUnique: vi.fn().mockResolvedValue({ _count: { children: 0 } }) },
    $transaction: vi.fn(async (fn: unknown) => typeof fn === 'function' ? fn(prisma) : Promise.all(fn as Promise<unknown>[])),
  };
  const controller = new VendorProductsController(prisma as unknown as PrismaService,
    new TenantService(prisma as unknown as PrismaService), storage as unknown as StorageService, entitlements as unknown as EntitlementsService);
  return { controller, prisma, storage, entitlements };
}
function noMutations(prisma: ReturnType<typeof setup>['prisma']) {
  expect(prisma.$transaction).not.toHaveBeenCalled();
  for (const repository of [prisma.productVariant, prisma.bundleMember]) {
    for (const fn of Object.values(repository)) expect(fn).not.toHaveBeenCalled();
  }
  expect(prisma.product.update).not.toHaveBeenCalled();
  expect(prisma.product.create).not.toHaveBeenCalled();
}
beforeEach(() => { vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

describe('own root identity and tenant audit order', () => {
  it.each(['SURFACE', undefined])('rejects own %s kind before mutation without a missing-kind fallback', async kind => {
    const { controller, prisma, storage } = setup({ ...row(), kind });
    await expect(controller.update('vendor', 'root', { name: 'Changed' }, user, req)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    noMutations(prisma); expect(storage.put).not.toHaveBeenCalled(); expect(prisma.tenantAccessLog.create).not.toHaveBeenCalled();
  });

  it('audits a foreign unsupported row through real TenantService before hiding its kind', async () => {
    const { controller, prisma } = setup({ ...row(), vendorId: 'other-vendor', kind: 'SURFACE' });
    await expect(controller.detail('vendor', 'root', user, req)).rejects.toMatchObject({ response: { code: 'NOT_FOUND', message: 'Not found.' } });
    expect(prisma.tenantAccessLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerVendorId: 'other-vendor', actorVendorId: 'vendor', resourceId: 'root' }) });
    expect(prisma.product.findFirst.mock.calls[0]?.[0]?.where).not.toHaveProperty('kind');
    noMutations(prisma);
  });

  it('keeps removal/reorder identity-only even with malformed geometric/member response state', async () => {
    const { controller, prisma } = setup({ ...row(), width: null, isBundle: false, bundleMembers: [member('SURFACE')] });
    await controller.remove('vendor', 'root', user, req);
    expect(prisma.product.update).toHaveBeenCalledWith({ where: { id: 'root' }, data: expect.objectContaining({ status: 'DELETED' }) });
    await controller.reorderImages('vendor', 'root', { imageIds: ['image'] }, user, req);
    expect(prisma.productImage.updateMany).toHaveBeenCalledWith({ where: { id: 'image', productId: 'root' }, data: { sortOrder: 0 } });
  });
});

describe.each([true, false])('full own response, isBundle=%s', isBundle => {
  it.each(['detail', 'update', 'activate', 'deactivate'] as const)('rejects retained unsupported members in %s before any write', async method => {
    const { controller, prisma, entitlements } = setup({ ...row(), isBundle, bundleMembers: [member(), member('SURFACE')] });
    const operation = method === 'update'
      ? controller.update('vendor', 'root', { name: 'Changed', variants: [{ name: 'New', type: 'COLOUR', value: '#fff' }] }, user, req)
      : controller[method]('vendor', 'root', user, req);
    await expect(operation).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    noMutations(prisma); expect(entitlements.assertVendor).not.toHaveBeenCalled();
  });

  it('permits an explicit valid replacement to repair the association before response hydration', async () => {
    const { controller, prisma } = setup({ ...row(), isBundle, bundleMembers: [member('SURFACE')] });
    const result = await controller.update('vendor', 'root', { isBundle: true, bundleMembers: [{ productId: 'replacement', offsetX: 4 }] }, user, req);
    expect(prisma.bundleMember.deleteMany).toHaveBeenCalledOnce();
    expect(prisma.bundleMember.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ bundleProductId: 'root', memberProductId: 'replacement', offsetX: 4 })] });
    expect(result.bundleMembers).toEqual([expect.objectContaining({ product: expect.objectContaining({ id: 'replacement' }) })]);
  });
});

describe('prospective own response and intentionally all-kind metadata', () => {
  it('permits turning off to clear an unsupported old bundle', async () => {
    const { controller, prisma } = setup({ ...row(), bundleMembers: [member('SURFACE')] });
    const result = await controller.update('vendor', 'root', { isBundle: false }, user, req);
    expect(result).toMatchObject({ isBundle: false }); expect(result.bundleMembers).toEqual([]);
    expect(prisma.bundleMember.deleteMany).toHaveBeenCalledOnce(); expect(prisma.bundleMember.createMany).not.toHaveBeenCalled();
  });

  it('repairs root geometry using prospective values while ignoring undefined update fields', async () => {
    const { controller } = setup({ ...row(), width: null });
    const result = await controller.update('vendor', 'root', { width: 1, depth: undefined }, user, req);
    expect(result.width).toBe(1);
  });

  it.each(['update', 'activate', 'deactivate'] as const)('rejects malformed root geometry before %s mutation', async method => {
    const { controller, prisma } = setup({ ...row(), anchorType: null });
    const promise = method === 'update' ? controller.update('vendor', 'root', { name: 'Changed' }, user, req) : controller[method]('vendor', 'root', user, req);
    await expect(promise).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } }); noMutations(prisma);
  });

  it('keeps member summary minimal and does not require member geometry', async () => {
    const { controller } = setup();
    const result = await controller.detail('vendor', 'root', user, req);
    expect(result.bundleMembers).toEqual([{ offsetX: 1, offsetY: 2, offsetZ: 3, rotationDelta: 0.2,
      product: { id: 'member', slug: 'member', name: 'Member', thumbnailUrl: null } }]);
  });

  it.each(['SURFACE', undefined])('uses BUNDLE_MEMBER_UNKNOWN for incoming unsupported/missing %s identity', async kind => {
    const { controller, prisma } = setup();
    prisma.product.findMany.mockResolvedValue([{ id: 'replacement', kind, isBundle: false }] as never);
    await expect(controller.update('vendor', 'root', { bundleMembers: [{ productId: 'replacement' }] }, user, req)).rejects.toMatchObject({ response: { code: 'BUNDLE_MEMBER_UNKNOWN' } });
    noMutations(prisma);
  });

  it('uses the same unknown-member response for an unavailable/foreign input member', async () => {
    const { controller, prisma } = setup(); prisma.product.findMany.mockResolvedValue([]);
    await expect(controller.update('vendor', 'root', { bundleMembers: [{ productId: 'foreign' }] }, user, req)).rejects.toMatchObject({ response: { code: 'BUNDLE_MEMBER_UNKNOWN' } });
    noMutations(prisma);
  });

  it('keeps SKU conflict detection across all kinds', async () => {
    const { controller, prisma } = setup();
    prisma.product.findFirst.mockResolvedValueOnce(row()).mockResolvedValueOnce({ id: 'surface-clash', kind: 'SURFACE' } as never);
    await expect(controller.update('vendor', 'root', { sku: 'existing' }, user, req)).rejects.toMatchObject({ response: { code: 'SKU_TAKEN' } });
    expect(prisma.product.findFirst.mock.calls[1]?.[0]?.where).not.toHaveProperty('kind'); noMutations(prisma);
  });

  it('validates create geometry before writes and preserves ordinary OBJECT create', async () => {
    const { controller, prisma } = setup({ ...row(), isBundle: false, bundleMembers: [] });
    const input = { name: 'New', categoryId: 'leaf', price: 12, width: 1, depth: 0.5, height: 0.5, anchorType: 'FLOOR' } as CreateProductDto;
    await expect(controller.create('vendor', { ...input, width: null } as unknown as CreateProductDto)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(prisma.product.create).not.toHaveBeenCalled();
    const result = await controller.create('vendor', input);
    expect(result.kind).toBe('OBJECT'); expect(prisma.product.create).toHaveBeenCalledOnce();
    expect(prisma.product.findUnique.mock.calls[0]?.[0]?.where).not.toHaveProperty('kind');
  });

  it('counts/lists only OBJECT metadata without filtering the commercial quota aggregate', async () => {
    const { controller, prisma, entitlements } = setup();
    const records = [{ ...row(), width: null }, { ...row(), kind: 'SURFACE' }];
    prisma.product.findMany.mockImplementation(async ({ where }: { where: { kind?: string } }) => records.filter(p => !where.kind || p.kind === where.kind) as never);
    prisma.product.count.mockImplementation(async ({ where }: { where: { kind?: string } }) => records.filter(p => !where.kind || p.kind === where.kind).length);
    prisma.product.groupBy.mockImplementation(async ({ where }: { where: { kind?: string } }) => [{ status: 'DRAFT', _count: { _all: records.filter(p => !where.kind || p.kind === where.kind).length } }] as never);
    const listingRow = { ...row(), width: null, category: {}, assets: [], sku: null, brand: null, _count: { images: 0, variants: 0, inquiries: 0 } };
    prisma.product.findMany.mockImplementation(async ({ where }: { where: { kind?: string } }) => records.filter(p => !where.kind || p.kind === where.kind).map(() => listingRow) as never);
    const result = await controller.list('vendor', {});
    expect(result.items).toHaveLength(1); expect(result.total).toBe(1); expect(result.counts.all).toBe(1);
    expect(entitlements.forVendor).toHaveBeenCalledWith('vendor');
  });
});
