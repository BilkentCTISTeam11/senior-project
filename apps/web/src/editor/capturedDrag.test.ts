import { beforeEach, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type CapturedObject } from '@keyif/scene-schema';
import {
  capturedEditFor,
  effectiveCapturedObjects,
  footprintCorners,
  footprintInsidePolygon,
} from '@keyif/scene-engine';
import { clampCapturedMove } from './capturedEdits';
import { useEditorStore } from './editor.store';
import { createEffectiveCapturedSelector } from './capturedSelectors';
import type { EditorProduct } from './editor.api';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 3,
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 6],
    [0, 6],
  ],
  capturedObjects: [
    {
      id: 'scan',
      category: 'seating.sofa',
      width: 2,
      depth: 1,
      height: 1,
      position: { x: 2, y: 0.4, z: 2 },
      rotationY: 0.2,
    },
  ],
});
const raw = room.capturedObjects[0]!;
const scene = emptyScene('r');
beforeEach(() =>
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'D',
    version: 1,
    room,
    scene,
    products: [],
  }),
);
const move = () => capturedEditFor(useEditorStore.getState().scene!, 'scan')?.move;
const effective = () => {
  const state = useEditorStore.getState();
  return effectiveCapturedObjects(state.room!, state.scene!)[0]!;
};
function expectInside(object: CapturedObject, polygon = room.floorPolygon) {
  const corners = footprintCorners({
    cx: object.position.x,
    cz: object.position.z,
    // Inset by a fraction of a mm per side to allow the specified mm rounding tolerance.
    width: object.width - 0.0015,
    depth: object.depth - 0.0015,
    rotationY: object.rotationY,
  });
  expect(footprintInsidePolygon(corners, polygon)).toBe(true);
}

it('stores mm-rounded world deltas from the raw pose and preserves rotation and scanned y', () => {
  const store = useEditorStore.getState();
  store.setCapturedRotation('scan', 1);
  store.moveCapturedTo('scan', 3.1234, 3.5678);
  expect(move()).toMatchObject({ dx: 1.123, dz: 1.568 });
  expect(move()!.dRotationY).toBeCloseTo(0.8);
  store.moveCapturedTo('scan', 2.3334, 2.4444);
  expect(move()).toMatchObject({ dx: 0.333, dz: 0.444 });
  expect(effective().position.y).toBe(0.4);
  expect(useEditorStore.getState().past).toHaveLength(3);
});

it.each([
  { polygon: room.floorPolygon, target: [9, -3], angle: Math.PI / 4 },
  {
    polygon: [
      [0, 0],
      [6, 0],
      [6, 2],
      [2, 2],
      [2, 6],
      [0, 6],
    ],
    target: [5, 5],
    angle: 0,
  },
])(
  'clamps a rotated rectangle and an L-shaped room via the shared helper: $target',
  ({ polygon, target, angle }) => {
    const r = RoomDocumentSchema.parse({ ...room, floorPolygon: polygon });
    const object = { ...raw, width: 1, depth: 0.6, rotationY: angle };
    const input = {
      dx: target[0]! - raw.position.x,
      dz: target[1]! - raw.position.z,
      dRotationY: 0,
    };
    const result = clampCapturedMove(r, object, input);
    expectInside(
      {
        ...object,
        position: {
          ...object.position,
          x: object.position.x + result.dx,
          z: object.position.z + result.dz,
        },
      },
      r.floorPolygon,
    );
    expect(input.dx).toBe(target[0]! - raw.position.x);
  },
);

it('clamps nudges into walls and a rotation that pushes the footprint outside', () => {
  const store = useEditorStore.getState();
  store.moveCapturedTo('scan', 1, 0.5);
  store.setCapturedRotation('scan', 0);
  store.nudgeCaptured('scan', -10, -10);
  expectInside(effective());
  store.setCapturedRotation('scan', Math.PI / 2);
  expectInside(effective());
  expect(effective().position.z).toBeGreaterThanOrEqual(1);
});

it('snaps a scan that already crosses a wall inside on its first move', () => {
  const outside = { ...raw, position: { ...raw.position, x: -0.1 } };
  useEditorStore.setState({ room: { ...room, capturedObjects: [outside] } });
  useEditorStore.getState().nudgeCaptured('scan', 0.01, 0);
  expectInside(effective());
  expect(move()!.dx).toBeGreaterThan(1);
});

it.each([
  { anchor: 'WALL' as const },
  { anchor: 'CEILING' as const },
  { category: 'structure.column' },
  { category: 'openings.door' },
  { category: 'surfaces.floor.wood' },
])('gates all moving paths for $anchor $category', (patch) => {
  useEditorStore.setState({ room: { ...room, capturedObjects: [{ ...raw, ...patch }] } });
  const store = useEditorStore.getState();
  store.moveCapturedTo('scan', 4, 4);
  store.nudgeCaptured('scan', 1, 1);
  store.setCapturedRotation('scan', 1);
  expect(useEditorStore.getState().scene).toBe(scene);
  expect(useEditorStore.getState().past).toHaveLength(0);
});

it('ignores missing ids and non-finite targets without history', () => {
  const store = useEditorStore.getState();
  store.moveCapturedTo('missing', 3, 3);
  store.moveCapturedTo('scan', NaN, 3);
  store.moveCapturedTo('scan', 3, Infinity);
  expect(useEditorStore.getState().scene).toBe(scene);
  expect(useEditorStore.getState().past).toHaveLength(0);
});

