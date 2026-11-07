import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import { cardPriceUnit, IMPORT_VENDOR_SELECT, isPriceIndicative } from './price-indicative';
import { ProductsService } from './products.service';

const recessOff = { get: () => false } as unknown as AppConfigService;

describe('price-indicative helpers (CV2-16b1a)', () => {
  it('marks a price as an estimate exactly when the vendor is importer-bound', () => {
    expect(isPriceIndicative({ catalogImportVendor: { id: 'b' } })).toBe(true);
    expect(isPriceIndicative({ catalogImportVendor: null })).toBe(false);
    expect(isPriceIndicative({})).toBe(false);
    expect(IMPORT_VENDOR_SELECT).toEqual({ catalogImportVendor: { select: { id: true } } });
  });

  it('gives a SURFACE its unit and an object none', () => {
    expect(cardPriceUnit('SURFACE', { priceUnit: 'LITRE' })).toBe('LITRE');
    expect(cardPriceUnit('SURFACE', { priceUnit: 'M2' })).toBe('M2');
    expect(cardPriceUnit('SURFACE', null)).toBeNull();
    expect(cardPriceUnit('OBJECT', { priceUnit: 'M2' })).toBeNull();
  });
});

describe('priceIndicative on cards, detail and the editor batch', () => {
  const paint = {
    id: 'paint',
    kind: 'SURFACE',
    vendorId: 'v',
    slug: 'paint',
    name: 'Paint',
    description: '',
    price: 300,
    currency: 'TRY',
    width: 1,
    depth: 1,
    height: 1,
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
    surface: { priceUnit: 'LITRE', paintHex: '#ffffff' },
    opening: null,
    vendor: {
      id: 'v',
      slug: 'renoda-studyo',
      companyName: 'Renoda Stüdyo',
      status: 'APPROVED',
      averageRating: 0,
      contactPrefs: {},
      locations: [],
      catalogImportVendor: { id: 'binding' },
    },
    category: { id: 'c', slug: 'boya', name: 'Boya', parent: null, placementRule: null },
    images: [],
    variants: [],
    assets: [],
    _count: { bundleMembers: 0 },
    bundleMembers: [],
  };
  const makeService = (rows: unknown[]) => {
    const prisma = {
      product: {
        findMany: vi.fn().mockResolvedValue(rows),
        findFirst: vi.fn().mockResolvedValue(rows[0]),
        update: vi.fn().mockResolvedValue(rows[0]),
      },
      productFamilyMember: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      $queryRaw: vi.fn(async (sql: { text?: string }) =>
        sql.text?.includes('product_slug_redirects')
          ? [{ id: 'resolved', slug: 'resolved', name: 'resolved' }]
          : [],
      ) /* CV2-17 resolver */,
    };
    return { prisma, service: new ProductsService(prisma as unknown as PrismaService, recessOff) };
  };

  it('is true for an importer-bound vendor and never leaks the import row', async () => {
    const { service, prisma } = makeService([paint]);
    const [card] = await service.cardsByIds(['paint']);
    expect(card).toMatchObject({ kind: 'SURFACE', priceIndicative: true, priceUnit: 'LITRE' });
    expect(card!.vendor).toEqual({ id: 'v', slug: 'renoda-studyo', companyName: 'Renoda Stüdyo' });
    expect(prisma.product.findMany.mock.calls[0]?.[0]).toMatchObject({
      include: {
        vendor: { select: IMPORT_VENDOR_SELECT },
        surface: { select: { priceUnit: true } },
      },
    });

    const detail = await service.detailBySlug('paint');
    expect(detail.priceIndicative).toBe(true);
    expect(detail.vendor).not.toHaveProperty('catalogImportVendor');
    expect(prisma.product.findFirst.mock.calls[0]?.[0]).toMatchObject({
      include: { vendor: { select: IMPORT_VENDOR_SELECT } },
    });

    const [batch] = await service.editorBatch(['paint']);
    expect(batch).toMatchObject({ priceIndicative: true });
    expect(batch!.vendor).not.toHaveProperty('catalogImportVendor');
    expect(JSON.stringify([card, detail, batch])).not.toContain('binding');
  });

  it('is false for an ordinary vendor; an object card has no unit', async () => {
    const object = {
      ...paint,
      kind: 'OBJECT',
      surface: null,
      vendor: { ...paint.vendor, catalogImportVendor: null },
    };
    const { service } = makeService([object]);
    const [card] = await service.cardsByIds(['paint']);
    expect(card).toMatchObject({ priceIndicative: false, priceUnit: null });
    expect((await service.detailBySlug('paint')).priceIndicative).toBe(false);
    expect((await service.editorBatch(['paint']))[0]).toMatchObject({ priceIndicative: false });
  });
});
