import { emptyScene, externalProductId, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { ExternalProduct } from '../../projects/externalProducts.api';
import type { EditorProduct } from '../editor.api';

export const ROW_ID = '3f0c1c55-7d3e-4a4c-9f1d-0d6a5b1c2e3f';
export const EXT_ID = externalProductId(ROW_ID);
export const GONE_ID = externalProductId('9b2d7a10-1111-4222-8333-444455556666');

export const externalRow = (patch: Partial<ExternalProduct> = {}): ExternalProduct => ({
  id: ROW_ID, name: 'Mermer sehpa', kind: 'TABLE', anchor: 'FLOOR', width: 1.2, depth: 0.6, height: 0.4, price: 12500,
  supplierName: 'Örnek Atölye', link: 'https://ornek.test/sehpa', linkHost: 'ornek.test', photoUrl: null,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
});

export const externalRoom: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 5), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};

/** A catalogue product, for scenes that hold both kinds. */
export const catalogueSofa: EditorProduct = {
  displayOnly: false, id: 'sofa', slug: 'sofa', name: 'Koltuk', price: 20000, currency: 'TRY', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR',
  fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'Satıcı' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/sofa.glb' }, assetVersions: [],
};

export const placedItem = (id: string, productId: string, x: number, z: number, patch: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...patch,
});
const block = { kind: 'TABLE', width: 1.2, depth: 0.6, height: 0.4 } as const;
export const externalItem = (id: string, x: number, z: number, productId = EXT_ID): PlacedItem => placedItem(id, productId, x, z, { external: { ...block } });

export const sceneWith = (...items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
