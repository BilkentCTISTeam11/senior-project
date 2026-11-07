import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from './cost';
import { CATEGORY_WASTE_DEFAULTS, effectiveWastePct, pricedSurface } from './surfaceWaste';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  units: 'm',
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 2],
    [0, 2],
  ],
  ceilingHeight: 2.5,
});
const id = '00000000-0000-4000-8000-000000000001';
const variant = '00000000-0000-4000-8000-000000000002';
const product = (
  surface: Parameters<typeof pricedSurface>[0],
  slug: string,
  price = 100,
): PricedProduct => ({
  productId: id,
  name: 'Tile',
  price,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  variants: [{ id: variant, name: 'Grey', priceDelta: 20 }],
  surface: pricedSurface(surface, slug),
});
const floorScene = () => {
  const s = emptyScene('r');
  s.floor = { key: 'floor/tile', productId: id };
  return s;
};
const line = (p: PricedProduct, scene = floorScene(), r = room) =>
  summarizeCost(scene, new Map([[id, p]]), r).surfaceLines[0]!;

describe('CV2-18 waste factor', () => {
  it('1 straight tile: net 8 m2 + 10 % = 8.80', () => {
    const l = line(product({ priceUnit: 'M2' }, 'fayans'));
    expect(l).toMatchObject({ area: 8, wastePct: 10, quantity: 8.8, total: 880 });
    expect(l.packs).toBeUndefined();
  });
  it('2 override wins; explicit 0 is honoured', () => {
    expect(line(product({ priceUnit: 'M2', wastePct: 5 }, 'fayans')).quantity).toBe(8.4);
    expect(line(product({ priceUnit: 'M2', wastePct: 0 }, 'fayans'))).toMatchObject({
      quantity: 8,
      wastePct: 0,
    });
  });
  it('3 unknown category without override behaves as before', () => {
    expect(line(product({ priceUnit: 'M2' }, 'nope'))).toMatchObject({
      quantity: 8,
      wastePct: 0,
      total: 800,
    });
  });
  it('4 pack rounding and exact multiple', () => {
    const l = line(product({ priceUnit: 'M2', packM2: 1.2 }, 'fayans'));
    expect(l).toMatchObject({ packs: 8, packM2: 1.2, quantity: 9.6, total: 960 });
    // gross 8.8 is an exact multiple of 2.2 -> 4 packs, not 5
    expect(line(product({ priceUnit: 'M2', packM2: 2.2 }, 'fayans'))).toMatchObject({
      packs: 4,
      quantity: 8.8,
    });
  });
  it('5 walls are summed before waste and one rounding', () => {
    const s = emptyScene('r');
    s.defaultWall = { key: 'wall/paper', productId: id };
    const l = line(product({ priceUnit: 'M2', packM2: 5.3 }, 'duvar-kagidi'), s);
    expect(l.target).toBe('WALL');
    expect(l.wallIndexes).toHaveLength(4);
    expect(l.packs).toBe(Math.ceil((l.area * 1.12) / 5.3 - 1e-9));
  });
  it('7 paint is unchanged and a stray wastePct is ignored', () => {
    const p = product(
      { priceUnit: 'LITRE', coverageM2PerLitre: 8, coats: 2, wastePct: 20, packM2: 3 },
      'boya',
      50,
    );
    const l = line(p);
    expect(l).toMatchObject({ wastePct: 0, quantity: 2, unit: 'LITRE', total: 100 });
    expect(l.packs).toBeUndefined();
  });
  it('8 variant delta is added; subtotal equals the sum of line totals', () => {
    const s = floorScene();
    s.floor = { key: 'floor/tile', productId: id, variantId: variant };
    const c = summarizeCost(s, new Map([[id, product({ priceUnit: 'M2' }, 'fayans')]]), room);
    expect(c.surfaceLines[0]).toMatchObject({ unitPrice: 120, quantity: 8.8, total: 1056 });
    expect(c.vendors[0]!.subtotal).toBe(1056);
    expect(c.total).toBe(1056);
  });
  it('9 clamps the effective value to 0..30', () => {
    expect(effectiveWastePct(pricedSurface({ priceUnit: 'M2', wastePct: 45 }, 'fayans'))).toBe(30);
    expect(effectiveWastePct(pricedSurface({ priceUnit: 'M2', wastePct: -3 }, 'fayans'))).toBe(0);
  });
  it('10 floor and wall of one product are two separately rounded lines; a column face joins the wall line', () => {
    const s = floorScene();
    s.defaultWall = { key: 'wall/tile', productId: id };
    const r = {
      ...room,
      structures: [
        {
          id: 'c',
          kind: 'COLUMN' as const,
          shape: 'RECT' as const,
          x: 3,
          z: 1,
          width: 0.2,
          depth: 0.2,
          rotationY: 0,
        },
      ],
    };
    s.structureFinishes = [{ structureId: 'c', material: { key: 'wall/tile', productId: id } }];
    const lines = summarizeCost(
      s,
      new Map([[id, product({ priceUnit: 'M2', packM2: 1.2 }, 'fayans')]]),
      r,
    ).surfaceLines;
    expect(lines.map((l) => l.target).sort()).toEqual(['FLOOR', 'WALL']);
    const wall = lines.find((l) => l.target === 'WALL')!;
    expect(wall.structureIds).toEqual(['c']);
    for (const l of lines) expect(l.quantity).toBe(Math.round(l.packs! * 1.2 * 100) / 100);
  });
  it('12 packs is an integer and quantity = round2(packs x packM2)', () => {
    for (const pack of [0.33, 1.2, 2.88]) {
      const l = line(product({ priceUnit: 'M2', packM2: pack }, 'fayans'));
      expect(Number.isInteger(l.packs)).toBe(true);
      expect(l.quantity).toBe(Math.round(l.packs! * pack * 100) / 100);
    }
  });
  it('13 pricedSurface carries the category slug and PricedProduct requires it', () => {
    expect(pricedSurface({ priceUnit: 'M2', wastePct: null }, 'tas').categorySlug).toBe('tas');
    const bad: PricedProduct = {
      ...product({ priceUnit: 'M2' }, 'tas'),
      // @ts-expect-error categorySlug is required
      surface: { priceUnit: 'M2' },
    };
    expect(bad).toBeDefined();
  });
});

describe('CV2-18 category defaults', () => {
  it('11 every key is a frozen-tree slug; boya is absent', () => {
    const seed = resolve(__dirname, '../../../apps/api/prisma/seed');
    const v2 = JSON.parse(readFileSync(resolve(seed, 'catalog-v2-tree.json'), 'utf8')) as {
      slug: string;
    }[];
    const cv216 = JSON.parse(readFileSync(resolve(seed, 'catalog-cv216-tree-v1.json'), 'utf8')) as {
      categories: { slug: string }[];
    };
    const slugs = new Set([...v2.map((c) => c.slug), ...cv216.categories.map((c) => c.slug)]);
    for (const key of Object.keys(CATEGORY_WASTE_DEFAULTS)) expect(slugs.has(key), key).toBe(true);
    expect(Object.keys(CATEGORY_WASTE_DEFAULTS)).not.toContain('boya');
  });
});
