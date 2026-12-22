// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ThreeEvent } from '@react-three/fiber';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Draggable } from './PlacedItemMesh';
import type * as Runs from '../runs';

/**
 * CV3-03c phone round 2 (review S3): what `Draggable` does with a touch on a locked run module. Only a one-finger tap
 * (within the shared 6 px slop, CV3-05a §6.4) selects it and raises the lock notice once; a slide, the first finger of a pinch and a cancel do
 * nothing; a mouse still selects and notifies on pointerdown. The lock itself is stubbed: `isRunLocked` has its own tests.
 * Task 65: the locked path is the one the arbitration (touchArbitration.ts) generalised, so a locked module that is already
 * selected is still tap-only (never a pending drag), and a second finger on it cancels the tap.
 */
const orbit = vi.hoisted(() => ({ controls: { enableRotate: true } }));
vi.mock('@react-three/fiber', () => ({ useFrame: () => undefined, useThree: () => orbit }));
vi.mock('@react-three/drei', () => ({ Edges: () => null }));
vi.mock('../editor.api', () => ({ useProxyTemplates: () => ({ data: [] }), fetchProductsBatch: vi.fn() }));
vi.mock('../runs', async (original) => ({ ...(await original<typeof Runs>()), isRunLocked: () => true }));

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
const item: PlacedItem = {
  id: 'module', productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL',
  position: { x: 2, y: 0, z: 1 }, rotationY: 0,
};
type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', (event: ThreeEvent<PointerEvent>) => void>;
let handlers: Handlers;
let root: ReturnType<typeof createRoot>;

function Harness() {
  const tree = Draggable({
    item, product, selected: false, blocked: false, warned: false, editable: true, touch: true, cutouts: [], children: null,
  });
  useLayoutEffect(() => {
    handlers = tree.props as Handlers;
  });
  return null;
}
const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
const event = (pointerId: number, pointerType: string, x = 100, y = 100) =>
  ({ pointerId, pointerType, button: 0, clientX: x, clientY: y, target, stopPropagation: vi.fn() }) as unknown as ThreeEvent<PointerEvent>;
/** What the window sees first (the gesture tracker listens there in the capture phase). */
const finger = (type: 'pointerdown' | 'pointerup' | 'pointercancel', pointerId: number, isPrimary: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary }));
  });
const state = () => {
  const s = useEditorStore.getState();
  return { selectedId: s.selectedId, notices: s.placementNoticeSeq, dragging: s.dragging };
};

beforeEach(() => {
  act(() =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...emptyScene('r'), items: [item] }, products: [product],
    }),
  );
  act(() => useEditorStore.setState({ selectedId: null }));
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
});

it('a one-finger tap selects the locked module and says it is locked, once', () => {
  const notices = state().notices;
  finger('pointerdown', 1, true);
  act(() => handlers.onPointerDown(event(1, 'touch')));
  expect(state()).toEqual({ selectedId: null, notices, dragging: false });
  finger('pointerup', 1, true);
  act(() => handlers.onPointerUp(event(1, 'touch', 104, 103))); // within the shared 6 px slop (CV3-05a §6.4)
  expect(state()).toEqual({ selectedId: 'module', notices: notices + 1, dragging: false });
  expect(target.setPointerCapture).not.toHaveBeenCalled();
});

it('a slide, the first finger of a pinch and a cancel neither select nor notify', () => {
  const notices = state().notices;
  // A slide past 10 px (the camera orbits).
  finger('pointerdown', 1, true);
  act(() => handlers.onPointerDown(event(1, 'touch')));
  finger('pointerup', 1, true);
  act(() => handlers.onPointerUp(event(1, 'touch', 100, 112)));
  // A pinch: the first finger lands on the module, a second one anywhere; the first lifts in place.
  finger('pointerdown', 2, true);
  act(() => handlers.onPointerDown(event(2, 'touch')));
  finger('pointerdown', 3, false);
  finger('pointerup', 3, false);
  finger('pointerup', 2, true);
  act(() => handlers.onPointerUp(event(2, 'touch')));
  // A cancelled touch (a system gesture took it).
  finger('pointerdown', 4, true);
  act(() => handlers.onPointerDown(event(4, 'touch')));
  finger('pointercancel', 4, true);
  act(() => handlers.onPointerCancel(event(4, 'touch')));
  act(() => handlers.onPointerUp(event(4, 'touch')));
  expect(state()).toEqual({ selectedId: null, notices, dragging: false });
});

