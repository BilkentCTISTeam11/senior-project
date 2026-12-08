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
import { handOverToCamera, SecondFingerCancel } from './SecondFingerCancel';
import { onSecondFinger, resetTouchGestureForTests } from './touchGesture';

/**
 * INS-00 INS-3 (D2, 3.5a): while inspect mode runs the item is view only. A copy of the DraggableTouch harness. Original header:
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
type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onPointerOver' | 'onPointerOut', (event: ThreeEvent<PointerEvent>) => void>;
const other: PlacedItem = { ...initial, id: 'other', position: { x: 1, y: 0, z: 1 } };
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
      designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...emptyScene('r'), items: [initial, other] }, products: [product],
    }),
  );
  act(() => useEditorStore.setState({ selectedId: null, inspect: null }));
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


const inspectOther = () => {
  act(() => state().select('other'));
  expect(state().enterInspect('other')).toBe(true);
};
afterEach(() => act(() => useEditorStore.setState({ inspect: null })));

it('D2: a finger on the inspected item is the camera\'s: no arbitration, no orbit hold, no capture, no drag', () => {
  act(() => state().select('chair'));
  act(() => void state().enterInspect('chair'));
  expect(state().inspect).not.toBeNull();
  finger('pointerdown', 1, true);
  const down = at(GRAB, 1, 'touch');
  call('onPointerDown', down);
  expect(down.stopPropagation).toHaveBeenCalled();
  expect(target.setPointerCapture).not.toHaveBeenCalled();
  expect(controls.rotateSpeed).toBe(1); // holdOrbitWhileDown would have zeroed it
  expect(controls.enableRotate).toBe(true);
  expect(state().dragging).toBe(false);
  finger('pointerup', 1, true);
  call('onPointerUp', at(FAR, 1, 'touch'));
  expect(chair().position).toEqual(initial.position);
  expect(state().past).toHaveLength(0);
  expect(state().inspect).not.toBeNull();
});

it('D2: a swipe from the inspected item never moves it (move events included)', () => {
  act(() => state().select('chair'));
  act(() => void state().enterInspect('chair'));
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch'));
  call('onPointerMove', at(NEAR, 1, 'touch'));
  call('onPointerMove', at(FAR, 1, 'touch'));
  finger('pointerup', 1, true);
  call('onPointerUp', at(FAR, 1, 'touch'));
  expect(chair().position).toEqual(initial.position);
  expect(state().dragging).toBe(false);
});

it('D2: a mouse press neither selects nor drags nor captures while inspecting', () => {
  inspectOther();
  call('onPointerDown', at(GRAB, 1, 'mouse'));
  expect(state().selectedId).toBe('other');
  expect(state().dragging).toBe(false);
  expect(target.setPointerCapture).not.toHaveBeenCalled();
  expect(state().inspect).not.toBeNull();
});

it('D2: a lift whose `select` was decided before inspect started selects nothing', () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', at(GRAB, 1, 'touch')); // chair is unselected: a tap selects on the lift
  inspectOther();
  finger('pointerup', 1, true);
  call('onPointerUp', at(new Vector3(3.22, 0, 3), 1, 'touch'));
  expect(state().selectedId).toBe('other');
  expect(state().inspect).toMatchObject({ itemId: 'other' });
});

it('3.5a: no hover while inspecting, and leaving still clears a hover that was already there', () => {
  inspectOther();
  call('onPointerOver', at(GRAB, 1, 'mouse'));
  expect(state().hoveredItemId).toBeNull();
  act(() => state().setHoveredItem('chair'));
  call('onPointerOut', at(GRAB, 1, 'mouse'));
  expect(state().hoveredItemId).toBeNull();
});
