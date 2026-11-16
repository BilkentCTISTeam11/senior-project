import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { kitchenPreviewComputations, selectKitchenPreview, selectSteadyScene } from './kitchenPreview';
import { kitchenViewOffset } from './three/CameraRig';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';
import { product } from './recessTestKit';

/** CV3-05a2 review M2 and m3. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const s = () => useEditorStore.getState();

describe('selectKitchenPreview (M2)', () => {
  it('one plan per draft and scene, shared by every reader; frozen while dragging, recomputed after the drop', () => {
    const stool = product('stool', { anchorType: 'FLOOR', width: 0.4, depth: 0.4, height: 0.5 });
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: { ...emptyScene('r'), items: [{ id: 'st', productId: 'stool', variantId: null, assetVersion: 1, position: { x: 1.5, y: 0, z: 1.2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }] }, products: [...lineProducts(), stool], templates: lineCatalog(), customFurnitureEnabled: true });
    useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID }, kitchenDraft: { picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } } });
    const before = kitchenPreviewComputations.count;
    const a = selectKitchenPreview(s());
    expect(selectKitchenPreview(s())).toBe(a);
    expect(kitchenPreviewComputations.count).toBe(before + 1);
    expect(a!.items.BASE.length + a!.items.WALL.length).toBe(14);
    // A drag moves the stool every frame: the plan and the steady scene hold.
    const steady = selectSteadyScene(s());
    s().setDragging(true, 1);
    for (let k = 0; k < 5; k++) {
      s().moveItem('st', { x: 1.5 + k * 0.05, y: 0, z: 1.2 });
      expect(selectKitchenPreview(s())).toBe(a);
      expect(selectSteadyScene(s())).toBe(steady);
    }
    expect(kitchenPreviewComputations.count).toBe(before + 1);
    s().setDragging(false, 1);
    const b = selectKitchenPreview(s());
    expect(b).not.toBe(a);
    expect(kitchenPreviewComputations.count).toBe(before + 2);
    expect(selectSteadyScene(s())).toBe(s().scene);
  });
});

describe('kitchenViewOffset (m3)', () => {
  it('half the measured panel on a phone, capped at 45 % of the view; nothing on desktop or without the sheet', () => {
    expect(kitchenViewOffset('kitchen', 390, 800, 300)).toBe(150);
    expect(kitchenViewOffset('kitchen', 390, 800, 500)).toBe(180);
    expect(kitchenViewOffset('kitchen', 1024, 800, 300)).toBe(0);
    expect(kitchenViewOffset('catalog', 390, 800, 300)).toBe(0);
    expect(kitchenViewOffset('kitchen', 390, 800, 0)).toBe(0);
  });
});
