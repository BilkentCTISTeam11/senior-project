import { expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { createEffectiveCapturedSelector } from './capturedSelectors';
import { useEditorStore } from './editor.store';
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 3,
  capturedObjects: [
    {
      id: 'a',
      category: 'seating.sofa',
      width: 1,
      depth: 1,
      height: 1,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
    },
  ],
});
const item = {
  id: 'p',
  productId: 'p',
  assetVersion: 1,
  variantId: null,
  anchor: 'FLOOR' as const,
  origin: 'MANUAL' as const,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
};
it('shares effective references across item drags, unrelated item additions and replacing-item pose changes', () => {
  const select = createEffectiveCapturedSelector();
  const scene = {
    ...emptyScene('r'),
    items: [item],
    capturedEdits: [{ capturedId: 'a', colorHex: '#123456' }],
  };
  const first = select({ room, scene });
  expect(
    select({
      room,
      scene: { ...scene, items: [{ ...item, position: { ...item.position, x: 3 } }] },
    }),
  ).toBe(first);
  expect(
    select({ room, scene: { ...scene, items: [...scene.items, { ...item, id: 'unrelated' }] } }),
  ).toBe(first);
  const replaced = { ...scene, capturedEdits: [{ capturedId: 'a', replacedByItemId: 'p' }] };
  const removed = select({ room, scene: replaced });
  expect(removed).toHaveLength(0);
  expect(
    select({
      room,
      scene: { ...replaced, items: [{ ...item, position: { ...item.position, x: 4 } }] },
    }),
  ).toBe(removed);
  const restored = select({ room, scene: { ...replaced, items: [] } });
  expect(restored).toHaveLength(1);
  expect(restored).not.toBe(removed);
  expect(select({ room: { ...room }, scene: replaced })).not.toBe(removed);
});

it('preserves unaffected edited and raw references across a scan drag, undo and redo', () => {
  const raw = room.capturedObjects[0]!;
  const r = { ...room, capturedObjects: [raw, { ...raw, id: 'edited' }, { ...raw, id: 'plain' }] };
  const store = useEditorStore.getState();
  store.load({
    designId: 'd',
    roomId: 'r',
    name: 'D',
    version: 1,
    room: r,
    scene: emptyScene('r'),
    products: [],
  });
  store.colorCaptured('edited', '#123456');
  const select = createEffectiveCapturedSelector();
  const before = select(useEditorStore.getState());
  store.setDragging(true, 7);
  store.moveCapturedTo('a', 3, 3);
  store.setDragging(false, 7);
  const moved = select(useEditorStore.getState());
  expect(moved[0]!.position.x).toBe(3);
  expect(moved[1]).toBe(before[1]);
  expect(moved[2]).toBe(before[2]);
  store.undo();
  const undone = select(useEditorStore.getState());
  expect(undone[0]).toBe(raw);
  expect(undone[1]).toBe(before[1]);
  expect(undone[2]).toBe(before[2]);
  store.redo();
  const redone = select(useEditorStore.getState());
  expect(redone[0]).toEqual(moved[0]);
  expect(redone[1]).toBe(before[1]);
  expect(redone[2]).toBe(before[2]);
  expect(select(useEditorStore.getState())).toBe(redone);
});
