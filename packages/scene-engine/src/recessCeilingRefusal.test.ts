import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
} from '@keyif/scene-schema';
import { ceilingRecessGuestRefusal, ceilingRecessIssues } from './recessCeiling';
import type { PlacedEntry, ProductDims } from './validation';

/** CV2-04g F1: the narrow per-guest check agrees with the full ceiling rules on the reasons that matter at pointer-move. */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const base = {
  width: 0.1,
  depth: 0.1,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'SPOT',
} as const;
const spot: ProductDims = {
  ...base,
  productId: 'rec',
  height: 0.068,
  resolvedRecessDepth: 0.065,
  recessEligible: true,
  recessShape: 'CIRCLE',
  recessPlacementReason: null,
};
const legacy: ProductDims = { ...base, productId: 'old', height: 0.08 };
const panel: ProductDims = {
  ...base,
  productId: 'panel',
  width: 0.6,
  depth: 0.6,
  height: 0.05,
  fixtureType: 'PANEL',
};
const dims = new Map([spot, legacy, panel].map((d) => [d.productId, d]));
const item = (id: string, productId: string, x: number, z: number): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  anchor: 'CEILING',
  position: { x, y: 2.9, z },
  rotationY: 0,
  origin: 'MANUAL',
});
const narrow = (...items: PlacedItem[]) =>
  ceilingRecessGuestRefusal(room, { ...emptyScene('r'), items }, dims, items[0]!.id);
const full = (...items: PlacedItem[]) => {
  const placed = items.map((i) => ({
    id: i.id,
    item: i,
    anchor: i.anchor,
    dims: dims.get(i.productId)!,
    corners: [
      [
        i.position.x - dims.get(i.productId)!.width / 2,
        i.position.z - dims.get(i.productId)!.depth / 2,
      ],
      [
        i.position.x + dims.get(i.productId)!.width / 2,
        i.position.z - dims.get(i.productId)!.depth / 2,
      ],
      [
        i.position.x + dims.get(i.productId)!.width / 2,
        i.position.z + dims.get(i.productId)!.depth / 2,
      ],
      [
        i.position.x - dims.get(i.productId)!.width / 2,
        i.position.z + dims.get(i.productId)!.depth / 2,
      ],
    ],
  })) as unknown as PlacedEntry[];
  return ceilingRecessIssues(room, {}, placed).map((i) => i.details?.reason);
};

describe('ceilingRecessGuestRefusal (CV2-04g F1)', () => {
  it('accepts a free spot and ignores ordinary items', () => {
    expect(narrow(item('a', 'rec', 4, 4))).toBeNull();
    expect(narrow(item('o', 'old', 4, 4))).toBeNull();
  });
  it('refuses margin, ring overlap, footprint overlap with the same reasons as the full rules', () => {
    expect(narrow(item('a', 'rec', 0.07, 4))).toBe('recess-margin');
    expect(narrow(item('a', 'rec', 4, 4), item('b', 'rec', 4.05, 4))).toBe('recess-overlap');
    expect(narrow(item('a', 'rec', 4, 4), item('o', 'old', 4.05, 4))).toBe('recess-overlap');
    expect(narrow(item('a', 'rec', 4, 4), item('p', 'panel', 4.2, 4))).toBe('recess-overlap');
    expect(full(item('a', 'rec', 4, 4), item('b', 'rec', 4.05, 4))).toContain('recess-overlap');
    expect(full(item('a', 'rec', 4, 4), item('p', 'panel', 4.2, 4))).toContain('recess-overlap');
  });
  it('touching passes; another plane does not conflict', () => {
    expect(narrow(item('a', 'rec', 4, 4), item('b', 'rec', 4.1, 4))).toBeNull();
    const dropped = {
      ...room,
      ceilingAreas: [{ id: 'd', x: 3.9, z: 3, width: 3, depth: 2, elevation: 0.2 }],
    };
    const items = [item('a', 'rec', 3.5, 4), item('b', 'rec', 4.5, 4)];
    expect(ceilingRecessGuestRefusal(dropped, { ...emptyScene('r'), items }, dims, 'a')).toBeNull();
  });
  it('refuses a plane over the 64-hole cap', () => {
    const items = [
      item('g', 'rec', 1, 1),
      ...Array.from({ length: 64 }, (_, i) =>
        item(`h${i}`, 'rec', 0.6 + (i % 8) * 0.9, 2 + Math.floor(i / 8) * 0.5),
      ),
    ];
    expect(narrow(...items)).toBe('cutout-limit');
  });
});
