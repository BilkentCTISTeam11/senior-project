// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import { Ray, Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { useEditorStore } from '../editor.store';
import { editorKeydown } from '../editorShortcuts';
import { openingSaveStarted, resetOpeningMove, useOpeningMove, type OpeningEdge } from '../openingMove';
import { SecondFingerCancel } from './SecondFingerCancel';
import { resetTouchGestureForTests } from './touchGesture';
import { useOpeningDrag } from './useOpeningDrag';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [
    { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1 },
    { id: 'door', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, offset: 1 },
  ],
});
const win = room.openings[0]!;
const wall = wallsOf(room.floorPolygon)[0]!;
const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
const state = () => useEditorStore.getState();
const live = () => useOpeningMove.getState().live;
const group = { id: 'group' };

/** A pointer at (x, y) metres on wall 0; 100 px per metre on the screen. */
const event = (x: number, y: number, over: object = {}) => {
  const origin = new Vector3(2.5, 1.6, 3.5);
  return {
    pointerId: 1, pointerType: 'mouse', button: 0, clientX: x * 100, clientY: 300 - y * 100, target, point: new Vector3(x, y, 0),
    ray: new Ray(origin, new Vector3(x, y, 0).sub(origin).normalize()), eventObject: group, intersections: [{ eventObject: group }], stopPropagation: vi.fn(),
    ...over,
  } as unknown as ThreeEvent<PointerEvent>;
};
let root: Root;
let handlers: ReturnType<ReturnType<typeof useOpeningDrag>>;
let edges: (edge: OpeningEdge) => typeof handlers;
function Harness() {
  const drag = useOpeningDrag();
  useLayoutEffect(() => {
    handlers = drag(win, wall);
    edges = (edge) => drag(state().room!.openings[0]!, wall, edge);
  });
  return <SecondFingerCancel />;
}
const finger = (type: 'pointerdown' | 'pointerup', pointerId: number, isPrimary: boolean) =>
  act(() => void window.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary })));

beforeEach(() => {
  resetTouchGestureForTests();
  resetOpeningMove();
  target.setPointerCapture.mockClear();
  target.releasePointerCapture.mockClear();
  state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [] });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  state().selectShell({ kind: 'opening', id: 'win' });
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness />));
});
afterEach(() => act(() => root.unmount()));

it('drags the selected window, then asks for its save; the room itself is not touched', () => {
  handlers.onPointerDown(event(1.5, 1.4));
  expect(state()).toMatchObject({ dragging: true, dragPointerId: 1 });
  handlers.onPointerMove(event(2.5, 1.6));
  expect(live()).toEqual({ id: 'win', offset: 2, sillHeight: 1.1 });
  handlers.onPointerUp(event(2.6, 1.6));
  expect(state().dragging).toBe(false);
  expect(useOpeningMove.getState().request).toEqual({ id: 'win', offset: 2.1, sillHeight: 1.1 });
  expect(state().room).toBe(room);
  // Until that save has answered the window is not picked up again.
  handlers.onPointerDown(event(2.6, 1.6));
  expect(state().dragging).toBe(false);
});

it('a tap with the usual few pixels of jitter moves nothing', () => {
  handlers.onPointerDown(event(1.5, 1.4, { pointerType: 'touch' }));
  handlers.onPointerMove(event(1.56, 1.4, { pointerType: 'touch' }));
  handlers.onPointerUp(event(1.56, 1.4, { pointerType: 'touch' }));
  expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null, refusal: null });
  expect(state()).toMatchObject({ dragging: false, selectedShell: { kind: 'opening', id: 'win' } });
});

it('dragged back to its place it asks for nothing', () => {
  handlers.onPointerDown(event(1.5, 1.4));
  handlers.onPointerMove(event(2.5, 1.4));
  handlers.onPointerUp(event(1.5, 1.4));
  expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
});

describe('does not start', () => {
  it.each([
    ['on one that is not selected', { selectedShell: null }],
    ['on a draft', { draftOpeningId: 'win' }],
    ['in a read-only design', { readOnly: true }],
    ['in presentation mode', { presenting: true }],
    ['in the walkthrough', { cameraMode: 'WALKTHROUGH' }],
    ['in the 2D plan', { cameraMode: 'FLOOR_PLAN' }],
    ['while a wall is being picked', { wallPick: true }],
  ])('%s', (_name, patch) => {
    useEditorStore.setState(patch as never);
    const down = event(1.5, 1.4);
    handlers.onPointerDown(down);
    expect(state().dragging).toBe(false);
    expect(down.stopPropagation).not.toHaveBeenCalled(); // the press stays the camera's
    useEditorStore.setState({ readOnly: false, presenting: false, wallPick: false, draftOpeningId: null });
  });
  it('through something that stands in front of it, or with the right button', () => {
    handlers.onPointerDown(event(1.5, 1.4, { intersections: [{ eventObject: { id: 'sofa' } }, { eventObject: group }] }));
    handlers.onPointerDown(event(1.5, 1.4, { button: 2 }));
    expect(state().dragging).toBe(false);
  });
});

it('a second finger puts it back and gives both fingers to the camera; it never starts a drag itself', () => {
  finger('pointerdown', 1, true);
  handlers.onPointerDown(event(1.5, 1.4, { pointerType: 'touch' }));
  handlers.onPointerMove(event(2.5, 1.4, { pointerType: 'touch' }));
  expect(live()).toMatchObject({ offset: 2 });
  finger('pointerdown', 2, false);
  expect(state()).toMatchObject({ dragging: false, dragPointerId: null });
  expect(live()).toBeNull();
  expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
  handlers.onPointerUp(event(2.5, 1.4, { pointerType: 'touch' }));
  expect(useOpeningMove.getState().request).toBeNull();
  handlers.onPointerDown(event(1.5, 1.4, { pointerType: 'touch', pointerId: 2 }));
  expect(state().dragging).toBe(false);
});

