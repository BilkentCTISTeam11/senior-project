import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const saved: SceneDocument = {
  ...emptyScene('r'),
  items: [
    {
      id: 'host',
      productId: 'table',
      variantId: null,
      assetVersion: 1,
      position: { x: 3, y: 0, z: 3 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    },
    {
      id: 'guest',
      productId: 'lamp',
      variantId: null,
      assetVersion: 1,
      position: { x: 3, y: 1, z: 3 },
      rotationY: 0,
      anchor: 'SURFACE',
      parentItemId: 'host',
      origin: 'MANUAL',
    },
  ],
};
const products: EditorProduct[] = ['table', 'lamp', 'other'].map((id) => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 10,
  currency: 'TRY',
  width: id === 'table' ? 2 : 0.2,
  depth: id === 'table' ? 2 : 0.2,
  height: id === 'table' ? 1 : 0.3,
  anchorType: id === 'table' ? 'FLOOR' : 'SURFACE',
  carriesItems: false,
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersions: [],
}));
products.push({ ...products[0]!, id: 'replacement-table', slug: 'replacement-table' });
const load = (scene: SceneDocument) =>
  useEditorStore
    .getState()
    .load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products });
const state = () => useEditorStore.getState();

describe('browser saved surface baseline with actual store and validator', () => {
  it('raw saved load warns, undo/redo/transient edits cannot promote changed identities', () => {
    load(saved);
    expect(state().validation?.ok).toBe(true);
    expect(state().validation?.issues[0]?.code).toBe('SURFACE_HOST_NO_LONGER_ALLOWED');
    const baseline = state().surfaceValidationBaseline;
    state().commit((scene) => ({
      ...scene,
      items: scene.items.map((i) => (i.id === 'guest' ? { ...i, id: 'new' } : i)),
    }));
    expect(state().validation?.ok).toBe(false);
    state().undo();
    expect(state().validation?.ok).toBe(true);
    state().redo();
    expect(state().validation?.ok).toBe(false);
    state().commit(() => saved, { transient: true });
    expect(state().surfaceValidationBaseline).toBe(baseline);
    expect(state().validation?.ok).toBe(true);
  });
  it('omitted markSaved preserves the old map; only authoritative savedScene may refresh it', () => {
    load(emptyScene('r'));
    const original = state().surfaceValidationBaseline;
    state().commit(() => saved);
    expect(state().validation?.ok).toBe(false);
    state().markSaved(2);
    expect(state().surfaceValidationBaseline).toBe(original);
    expect(state().validation?.ok).toBe(false);
    state().markSaved(3, saved);
    expect(state().validation?.ok).toBe(true);
    expect(state().surfaceValidationBaseline.get('guest')).toMatchObject({
      productId: 'lamp',
      hostProductId: 'table',
    });
    state().commit((scene) => ({
      ...scene,
      items: [scene.items[0]!, { ...scene.items[1]!, productId: 'other' }],
    }));
    expect(state().validation?.ok).toBe(false);
    state().markSaved(4);
    expect(state().validation?.ok).toBe(false);
    // Opening a different design cannot inherit the previous design's saved pair.
    load(emptyScene('new-room'));
    state().commit(() => saved);
    expect(state().surfaceValidationBaseline.size).toBe(0);
    expect(state().validation?.ok).toBe(false);
  });
  it('proposed document edits cannot forge capability trust or grandfather geometry', () => {
    load(saved);
    state().commit(() => ({
      ...saved,
      items: [{ ...saved.items[0]!, productId: 'replacement-table' }, saved.items[1]!],
    }));
    expect(state().validation?.issues).toEqual([
      expect.objectContaining({ code: 'ANCHOR_SURFACE', details: { reason: 'host-disabled' } }),
    ]);
    for (const items of [
      [{ ...saved.items[0]!, productId: 'other' }, saved.items[1]!],
      [...saved.items, { ...saved.items[0]!, productId: 'missing' }],
      [saved.items[0]!, { ...saved.items[1]!, position: { x: 3, y: 1.02, z: 3 } }],
    ]) {
      state().commit(() => ({ ...saved, items }));
      expect(state().validation?.ok).toBe(false);
    }
  });
});
