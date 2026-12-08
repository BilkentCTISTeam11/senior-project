import { type PlacedItem, type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';

/** Task 66-A fixtures: a table (carries items), a sofa (soft host for cushions only) and a wardrobe (carries nothing). */
export const guestRoom: RoomDocument = {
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

const base = (patch: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'p',
  slug: 'p',
  name: 'P',
  width: 1,
  depth: 1,
  height: 0.8,
  price: 100,
  currency: 'TRY',
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  carriesItems: false,
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  assetVersions: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/a.glb' },
  ...patch,
});

export const tableProduct = base({ id: 'table-p', slug: 'table', name: 'Masa', width: 1.2, depth: 0.8, height: 0.75, carriesItems: true, categorySlug: 'yemek-masasi' });
export const sofaProduct = base({
  id: 'sofa-p', slug: 'sofa', name: 'Kanepe', width: 2, depth: 0.9, height: 0.84, categorySlug: 'kanepe',
  softHostGuests: ['kirlent'], softHostSeatFraction: 0.5,
});
export const wardrobeProduct = base({ id: 'wardrobe-p', slug: 'wardrobe', name: 'Gardırop', width: 1.2, depth: 0.6, height: 2.1, categorySlug: 'gardirop' });
const small = (patch: Partial<EditorProduct>) =>
  base({ width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], price: 50, ...patch });
export const vaseProduct = small({ id: 'vase-p', slug: 'vase', name: 'Vazo', categorySlug: 'vazo-obje', thumbnailUrl: '/v.png' });
export const vase2Product = small({ id: 'vase2-p', slug: 'vase2', name: 'Büyük vazo', categorySlug: 'vazo-obje', width: 0.25, depth: 0.25 });
export const cushionProduct = small({
  id: 'cushion-p', slug: 'cushion', name: 'Kırlent', width: 0.45, depth: 0.15, height: 0.45, categorySlug: 'kirlent',
  variants: [{ id: 'cv', name: 'Gri', type: 'COLOUR', value: '#999', priceDelta: 10, available: true }],
});

export const guestProducts = [tableProduct, sofaProduct, wardrobeProduct, vaseProduct, vase2Product, cushionProduct];

export const placed = (id: string, productId: string, patch: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, assetVersion: 1, variantId: null, anchor: 'FLOOR', position: { x: 3, y: 0, z: 3 }, rotationY: 0, origin: 'MANUAL', ...patch,
});
export const guestOf = (id: string, productId: string, parentItemId: string, x: number, y: number, z: number, patch: Partial<PlacedItem> = {}): PlacedItem =>
  placed(id, productId, { anchor: 'SURFACE', parentItemId, position: { x, y, z }, ...patch });

export const guestScene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' },
  walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

/** A table at (3,3) with one vase, a sofa at (6,3) with one cushion, a wardrobe at (3,6). */
export const worldItems = (): PlacedItem[] => [
  placed('table', tableProduct.id),
  guestOf('vase1', vaseProduct.id, 'table', 3, 0.75, 3),
  placed('sofa', sofaProduct.id, { position: { x: 6, y: 0, z: 3 } }),
  guestOf('cushion1', cushionProduct.id, 'sofa', 6, 0.42, 3),
  placed('wardrobe', wardrobeProduct.id, { position: { x: 3, y: 0, z: 6 } }),
];

/** Task 66-A review fixtures: a colour family of vases (swappable through `swapFamilyMember`) and a wall cabinet that carries items. */
const validated = { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/a.glb' };
export const vaseGrey = { ...vaseProduct, id: 'vase-grey', slug: 'vase-grey', name: 'Vazo gri', familyId: 'vase-fam', familyAxis: 'COLOUR' as const, familyMemberCount: 2, currentValidatedAsset: validated };
export const vaseRed = { ...vaseProduct, id: 'vase-red', slug: 'vase-red', name: 'Vazo kırmızı', familyId: 'vase-fam', familyAxis: 'COLOUR' as const, familyMemberCount: 2, currentValidatedAsset: validated };
export const wallCabinetProduct = base({
  id: 'wall-cab-p', slug: 'wall-cab', name: 'Duvar rafı', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1, depth: 0.3, height: 0.4,
  carriesItems: true, categorySlug: 'duvar-rafi',
});
