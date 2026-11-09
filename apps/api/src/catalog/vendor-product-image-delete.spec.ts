import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { isImporterOwnedObjectKey, VendorProductsController } from './vendor-products.controller';

const PRODUCT = '0190a8e2-0000-7000-8000-000000000001';
const IMAGE = '0190a8e2-0000-7000-8000-000000000002';

function controller(objectKey: string) {
  const prisma = {
    product: { findFirst: vi.fn(async () => ({ id: PRODUCT, vendorId: 'v1' })) },
    productImage: {
      findFirst: vi.fn(async () => ({ id: IMAGE, productId: PRODUCT, objectKey })),
      delete: vi.fn(async () => ({})),
    },
  };
  const tenant = { assertOwned: vi.fn(async (row: unknown) => row) };
  const storage = { delete: vi.fn(async () => undefined) };
  const c = new VendorProductsController(
    prisma as unknown as PrismaService,
    tenant as unknown as TenantService,
    storage as unknown as StorageService,
    {} as EntitlementsService,
    { get: () => false } as unknown as AppConfigService,
  );
  const run = () =>
    c.deleteImage(
      'v1',
      PRODUCT,
      IMAGE,
      { id: 'u1' } as AuthUser,
      {
        method: 'DELETE',
        originalUrl: '/x',
      } as Request,
    );
  return { run, prisma, storage };
}

describe('vendor product image delete (CV2-16b1a)', () => {
  it('removes the row but never an importer-owned catalog/ object', async () => {
    const key = 'catalog/surfaces/renoda-paint/kar-beyazi/abc.webp';
    const w = controller(key);
    await w.run();
    expect(w.prisma.productImage.delete).toHaveBeenCalledWith({ where: { id: IMAGE } });
    expect(w.storage.delete).not.toHaveBeenCalled();
  });

  it("still deletes the vendor's own upload from storage", async () => {
    const key = `products/${PRODUCT}/images/x.jpg`;
    const w = controller(key);
    await w.run();
    expect(w.prisma.productImage.delete).toHaveBeenCalled();
    expect(w.storage.delete).toHaveBeenCalledWith(key);
  });

  it('matches only the catalog/ prefix', () => {
    expect(isImporterOwnedObjectKey('catalog/a')).toBe(true);
    expect(isImporterOwnedObjectKey('products/catalog/a')).toBe(false);
    expect(isImporterOwnedObjectKey('catalogue/a')).toBe(false);
  });
});
