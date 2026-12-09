// @vitest-environment jsdom
import { act, useEffect, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { PerspectiveCamera, Ray, Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Draggable } from './PlacedItemMesh';
import { cancelTouchDrag, handOverToCamera, SecondFingerCancel } from './SecondFingerCancel';
import { onSecondFinger, resetTouchGestureForTests } from './touchGesture';

/**
 * Task 65 (B-drag): what `Draggable` and the second-finger cancel do with fingers. A finger on an unselected item selects
 * and drags nothing (a tap selects on the lift); a finger on the selected item is a pending drag that starts after 6 px, with
 * the grab taken at pointerdown; a second finger cancels a pending or active drag and hands the gesture to the camera.
 * A mouse is unchanged: it selects and drags at pointerdown.
 */
const mocks = vi.hoisted(() => ({ three: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (selector?: (state: typeof mocks.three) => unknown) => (selector ? selector(mocks.three) : mocks.three),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null }));
vi.mock('../editor.api', () => ({ useProxyTemplates: () => ({ data: [] }), fetchProductsBatch: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 6], [0, 6]],
});
const product = {
  displayOnly: false,
  id: 'p', slug: 'p', name: 'P', price: 0, currency: 'TRY', width: 1, depth: 0.6, height: 0.9, anchorType: 'FLOOR',
  fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  asset: null, assetVersions: [],
} as EditorProduct;
const initial: PlacedItem = {
  id: 'chair', productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL',
  position: { x: 3, y: 0, z: 3 }, rotationY: 0,
};
type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', (event: ThreeEvent<PointerEvent>) => void>;
let handlers: Handlers;
let root: ReturnType<typeof createRoot>;
let camera: PerspectiveCamera;
let controls: {
  enabled: boolean; enableRotate: boolean; enablePan: boolean; rotateSpeed: number; panSpeed: number; touches: { ONE: number };
};
/** What CameraRig knows: a flight is running. */
let flying = false;

function Harness() {
  const item = useEditorStore((s) => s.scene!.items[0]!);
  const tree = Draggable({
    item, product, selected: false, blocked: false, warned: false, editable: true, touch: true, cutouts: [], children: null,
  });
  useLayoutEffect(() => {
    handlers = tree.props as Handlers;
  });
  // CameraRig's own second-finger listener (it owns the controls' `enabled`), as a stand-in.
  useEffect(() => onSecondFinger(() => handOverToCamera(controls, flying)), []);
  return <SecondFingerCancel />;
}
const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
function at(point: Vector3, pointerId: number, pointerType: string) {
  const ndc = point.clone().project(camera);
  return {
    pointerId, pointerType, button: 0, point, target, eventObject: {}, intersections: [{ object: {} }],
    clientX: 100 + (ndc.x + 1) * 200, clientY: 50 + (1 - ndc.y) * 150, stopPropagation: vi.fn(), altKey: false,
    ray: new Ray(camera.position.clone(), point.clone().sub(camera.position).normalize()),
  } as unknown as ThreeEvent<PointerEvent>;
}
const call = (name: keyof Handlers, event: ThreeEvent<PointerEvent>) => act(() => handlers[name](event));
/** What the window sees first (the gesture tracker and the second-finger cancel listen there, in the capture phase). */
const finger = (type: 'pointerdown' | 'pointerup' | 'pointercancel', pointerId: number, isPrimary: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary }));
  });
const chair = () => useEditorStore.getState().scene!.items[0]!;
const state = () => useEditorStore.getState();
const GRAB = new Vector3(3.2, 0, 3);
/** About 3 px and about 15 px of travel on this camera. */
const NEAR = new Vector3(3.3, 0, 3);
const FAR = new Vector3(3.9, 0, 3);

beforeEach(() => {
  resetTouchGestureForTests();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  camera = new PerspectiveCamera(45, 4 / 3, 0.1, 100);
  camera.position.set(3, 6, 8);
  camera.lookAt(3, 0, 2);
  camera.updateMatrixWorld();
  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 400, height: 300 } as DOMRect);
  controls = { enabled: true, enableRotate: true, enablePan: true, rotateSpeed: 1, panSpeed: 1, touches: { ONE: 0 } };
  flying = false;
  mocks.three = { camera, gl: { domElement: canvas }, controls };
  act(() =>
    state().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...emptyScene('r'), items: [initial] }, products: [product],
    }),
  );
  act(() => useEditorStore.setState({ selectedId: null }));
  target.setPointerCapture.mockClear();
  target.releasePointerCapture.mockClear();
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('B1: a finger on an unselected item neither selects nor drags it, leaves the camera alone, and a tap selects on the lift', () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  expect(state()).toMatchObject({ selectedId: null, dragging: false });
  expect(target.setPointerCapture).not.toHaveBeenCalled();
  // The camera keeps the gesture, with a dead zone: it is not switched off, only its speed is zero for the first few pixels.
  expect(controls.enableRotate).toBe(true);
  expect(controls.rotateSpeed).toBe(0);
  finger('pointerup', 1, true);
  call('onPointerUp', at(new Vector3(3.22, 0, 3), 1, 'touch'));
  expect(controls.rotateSpeed).toBe(1);
  expect(state()).toMatchObject({ selectedId: 'chair', dragging: false });
  expect(chair().position).toEqual(initial.position);
  expect(state().past).toHaveLength(0);
});

