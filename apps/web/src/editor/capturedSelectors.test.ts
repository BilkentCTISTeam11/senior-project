import { expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { createEffectiveCapturedSelector } from './capturedSelectors';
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
