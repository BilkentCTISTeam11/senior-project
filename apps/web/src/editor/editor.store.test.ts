import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
};

const scene: SceneDocument = {
  schemaVersion: 1,
  roomId: 'room',
  items: [
    {
      id: 'wall',
      productId: 'wall-product',
      variantId: null,
      assetVersion: 1,
      position: { x: 2, y: 1.4, z: 0.1 },
      rotationY: 0,
      anchor: 'WALL',
      wallIndex: 0,
      origin: 'MANUAL',
    },
    {
      id: 'floor',
      productId: 'floor-product',
      variantId: null,
      assetVersion: 1,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    },
  ],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};

describe('item rotation', () => {
  it('ignores both rotation actions for wall items without adding undo history', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    useEditorStore.getState().rotateItem('wall', Math.PI / 12);
    useEditorStore.getState().setRotation('wall', Math.PI / 2);
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(useEditorStore.getState().past).toHaveLength(0);

    useEditorStore.getState().rotateItem('floor', Math.PI / 12);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo(Math.PI / 12);
    useEditorStore.getState().setRotation('floor', Math.PI / 2);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo(Math.PI / 2);
  });

  it('sets a precise angle in one undo step and wraps out-of-range degrees', () => {
    useEditorStore.setState({ scene, room, products: {}, past: [], future: [], dirty: false });
    useEditorStore.getState().setRotation('floor', (370 * Math.PI) / 180);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo((10 * Math.PI) / 180);
    expect(useEditorStore.getState().past).toHaveLength(1);

    useEditorStore.getState().setRotation('floor', (-10 * Math.PI) / 180);
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo((350 * Math.PI) / 180);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene?.items[1]?.rotationY).toBeCloseTo((10 * Math.PI) / 180);
  });
});

describe('selection toolbar position', () => {
  it('survives selection changes and loading another design without changing the scene', () => {
    useEditorStore.setState({ toolbarPosition: null, scene, dirty: false });
    useEditorStore.getState().setToolbarPosition({ x: 260, y: 180 });
    useEditorStore.getState().select('wall');
    useEditorStore.getState().select('floor');
    useEditorStore.getState().load({
      designId: 'next-design',
      roomId: 'room',
      name: 'Next design',
      version: 1,
      room,
      scene,
      products: [],
    });

    expect(useEditorStore.getState().toolbarPosition).toEqual({ x: 260, y: 180 });
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(useEditorStore.getState().dirty).toBe(false);
  });
});