it('B1: the camera dead zone ends once the finger passes 6 px, so the swipe orbits; a tap never turns the camera', () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  expect(controls.rotateSpeed).toBe(0);
  const grab = at(GRAB, 1, 'touch');
  // A jitter inside the slop: still held.
  window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, pointerType: 'touch', clientX: grab.clientX + 3, clientY: grab.clientY + 1 }));
  expect(controls.rotateSpeed).toBe(0);
  // The move that passes 6 px releases it before the orbit controls see that move.
  window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, pointerType: 'touch', clientX: grab.clientX + 9, clientY: grab.clientY }));
  expect(controls.rotateSpeed).toBe(1);
  finger('pointerup', 1, true);
  expect(controls.rotateSpeed).toBe(1);
});

it('B1: the dead zone of the 2D top view holds the pan instead (one finger pans there), and a second finger ends it at once', () => {
  controls.enableRotate = false;
  controls.touches.ONE = 1;
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  expect(controls.panSpeed).toBe(0);
  expect(controls.rotateSpeed).toBe(1);
  finger('pointerdown', 2, false);
  expect(controls.panSpeed).toBe(1);
});

it('B1: a camera mode change in the middle of a hold gives the old controls their speed back', () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  expect(controls.rotateSpeed).toBe(0);
  act(() => state().setCameraMode('TOP_3D'));
  expect(controls.rotateSpeed).toBe(1);
  act(() => state().setCameraMode('ORBIT'));
});

it('B1: a swipe that starts on an unselected item moves nothing and selects nothing', () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  call('onPointerMove', at(FAR, 1, 'touch'));
  finger('pointerup', 1, true);
  call('onPointerUp', at(FAR, 1, 'touch'));
  expect(state()).toMatchObject({ selectedId: null, dragging: false });
  expect(chair().position).toEqual(initial.position);
});

it('B2: on the selected item the drag is pending (camera held, pointer captured) and starts only after the slop, without a jump', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  expect(state().dragging).toBe(false);
  expect(target.setPointerCapture).toHaveBeenCalledWith(1);
  expect(controls.enableRotate).toBe(false);
  // Within the slop: nothing moves.
  const sceneBefore = state().scene;
  call('onPointerMove', at(NEAR, 1, 'touch'));
  expect(state().dragging).toBe(false);
  expect(state().scene).toBe(sceneBefore);
  // Past it: the drag starts and the item follows the finger from the grab offset (grabbed 0.2 m right of its centre).
  call('onPointerMove', at(FAR, 1, 'touch'));
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 1 });
  expect(chair().position.x).toBeCloseTo(3.7, 2);
  finger('pointerup', 1, true);
  call('onPointerUp', at(FAR, 1, 'touch'));
  expect(state()).toMatchObject({ dragging: false });
  expect(state().past).toHaveLength(1);
  expect(controls.enableRotate).toBe(true);
});

it('B2: a tap on the selected item moves nothing, runs no snap (the scene object is the same) and records no undo entry', () => {
  act(() => state().select('chair'));
  const sceneBefore = state().scene;
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  finger('pointerup', 1, true);
  call('onPointerUp', at(NEAR, 1, 'touch'));
  expect(state().scene).toBe(sceneBefore);
  expect(state()).toMatchObject({ dragging: false, dirty: false });
  expect(state().past).toHaveLength(0);
  expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
  expect(controls.enableRotate).toBe(true);
});

it('B3: a second finger before the slop ends the pending drag; the first finger moving on does not start one', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  finger('pointerdown', 2, false);
  expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
  call('onPointerMove', at(FAR, 1, 'touch'));
  expect(state().dragging).toBe(false);
  expect(chair().position).toEqual(initial.position);
  // The second finger landing on the item itself neither selects nor drags either.
  call('onPointerDown', at(GRAB, 2, 'touch'));
  call('onPointerUp', at(GRAB, 2, 'touch'));
  expect(state()).toMatchObject({ dragging: false, selectedId: 'chair' });
  expect(state().past).toHaveLength(0);
});

