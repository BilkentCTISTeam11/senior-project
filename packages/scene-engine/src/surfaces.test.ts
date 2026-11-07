import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { ceilingArea, floorArea, structureArea, surfaceReferences, wallArea, wallsArea } from './surfaces';
import { summarizeCost, type PricedProduct } from './cost';
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  units: 'm',
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
  ceilingHeight: 2.5,
});
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const p: PricedProduct = {
  productId: id,
  name: 'Oak',
  price: 10,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  variants: [{ id: other, name: 'Dark', priceDelta: 2 }],
  surface: { priceUnit: 'M2', categorySlug: 'unknown-cat' },
};
describe('surface areas', () => {
  it('computes floors, ceilings and walls', () => {
    expect(floorArea(room)).toBe(12);
    expect(ceilingArea(room)).toBe(12);
    expect(wallsArea(room)).toBe(35);
    expect(wallArea(room, 99)).toBe(0);
  });
  it('subtracts rectangular and round structures', () => {
    expect(
      floorArea({
        ...room,
        structures: [
          { id: 's', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 1, depth: 2, rotationY: 0 },
        ],
      }),
    ).toBe(10);
    expect(
      floorArea({
        ...room,
        structures: [
          { id: 's', kind: 'COLUMN', shape: 'ROUND', x: 1, z: 1, width: 1, depth: 1, rotationY: 0 },
        ],
      }),
    ).toBeCloseTo(12 - Math.PI / 4);
  });
  it('subtracts openings clamped to the wall', () => {
    const withOpening = {
      ...room,
      openings: [
        {
          id: 'o',
          type: 'WINDOW' as const,
          wallIndex: 0,
          width: 2,
          height: 2,
          sillHeight: 2,
          offset: 3,
          swing: 'NONE' as const,
        },
      ],
    };
    expect(wallArea(withOpening, 0)).toBe(9.5);
  });
});
describe('surface cost', () => {
  it('rounds m² upwards and includes variants', () => {
    const s = emptyScene('r');
    s.floor = { key: 'floor/oak-light', productId: id, variantId: other };
    const cost = summarizeCost(s, new Map([[id, p]]), {
      ...room,
      floorPolygon: [
        [0, 0],
        [1.001, 0],
        [1.001, 1],
        [0, 1],
      ],
    });
    expect(cost.surfaceLines[0]).toMatchObject({
      area: 1.001,
      quantity: 1.01,
      unitPrice: 12,
      total: 12.12,
    });
    expect(cost.total).toBe(12.12);
    expect(cost.itemCount).toBe(0);
  });
  it('rounds litres upwards after coverage and coats', () => {
    const s = emptyScene('r');
    s.ceiling = { key: 'ceiling/white', productId: id };
    expect(
      summarizeCost(
        s,
        new Map([[id, { ...p, surface: { priceUnit: 'LITRE', coverageM2PerLitre: 7, coats: 2, categorySlug: 'boya' } }]]),
        room,
      ).surfaceLines[0],
    ).toMatchObject({ quantity: 3.5, total: 35 });
  });
  it('merges three walls and resolves the override instead of the default', () => {
    const s = emptyScene('r');
    s.defaultWall = { key: 'wall/white', productId: id };
    s.walls = [{ wallIndex: 1, material: { key: 'wall/white', productId: other } }];
    const c = summarizeCost(
      s,
      new Map([
        [id, p],
        [other, { ...p, productId: other }],
      ]),
      room,
    );
    expect(c.surfaceLines).toHaveLength(2);
    expect(c.surfaceLines[0]).toMatchObject({ wallIndexes: [0, 2, 3], area: 27.5 });
    expect(c.total).toBe(350);
    expect(c.vendors[0]?.subtotal).toBe(350);
  });
  it('reports missing products with surface keys', () => {
    const s = emptyScene('r');
    s.floor = { key: 'floor/oak', productId: id };
    s.defaultWall = { key: 'wall/white', productId: id };
    expect(summarizeCost(s, new Map(), room).unpriced).toEqual([
      'surface:FLOOR',
      'surface:WALL:0',
      'surface:WALL:1',
      'surface:WALL:2',
      'surface:WALL:3',
    ]);
  });
});

