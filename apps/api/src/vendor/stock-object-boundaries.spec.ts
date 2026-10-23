import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { VendorStockController } from './vendor-stock.controller';

function setup(products: unknown[] = [], variants: unknown[] = []) {
  const prisma = {
    product: { findMany: vi.fn().mockResolvedValue(products), update: vi.fn().mockResolvedValue({}) },
    productVariant: { findMany: vi.fn().mockResolvedValue(variants), update: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return { prisma, controller: new VendorStockController(prisma as unknown as PrismaService) };
}
function noWrites(prisma: ReturnType<typeof setup>['prisma']) {
  expect(prisma.product.update).not.toHaveBeenCalled(); expect(prisma.productVariant.update).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
}

describe('stock OBJECT boundary and whole-request preflight', () => {
  it('drops unsupported returned parents before variant expansion, metrics, filtering and pagination', async () => {
    // Controlled repository results exercise the defensive post-lookup guard, not real SURFACE persistence.
    const base = { name: 'Object', sku: 'OBJ', stock: 2, minStock: 2, leadTimeDays: null, variants: [] };
    const { controller } = setup([
      { ...base, id: 'product', kind: 'OBJECT' },
      { ...base, id: 'surface', kind: 'SURFACE', stock: 0, leadTimeDays: 20, variants: [{ id: 'surface-v', stock: 0 }] },
      { ...base, id: 'missing', kind: undefined, stock: 0 },
      { ...base, id: 'parent', kind: 'OBJECT', variants: [{ id: 'variant', name: 'Blue', sku: 'BLUE', stock: 0, minStock: 2, leadTimeDays: 3, available: false }] },
    ]);
    const all = await controller.list('vendor', { pageSize: 1 });
    expect(all.metrics).toEqual({ totalSku: 2, critical: 1, outOfStock: 1, madeToOrder: 1 });
    expect(all.total).toBe(2); expect(all.items.map(p => p.id)).toEqual(['product']);
    const out = await controller.list('vendor', { q: 'blue', status: 'OUT' });
    expect(out.items.map(p => p.id)).toEqual(['variant']); expect(out.total).toBe(1);
  });

  it.each(['SURFACE', undefined])('rejects a mixed direct-product request with unsupported %s before mutation construction', async kind => {
    const { controller, prisma } = setup([{ id: 'good', kind: 'OBJECT' }, { id: 'bad', kind }]);
    await expect(controller.update('vendor', { items: [{ productId: 'good', stock: 5 }, { productId: 'bad', stock: 7 }] })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    noWrites(prisma);
  });

  it.each(['SURFACE', undefined])('rejects mixed direct/variant targets when the variant parent is %s', async kind => {
    const { controller, prisma } = setup([{ id: 'good', kind: 'OBJECT' }], [{ id: 'variant', stock: 0, product: { kind } }]);
    await expect(controller.update('vendor', { items: [{ productId: 'good', stock: 5 }, { variantId: 'variant', stock: 6 }] })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    noWrites(prisma);
  });

  it('keeps unknown/foreign target whole-request 404 and STOCK_TARGET validation ordering', async () => {
    const { controller, prisma } = setup([{ id: 'good', kind: 'OBJECT' }]);
    await expect(controller.update('vendor', { items: [{ productId: 'good', stock: 1 }, { variantId: 'foreign', stock: 1 }] })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    noWrites(prisma); prisma.product.findMany.mockClear();
    await expect(controller.update('vendor', { items: [{ productId: 'good', variantId: 'variant', stock: 1 }] })).rejects.toMatchObject({ response: { code: 'STOCK_TARGET' } });
    expect(prisma.product.findMany).not.toHaveBeenCalled(); noWrites(prisma);
  });

  it('retains ordinary restock, explicit availability, empty/null stock and duplicate target behavior', async () => {
    const { controller, prisma } = setup([{ id: 'product', kind: 'OBJECT' }], [
      { id: 'restock', stock: 0, product: { kind: 'OBJECT' } },
      { id: 'empty', stock: 5, product: { kind: 'OBJECT' } },
      { id: 'manual', stock: 0, product: { kind: 'OBJECT' } },
      { id: 'untracked', stock: 0, product: { kind: 'OBJECT' } },
    ]);
    const result = await controller.update('vendor', { items: [
      { productId: 'product', stock: null }, { productId: 'product', minStock: 4 },
      { variantId: 'restock', stock: 6 }, { variantId: 'empty', stock: 0 },
      { variantId: 'manual', stock: 6, available: false }, { variantId: 'untracked', stock: null },
    ] });
    expect(result).toEqual({ updated: 6 }); expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.product.update).toHaveBeenCalledTimes(2);
    expect(prisma.productVariant.update).toHaveBeenCalledWith({ where: { id: 'restock' }, data: { stock: 6, available: true } });
    expect(prisma.productVariant.update).toHaveBeenCalledWith({ where: { id: 'empty' }, data: { stock: 0, available: false } });
    expect(prisma.productVariant.update).toHaveBeenCalledWith({ where: { id: 'manual' }, data: { stock: 6, available: false } });
    expect(prisma.productVariant.update).toHaveBeenCalledWith({ where: { id: 'untracked' }, data: { stock: null } });
  });
});
