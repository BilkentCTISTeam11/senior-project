import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { type Product, type ProductSurfaceSpec } from '../generated/prisma/client';
import { assertSurfaceSpec, surfaceUpdateData } from './surface-spec';
const base = { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 };
describe('service surface validation', () => {
  it('requires a spec and nonempty targets', () => {
    expect(() => assertSurfaceSpec('SURFACE', undefined)).toThrow();
    expect(() => assertSurfaceSpec('SURFACE', { ...base, targets: [] })).toThrow();
  });
  it('permits drafts without textures but requires colour on activation', () => {
    expect(() => assertSurfaceSpec('SURFACE', base)).not.toThrow();
    expect(() => assertSurfaceSpec('SURFACE', base, true)).toThrow();
    expect(() =>
      assertSurfaceSpec('SURFACE', { ...base, colorMapUrl: 'https://example.com/map.jpg' }, true),
    ).not.toThrow();
  });
  it('requires valid paint colour and coverage and rejects paint textures', () => {
    const paint = { ...base, priceUnit: 'LITRE', paintHex: '#abcdef', coverageM2PerLitre: 10 };
    expect(() => assertSurfaceSpec('SURFACE', paint)).not.toThrow();
    for (const patch of [
      { paintHex: undefined },
      { paintHex: 'red' },
      { coverageM2PerLitre: undefined },
      { coverageM2PerLitre: 31 },
      { coats: 4 },
      { colorMapUrl: 'map' },
    ])
      expect(() => assertSurfaceSpec('SURFACE', { ...paint, ...patch })).toThrow();
  });
  it('CV2-18: waste override and pack size ranges; paint takes neither', () => {
    for (const wastePct of [0, 12.5, 30, null]) expect(() => assertSurfaceSpec('SURFACE', { ...base, wastePct })).not.toThrow();
    for (const wastePct of [-1, 31, Number.NaN]) expect(() => assertSurfaceSpec('SURFACE', { ...base, wastePct })).toThrow();
    for (const packM2 of [0.1, 1.2, 2.88, 50, null]) expect(() => assertSurfaceSpec('SURFACE', { ...base, packM2 })).not.toThrow();
    for (const packM2 of [0.05, 51, 1.234]) expect(() => assertSurfaceSpec('SURFACE', { ...base, packM2 })).toThrow();
    const paint = { ...base, priceUnit: 'LITRE', paintHex: '#abcdef', coverageM2PerLitre: 10 };
    expect(() => assertSurfaceSpec('SURFACE', { ...paint, wastePct: null, packM2: null })).not.toThrow();
    expect(() => assertSurfaceSpec('SURFACE', { ...paint, wastePct: 5 })).toThrow();
    expect(() => assertSurfaceSpec('SURFACE', { ...paint, packM2: 1.2 })).toThrow();
  });
  it('CV2-18: switching M2 -> LITRE clears the STORED waste and pack; a LITRE update that names either is a 400', () => {
    const stored = { ...base, productId: 'p', wastePct: 8, packM2: 2.5, coats: 2 } as unknown as ProductSurfaceSpec;
    const product = { id: 'p', kind: 'SURFACE', status: 'DRAFT', isBundle: false, surface: stored, opening: null } as unknown as Product & {
      surface: ProductSurfaceSpec;
      opening: null;
    };
    const paint = { ...base, priceUnit: 'LITRE', paintHex: '#abcdef', coverageM2PerLitre: 10 };
    const { specs, nextSpec } = surfaceUpdateData(product, { surface: paint } as never);
    expect(nextSpec).toMatchObject({ wastePct: null, packM2: null });
    expect(specs.surface).toMatchObject({ upsert: { update: { wastePct: null, packM2: null } } });
    for (const named of [{ wastePct: 8 }, { packM2: 2.5 }])
      expect(() => surfaceUpdateData(product, { surface: { ...paint, ...named } } as never)).toThrow(BadRequestException);
    expect(() => surfaceUpdateData(product, { surface: { ...paint, wastePct: null, packM2: null } } as never)).not.toThrow();
    // M2 -> M2 keeps what the vendor sent, null clears.
    const keep = surfaceUpdateData(product, { surface: { ...base, wastePct: null, packM2: 1.2 } } as never);
    expect(keep.specs.surface).toMatchObject({ upsert: { update: { wastePct: null, packM2: 1.2 } } });
  });
});