it('does not round floating point noise into another hundredth or tenth', () => {
  const scene = emptyScene('r');
  scene.walls = [{ wallIndex: 0, material: { key: 'wall/white', productId: id } }];
  const narrow = {
    ...room,
    ceilingHeight: 3,
    floorPolygon: [
      [0, 0],
      [1.1, 0],
      [1.1, 1],
      [0, 1],
    ] as [number, number][],
  };
  expect(summarizeCost(scene, new Map([[id, p]]), narrow).surfaceLines[0]?.quantity).toBe(3.3);
  const paint = { ...p, surface: { priceUnit: 'LITRE' as const, coats: 1, coverageM2PerLitre: 3, categorySlug: 'boya' } };
  expect(summarizeCost(scene, new Map([[id, paint]]), narrow).surfaceLines[0]?.quantity).toBe(1.1);
});
it('groups unknown variants with base-price wall references', () => {
  const scene = emptyScene('r');
  scene.defaultWall = { key: 'wall/white', productId: id };
  scene.walls = [{ wallIndex: 0, material: { ...scene.defaultWall, variantId: 'unknown' } }];
  const cost = summarizeCost(scene, new Map([[id, p]]), room);
  expect(cost.surfaceLines).toHaveLength(1);
  expect(cost.surfaceLines[0]).toMatchObject({
    wallIndexes: [0, 1, 2, 3],
    variantName: null,
    unitPrice: 10,
    total: 350,
  });
});

describe('column and interior wall surfaces (51-B)', () => {
  const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: 0 };
  const column = { id: 'c', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 0.5, z: 0.5, width: 0.4, depth: 0.3, rotationY: 0 };
  const round = { ...column, id: 'r', shape: 'ROUND' as const, width: 0.4, depth: 0.4 };
  const withStructures = {
    ...room,
    structures: [wall, column, round],
    structureOpenings: [
      { id: 'd', structureId: 'iw', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' as const },
    ],
  };

  it('counts both faces of an interior wall less its doors, and every face of a column', () => {
    expect(structureArea(withStructures, 'iw')).toBeCloseTo(2 * (3 * 2.5 - 0.8 * 2));
    expect(structureArea(withStructures, 'c')).toBeCloseTo(2 * (0.4 + 0.3) * 2.5);
    expect(structureArea(withStructures, 'r')).toBeCloseTo(Math.PI * 0.4 * 2.5);
    expect(structureArea(withStructures, 'gone')).toBe(0);
  });

  it('prices a painted interior wall in the same line as walls painted alike', () => {
    const scene = {
      ...emptyScene('room'),
      walls: [{ wallIndex: 0, material: { key: 'wall/paint-white', productId: id } }],
      structureFinishes: [
        { structureId: 'iw', material: { key: 'wall/paint-white', productId: id } },
        { structureId: 'removed', material: { key: 'wall/paint-white', productId: id } },
      ],
    };
    const wallProduct = { ...p, surface: { priceUnit: 'M2' as const, categorySlug: 'unknown-cat' } };
    const cost = summarizeCost(scene, new Map([[id, wallProduct]]), withStructures);
    expect(cost.surfaceLines).toHaveLength(1);
    expect(cost.surfaceLines[0]).toMatchObject({ target: 'WALL', wallIndexes: [0], structureIds: ['iw'] });
    expect(cost.surfaceLines[0]!.area).toBeCloseTo(wallArea(withStructures, 0) + 2 * (3 * 2.5 - 0.8 * 2));
    // The finish of a structure the room no longer has is ignored.
    expect(surfaceReferences(scene, withStructures).filter((r) => r.structureId)).toHaveLength(1);
  });
});