it('B3: a second finger after the drag started puts the item back, with no undo entry, and hands the controls to the camera', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  call('onPointerMove', at(FAR, 1, 'touch'));
  expect(state().dragging).toBe(true);
  expect(chair().position.x).not.toBe(3);
  // The camera rig has disabled the controls for the drag.
  controls.enabled = false;
  finger('pointerdown', 2, false);
  expect(state()).toMatchObject({ dragging: false, dragPointerId: null });
  expect(chair().position).toEqual(initial.position);
  expect(state().past).toHaveLength(0);
  expect(controls.enabled).toBe(true);
  // The first finger carries on and lifts: nothing moves, nothing is recorded.
  call('onPointerMove', at(new Vector3(4.5, 0, 3), 1, 'touch'));
  finger('pointerup', 1, true);
  call('onPointerUp', at(new Vector3(4.5, 0, 3), 1, 'touch'));
  finger('pointerup', 2, false);
  expect(chair().position).toEqual(initial.position);
  expect(state().past).toHaveLength(0);
  expect(state().dragging).toBe(false);
});

it('B3: a second finger that lands on a pending drag leaves the store clean (cancelDrag has nothing to cancel, dirty stays false)', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  finger('pointerdown', 2, false);
  expect(state()).toMatchObject({ dirty: false, dragging: false });
  act(() => state().cancelDrag());
  expect(state().dirty).toBe(false);
});

it('a cancelled touch mid-drag puts the item back, with no undo entry', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  call('onPointerMove', at(FAR, 1, 'touch'));
  expect(state().dragging).toBe(true);
  finger('pointercancel', 1, true);
  call('onPointerCancel', at(FAR, 1, 'touch'));
  expect(state().dragging).toBe(false);
  expect(chair().position).toEqual(initial.position);
  expect(state().past).toHaveLength(0);
});

it('a cancelled touch on a pending drag or a tap candidate changes nothing', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  finger('pointercancel', 1, true);
  call('onPointerCancel', at(GRAB, 1, 'touch'));
  expect(state()).toMatchObject({ dragging: false, selectedId: 'chair', dirty: false });
  expect(controls.enableRotate).toBe(true);
  act(() => useEditorStore.setState({ selectedId: null }));
  finger('pointerdown', 2, true);
  call('onPointerDown', at(GRAB, 2, 'touch'));
  finger('pointercancel', 2, true);
  call('onPointerCancel', at(GRAB, 2, 'touch'));
  expect(state().selectedId).toBe(null);
});

it('a second finger never selects an unselected item, nor does the pinch it ends', () => {
  finger('pointerdown', 1, true);
  finger('pointerdown', 2, false);
  call('onPointerDown', at(GRAB, 2, 'touch'));
  finger('pointerup', 2, false);
  call('onPointerUp', at(GRAB, 2, 'touch'));
  finger('pointerup', 1, true);
  expect(state()).toMatchObject({ selectedId: null, dragging: false });
});

it('a mouse still selects and drags an unselected item at once, and a pen too', () => {
  for (const pointerType of ['mouse', 'pen']) {
    act(() => useEditorStore.setState({ selectedId: null }));
    call('onPointerDown', at(GRAB, 5, pointerType));
    expect(state()).toMatchObject({ selectedId: 'chair', dragging: true, dragPointerId: 5 });
    call('onPointerMove', at(FAR, 5, pointerType));
    expect(chair().position.x).toBeCloseTo(3.7, 2);
    call('onPointerUp', at(FAR, 5, pointerType));
    expect(state().dragging).toBe(false);
    act(() => state().undo());
    expect(chair().position).toEqual(initial.position);
  }
});

it('cancelDrag does not mark the document dirty when the drag changed nothing', () => {
  act(() => state().select('chair'));
  act(() => state().setDragging(true, 3));
  act(() => state().cancelDrag());
  expect(state()).toMatchObject({ dirty: false, dragging: false });
});

it('B3: a cancel while the camera flies leaves the controls disabled (the rig owns `enabled`)', () => {
  act(() => state().select('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  call('onPointerMove', at(FAR, 1, 'touch'));
  controls.enabled = false;
  flying = true;
  finger('pointerdown', 2, false);
  expect(state().dragging).toBe(false);
  expect(chair().position).toEqual(initial.position);
  expect(controls.enabled).toBe(false);
});

it('B3: a touch second finger does not cancel a mouse drag, and the controls stay disabled for it', () => {
  call('onPointerDown', at(GRAB, 5, 'mouse'));
  call('onPointerMove', at(FAR, 5, 'mouse'));
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 5 });
  controls.enabled = false;
  finger('pointerdown', 1, true);
  finger('pointerdown', 2, false);
  expect(cancelTouchDrag()).toBe(false);
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 5 });
  expect(controls.enabled).toBe(false);
  expect(chair().position.x).toBeCloseTo(3.7, 2);
  call('onPointerUp', at(FAR, 5, 'mouse'));
  expect(state().dragging).toBe(false);
});