it('a cancelled pointer puts it back; another pointer’s lift does not end the drag', () => {
  handlers.onPointerDown(event(1.5, 1.4));
  handlers.onPointerMove(event(2.5, 1.4));
  handlers.onPointerUp(event(2.5, 1.4, { pointerId: 9 }));
  expect(state().dragging).toBe(true);
  handlers.onPointerCancel(event(2.5, 1.4));
  expect(state().dragging).toBe(false);
  expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
});

it('leaving the 3D view in the middle of a drag puts it back', () => {
  handlers.onPointerDown(event(1.5, 1.4));
  handlers.onPointerMove(event(2.5, 1.4));
  act(() => root.render(<div />));
  expect(live()).toBeNull();
  // The pointer is let go too: an editor left "dragging" would keep the camera and the shortcuts locked.
  expect(state()).toMatchObject({ dragging: false, dragPointerId: null });
  expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
});

it('Escape in the middle of a drag puts it back; letting go afterwards saves nothing', () => {
  handlers.onPointerDown(event(1.5, 1.4));
  handlers.onPointerMove(event(2.5, 1.4));
  const key = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  act(() => editorKeydown(key, vi.fn()));
  expect(key.defaultPrevented).toBe(true);
  expect(live()).toBeNull();
  expect(state()).toMatchObject({ dragging: false, selectedShell: { kind: 'opening', id: 'win' } });
  handlers.onPointerUp(event(2.5, 1.4));
  expect(useOpeningMove.getState().request).toBeNull();
});

it('does not start while another door/window save runs (its card, the swing, a removal, a product)', () => {
  const first = openingSaveStarted();
  const second = openingSaveStarted();
  handlers.onPointerDown(event(1.5, 1.4));
  expect(state().dragging).toBe(false);
  first();
  first(); // ending one twice does not end the other
  handlers.onPointerDown(event(1.5, 1.4));
  expect(state().dragging).toBe(false);
  second();
  handlers.onPointerDown(event(1.5, 1.4));
  expect(state().dragging).toBe(true);
});

describe('by an edge (GENEL-14)', () => {
  it('resizes the selected window live, then asks for its save; the room itself is not touched', () => {
    const right = edges('right');
    right.onPointerDown(event(2, 1.5));
    right.onPointerMove(event(2.5, 1.5));
    expect(live()).toEqual({ id: 'win', edge: 'right', offset: 1, sillHeight: 0.9, width: 1.5, height: 1.2 });
    right.onPointerUp(event(2.6, 1.5));
    expect(state().dragging).toBe(false);
    expect(useOpeningMove.getState().request).toEqual({ id: 'win', edge: 'right', offset: 1, sillHeight: 0.9, width: 1.6, height: 1.2 });
    expect(state().room).toBe(room);
  });
  it('a tap, or a drag back to the old size, asks for nothing', () => {
    edges('top').onPointerDown(event(1.5, 2.1));
    edges('top').onPointerUp(event(1.52, 2.1));
    expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
    edges('top').onPointerDown(event(1.5, 2.1));
    edges('top').onPointerMove(event(1.5, 2.4));
    edges('top').onPointerUp(event(1.5, 2.1));
    expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
    expect(state().dragging).toBe(false);
  });
  it('an unconfirmed window can be resized too', () => {
    useEditorStore.setState({ draftOpeningId: 'win', selectedShell: null });
    edges('left').onPointerDown(event(1, 1.5));
    expect(state().dragging).toBe(true);
    useEditorStore.setState({ draftOpeningId: null });
  });
  it.each([
    ['on one that is not selected', { selectedShell: null }],
    ['in a read-only design', { readOnly: true }],
    ['in presentation mode', { presenting: true }],
    ['in the walkthrough', { cameraMode: 'WALKTHROUGH' }],
    ['in the 2D plan', { cameraMode: 'FLOOR_PLAN' }],
    ['while a wall is being picked', { wallPick: true }],
  ])('does not start %s', (_name, patch) => {
    useEditorStore.setState(patch as never);
    edges('right').onPointerDown(event(2, 1.5));
    expect(state().dragging).toBe(false);
    useEditorStore.setState({ readOnly: false, presenting: false, wallPick: false });
  });
  it('does not start with a fitted product: its size is fixed', () => {
    useEditorStore.setState({
      scene: { ...state().scene!, openings: [{ openingId: 'win', productId: 'p' }] } as never,
      products: { p: { id: 'p', available: true, opening: { openingType: 'WINDOW' } } } as never,
    });
    edges('right').onPointerDown(event(2, 1.5));
    expect(state().dragging).toBe(false);
    handlers.onPointerDown(event(1.5, 1.5)); // its place stays free
    expect(state().dragging).toBe(true);
  });
  it('a second finger and Escape put the size back', () => {
    finger('pointerdown', 1, true);
    edges('right').onPointerDown(event(2, 1.5, { pointerType: 'touch' }));
    edges('right').onPointerMove(event(2.5, 1.5, { pointerType: 'touch' }));
    finger('pointerdown', 2, false);
    expect(live()).toBeNull();
    expect(state().dragging).toBe(false);
    resetTouchGestureForTests();
    edges('right').onPointerDown(event(2, 1.5));
    edges('right').onPointerMove(event(2.5, 1.5));
    act(() => editorKeydown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }), vi.fn()));
    expect(live()).toBeNull();
    edges('right').onPointerUp(event(2.5, 1.5));
    expect(useOpeningMove.getState().request).toBeNull();
  });
});
