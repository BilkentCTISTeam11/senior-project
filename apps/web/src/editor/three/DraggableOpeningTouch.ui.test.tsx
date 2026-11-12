// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import { Ray, PerspectiveCamera, type Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { useEditorStore } from '../editor.store';
import { DraggableOpening } from './DraggableOpening';
import { cancelTouchDrag, SecondFingerCancel } from './SecondFingerCancel';
import { resetTouchGestureForTests } from './touchGesture';

/** Task 65 (B3, B5): the opening draft never starts from a second finger, passes its pointer id, and a second finger cancels it. */
const mocks = vi.hoisted(() => ({ three: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (selector?: (state: typeof mocks.three) => unknown) => (selector ? selector(mocks.three) : mocks.three),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null }));
vi.mock('./OpeningMesh', () => ({ OpeningMesh: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 6], [0, 6]],
});
const wall = wallsOf(room.floorPolygon)[0]!;
type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', (event: ThreeEvent<PointerEvent>) => void>;
let handlers: Handlers;
let root: ReturnType<typeof createRoot>;
const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };

function Harness() {
  const tree = DraggableOpening({
    opening: { type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0 },
    wall,
    finish: {} as never,
  });
  useLayoutEffect(() => {
    handlers = tree.props as Handlers;
  });
  return <SecondFingerCancel />;
}
const event = (pointerId: number, pointerType: string, x: number) =>
  ({
    pointerId, pointerType, button: 0, clientX: x, clientY: 150, target, stopPropagation: vi.fn(),
  }) as unknown as ThreeEvent<PointerEvent>;
const call = (name: keyof Handlers, e: ThreeEvent<PointerEvent>) => act(() => handlers[name](e));
const finger = (type: 'pointerdown' | 'pointerup', pointerId: number, isPrimary: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary }));
  });
const offset = () => useEditorStore.getState().room!.openings.find((o) => o.id === 'draft')!.offset;
const state = () => useEditorStore.getState();

beforeEach(() => {
  resetTouchGestureForTests();
  const camera = new PerspectiveCamera(45, 4 / 3, 0.1, 100);
  camera.position.set(3, 1.5, 8);
  camera.lookAt(3, 1.5, 0);
  camera.updateMatrixWorld();
  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 300 } as DOMRect);
  mocks.three = { camera, gl: { domElement: canvas } };
  vi.spyOn(Ray.prototype, 'intersectPlane').mockImplementation(function (this: Ray, _plane, out: Vector3) {
    // Whatever the pointer is over maps to the wall point 1 m per 100 px from x = 0.
    return out.set(this.origin.x, 0, 0);
  });
  act(() =>
    state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [] }),
  );
  act(() => {
    const id = 'draft';
    useEditorStore.setState((s) => ({
      room: { ...s.room!, openings: [{ id, wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.2, swing: 'NONE' } as never] },
      draftOpeningId: id,
    }));
  });
  target.setPointerCapture.mockClear();
  target.releasePointerCapture.mockClear();
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
});

it('a one-finger drag starts with its pointer id; a second finger cancels it and the draft goes back to where it was grabbed', () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', event(1, 'touch', 100));
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 1 });
  const start = 1.2;
  act(() => state().moveOpeningDraft(2.4)); // the drag moved it
  expect(offset()).toBe(2.4);
  finger('pointerdown', 2, false);
  expect(state()).toMatchObject({ dragging: false, dragPointerId: null });
  expect(offset()).toBe(start);
  expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
  // The first finger moving on and lifting changes nothing.
  call('onPointerMove', event(1, 'touch', 200));
  call('onPointerUp', event(1, 'touch', 200));
  expect(offset()).toBe(start);
});

it('a second finger never starts the draft drag', () => {
  finger('pointerdown', 1, true);
  finger('pointerdown', 2, false);
  call('onPointerDown', event(2, 'touch', 100));
  expect(state().dragging).toBe(false);
  expect(target.setPointerCapture).not.toHaveBeenCalled();
});

it("another finger's lift does not end the draft drag, and a touch second finger leaves a mouse drag of the draft alone", () => {
  finger('pointerdown', 1, true);
  call('onPointerDown', event(1, 'touch', 100));
  call('onPointerUp', event(2, 'touch', 100));
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 1 });
  call('onPointerUp', event(1, 'touch', 100));
  expect(state().dragging).toBe(false);
  // A mouse drag: a touch finger landing is not its owner.
  call('onPointerDown', event(7, 'mouse', 100));
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 7 });
  finger('pointerdown', 3, true);
  finger('pointerdown', 4, false);
  expect(cancelTouchDrag()).toBe(false);
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 7 });
});