it.each(['mouse', 'pen'])('a %s selects and notifies on pointerdown, and never drags', (pointerType) => {
  const notices = state().notices;
  act(() => handlers.onPointerDown(event(5, pointerType)));
  expect(state()).toEqual({ selectedId: 'module', notices: notices + 1, dragging: false });
  expect(target.setPointerCapture).not.toHaveBeenCalled();
});

it('holds one-finger rotation while a finger is on the locked module, so a tap never turns the camera', () => {
  orbit.controls.enableRotate = true;
  finger('pointerdown', 6, true);
  act(() => handlers.onPointerDown(event(6, 'touch')));
  expect(orbit.controls.enableRotate).toBe(false);
  // Another finger's lift is not this one's.
  finger('pointerup', 7, false);
  expect(orbit.controls.enableRotate).toBe(false);
  finger('pointerup', 6, true);
  expect(orbit.controls.enableRotate).toBe(true);
  // A cancel restores it too; a view that never rotates (the 2D top view) is left alone.
  finger('pointerdown', 8, true);
  act(() => handlers.onPointerDown(event(8, 'touch')));
  finger('pointercancel', 8, true);
  expect(orbit.controls.enableRotate).toBe(true);
  orbit.controls.enableRotate = false;
  finger('pointerdown', 9, true);
  act(() => handlers.onPointerDown(event(9, 'touch')));
  finger('pointerup', 9, true);
  expect(orbit.controls.enableRotate).toBe(false);
});

it("a lost lift does not keep rotation off: the next gesture's first finger ends the hold (review R2-S1)", () => {
  orbit.controls.enableRotate = true;
  finger('pointerdown', 10, true);
  act(() => handlers.onPointerDown(event(10, 'touch')));
  expect(orbit.controls.enableRotate).toBe(false);
  // Neither pointerup nor pointercancel arrives for finger 10. A second finger of the same gesture keeps the hold...
  finger('pointerdown', 11, false);
  expect(orbit.controls.enableRotate).toBe(false);
  // ...the first finger of the next gesture (on the floor) ends it.
  finger('pointerdown', 12, true);
  expect(orbit.controls.enableRotate).toBe(true);
  finger('pointerup', 12, true);
  // Another lost lift; the next gesture starts on a locked module: the stale hold ends, a new one holds for its finger.
  finger('pointerdown', 14, true);
  act(() => handlers.onPointerDown(event(14, 'touch')));
  finger('pointerdown', 13, true);
  act(() => handlers.onPointerDown(event(13, 'touch')));
  expect(orbit.controls.enableRotate).toBe(false);
  finger('pointerup', 13, true);
  expect(orbit.controls.enableRotate).toBe(true);
});

it('a locked module that is already selected is still tap-only: no pending drag, no capture, the lock notice on the lift (task 65)', () => {
  act(() => useEditorStore.setState({ selectedId: 'module' }));
  const notices = state().notices;
  finger('pointerdown', 20, true);
  act(() => handlers.onPointerDown(event(20, 'touch')));
  expect(target.setPointerCapture).not.toHaveBeenCalled();
  expect(state()).toEqual({ selectedId: 'module', notices, dragging: false });
  act(() => handlers.onPointerMove(event(20, 'touch', 104, 100)));
  expect(state().dragging).toBe(false);
  finger('pointerup', 20, true);
  act(() => handlers.onPointerUp(event(20, 'touch', 101, 100)));
  expect(state()).toEqual({ selectedId: 'module', notices: notices + 1, dragging: false });
});

it('a second finger cancels the tap on a locked module, so the lift selects nothing (task 65)', () => {
  const notices = state().notices;
  finger('pointerdown', 21, true);
  act(() => handlers.onPointerDown(event(21, 'touch')));
  finger('pointerdown', 22, false);
  finger('pointerup', 22, false);
  finger('pointerup', 21, true);
  act(() => handlers.onPointerUp(event(21, 'touch')));
  expect(state()).toEqual({ selectedId: null, notices, dragging: false });
});
