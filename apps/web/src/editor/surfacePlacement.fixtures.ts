import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';

/** The room, products and items the surface placement and set tests share. */
export const surfaceRoom: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 4,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
export const surfaceProduct = (patch: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id: 'host-product',
  slug: 'nightstand',
  name: 'Nightstand',
  width: 1.2,
  depth: 1,
  height: 0.8,
  price: 1,
  currency: 'TRY',
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'],
  carriesItems: true,
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  assetVersions: [],
  asset: {
    id: 'asset',
    version: 1,
    tier: 'TIER_1',
    glbUrl: '/inert.glb',
    heightMap: { n: 2, min: [0.7, 0.7, 0.7, 0.7], max: [0.75, 0.75, 0.75, 0.75] },
  },
  ...patch,
});
export const surfaceItem = (patch: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'host',
  productId: 'host-product',
  assetVersion: 1,
  variantId: null,
  anchor: 'FLOOR',
  position: { x: 3, y: 0, z: 3 },
  rotationY: 0,
  origin: 'MANUAL',
  ...patch,
});
export const lampProduct = surfaceProduct({
  id: 'lamp-product',
  slug: 'lamp',
  name: 'Lamp',
  width: 0.2,
  depth: 0.2,
  height: 0.3,
  anchorType: 'SURFACE',
  allowedAnchors: ['SURFACE', 'FLOOR', 'WALL'],
  carriesItems: false,
  asset: { id: 'lamp-asset', version: 1, tier: 'TIER_1', glbUrl: '/lamp.glb' },
});
export const guestItem = surfaceItem({
  id: 'guest',
  productId: lampProduct.id,
  anchor: 'SURFACE',
  parentItemId: 'host',
  position: { x: 3.2, y: 0.75, z: 3 },
});
export const surfaceScene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