it('batches transient drag moves into exactly one undo and redo while retaining selection; Reset clears movement', () => {
  const store = useEditorStore.getState();
  store.selectCaptured('scan');
  store.setDragging(true, 7);
  store.moveCapturedTo('scan', 3, 3);
  store.moveCapturedTo('scan', 4, 4);
  expect(useEditorStore.getState().past).toHaveLength(0);
  const after = useEditorStore.getState().scene;
  store.setDragging(false);
  expect(useEditorStore.getState().past).toEqual([scene]);
  store.undo();
  expect(useEditorStore.getState().scene).toBe(scene);
  expect(useEditorStore.getState().selectedCapturedId).toBe('scan');
  store.redo();
  expect(useEditorStore.getState().scene).toBe(after);
  expect(useEditorStore.getState().selectedCapturedId).toBe('scan');
  store.resetCaptured('scan');
  expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
  expect(effective()).toBe(raw);
});

it('a press without movement adds no undo entry', () => {
  const store = useEditorStore.getState();
  store.setDragging(true, 7);
  store.moveCapturedTo('scan', raw.position.x, raw.position.z);
  store.setDragging(false);
  expect(useEditorStore.getState().past).toHaveLength(0);
});

it.each([false, true])(
  'a scan drag returning to its starting edit adds no undo entry (pre-moved=%s)',
  (preMoved) => {
    const store = useEditorStore.getState();
    useEditorStore.setState({ room: { ...room, capturedObjects: [raw, { ...raw, id: 'other' }] } });
    if (preMoved) store.moveCapturedTo('scan', 2.25, 2.5);
    store.colorCaptured('scan', '#123456');
    store.colorCaptured('other', '#654321');
    store.nudgeCaptured('other', 0.01, 0);
    store.undo();
    const before = useEditorStore.getState();
    const start = effective().position;
    store.setDragging(true, 7);
    store.moveCapturedTo('scan', 4, 4);
    store.moveCapturedTo('scan', start.x, start.z);
    expect(useEditorStore.getState().scene).not.toBe(before.scene);
    store.setDragging(false, 7);
    expect(useEditorStore.getState().past).toBe(before.past);
    expect(useEditorStore.getState().future).toBe(before.future);
    expect(move()).toEqual(capturedEditFor(before.scene!, 'scan')?.move);
    expect(effective().position).toEqual(start);
  },
);

it('a mismatched release cannot end the owning pointer drag or commit its history', () => {
  const store = useEditorStore.getState();
  store.setDragging(true, 7);
  store.moveCapturedTo('scan', 3, 3);
  const before = useEditorStore.getState();
  store.setDragging(false, 8);
  expect(useEditorStore.getState()).toBe(before);
  store.setDragging(false, 7);
  expect(useEditorStore.getState()).toMatchObject({ dragging: false, dragPointerId: null });
  expect(useEditorStore.getState().past).toHaveLength(1);
});

it.each([false, true])(
  'returning an unedited scan to its raw pose removes the transient edit without consuming redo (empty-array=%s)',
  (emptyArray) => {
    const store = useEditorStore.getState();
    if (emptyArray) useEditorStore.setState({ scene: { ...scene, capturedEdits: [] } });
    store.nudgeCaptured('scan', 0.01, 0);
    store.undo();
    const before = useEditorStore.getState();
    store.setDragging(true, 7);
    store.moveCapturedTo('scan', 3, 3);
    store.moveCapturedTo('scan', raw.position.x, raw.position.z);
    store.setDragging(false, 7);
    expect(effective().position).toEqual(raw.position);
    expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
    expect(useEditorStore.getState().past).toBe(before.past);
    expect(useEditorStore.getState().future).toBe(before.future);
  },
);

it('moving through structures is allowed and placed-item CAPTURED_OVERLAP follows the moved scan', () => {
  const product: EditorProduct = {
    displayOnly: false,
    id: 'p',
    slug: 'p',
    name: 'P',
    width: 1,
    depth: 1,
    height: 1,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    price: 1,
    currency: 'TRY',
    thumbnailUrl: null,
    available: true,
    vendor: { id: 'v', slug: 'v', companyName: 'V' },
    variants: [],
    asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'p.glb' },
    assetVersions: [],
  };
  const store = useEditorStore.getState();
  store.addItem(product, { x: 4, z: 4 });
  const itemId = useEditorStore.getState().scene!.items[0]!.id;
  useEditorStore.setState({
    room: {
      ...room,
      capturedObjects: [
        raw,
        {
          ...raw,
          id: 'column',
          category: 'structure.column',
          position: { ...raw.position, x: 4, z: 4 },
        },
      ],
    },
  });
  store.moveCapturedTo('scan', 4, 4);
  expect(effective().position).toMatchObject({ x: 4, y: 0.4, z: 4 });
  useEditorStore.setState({ room });
  store.moveCapturedTo('scan', 2, 2);
  expect(
    useEditorStore.getState().validation!.issues.some((issue) => issue.code === 'CAPTURED_OVERLAP'),
  ).toBe(false);
  store.moveCapturedTo('scan', 4, 4);
  expect(useEditorStore.getState().validation!.issues).toContainEqual(
    expect.objectContaining({
      code: 'CAPTURED_OVERLAP',
      severity: 'WARNING',
      itemIds: [itemId],
    }),
  );
});

it('keeps unedited and previously edited objects stable during a transient scan move', () => {
  const other = { ...raw, id: 'other' };
  const plain = { ...raw, id: 'plain' };
  const r = { ...room, capturedObjects: [raw, other, plain] };
  useEditorStore.setState({ room: r });
  const store = useEditorStore.getState();
  store.colorCaptured('other', '#123456');
  const select = createEffectiveCapturedSelector();
  const first = select(useEditorStore.getState());
  store.setDragging(true, 7);
  store.moveCapturedTo('scan', 3, 3);
  const next = select(useEditorStore.getState());
  expect(next[0]).not.toBe(first[0]);
  expect(next[1]).toBe(first[1]);
  expect(next[2]).toBe(first[2]);
  store.setDragging(false);
});
