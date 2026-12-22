import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { type CatalogueProductRow, pricedProductOf } from './priced-product';

const base = {
  id: 'p1',
  kind: 'OBJECT',
  name: 'Lina Üçlü Kanepe',
  price: new Prisma.Decimal('46900.50'),
  currency: 'TRY',
  surface: null,
  opening: null,
  curtain: null,
  paramSpec: null,
  configTemplate: null,
  vendor: { id: 'v1', slug: 'renoda-ornek-magaza', companyName: 'Renoda Örnek Mağaza', status: 'APPROVED', platform: null },
  category: { slug: 'kanepe', placementRule: null },
  variants: [{ id: 'var1', name: 'Antrasit', priceDelta: new Prisma.Decimal('1500') }],
  assets: [],
} as unknown as CatalogueProductRow;

describe('pricedProductOf (S4-01 amendment 8: the loadCatalogue row → priced entry mapping)', () => {
  it('maps an OBJECT row: numbers from decimals, vendor identity, variants', () => {
    expect(pricedProductOf(base, true)).toEqual({
      opening: undefined,
      productId: 'p1',
      name: 'Lina Üçlü Kanepe',
      price: 46900.5,
      currency: 'TRY',
      vendor: { id: 'v1', slug: 'renoda-ornek-magaza', companyName: 'Renoda Örnek Mağaza' },
      variants: [{ id: 'var1', name: 'Antrasit', priceDelta: 1500 }],
    });
  });

  it('gives an opening role only to a visible door/window and marks a template product', () => {
    const door = { ...base, opening: { openingType: 'DOOR' } } as unknown as CatalogueProductRow;
    expect(pricedProductOf(door, true).opening).toEqual({ openingType: 'DOOR' });
    expect(pricedProductOf(door, false).opening).toBeUndefined();
    const template = { ...base, configTemplate: { lineId: 'line-1', moduleType: 'BASE', currentRev: 1, line: { status: 'ACTIVE' } } } as unknown as CatalogueProductRow;
    expect(pricedProductOf(template, true).configTemplate).toEqual({ lineId: 'line-1' });
  });

  it('copies the pricing slice of a param spec the caller passes', () => {
    const spec = { priceUnit: 'PER_M', basePrice: 10, minBillable: 1, revision: 2 } as unknown as Parameters<typeof pricedProductOf>[2];
    expect(pricedProductOf(base, true, spec).paramSpec).toEqual({ priceUnit: 'PER_M', basePrice: 10, minBillable: 1, revision: 2 });
  });

  it('maps a SURFACE row without opening, template or param spec; no surface role when hidden', () => {
    const surface = { ...base, kind: 'SURFACE', surface: null } as unknown as CatalogueProductRow;
    const entry = pricedProductOf(surface, true);
    expect(entry).toEqual({
      surface: undefined,
      productId: 'p1',
      name: 'Lina Üçlü Kanepe',
      price: 46900.5,
      currency: 'TRY',
      vendor: { id: 'v1', slug: 'renoda-ornek-magaza', companyName: 'Renoda Örnek Mağaza' },
      variants: [{ id: 'var1', name: 'Antrasit', priceDelta: 1500 }],
    });
    expect('opening' in entry).toBe(false);
  });

  it('a SURFACE row with a real surface spec: priced surface when visible, none when hidden', () => {
    const surfaceSpec = {
      productId: 'p1', targets: ['WALL'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1, colorMapUrl: null, normalMapUrl: null,
      roughnessMapUrl: null, paintHex: null, paintCode: null, coverageM2PerLitre: null, coats: 2, wastePct: 12, packM2: 1.5,
    };
    const row = { ...base, kind: 'SURFACE', surface: surfaceSpec, category: { slug: 'duvar-kagidi', placementRule: null } } as unknown as CatalogueProductRow;
    expect(pricedProductOf(row, true).surface).toEqual({
      priceUnit: 'M2', coverageM2PerLitre: null, coats: 2, wastePct: 12, packM2: 1.5, categorySlug: 'duvar-kagidi',
    });
    const hidden = pricedProductOf(row, false);
    expect(hidden.surface).toBeUndefined();
    expect(hidden).toMatchObject({ productId: 'p1', price: 46900.5 });
  });

  it('parses the row param spec itself when no third argument is given (non-SURFACE)', () => {
    const axis = { axis: 'width', min: 0.5, max: 5, step: 0.01, default: 1, mode: 'SCALE' };
    const paramSpec = {
      productId: 'p1', axes: [axis], openEnabled: false, priceUnit: 'METRE', basePrice: new Prisma.Decimal('12.50'), minBillable: 0,
      hostKinds: ['WALL'], kit: null, maxSlices: 64, revision: 3,
    };
    const row = { ...base, paramSpec } as unknown as CatalogueProductRow;
    expect(pricedProductOf(row, true).paramSpec).toEqual({ priceUnit: 'METRE', basePrice: 12.5, minBillable: 0, revision: 3 });
    // A row that no longer satisfies the schema prices without a param spec.
    const stale = { ...base, paramSpec: { ...paramSpec, axes: [{ ...axis, min: 9 }] } } as unknown as CatalogueProductRow;
    expect('paramSpec' in pricedProductOf(stale, true)).toBe(false);
  });
});
