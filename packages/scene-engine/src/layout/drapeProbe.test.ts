import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { DrapeMeta } from '../drape';
import type { ProductDims } from '../validation';
import { layoutCandidates } from './candidates';
import type { LayoutInput, LayoutRequest } from './types';

// 66-E E3: the AI solver (a square support footprint, so the rotated probe would be supported if it were tried) never proposes a draped or folded bedding guest rotated against its host (no +pi/2 probe).
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6), ceilingHeight: 2.8 });
const drape: DrapeMeta = { version: 4, side: 0.075, foot: 0.075, down: 0.1, refW: 1.175, refL: 1.742 };
const bed: ProductDims = {
  productId: 'bed', width: 1.25, depth: 1.8, height: 0.46, anchorType: 'FLOOR', categorySlug: 'yatak', carriesItems: false,
  softHostGuests: ['yorgan-nevresim'], softHostSeatFraction: 0.45,
};
const base = { categorySlug: 'yorgan-nevresim', anchorType: 'SURFACE' as const };
const draped: ProductDims = { ...base, productId: 'draped', width: 1.2 + 0.15, depth: 1.2 + 0.075, height: 0.23, drape };
const flat: ProductDims = { ...base, productId: 'flat', width: 1.2, depth: 1.2, height: 0.1 };
const host: PlacedItem = { id: 'bed-1', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 3, y: 0, z: 3 }, rotationY: 0, origin: 'MANUAL' };

const rotations = (dims: ProductDims, fold = false) => {
  const request: LayoutRequest = { itemId: 'g', productId: dims.productId, variantId: null, assetVersion: 1, anchor: 'SURFACE' } as LayoutRequest;
  const scene = { ...emptyScene('room'), items: [host] };
  const input = { room, scene, products: new Map([['bed', bed], [dims.productId, dims]]), fixtures: new Map(), requests: [request], relations: {} } as unknown as LayoutInput;
  const relation = { item: 'g', onSurface: 'bed-1' } as never;
  const found = new Set<number>();
  const run = layoutCandidates(input, scene, fold ? { ...request, fold: true } as LayoutRequest : request, relation, { zones: [] } as never);
  for (let step = run.next(); !step.done; step = run.next()) found.add(Math.round(step.value.item.rotationY * 1e6));
  return found;
};

describe('E3: the AI solver and rotation', () => {
  it('a draped guest is proposed only at the host rotation; a flat one still gets the +pi/2 probe', () => {
    expect([...rotations(draped)]).toEqual([0]);
    expect(rotations(flat).size).toBeGreaterThan(1);
  });
});
