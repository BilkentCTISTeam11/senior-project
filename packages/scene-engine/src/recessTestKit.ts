/** Shared fixtures for the CV2-09a2 recess tests (not exported from the package). */
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { placedItemRotationY } from './geometry';
import type { ProductDims } from './validation';
import fixtures from './fixtures/recess-support.json';

export const room: RoomDocument = {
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
export const polygon = room.floorPolygon;

const fixtureOf = (name: string) => fixtures.fixtures.find((f) => f.name === name)!;
export const counterMap = (name: string) => fixtureOf(name).heightMap;
/** A fixture's measured bounds and its production-raster map, as the API would hand them over. */
export const counterFixture = (name: string): Partial<ProductDims> => ({
  width: fixtureOf(name).dimensions.width,
  depth: fixtureOf(name).dimensions.depth,
  height: fixtureOf(name).dimensions.height,
  heightMap: fixtureOf(name).heightMap,
});

/** A 2.0 x 0.6 x 0.9 worktop root that accepts recess and carries ordinary items. */
export const counterDims = (extra: Partial<ProductDims> = {}): ProductDims => ({
  productId: 'counter',
  width: 2,
  depth: 0.6,
  height: 0.9,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'],
  carriesItems: true,
  categorySlug: 'tezgah',
  acceptsRecessed: true,
  heightMap: counterMap('counter'),
  ...extra,
});
/** A rectangular inset basin, 0.6 x 0.4 x 0.25, recessed 0.2 m (eligible, server-resolved). */
export const sinkDims = (extra: Partial<ProductDims> = {}): ProductDims => ({
  productId: 'sink',
  width: 0.6,
  depth: 0.4,
  height: 0.25,
  anchorType: 'SURFACE',
  resolvedRecessDepth: 0.2,
  recessEligible: true,
  recessShape: 'RECTANGLE',
  recessPlacementReason: null,
  recessAssetId: 'sink-current',
  recessAssetVersion: 1,
  ...extra,
});
export const tapDims = (extra: Partial<ProductDims> = {}): ProductDims => ({
  productId: 'tap',
  width: 0.1,
  depth: 0.1,
  height: 0.2,
  anchorType: 'SURFACE',
  ...extra,
});

export const productMap = (...all: ProductDims[]) => new Map(all.map((d) => [d.productId, d]));
export const standardProducts = () => productMap(counterDims(), sinkDims(), tapDims());

export const base: PlacedItem = {
  id: 'host',
  productId: 'counter',
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
  position: { x: 4, y: 0, z: 4 },
  rotationY: 0,
  origin: 'MANUAL',
};
export const hostItem = (extra: Partial<PlacedItem> = {}): PlacedItem => ({ ...base, ...extra });

/** Host-local to world: the inverse of the engine's footprint rotation convention. */
export function atLocal(host: PlacedItem, lx: number, lz: number): { x: number; z: number } {
  const theta = placedItemRotationY(host, polygon);
  return {
    x: host.position.x + lx * Math.cos(theta) + lz * Math.sin(theta),
    z: host.position.z - lx * Math.sin(theta) + lz * Math.cos(theta),
  };
}

/** A sink guest standing at host-local (lx, lz); `y` defaults to the derived base for the plain counter. */
export function sinkAt(
  id: string,
  host: PlacedItem,
  lx = 0,
  lz = 0,
  extra: Partial<PlacedItem> = {},
): PlacedItem {
  const { x, z } = atLocal(host, lx, lz);
  return {
    ...base,
    id,
    productId: 'sink',
    anchor: 'SURFACE',
    parentItemId: host.id,
    position: { x, y: host.position.y + 0.9 - 0.2, z },
    // Aligned with the root unless the test says otherwise.
    rotationY: placedItemRotationY(host, polygon),
    ...extra,
  };
}

export const sceneOf = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
