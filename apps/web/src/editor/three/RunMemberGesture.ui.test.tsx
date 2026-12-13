// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ray, Vector3 } from 'three';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { ThreeEvent } from '@react-three/fiber';
import { useEditorStore } from '../editor.store';
import { Draggable } from './PlacedItemMesh';
import { resetTouchGestureForTests } from './touchGesture';
import { LINE_ID, lineCatalog, lineProducts } from './cabinetTestKit';

/**
 * CV3-05a §6.4 (05a3): the run member pointer protocol. The pointer ray is stubbed: client x / 100 is the along-wall
 * metre on wall 0 (which runs along +x from the origin), so a move of 10 px is 1 cm along the run.
 */
const orbit = vi.hoisted(() => ({ controls: { enableRotate: true, rotateSpeed: 1, enabled: false }, gl: { domElement: document.createElement('canvas') }, camera: {} }));
vi.mock('@react-three/fiber', () => ({ useFrame: () => undefined, useThree: () => orbit }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Html: () => null }));
vi.mock('../editor.api', () => ({ useProxyTemplates: () => ({ data: [] }), fetchProductsBatch: vi.fn() }));
vi.mock('./pointerRay', () => ({
  pointerRay: (e: { clientX: number }) => new Ray(new Vector3(e.clientX / 100, 0.9, 1.5), new Vector3(0, 0, -1)),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const products = lineProducts();
const s = () => useEditorStore.getState();
type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', (event: ThreeEvent<PointerEvent>) => void>;
let handlers: Handlers;
let root: ReturnType<typeof createRoot>;
let panel: PlacedItem;

function Harness({ item }: { item: PlacedItem }) {
  const product = products.find((p) => p.id === item.productId)!;
  const tree = Draggable({ item, product, selected: false, blocked: false, warned: false, editable: true, touch: true, cutouts: [], children: null });
  useLayoutEffect(() => {
    handlers = tree.props as Handlers;
  });
  return null;
}
const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
const event = (pointerId: number, pointerType: string, x: number) =>
  ({ pointerId, pointerType, button: 0, clientX: x, clientY: 300, target, stopPropagation: vi.fn() }) as unknown as ThreeEvent<PointerEvent>;
const finger = (type: 'pointerdown' | 'pointerup', pointerId: number, isPrimary: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary }));
  });
const offset = () => s().scene!.items.find((i) => i.id === panel.id)!.runOffset;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
  resetTouchGestureForTests();
  orbit.controls.rotateSpeed = 1;
  orbit.controls.enabled = false;
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates: lineCatalog(), customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
  useEditorStore.setState({ past: [], selectedId: null });
  // K2: Q's end panel at u (= t) 2.20.
  panel = s().scene!.items.find((i) => i.productId === 'tpl-yan-panel' && i.runOffset === 2.2)!;
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness item={panel} />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('run member gestures (§6.4)', () => {
  it('a tap within 6 px selects; a finger moving on an unselected member orbits (the hold is released, no drag)', () => {
    finger('pointerdown', 1, true);
    act(() => handlers.onPointerDown(event(1, 'touch', 220)));
    expect(orbit.controls.rotateSpeed).toBe(0);
    act(() => handlers.onPointerUp(event(1, 'touch', 224)));
    expect(s().selectedId).toBe(panel.id);
    useEditorStore.setState({ selectedId: null });
    finger('pointerdown', 2, true);
    act(() => handlers.onPointerDown(event(2, 'touch', 220)));
    act(() => handlers.onPointerMove(event(2, 'touch', 232)));
    expect(s().dragging).toBe(false);
    expect(orbit.controls.rotateSpeed).toBe(1);
    expect(target.setPointerCapture).not.toHaveBeenCalled();
  });

  it('the selected member drags after the slop, once per frame, and drops in one undo step at the last valid place', () => {
    useEditorStore.setState({ selectedId: panel.id });
    finger('pointerdown', 1, true);
    act(() => handlers.onPointerDown(event(1, 'touch', 220)));
    act(() => handlers.onPointerMove(event(1, 'touch', 225)));
    expect(s().dragging).toBe(false);
    act(() => handlers.onPointerMove(event(1, 'touch', 228)));
    expect(s().runDrag?.id).toBe(panel.id);
    expect(target.setPointerCapture).toHaveBeenCalledWith(1);
    // Two moves in one frame: one update, the last one (grabbed 8 px right of where the drag began).
    act(() => handlers.onPointerMove(event(1, 'touch', 240)));
    act(() => handlers.onPointerMove(event(1, 'touch', 251)));
    expect(offset()).toBe(2.2);
    act(() => vi.advanceTimersByTime(20));
    expect(offset()).toBe(2.43);
    // Past the wall end: refused, the panel stays; the outline would turn red.
    act(() => handlers.onPointerMove(event(1, 'touch', 400)));
    act(() => vi.advanceTimersByTime(20));
    expect(offset()).toBe(2.43);
    expect(s().runDrag!.invalid).toBe(true);
    act(() => handlers.onPointerUp(event(1, 'touch', 400)));
    expect(s().dragging).toBe(false);
    expect(offset()).toBe(2.43);
    expect(s().past).toHaveLength(1);
  });

  it('a second finger cancels the drag in the capture phase and re-enables the camera controls at once', () => {
    useEditorStore.setState({ selectedId: panel.id });
    finger('pointerdown', 1, true);
    act(() => handlers.onPointerDown(event(1, 'touch', 220)));
    act(() => handlers.onPointerMove(event(1, 'touch', 230)));
    act(() => handlers.onPointerMove(event(1, 'touch', 260)));
    act(() => vi.advanceTimersByTime(20));
    expect(offset()).not.toBe(2.2);
    finger('pointerdown', 2, false);
    expect(s().dragging).toBe(false);
    expect(offset()).toBe(2.2);
    expect(orbit.controls.enabled).toBe(true);
    expect(s().past).toHaveLength(0);
  });

  it('a mouse drags after 3 px, selected or not', () => {
    act(() => handlers.onPointerDown(event(7, 'mouse', 220)));
    act(() => handlers.onPointerMove(event(7, 'mouse', 224)));
    expect(s().selectedId).toBe(panel.id);
    expect(s().runDrag?.id).toBe(panel.id);
    act(() => handlers.onPointerUp(event(7, 'mouse', 224)));
    expect(s().dragging).toBe(false);
  });
});
