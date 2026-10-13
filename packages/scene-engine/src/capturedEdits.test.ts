import { describe, expect, it } from 'vitest';
import {
  RoomDocumentSchema,
  emptyScene,
  type CapturedEdit,
  type SceneDocument,
} from '@keyif/scene-schema';
import { capturedEditFor, effectiveCapturedObjects } from './capturedEdits';
import { validateScene } from './validation';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [8, 0],
    [8, 8],
    [0, 8],
  ],
  ceilingHeight: 3,
  capturedObjects: [
    {
      id: 'a',
      category: 'seating.sofa',
      width: 1.2,
      depth: 0.8,
      height: 1,
      position: { x: 2, y: 0.1, z: 2 },
      rotationY: 0,
      colorHex: '#112233',
    },
    {
      id: 'b',
      category: 'tables.dining',
      width: 1,
      depth: 1,
      height: 1,
      position: { x: 6, y: 0, z: 6 },
      rotationY: 0,
    },
  ],
});
const base = emptyScene('room');
const item: SceneDocument['items'][number] = {
  id: 'product',
  productId: 'p',
  assetVersion: 1,
  variantId: null,
  position: { x: 4, y: 0, z: 2 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
};
const edited = (edits: CapturedEdit[], items = base.items): SceneDocument => ({
  ...base,
  items,
  capturedEdits: edits,
});

describe('effective captured objects', () => {
  it('returns the exact array without edits, including empty arrays', () => {
    expect(effectiveCapturedObjects(room, base)).toBe(room.capturedObjects);
    expect(effectiveCapturedObjects(room, edited([]))).toBe(room.capturedObjects);
  });
  it('applies world deltas and colour/hide, keeps order and unedited references, without mutation', () => {
    const original = structuredClone(room);
    const scene = edited([
      {
        capturedId: 'a',
        hidden: true,
        colorHex: '#abcdef',
        move: { dx: 1, dz: -1, dRotationY: Math.PI / 2 },
      },
      { capturedId: 'unknown', hidden: true },
    ]);
    const snapshot = structuredClone(scene);
    const result = effectiveCapturedObjects(room, scene);
    expect(result.map((o) => o.id)).toEqual(['a', 'b']);
    expect(result[0]).toMatchObject({
      visible: false,
      colorHex: '#abcdef',
      position: { x: 3, y: 0.1, z: 1 },
      rotationY: Math.PI / 2,
    });
    expect(result[1]).toBe(room.capturedObjects[1]);
    expect(room).toEqual(original);
    expect(scene).toEqual(snapshot);
    expect(capturedEditFor(scene, 'a')).toBe(scene.capturedEdits![0]);
  });
  it('removes live replacements and ignores an entire stale replacement edit', () => {
    const scene = edited([{ capturedId: 'a', replacedByItemId: 'product', hidden: true }], [item]);
    expect(effectiveCapturedObjects(room, scene).map((o) => o.id)).toEqual(['b']);
    expect(effectiveCapturedObjects(room, { ...scene, items: [] })[0]).toBe(
      room.capturedObjects[0],
    );
  });
  it('ignores unknown ids', () => {
    expect(effectiveCapturedObjects(room, edited([{ capturedId: 'gone', hidden: true }]))).toEqual(
      room.capturedObjects,
    );
  });
});

it('validates moved obstacles at the new pose and excludes hidden/replaced obstacles', () => {
  const products = new Map([
    ['p', { productId: 'p', width: 0.5, depth: 0.5, height: 0.5, anchorType: 'FLOOR' as const }],
  ]);
  const overlaps = (scene: SceneDocument) =>
    validateScene(room, scene, products).issues.filter((i) => i.code === 'CAPTURED_OVERLAP');
  expect(overlaps({ ...base, items: [item] })).toHaveLength(0);
  const moved = edited([{ capturedId: 'a', move: { dx: 2, dz: 0, dRotationY: 0 } }], [item]);
  expect(overlaps(moved)).toHaveLength(1);
  expect(overlaps(edited([{ ...moved.capturedEdits![0], hidden: true }], [item]))).toHaveLength(0);
  expect(overlaps(edited([{ capturedId: 'a', replacedByItemId: item.id }], [item]))).toHaveLength(
    0,
  );
});
