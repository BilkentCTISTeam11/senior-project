import { beforeEach, describe, expect, it } from 'vitest';
import { useEditorStore } from './editor.store';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';

const surfaceRoom: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 4, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const surfaceProduct = (patch: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id: 'p', slug: 'p', name: 'P', width: 1, depth: 1, height: 0.8, price: 1, currency: 'TRY', anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'], carriesItems: false, fixtureType: 'NONE', thumbnailUrl: null, available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], assetVersions: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/a.glb' }, ...patch,
});
const surfaceItem = (patch: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'host', productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', position: { x: 3, y: 0, z: 3 },
  rotationY: 0, origin: 'MANUAL', ...patch,
});
const surfaceScene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' },
  walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const lampProduct = surfaceProduct({ id: 'lamp-product', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'] });

// Task 63: a sofa is a soft host for cushions only (never carriesItems).
const sofa = surfaceProduct({
  id: 'sofa-product', slug: 'sofa', name: 'Sofa', width: 2, depth: 0.9, height: 0.84, carriesItems: false,
  categorySlug: 'kanepe', softHostGuests: ['kirlent'], softHostSeatFraction: 0.5, asset: null,
});
const cushion = surfaceProduct({
  id: 'cushion-product', slug: 'cushion', name: 'Cushion', width: 0.45, depth: 0.15, height: 0.45, anchorType: 'SURFACE',
  allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'kirlent', asset: { id: 'c', version: 1, tier: 'TIER_1', glbUrl: '/c.glb' },
});
const vase = { ...lampProduct, id: 'vase-product', categorySlug: 'vazo-obje' };
const state = () => useEditorStore.getState();
const load = () =>
  state().load({
    designId: 'd', roomId: 'room', name: 't', version: 1, room: surfaceRoom,
    scene: surfaceScene([surfaceItem({ id: 'sofa', productId: sofa.id })]), products: [sofa, cushion, vase],
  });

describe('task 63 editor: cushions on a sofa', () => {
  beforeEach(load);
  it('a cushion offers the sofa as a host and lands on the seat plane (0.42 m), one undo step', () => {
    const r = state().addItem(cushion);
    expect(r.ok).toBe(true);
    expect(state().surfacePick?.preview).toMatchObject({ anchor: 'SURFACE', parentItemId: 'sofa', position: { y: 0.42 } });
    expect(state().placeSurface()).toBe(true);
    expect(state().scene!.items[1]).toMatchObject({ parentItemId: 'sofa', position: { y: 0.42 } });
    expect(state().validation!.issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    state().undo();
    expect(state().scene!.items).toHaveLength(1);
  });
  it('a vase finds no host on the same sofa (no-host notice), the sofa stays a normal floor item', () => {
    const r = state().addItem(vase);
    expect(state().surfacePick).toBeNull();
    expect(state().scene!.items).toHaveLength(1);
    expect(r.ok).toBe(false);
  });
});
